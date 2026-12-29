// 画面として配る web/ の範囲（core/published-web.mjs）。
//   - web/ の生の .mjs が ./ui/… で直接読むファイルは、ホスト・リモートの束・vite の standalone 出力・配布物（electron-builder.yml）のどれでも配る
//   - web/ui/ のほかのもの（開発用の TypeScript・束ねて使う .mjs）と web/generated/.vite は配らない
//   - 生の web/*.mjs が ./ui/… で読むものは全部この範囲の中（足し忘れると、ふつうのホストで 404 になって画面が起動しない）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { relayModules } from '../../scripts/packaged-relay.mjs';
import { SERVED_UI_MODULES, publishedWebFile, copiedToStandalone } from '../../core/published-web.mjs';
import { startServer } from '../lib/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');

export const name = 'published-web';
// 配る表への足し忘れは画面が起動しない形で出るので、shard に関わらず PR で必ず流す（tests/lib/runner-plan.mjs の lint）
export const traits = ['lint'];
export const title = '配る web/ の範囲: client.mjs が直接読む web/ui の .mjs は配り、開発用のソースは配らない（ホスト・vite・配布物が揃う）';

/** web/ の直下から入れ子まで、生のまま配る .mjs（web/ui と web/generated は除く） */
function rawServedModules() {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const rel = path.relative(WEB, file).split(path.sep).join('/');
      if (entry.isDirectory()) { if (!/^(ui|generated|vendor|locales)$/.test(rel)) walk(file); }
      else if (entry.name.endsWith('.mjs')) out.push(rel);
    }
  })(WEB);
  return out;
}

export default async function (t) {
  const dev = ['ui/entry.tsx', 'ui/data/workspace-http.ts', 'ui/side-tools/panel.mjs', 'ui/data/session-settings.mjs', 'ui/data/ui-store.mjs', 'generated/.vite/manifest.json'];

  t.ok('ホスト: 例外の web/ui の .mjs は配る', SERVED_UI_MODULES.every(publishedWebFile), SERVED_UI_MODULES.filter(f => !publishedWebFile(f)).join());
  t.ok('ホスト: 開発用のソース・束ねて使うもの・.vite は配らない', dev.every(rel => !publishedWebFile(rel)), dev.filter(publishedWebFile).join());
  t.ok('ホスト: web/ の普通のファイルと generated の出力は配る', ['client.mjs', 'style.css', 'index.html', 'generated/react.mjs', 'generated/store.mjs'].every(publishedWebFile));

  t.ok('vite の standalone 出力: 例外のファイルと、そこへ続くディレクトリを写す', SERVED_UI_MODULES.every(copiedToStandalone)
    && ['ui', 'ui/data', 'ui/side-tools'].every(copiedToStandalone) && copiedToStandalone('ui\\data\\connector-login.mjs'));
  t.ok('vite の standalone 出力: 開発用のソース・束ねて使うもの・generated は写さない（generated は vite が出す）',
    [...dev.filter(rel => !rel.startsWith('generated')), 'generated', 'generated/react.mjs', 'ui/data/query-engine.mjs'].every(rel => !copiedToStandalone(rel)));
  t.ok('vite の standalone 出力: web/ の普通のファイルは写す', ['client.mjs', 'brand/pleiad-icon.svg', 'remote/browser-view.mjs'].every(copiedToStandalone));

  // 配布物（electron-builder は files の順に評価し、後ろの正の行が前の除外を取り消す）
  const files = parse(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8')).files ?? [];
  const exclude = files.indexOf('!web/ui/**');
  const needed = relayModules(ROOT), packed = files.filter(file => file.startsWith('relay/')).sort();
  t.ok('配布物: ホスト・画面・デスクトップが読む relay のファイルを過不足なく配る',
    needed.length > 0 && JSON.stringify(needed) === JSON.stringify(packed), JSON.stringify({ needed, packed }));
  t.ok('配布物: web/ui を外す行の後ろに、例外のファイルを 1 本ずつ書く（過不足なし）', exclude >= 0
    && JSON.stringify(SERVED_UI_MODULES.map(f => `web/${f}`).sort()) === JSON.stringify(files.slice(exclude + 1).filter(f => f.startsWith('web/ui/')).sort()),
    JSON.stringify(files.slice(exclude)));

  // 生の web/*.mjs が ./ui/… で読むものは、全部が例外の中（無ければ、普通のホストで 404 になって画面が起動しない）
  const unlisted = [];
  const outsideWeb = [];
  const reads = [];
  // 配る ui のモジュールが ui/ から読むものも同じ（配る側から読まれるものが 404 だと、画面が半分しか出ない）
  for (const rel of [...rawServedModules(), ...SERVED_UI_MODULES]) {
    // 型だけの参照（JSDoc の import('./ui/…')）は実行時に読まないので、コメントを外して数える
    const source = fs.readFileSync(path.join(WEB, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const m of source.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]*)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*\)|^\s*import\s+['"](\.{1,2}\/[^'"]*)['"]/gm)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1] ?? m[2] ?? m[3]));
      // plus-workspace.mjs のように core/ を読む配る ui のモジュールもある（ブラウザーでは読まれない）ので、web/ の外は生の .mjs だけ見る
      if (target.startsWith('../') && !SERVED_UI_MODULES.includes(rel)) outsideWeb.push(`${rel} → ${target}`);
      if (!/^ui\//.test(target)) continue;
      reads.push(`${rel} → ${target}`);
      if (!publishedWebFile(target)) unlisted.push(`${rel} → ${target}`);
    }
  }
  t.ok('web/ の生の .mjs が ui/ から読むものは、全部配る範囲の中', reads.length >= SERVED_UI_MODULES.length && unlisted.length === 0, unlisted.join('\n') || String(reads.length));

  t.ok('web/ の生の .mjs が web/ の外を実行時に読まない', outsideWeb.length === 0, outsideWeb.join('\n'));

  // 束ねた chunk は、web/ の外・無いファイルを相対 import で残してはいけない。
  // 残ると画面は /core/… などを取りに行って 404 になり、その画面ごと止まる（配るのは web/ だけ）。束ねる前の元ファイルを読む試験（right-panel-motion-cost）も同じ
  const danglingImports = [];
  const assets = path.join(WEB, 'generated', 'assets');
  const outputs = fs.existsSync(assets) ? fs.readdirSync(assets) : [];
  const chunks = outputs.filter(f => f.endsWith('.mjs'));
  const pageFiles = outputs.filter(file => file.startsWith('file-page'));
  t.ok('配布物とホストがページの入口・分割したファイル・スタイルをすべて配る',
    pageFiles.includes('file-page.mjs') && pageFiles.includes('file-page.css') && pageFiles.every(file => {
      const rel = 'generated/assets/' + file;
      const rule = files.findLast(pattern => path.posix.matchesGlob('web/' + rel, pattern.replace(/^!/, '')));
      return publishedWebFile(rel) && rule && !rule.startsWith('!');
    }));
  for (const file of chunks) {
    const source = fs.readFileSync(path.join(assets, file), 'utf8');
    for (const m of source.matchAll(/\bfrom\s*['"](\.{1,2}\/[^'"]*)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*\)|\bimport\s*['"](\.{1,2}\/[^'"]*)['"]/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const target = path.posix.normalize(path.posix.join('generated/assets', spec));
      if (target.startsWith('../') || !fs.existsSync(path.join(WEB, target))) danglingImports.push(`generated/assets/${file} → ${spec}`);
    }
  }
  t.ok('束ねた chunk が、web/ の外・無いファイルを相対 import で残していない', chunks.length > 0 && danglingImports.length === 0,
    danglingImports.join('\n') || 'chunk が無い（npm run build:web が先）');

  // サーバー側（core・desktop・bin）が web/ui/ の生のファイルを直接 import するなら、それも例外の中（無ければ、配布物でサーバーが起動前に落ちる）
  const serverReads = [];
  const serverUnlisted = [];
  const walkServer = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walkServer(file); continue; }
      if (!/\.(mjs|cjs|js)$/.test(entry.name)) continue;
      const fromRoot = path.relative(ROOT, file).split(path.sep).join('/');
      // 行頭のコメントだけを外す（文字列の中の /* で、後ろのコードまで消さない）
      const source = fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/^\s*\/\*[\s\S]*?\*\//gm, '');
      for (const m of source.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]*)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*\)|\brequire\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*\)/g)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRoot), m[1] ?? m[2] ?? m[3]));
        if (!target.startsWith('web/ui/')) continue;
        serverReads.push(`${fromRoot} → ${target}`);
        if (!publishedWebFile(target.slice('web/'.length))) serverUnlisted.push(`${fromRoot} → ${target}`);
      }
    }
  };
  for (const top of ['core', 'desktop', 'bin']) walkServer(path.join(ROOT, top));
  t.ok('サーバー側（core・desktop・bin）が直接 import する web/ui のファイルは、全部配る範囲の中', serverReads.length >= 1 && serverUnlisted.length === 0, serverUnlisted.join('\n') || String(serverReads.length));

  // 例外のファイル自身が読むものも、配る範囲の中（../../generated/react.mjs や web/ の兄弟のモジュール。ui/ の中の別ファイルは読まない）
  const bad = [];
  for (const rel of SERVED_UI_MODULES) {
    t.ok(`${rel} がある`, fs.existsSync(path.join(WEB, rel)));
    const source = fs.readFileSync(path.join(WEB, rel), 'utf8');
    for (const m of source.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]*)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (!publishedWebFile(target) || target.startsWith('generated/.vite')) bad.push(`${rel} → ${target}`);
    }
  }
  t.ok('例外のファイルが読む相対のファイルは、全部配る範囲の中', bad.length === 0, bad.join('\n'));

  // ふつうのホストへ実際に GET する: 例外は 200・.mjs の MIME、配らないものは 404
  const dataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ply-published-web-'));
  const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const origin = `http://127.0.0.1:${server.port}`;
  const auth = { headers: { cookie: `pleiad_token=${server.token}` } };
  try {
    const served = await Promise.all(SERVED_UI_MODULES.map(async rel => {
      const res = await fetch(`${origin}/${rel}`, auth);
      return { rel, status: res.status, type: res.headers.get('content-type'), same: res.status === 200 && (await res.text()) === fs.readFileSync(path.join(WEB, rel), 'utf8') };
    }));
    t.ok('ふつうのホスト: 例外の web/ui の .mjs は 200・JavaScript で、中身はファイルのまま',
      served.every(s => s.status === 200 && /^text\/javascript/.test(s.type) && s.same), JSON.stringify(served));
    const refused = await Promise.all(['ui/entry.tsx', 'ui/data/session-settings.mjs', 'ui/data/workspace-http.ts', 'generated/.vite/manifest.json']
      .map(async rel => [rel, (await fetch(`${origin}/${rel}`, auth)).status]));
    t.ok('ふつうのホスト: 配らないものは 404', refused.every(([, status]) => status === 404), JSON.stringify(refused));
  } finally {
    await server.stop();
    await fs.promises.rm(dataDir, { recursive: true, force: true });
  }
}
