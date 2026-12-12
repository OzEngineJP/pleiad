// Plus へ配る静的な束（GET /static-bundle）の大きさを守る（core/static-bundle-omit.mjs）。
//   - 外す規則: Vite が束ねた元ファイルのうち、HTML の入口と「束ねていないファイル」からたどれないものだけを外す。辞書は画面が読む名前空間だけ入れる
//   - 本物の束: 画面が読まない辞書が入っていない・誰も読まないファイルの量が増えていない・束に残したファイルが、束から外したファイルを読んでいない
// 後半は本物のホストの /static-bundle を取る。web/generated/bundled-sources.json（npm run build:web が出す）が前提。
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { startServer, ROOT } from '../lib/server.mjs';
import { decodeBundle } from '../../core/remote/static-bundle.mjs';
import { createStaticBundle } from '../../core/static-bundle.mjs';
import { publishedWebFile } from '../../core/published-web.mjs';
import { NAMESPACES } from '../../web/i18n-namespaces.mjs';
import {
  BUNDLED_SOURCES, referenceTargets, unreadBundledSources, unreadServedFiles, unusedDictionaries, omitFromBundle,
} from '../../core/static-bundle-omit.mjs';

export const name = 'static-bundle-omit';
export const title = '静的な束の大きさを守る: 束ねた元ファイル・画面が読まない辞書を外す規則と、本物の束に「読まれないファイル」が増えないこと';

/** 誰も読まないまま配っている .mjs の gzip の合計の上限（B）。未使用の旧画面（git-diff・updates・browser-settings・plus-settings・pages/activity・dom-patch・effort-select）は撤去済みで、
 *  残りは素の JS チェックボックス入口（controls/checkbox.mjs）のみ。
 *  増えるなら、画面から読まれるようにするか、使っていない画面を消す（この数を上げて済ませない） */
const UNREAD_SERVED_GZIP_BUDGET = 2_000;

const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const NAME_RE = /^[A-Za-z0-9._-]+$/;
const gz = body => zlib.gzipSync(body, { level: 6 }).length;
const file = (p, text) => ({ path: p, body: Buffer.from(text) });

function get(port, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, agent: false, headers }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.setTimeout(30_000, () => req.destroy(new Error(`GET ${pathname} が 30s で終わらない`)));
    req.on('error', reject);
    req.end();
  });
}

async function writeTree(dir, files) {
  for (const f of files) {
    const target = path.join(dir, ...f.path.slice(1).split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, f.body);
  }
}

export default async function (t) {
  // ---- 外す規則（作った小さな木）
  const tree = [
    file('/index.html', '<link rel="stylesheet" href="/generated/style-1.css"><link href="https://cdn.example/x.css" rel="stylesheet"><script type="module" src="/generated/assets/entry-1.mjs"></script>'),
    file('/generated/assets/entry-1.mjs', "import './chunk-2.mjs';\nexport const w = new Worker(new URL('../../worker.mjs', import.meta.url));\n"),
    file('/generated/assets/chunk-2.mjs', 'export const a = 1;\n'),
    file('/generated/style-1.css', 'a { background: url("/img/bg.svg"); }\n'),
    file('/img/bg.svg', '<svg/>'),
    file('/worker.mjs', "import './worker-dep.mjs';\n"),          // 束ねた元ファイル。entry が URL で読む → 残る
    file('/worker-dep.mjs', 'export const d = 1;\n'),                // 束ねた元ファイル。worker が読む → 残る
    file('/client.mjs', "import { used } from './used.mjs';\nawait import('./lazy.mjs');\nconst t = `./templ.mjs`;\nconst a = '/_pleiad/assets/via-assets.mjs';\nconst j = new URL('./asset.json', import.meta.url);\n"),
    file('/used.mjs', 'export const used = 1;\n'),
    file('/lazy.mjs', 'export const lazy = 1;\n'),
    file('/templ.mjs', 'export const templ = 1;\n'),
    file('/via-assets.mjs', 'export const via = 1;\n'),
    file('/asset.json', '{}'),
    file('/dead.mjs', "import './dead-child.mjs';\n"),              // 束ねた元ファイル。誰も読まない → 外す
    file('/dead-child.mjs', 'export const c = 1;\n'),                // 束ねた元ファイル。読むのは dead だけ → 外す
    file('/orphan.mjs', "import './from-orphan.mjs';\n"),            // 束ねていない・誰も読まない → 外さない。ここが読むものは残る
    file('/from-orphan.mjs', 'export const o = 1;\n'),               // 束ねた元ファイル。束ねていないファイルが読む → 残る
    file('/locales/ja/ui.json', '{}'), file('/locales/en/channels.json', '{}'), file('/locales/ja/pages.json', '{}'),
    file('/locales/ja/tabs.json', '{}'), file('/locales/en/control.json', '{}'),
    file('/locales/ja/agent.json', '{}'), file('/locales/en/server.json', '{}'), file('/locales/ja/desktop.json', '{}'),
  ];
  const bundled = ['worker.mjs', 'worker-dep.mjs', 'used.mjs', 'lazy.mjs', 'templ.mjs', 'via-assets.mjs', 'dead.mjs', 'dead-child.mjs', 'from-orphan.mjs', 'ghost.mjs',
    'generated/assets/entry-1.mjs', 'generated/assets/chunk-2.mjs'];
  const unread = unreadBundledSources(tree, bundled);
  t.ok('束ねた元ファイルのうち、HTML・束ねていないファイルから読まれないものだけを外す（読まれるものは import・動的 import・URL・文字列・/_pleiad/assets/・CSS の url をたどる）',
    unread.join(',') === '/dead-child.mjs,/dead.mjs', unread.join(','));
  t.ok('束に無いものを束ねたと書いた一覧（ghost.mjs）・束ねていないファイル（orphan.mjs）は外す対象にならない', !unread.includes('/ghost.mjs') && !unread.includes('/orphan.mjs') && unreadBundledSources(tree, []).length === 0);
  t.ok('辞書は画面が読む名前空間だけ残し、agent・server・desktop は外す',
    unusedDictionaries(tree).join(',') === '/locales/en/server.json,/locales/ja/agent.json,/locales/ja/desktop.json', unusedDictionaries(tree).join(','));
  t.ok('誰も読まないファイルの一覧は HTML の入口からたどって出す（束ねたものに限らない）',
    unreadServedFiles(tree).includes('/orphan.mjs') && unreadServedFiles(tree).includes('/dead.mjs') && unreadServedFiles(tree).includes('/client.mjs')
    && !unreadServedFiles(tree).includes('/generated/assets/chunk-2.mjs') && !unreadServedFiles(tree).includes('/img/bg.svg'), unreadServedFiles(tree).join(','));
  const list = file(BUNDLED_SOURCES, JSON.stringify(bundled));
  const omit = omitFromBundle([...tree, list]);
  t.ok('外すもの = 束ねた元ファイルの一覧そのもの + 読まれない元ファイル + 画面が読まない辞書',
    [...omit].sort().join(',') === [BUNDLED_SOURCES, '/dead-child.mjs', '/dead.mjs', '/locales/en/server.json', '/locales/ja/agent.json', '/locales/ja/desktop.json'].sort().join(','), [...omit].join(','));
  t.ok('一覧が無い・壊れているときは、元ファイルを 1 本も外さない（辞書だけ外す）',
    [...omitFromBundle(tree)].sort().join(',') === unusedDictionaries(tree).join(',')
    && [...omitFromBundle([...tree, file(BUNDLED_SOURCES, '{not json')])].sort().join(',') === [BUNDLED_SOURCES, ...unusedDictionaries(tree)].sort().join(','));
  t.ok('参照の読み取り: 外のサイト・data: は数えない。相対は参照元から、/_pleiad/assets/ は / へ読み替える',
    [...referenceTargets('/a/b.mjs', "import './c.mjs'; import x from '../d.mjs'; import('https://x.example/e.mjs'); const u = '/_pleiad/assets/f.mjs';")].sort().join(',') === '/a/c.mjs,/d.mjs,/f.mjs');
  t.ok('変数を含むテンプレートリテラルは、ファイルを指しているとは数えない', referenceTargets('/a.mjs', 'const p = `./dyn-${n}.mjs`;').size === 0);

  // ---- createStaticBundle に組んで、束から外れる・一覧が変われば作り直す
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-static-bundle-omit-')));
  try {
    const web = path.join(scratch, 'web');
    await writeTree(web, [...tree, list]);
    const sb = createStaticBundle({ webDir: web, mime: MIME, omit: omitFromBundle });
    const b1 = await sb.current();
    const keys1 = [...decodeBundle(b1.body).files.keys()];
    t.ok('束には外したもの（dead・dead-child・agent/server/desktop の辞書・一覧）が入らず、残すものは入る',
      ['/dead.mjs', '/dead-child.mjs', '/locales/ja/agent.json', '/locales/en/server.json', '/locales/ja/desktop.json', BUNDLED_SOURCES].every(p => !keys1.includes(p))
      && ['/index.html', '/client.mjs', '/used.mjs', '/worker.mjs', '/orphan.mjs', '/locales/ja/ui.json', '/generated/assets/entry-1.mjs'].every(p => keys1.includes(p)), keys1.join(','));
    // 一覧から dead.mjs を除く（束ねた元ファイルではなくなる = 配布物のまま読む）と、次の束に入る
    const listFile = path.join(web, 'generated', 'bundled-sources.json');
    await fs.writeFile(listFile, JSON.stringify(bundled.filter(r => r !== 'dead.mjs')));
    const later = new Date(Date.now() + 5000);
    await fs.utimes(listFile, later, later);
    const b2 = await sb.current();
    const keys2 = [...decodeBundle(b2.body).files.keys()];
    t.ok('一覧が変わると再起動なしで束を作り直し、束ねた元ファイルでなくなった dead.mjs は入る（dead-child は dead が読むので入る）',
      b2.key !== b1.key && keys2.includes('/dead.mjs') && keys2.includes('/dead-child.mjs'), keys2.join(','));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  // ---- 本物の束（本物のホストの /static-bundle。大きさは、中のファイルを 1 本ずつ gzip（水準 6）して数える）
  const built = await fs.readFile(path.join(ROOT, 'web', 'generated', 'bundled-sources.json'), 'utf8').then(JSON.parse, () => null);
  t.ok('web/generated/bundled-sources.json がある（無ければ npm run build:web が先）', Array.isArray(built) && built.length > 0 && built.every(rel => typeof rel === 'string' && !rel.startsWith('/') && !rel.includes('..')));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-static-bundle-omit-data-'));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir, timeoutMs: 60_000 });
  try {
    const res = await get(server.port, '/static-bundle', { cookie: `pleiad_token=${encodeURIComponent(server.token)}` });
    const { files } = decodeBundle(res.body);
    const inBundle = [...files].map(([p, f]) => ({ path: p, body: f.body }));
    const paths = new Set(inBundle.map(f => f.path));

    // 辞書: 画面が読む名前空間だけ
    const webLocales = [];
    for (const lng of await fs.readdir(path.join(ROOT, 'web', 'locales'))) {
      for (const f of await fs.readdir(path.join(ROOT, 'web', 'locales', lng))) if (f.endsWith('.json')) webLocales.push({ lng, ns: f.replace(/\.json$/, '') });
    }
    const dictsInBundle = [...paths].filter(p => /^\/locales\//.test(p));
    const wrongDicts = dictsInBundle.filter(p => !NAMESPACES.includes(path.posix.basename(p, '.json')));
    const missingDicts = webLocales.filter(d => NAMESPACES.includes(d.ns) && !paths.has(`/locales/${d.lng}/${d.ns}.json`));
    t.ok('束の辞書は画面が読む名前空間だけ（agent・server・desktop など、画面が読まない辞書は入らない）', wrongDicts.length === 0 && dictsInBundle.length > 0, wrongDicts.join(','));
    t.ok('画面が読む名前空間の辞書は全部の言語で束に入っている', missingDicts.length === 0, JSON.stringify(missingDicts));
    t.ok('画面が読まない辞書がディスクにはある（core・desktop・CLI が読む。この試験の前提）', webLocales.some(d => !NAMESPACES.includes(d.ns)));
    const loaded = spawnSync(process.execPath, ['tests/lib/release-fixtures/load-locales.mjs'], {
      cwd: ROOT, input: JSON.stringify(Object.fromEntries(dictsInBundle.map(p => [p, JSON.parse(files.get(p).body)]))),
      encoding: 'utf8', timeout: 15000,
    });
    t.ok('画面が束から全言語の辞書を読み込める', loaded.status === 0 && !loaded.stderr
      && JSON.stringify(JSON.parse(loaded.stdout).sort()) === JSON.stringify(dictsInBundle.sort()), loaded.stderr || loaded.stdout);

    // 入口: 検査が見るもの（HTML が読む script・link、React の入口）が束に入っている
    const indexHtml = files.get('/index.html')?.body.toString('utf8') ?? '';
    const entries = [...indexHtml.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m => m[1].split(/[?#]/)[0]).filter(p => /\.(?:mjs|js|css)$/.test(p));
    t.ok('index.html が読む script・link は全部束に入っていて、React・store の入口もある',
      entries.length > 0 && entries.every(p => paths.has(p)) && paths.has('/generated/react.mjs') && paths.has('/generated/store.mjs'), entries.filter(p => !paths.has(p)).join(','));

    // 束に残したファイルが、束から外したファイル（ディスクにはある）を読んでいない
    const broken = [];
    for (const f of inBundle) {
      if (!/\.(?:mjs|js|html|css)$/.test(f.path)) continue;
      for (const target of referenceTargets(f.path, f.body)) {
        // 配る範囲（publishedWebFile）の外のもの（web/ui の開発用ソースなど。型だけの参照・コメント）、図が要るときだけ取る Mermaid、
        // 設定を開いたときだけ取る全部のリリースノートは、束に無くてよい
        if (paths.has(target) || target.startsWith('/vendor/mermaid/') || target === '/release-info-full.json' || !NAME_RE.test(path.posix.basename(target)) || !publishedWebFile(target.slice(1))) continue;
        const onDisk = await fs.stat(path.join(ROOT, 'web', ...target.slice(1).split('/'))).then(s => s.isFile(), () => false);
        if (onDisk) broken.push(`${f.path} → ${target}`);
      }
    }
    t.ok('束に残したファイルは、束から外したファイル（web/ にはある）を読んでいない', broken.length === 0, broken.slice(0, 10).join(' | '));

    // 誰も読まないまま配っているファイルの量（.mjs・.js だけ数える。辞書・ロゴは computed な名前で読み、/remote/ は core が /_pleiad-remote/ で配るので、ここの参照のたどりでは読まれて見えない）
    const unreadList = unreadServedFiles(inBundle).filter(p => /\.m?js$/.test(p) && !p.startsWith('/remote/'));
    const unreadGzip = unreadList.reduce((sum, p) => sum + gz(files.get(p).body), 0);
    t.ok(`束の中で、HTML の入口からたどれず誰も読まないファイルの gzip の合計が ${UNREAD_SERVED_GZIP_BUDGET} B 以内（今 ${unreadGzip} B・${unreadList.length} 本）`,
      unreadGzip <= UNREAD_SERVED_GZIP_BUDGET, `${unreadGzip} B ${unreadList.join(',')}`);
    t.note(`誰も読まないまま束に入っているもの: ${unreadList.join(' ')}`);

    // Vite が束ねた元ファイルは、読まれるものだけが束に残る（外した後に、束ねた元ファイルが誰からも読まれず残っていない）
    const stillUnread = unreadBundledSources(inBundle, built ?? []);
    t.ok('束ねた元ファイルのうち、誰も読まないものは束に残っていない', stillUnread.length === 0, stillUnread.join(','));
  } finally {
    await server.stop().catch(e => t.note(e.message));
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}
