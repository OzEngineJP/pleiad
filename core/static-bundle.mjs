// 画面の殻を 1 本に束ねて返す口（GET /static-bundle。形は core/remote/static-bundle.mjs）。
// 端末のプロキシが版ごとに保存し、リモートの往復を 1 回にするためのもの。ふつうの静的ファイルの応答（1 本ずつ）は変えない。
//
// 要求のたびに web/ をたどって大きさと更新時刻を見る。変わっていなければ前に作った束を使い、変わっていれば作り直す。
// web/ をディスクから読み直す開発の流れ（再起動なしで画面の変更が出る）でも、次の読み込みで新しい key になる。
// 入れるのは、静的ファイルの口が配るもののうち拡張子が MIME にあるものと、extra（/vendor/i18next.mjs）。
// Mermaid の実行ファイルは図が必要なとき、通常の静的ファイルの口から取る。
// index.html は配るときと同じ置き換え（pleiad-build）を済ませてから入れる。
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { encodeBundle, BUNDLE_KEY_HEADER, BUNDLE_MAX_BYTES, STATIC_FILES_PREFIX } from './remote/static-bundle.mjs';

const gzip = promisify(zlib.gzip);
const NAME_RE = /^[A-Za-z0-9._-]+$/;
const FILE_PATH_RE = /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

/** 画面の入口と、そこから相対 URL でたどる依存を同じビルドの下に置く。 */
export function versionStaticDocument(body, build) {
  const prefix = STATIC_FILES_PREFIX + build;
  return Buffer.from(String(body)
    .replace(/(<(?:link|script)\b[^>]*?\b(?:href|src)=")(\/[^/"][^"]*)"/g, '$1' + prefix + '$2"')
    .replace(/(<script type="importmap">)([\s\S]*?)(<\/script>)/g, (_match, start, map, end) =>
      start + map.replace(/(:\s*")(\/[^/"][^"]*)"/g, '$1' + prefix + '$2"') + end));
}

/** 別のビルドの URL では現行のファイルを配らない。 */
export function staticFilePath(pathname, build) {
  const prefix = STATIC_FILES_PREFIX + build;
  if (!pathname.startsWith(prefix + '/')) return null;
  const pathnameInBuild = pathname.slice(prefix.length);
  if (!FILE_PATH_RE.test(pathnameInBuild) || pathnameInBuild.split('/').some(part => part === '.' || part === '..')) return null;
  return pathnameInBuild;
}

export async function writeStaticFile(req, res, body, type, cacheControl) {
  const headers = {
    'cache-control': cacheControl, 'content-type': type,
    'x-content-type-options': 'nosniff', vary: 'accept-encoding',
  };
  const acceptsGzip = String(req.headers['accept-encoding'] ?? '').split(',').some(item =>
    /^\s*gzip\s*(?:;\s*q=(?:1(?:\.0+)?|0\.\d*[1-9]\d*)\s*)?$/i.test(item));
  if (body.length >= 1024 && acceptsGzip) {
    body = await gzip(body);
    headers['content-encoding'] = 'gzip';
  }
  res.writeHead(200, { ...headers, 'content-length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function walk(root, rel = '') {
  const out = [];
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  for (const e of entries) {
    if (!NAME_RE.test(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walk(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/**
 *   webDir: web/ の場所、mime: 拡張子 → content-type（server.mjs の MIME）
 *   extra: () => [{ path, file, type }]（web/ の外から配るもの）
 *   transform: (urlPath, body) => body（index.html の pleiad-build の置き換え）
 *   omit: (files: [{ path, body }]) => 束から外す URL パスの集まり（読み込んだ後・組む前。静的ファイルの口は変えない。core/static-bundle-omit.mjs）。
 *         更新の判定（sig）は外す前の全ファイルで取るので、外すかどうかを決める材料（束ねた元ファイルの一覧）が変わっても作り直す
 */
export function createStaticBundle({ webDir, mime, include = () => true, extra = () => [], transform = (_p, b) => b, omit = () => [] }) {
  let cached = null;      // { sig, key, body, gzipped: Promise<Buffer> | null }
  let building = null;

  async function sources() {
    const rels = (await walk(webDir)).filter(r => mime[path.extname(r)] && include(r) && !r.startsWith('vendor/mermaid/')).sort();
    const list = rels.map(r => ({ path: `/${r}`, file: path.join(webDir, ...r.split('/')), type: mime[path.extname(r)] }));
    for (const x of extra()) if (!list.some(l => l.path === x.path)) list.push(x);
    const stats = await Promise.all(list.map(l => fs.stat(l.file)));
    const sig = list.map((l, i) => `${l.path}\0${stats[i].size}\0${stats[i].mtimeMs}`).join('\n');
    return { list, sig };
  }

  async function build() {
    const { list, sig } = await sources();
    if (cached?.sig === sig) return cached;
    const all = await Promise.all(list.map(async l => ({ path: l.path, type: l.type, body: await transform(l.path, await fs.readFile(l.file)) })));
    const omitted = new Set(await omit(all));
    const files = omitted.size ? all.filter(f => !omitted.has(f.path)) : all;
    const { key, body } = encodeBundle(files);
    if (body.length > BUNDLE_MAX_BYTES) throw new Error('static bundle too large');
    cached = { sig, key, body, gzipped: null };
    return cached;
  }

  /** 今の束（同時に来た要求は 1 回の組み立てを待つ）。 */
  async function current() {
    if (!building) building = build().finally(() => { building = null; });
    return building;
  }

  async function handle(req, res, url) {
    let b;
    try { b = await current(); }
    catch {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('static bundle unavailable');
    }
    const headers = { 'cache-control': 'no-store', [BUNDLE_KEY_HEADER]: b.key, 'x-content-type-options': 'nosniff', vary: 'accept-encoding' };
    if (url.searchParams.get('have') === b.key) { res.writeHead(304, headers); return res.end(); }
    // 縮め方は /bulk/ と同じ（accept-encoding に gzip があれば gzip の水準 6。core/bulk-replies.mjs）。縮めた本文は版ごとに 1 回だけ作る
    let body = b.body;
    if (/\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))) {
      b.gzipped ??= gzip(b.body, { level: 6 });
      body = await b.gzipped;
      headers['content-encoding'] = 'gzip';
    }
    res.writeHead(200, { ...headers, 'content-type': 'application/octet-stream', 'content-length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return { current, handle };
}
