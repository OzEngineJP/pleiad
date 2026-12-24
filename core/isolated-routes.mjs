// 隔離の origin の中身。資格を持たない（Cookie を見ない）。URL の中の推し量れない鍵だけで読ませる。
//   - /viz/<束のハッシュ>/<相対パス>: 可視化の束（core/viz-bundle.mjs の viz-blobs/）。入口の HTML は ?embed= のとき会話の枠と同じ包み
//     （基礎のスタイル・高さの知らせ）で返す。?once=<印> は「一度だけ読み込む」の出どころ（10 分。createOnceTokens）
//   - /f/<鍵>/<相対パス>: HTML のファイル（core/html-keys.mjs）。鍵のフォルダーの下だけ。読むたびに の検査をかける
// 応答のヘッダーの CSP（sandbox を含む）は応答ごとに設定から作る（core/preview-policy.mjs）。枠の中の HTML には、
// 止めた出どころを親へ伝える橋とリンクの橋を、サーバーが頭に差し込む（枠の中で開いたときだけ。Sec-Fetch-Dest で見分ける）。
// 出どころはアプリごとの <印>.localhost（core/isolated-origins.mjs）で、localStorage などはその origin の中で本物が効く
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { sendStatus } from './page-listener.mjs';
import { inspectFile, readBounded, TEXT_LIMIT, FILE_LIMIT } from './file-preview.mjs';
import { serveRanged } from './ranged-file.mjs';
import { PRESENT_MAX_BYTES } from './present-file.mjs';
import { t } from './i18n.mjs';
import { blobPath, readManifest, sweepVizBlobs, isHash, SWEEP_INTERVAL_MS } from './viz-bundle.mjs';
import { HTML_SANDBOX, VIZ_SANDBOX, createOnceTokens, isolatedHeaders, previewPolicy } from './preview-policy.mjs';
import { fileMark, vizMark } from './isolated-origins.mjs';
import { ACTIVITY_BRIDGE, LINK_BRIDGE, PREVIEW_BRIDGE, VIOLATION_BRIDGE, visualizationDocument } from '../web/visualize-document.mjs';

const MANIFEST_CACHE = 64;

const TYPES = {
  '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript',
  '.json': 'application/json', '.map': 'application/json', '.geojson': 'application/geo+json', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain', '.md': 'text/plain', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.pdf': 'application/pdf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};
const isMedia = type => /^(audio|video)\//.test(type);
const TEXT_TYPES = /^(text\/|application\/(json|geo\+json|manifest\+json|xml)$|image\/svg\+xml$)/;
const typeOf = name => TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
const isHtml = name => /\.html?$/i.test(name);

/** URL のパスの残り（/viz/<ハッシュ>/ の後ろ）を相対パスの部分に分ける。`..`・`.`・空・区切りの混じり・NUL は断る（null） */
export function relativeSegments(rest) {
  const parts = [];
  for (const raw of rest) {
    let part;
    try { part = decodeURIComponent(raw); } catch { return null; }
    if (!part || part === '.' || part === '..' || /[\\/\u0000]/.test(part) || /^[a-z]:$/i.test(part)) return null;
    parts.push(part);
  }
  return parts;
}

/** 文書の先頭（latin1 で 1 バイトを 1 文字に読んだもの）から meta charset を拾う */
function charsetInHead(head) {
  const match = /<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9_.:-]{1,40})/i.exec(head.subarray(0, 4096).toString('latin1'));
  return match ? match[1] : null;
}

/** HTML の文字コードを決める。UTF-8 として読めれば utf-8、そうでなければ文書の meta charset（あれば）。差し込む橋で 1024 バイトの先読みから外れても化けないように */
function htmlCharset(body) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(body); return 'utf-8'; } catch {}
  return charsetInHead(body);
}

/** 大きい HTML の先頭だけを読む。読めなければ null */
async function readHead(file, size) {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return null;
  const head = Buffer.alloc(Math.min(4096, size));
  try {
    await handle.read(head, 0, head.length, 0);
    return head;
  } catch { return null; } finally { await handle.close().catch(() => {}); }
}

/**
 * 文書の頭（doctype の後ろ）へ差し込む。doctype より前に置くと互換モードになる。
 * 橋は枠の中で開いたときだけ（別のタブで開いたものは知らせる親がいない）
 */
function withHead(body, inFrame, preview = false) {
  if (!inFrame) return body;
  const { before, from } = headSplit(body, preview);
  return Buffer.concat([before, body.subarray(from)]);
}

/**
 * 文書の頭（先頭の 4096 バイトまで）から、差し込んだ後の前半（doctype ＋橋）と、元の文書の続きの位置を出す。
 * preview: 共通のプレビューの紙（?embed=preview）。高さとホイールの橋（PREVIEW_BRIDGE）も足す
 */
function headSplit(head, preview = false) {
  // latin1 で読むと 1 バイトが 1 文字になり、文字の位置がそのままバイトの位置になる（UTF-8 の BOM は 3 文字）
  const doctype = /^(?:\xEF\xBB\xBF)?\s*<!doctype[^>]*>/i.exec(head.subarray(0, 4096).toString('latin1'));
  const at = doctype ? doctype[0].length : 0;
  const bridges = VIOLATION_BRIDGE + LINK_BRIDGE + (preview ? PREVIEW_BRIDGE : '') + ACTIVITY_BRIDGE;
  return { before: Buffer.concat([head.subarray(0, at), Buffer.from(bridges, 'utf8')]), from: at };
}

/** 文字の前半（before）・ファイルの from から後ろ・後半（after）の順に流す。大きい入口の HTML を全体を読まずに返す */
function streamBetween(req, res, { file, size, from = 0, before, after, headers }) {
  res.writeHead(200, { ...headers, 'content-length': before.length + (size - from) + after.length });
  if (req.method === 'HEAD') return res.end();
  res.write(before);
  if (from >= size) return res.end(after);
  const stream = createReadStream(file, { start: from, end: size - 1 });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.on('end', () => res.end(after));
  stream.pipe(res, { end: false });
}

/** 枠の中で開いたか（Chrome は Sec-Fetch-Dest を付ける。付けないものは枠として扱い、橋を入れる） */
const framed = req => {
  const dest = req.headers['sec-fetch-dest'];
  return dest === undefined || dest === 'iframe' || dest === 'frame';
};

/**
 * @param {object} [deps] サーバーから渡すもの（core/server.mjs が作る）
 * @param [deps.dataDir]       データの置き場（束の中身は <dataDir>/viz-blobs/）
 * @param [deps.store]         会話の台帳（core/store.mjs。prefs の読み込みの確認と許した出どころは store.getPrefs()）
 * @param [deps.htmlKeys]      HTML のファイルの鍵（core/html-keys.mjs。/f/<鍵>/… が resolve を呼ぶ。ファイルのページと同じもの）
 * @param [deps.ports]         () => { main, pages, isolated }
 * @param [deps.fileAccessFor] (sessionId) => ファイルの検査の範囲（core/server.mjs の fileAccessFor）。鍵に access が無いときに使う。無ければ { dataDir }
 * @param [deps.secret]        page-secrets の key（Buffer。/f/<鍵>/ のフォルダーの印 fileMark を Host と突き合わせる。無ければ印付きの /f/ は断る）
 * @param [deps.log]           ログの 1 行
 * @param [deps.sweepDelayMs]  起動からこの後に束の片付けを 1 回する（null なら片付けない。試験用）
 * @param [deps.now]           時計（試験用）
 * @returns {{ handle(req, res, { url: URL }): any, once(origins: string[]): string|null, sweep(): Promise<object>, close(): void }}
 */
export function createIsolatedRoutes(deps = {}) {
  const { dataDir = null, store = null, htmlKeys = null, fileAccessFor = null, secret = null, log = () => {}, now = Date.now } = deps;
  const onceTokens = createOnceTokens({ now });
  const manifests = new Map();
  // 片付けは記録を全部読むので、前の片付けから SWEEP_INTERVAL_MS が経つまでは起動のたびにしない
  const sweep = () => (dataDir ? sweepVizBlobs({ dataDir, now, log, minIntervalMs: SWEEP_INTERVAL_MS }) : Promise.resolve({ removed: 0, kept: 0 }));
  const sweepDelayMs = deps.sweepDelayMs === undefined ? 60_000 : deps.sweepDelayMs;
  const timer = dataDir && sweepDelayMs !== null ? setTimeout(() => { sweep().catch(error => log(`viz-blobs: sweep failed: ${String(error?.message ?? error)}`)); }, sweepDelayMs) : null;
  timer?.unref?.();

  const prefs = async () => (await store?.getPrefs?.().catch(() => null)) ?? {};
  const onceFrom = url => onceTokens.take(url.searchParams.get('once')) ?? [];

  async function manifest(hash) {
    if (manifests.has(hash)) return manifests.get(hash);
    const files = dataDir ? await readManifest(dataDir, hash) : null;
    if (files) {
      while (manifests.size >= MANIFEST_CACHE) manifests.delete(manifests.keys().next().value);
      manifests.set(hash, files);
    }
    return files;
  }

  /** 目録から相対パスの中身の名前を引く。Windows で書いた束の大小文字の違いは、1 つに決まるときだけ許す */
  function lookup(files, rel) {
    if (Object.hasOwn(files, rel)) return { rel, sha: files[rel] };
    const lower = rel.toLowerCase();
    const matches = Object.keys(files).filter(key => key.toLowerCase() === lower);
    return matches.length === 1 ? { rel: matches[0], sha: files[matches[0]] } : null;
  }

  function send(req, res, { status = 200, headers, body }) {
    res.writeHead(status, { ...headers, 'content-length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function serveViz(req, res, url, hash, rest) {
    const segments = relativeSegments(rest);
    if (!isHash(hash) || !segments?.length) return sendStatus(req, res, 404, 'not found');
    const files = await manifest(hash);
    const found = files && lookup(files, segments.join('/'));
    const file = found && blobPath(dataDir, found.sha);
    if (!file) return sendStatus(req, res, 404, 'not found');
    const policy = previewPolicy(await prefs(), onceFrom(url));
    const security = isolatedHeaders({ policy, sandbox: VIZ_SANDBOX,
      self: [`http://localhost:*/viz/${hash}/`, `http://*.localhost:*/viz/${hash}/`] });
    const type = typeOf(found.rel);
    if (!isHtml(found.rel)) {
      // 中身の名前（sha256）が変わらない限り同じ中身。確かめ直しだけで返せるようにする
      const etag = `"${found.sha}"`;
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...security, etag, 'cache-control': 'no-cache' }); return res.end(); }
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) return sendStatus(req, res, 404, 'not found');
      return serveRanged(req, res, { file, size: stat.size, validator: etag,
        headers: { ...security, 'content-type': TEXT_TYPES.test(type) ? `${type}; charset=utf-8` : type, etag, 'cache-control': 'no-cache' } });
    }
    const embed = url.searchParams.get('embed');
    const wrap = content => {
      const inFrame = embed !== 'tab' && framed(req);
      const theme = url.searchParams.get('theme');
      // 別のタブは包みの <title> を付ける（タブの列の題。web/visualize-frame.mjs の isolatedVisualizationUrl）
      const title = embed === 'tab' ? (url.searchParams.get('title') ?? '').slice(0, 200) : '';
      return visualizationDocument(content, { theme: ['light', 'dark'].includes(theme) ? theme : '', policy, meta: false, title,
        resize: inFrame, conversation: embed === 'conversation', preview: embed === 'preview', activity: embed === 'tab' && framed(req) });
    };
    const embedded = ['conversation', 'panel', 'tab', 'preview'].includes(embed);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return sendStatus(req, res, 404, 'not found');
    // 大きい入口（文字の上限 8 MiB を超えるもの。可視化の入口は 500 MB まで置ける）は全体を読まない。
    // 包みの前半と後半の間に原本を流す（可視化の入口は保存のときに UTF-8 を確かめてある）
    if (stat.size > TEXT_LIMIT) {
      const head = await readHead(file, stat.size);
      if (!head) return sendStatus(req, res, 404, 'not found');
      const mark = '\u0000pleiad-entry\u0000';
      const [before, after] = embedded ? wrap(mark).split(mark) : [null, ''];
      const split = embedded ? { before: Buffer.from(before, 'utf8'), from: 0 } : framed(req) ? headSplit(head) : { before: Buffer.alloc(0), from: 0 };
      const charset = embedded ? 'utf-8' : charsetInHead(head) ?? 'utf-8';
      return streamBetween(req, res, { file, size: stat.size, ...split, after: Buffer.from(after, 'utf8'),
        headers: { ...security, 'content-type': `text/html; charset=${charset}`, 'cache-control': 'no-store' } });
    }
    const raw = await fs.readFile(file).catch(() => null);
    if (!raw) return sendStatus(req, res, 404, 'not found');
    let body = null;
    if (embedded) {
      // 入口の HTML。会話の枠の srcdoc と同じ包み。CSP はヘッダーが持つので meta は書かない
      let content = null;
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch {}
      if (content !== null) body = Buffer.from(wrap(content), 'utf8');
    }
    const charset = body ? 'utf-8' : htmlCharset(raw);
    body ??= withHead(raw, framed(req));
    return send(req, res, { headers: { ...security, 'content-type': charset ? `text/html; charset=${charset}` : 'text/html', 'cache-control': 'no-store' }, body });
  }

  async function serveFile(req, res, url, key, rest, held = null) {
    held ??= htmlKeys?.resolve?.(key);
    const segments = rest.length === 0 || (rest.length === 1 && rest[0] === '') ? [] : relativeSegments(rest);
    // ドットで始まる名前（.env・.git など）は鍵のフォルダーの下でも出さない
    if (!held || !segments || segments.some(part => part.startsWith('.'))) return sendStatus(req, res, 404, 'not found');
    // 会話を消したら鍵は効かない（消した会話のファイルを、残った URL から読めない）。peek は get（load）のあとで確かめる
    if (held.sessionId && typeof store?.get === 'function' && typeof store?.peek === 'function') {
      const alive = await store.get(held.sessionId).then(() => store.peek(held.sessionId) !== null, () => false);
      if (!alive) return sendStatus(req, res, 404, 'not found');
    }
    const parts = segments.length ? segments : [held.entry];
    const access = held.access ?? fileAccessFor?.(held.sessionId) ?? { dataDir };
    let checked, root;
    try {
      root = await fs.realpath(held.root);
      checked = await inspectFile(path.join(root, ...parts), access);
    } catch { return sendStatus(req, res, 404, 'not found'); }
    const rel = path.relative(process.platform === 'win32' ? root.toLowerCase() : root, process.platform === 'win32' ? checked.file.toLowerCase() : checked.file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !checked.stat.isFile()) return sendStatus(req, res, 404, 'not found');
    const type = typeOf(checked.file);
    const html = isHtml(checked.file);
    // 動画・音声は範囲で流す（Chromium は Range で少しずつ取る）ので上限を外す。HTML は原本の上限まで流し、ほかは今までの上限
    const limit = html && parts.length === 1 && parts[0] === held.entry ? PRESENT_MAX_BYTES : TEXT_TYPES.test(type) ? TEXT_LIMIT : FILE_LIMIT;
    if (checked.stat.size > limit && !isMedia(type)) return sendStatus(req, res, 413, 'too large');
    // 小さい HTML は断片か文書かを見て包むので全体を読む。大きい HTML と HTML 以外は流す（全体をメモリに読まない）
    let raw = null;
    if (html && checked.stat.size <= TEXT_LIMIT) {
      try { raw = await readBounded(checked.file, TEXT_LIMIT); } catch { return sendStatus(req, res, 413, 'too large'); }
    }
    const policy = previewPolicy(await prefs(), [...held.once, ...onceFrom(url)]);
    const security = isolatedHeaders({ policy, sandbox: HTML_SANDBOX,
      self: [`http://localhost:*/f/${key}/`, `http://*.localhost:*/f/${key}/`] });
    if (html) {
      // ?embed=preview は共通のプレビューの紙（web/ui/read-only-pages/Media.tsx の HtmlFrame）。高さとホイールの橋も足す
      const preview = url.searchParams.get('embed') === 'preview';
      const frame = framed(req);
      if (checked.stat.size > TEXT_LIMIT) {
        // 原文は全文を返すと画面へ大きい文字列を載せるので、既存の案内だけを返す。表示は原本を流す
        if (url.searchParams.get('view') === 'source')
          return send(req, res, { headers: { ...security, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body: Buffer.from(t('filePreview.tooLarge'), 'utf8') });
        const head = await readHead(checked.file, checked.stat.size);
        if (!head) return sendStatus(req, res, 404, 'not found');
        const split = frame ? headSplit(head, preview) : { before: Buffer.alloc(0), from: 0 };
        const charset = charsetInHead(head) ?? 'utf-8';
        return streamBetween(req, res, { file: checked.file, size: checked.stat.size, ...split, after: Buffer.alloc(0),
          headers: { ...security, 'content-type': `text/html; charset=${charset}`, 'cache-control': 'no-store' } });
      }
      const charset = htmlCharset(raw);
      // ?view=source は原文を text/plain で返す（アドレスバーの「原文」の表示。橋は差し込まない）
      if (url.searchParams.get('view') === 'source')
        return send(req, res, { headers: { ...security, 'content-type': `text/plain; charset=${charset ?? 'utf-8'}`, 'cache-control': 'no-store' }, body: raw });
      // 会話用の HTML 断片だけに共通の配色を付ける。文書と UTF-8 以外のファイルは元のバイト列を保つ。
      const content = charset === 'utf-8' ? raw.toString('utf8') : null;
      // コメントやスクリプト、スタイル内のタグの例は文書の構造に数えない。
      const markup = content?.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s/>])[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
      const body = content !== null && !/<(?:!doctype|html|head|body)(?=[\s/>])/i.test(markup)
        ? Buffer.from(visualizationDocument(content, { theme: url.searchParams.get('theme'), meta: false,
          resize: frame && preview, preview, activity: frame }))
        : withHead(raw, frame, preview);
      return send(req, res, { headers: { ...security, 'content-type': charset ? `text/html; charset=${charset}` : 'text/html', 'cache-control': 'no-store' },
        body });
    }
    return serveRanged(req, res, { file: checked.file, size: checked.stat.size,
      headers: { ...security, 'content-type': TEXT_TYPES.test(type) ? `${type}; charset=utf-8` : type, 'cache-control': 'no-store' } });
  }

  return {
    async handle(req, res, { url }) {
      const [, area, key, ...rest] = url.pathname.split('/');
      // Host の印（<印>.localhost）と中身を結び付ける: /viz/<ハッシュ>/ は束の印、/f/<鍵>/ は鍵のフォルダーの印だけ。
      // 違う印の出どころで中身を動かせないようにする（localStorage・Cookie は印ごとに分かれる）。
      // 印なしの localhost は端末（スマホ・リモートのプロキシ）の道として残す（共有の origin であること: docs/decisions/isolate-page-origins.md）
      const name = String(req.headers.host ?? '').toLowerCase().replace(/:\d{1,5}$/, '');
      if (area === 'viz' && key && dataDir) {
        if (name !== 'localhost' && name !== `${vizMark(key)}.localhost`) return sendStatus(req, res, 404, 'not found');
        // 手元に無い束は、同じ PC の WSL のサーバーが持つことがある（WSL の会話の可視化。core/wsl-page-forward.mjs）
        if (deps.forwardViz && isHash(key) && !(await manifest(key))) {
          const forwarded = await Promise.resolve().then(() => deps.forwardViz(req, res, url)).catch(error => {
            log(`viz forward failed: ${String(error?.message ?? error)}`);
            return false;
          });
          if (forwarded) return;
        }
        return serveViz(req, res, url, key, rest);
      }
      if (area === 'f' && key) {
        const held = htmlKeys?.resolve?.(key);
        if (!held) return sendStatus(req, res, 404, 'not found');
        if (name !== 'localhost' && (!secret || name !== `${fileMark(secret, held.root)}.localhost`)) return sendStatus(req, res, 404, 'not found');
        return serveFile(req, res, url, key, rest, held);
      }
      return sendStatus(req, res, 404, 'not found');
    },
    /** 「一度だけ読み込む」の印を作る（画面が認証された WS で頼む。core/server.mjs が口を作る）。https の出どころが無ければ null */
    once: origins => onceTokens.mint(origins),
    /** 束の目録（pageOpen が入口の在否を確かめる。core/browser-unify-ws.mjs） */
    manifest,
    sweep,
    close() { if (timer) clearTimeout(timer); onceTokens.clear(); manifests.clear(); },
  };
}
