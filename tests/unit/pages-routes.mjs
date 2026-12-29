import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { createPagesRoutes } from '../../core/pages-routes.mjs';
import { startPagesServer } from '../../core/pages-server.mjs';
import { MAIN_COOKIE, pagesSecret, PAGES_COOKIE } from '../../core/page-auth.mjs';
import { resolveReference, PreviewError, PARTIAL_TEXT_LIMIT, TEXT_LIMIT, FILE_LIMIT } from '../../core/file-preview.mjs';
import { PRESENT_MAX_BYTES } from '../../core/present-file.mjs';
import { createPageWatch } from '../../core/page-watch.mjs';
import { registry as opsRegistry } from '../../core/ops/index.mjs';

export const name = 'pages-routes';
export const title = 'Pleiad のページ: 会話の範囲・読み取り API・CSP・上限・共通の資材';

function pdfFile() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length 43 >>\nstream\nBT /F1 18 Tf 40 240 Td (Pleiad PDF) Tj ET\nendstream'];
  let body = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const offset = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`;
  return body;
}

/** A disposable host with real file policy and fake read-only git/context operations. */
export async function createFixture(staticBuild = null, isolated = null) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-pages-')));
  const cwd = path.join(scratch, 'work'), dataDir = path.join(scratch, 'data'), uploadDir = path.join(dataDir, 'uploads');
  await fs.mkdir(cwd); await fs.mkdir(uploadDir, { recursive:true }); await fs.mkdir(path.join(cwd, 'notes'));
  await Promise.all(Object.entries({
    'README.md':'# ブラウザー統合\n\nファイルと会話を同じ場所で扱います。\n\n## この変更でできること\n\n- ファイルをタブで開く\n- 作業フォルダーから探す\n\n```js\nconst preview = true;\n```\n\n[メモ](notes/note.md)\n\n[コード](app.mjs:2)\n\n<script>globalThis.untrusted = true</script>',
    'notes/note.md':'# 作業メモ\n\n確認が終わったファイルです。',
    'app.mjs':'export const ready = true;\nconsole.log(ready);',
    'long.txt':Array.from({ length:6001 }, (_, i) => `line ${i + 1}`).join('\n'),
    'table.csv':Array.from({ length:503 }, (_, i) => i ? `${i},タスク ${i},完了` : '番号,項目,状態').join('\n'),
    'table.tsv':'name\tvalue\nalpha\t2',
    'index.html':'<h1>isolated HTML</h1><script>parent.untrusted = true</script>',
    'shape.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#5364aa"/><script>parent.untrusted = true</script></svg>',
    'manual.pdf':pdfFile(),
  }).map(([file, content]) => fs.writeFile(path.join(cwd, file), content)));
  await fs.writeFile(path.join(dataDir, 'secret.json'), '{"secret":"not public"}');
  await fs.writeFile(path.join(uploadDir, 'alpha.txt'), 'attachment alpha');
  await fs.writeFile(path.join(uploadDir, 'beta.txt'), 'attachment beta');
  const sessions = { alpha:{ title:'ブラウザー統合', cwd }, beta:{ cwd:scratch }, review:{ cwd } };
  const calls = [], issued = [], watched = [], vizCalls = [];
  const pageWatch = createPageWatch({ watch:() => ({ close() {} }) });
  const env = { lang:'ja', theme:'light' };
  const deps = {
    staticBuild,
    store:{ getAll:async () => sessions, getPrefs:async () => ({ theme:env.theme }) },
    fileRoots:() => [cwd],
    fileAccessFor:id => ({ dataDir, uploadDir, ...(id === 'review' ? { confine:cwd } : {}), guard:file => {
      if (path.basename(file) === 'beta.txt' && id !== 'beta') throw new PreviewError('access-denied', 'owner');
    } }),
    resolveSessionFile:async ({ path:raw, sessionId, base }) => ({ ...resolveReference(raw, base ? path.dirname(base) : sessions[sessionId].cwd), cwd:sessions[sessionId].cwd }),
    ports:() => ({ main:0, pages:0, isolated:isolated?.port ?? 49199 }), env:() => env,
    recentFiles:id => id === 'alpha' ? [{ path:path.join(cwd, 'README.md'), source:'edited' }, { path:path.join(dataDir, 'secret.json'), source:'read' }, { path:path.join(uploadDir, 'beta.txt'), source:'attached' }] : [],
    htmlKeys:isolated?.htmlKeys ?? { issue:async args => { issued.push(args); return 'fixture-key'; } },
    watch:{ add:(...args) => { watched.push(args); pageWatch.add(...args); } },
    secret:isolated?.secret ?? crypto.randomBytes(32),
    visualizations:id => id === 'alpha' ? [
      { title:'図', url:'http://localhost:49199/viz/abc/index.html?embed=tab', hash:'a'.repeat(64), entry:'index.html', path:path.join(cwd, 'index.html'), at:'2026-11-06T00:10:00Z' },
      { title:'消えた', url:'http://localhost:49199/viz/def/index.html?embed=tab', hash:'b'.repeat(64), entry:'index.html', path:path.join(cwd, 'gone.html'), at:'2026-11-06T00:11:00Z' },
      { title:'元なし', url:'http://localhost:49199/viz/ghi/index.html?embed=tab', hash:'c'.repeat(64), entry:'index.html', at:'2026-11-06T00:12:00Z' },
      { title:'外', url:'http://localhost:5173/viz/abc/index.html' },
    ] : [],
    vizEntry:async (id, hash, entry) => { vizCalls.push([id, hash, entry]); return id === 'alpha' && hash === 'a'.repeat(64) && entry === 'index.html' ? '<h1>saved viz</h1>' : null; },
    ops:async (actor, id, input) => {
      calls.push({ actor, id, input });
      // The app sends this through the real ops registry, whose input is strict (core/ops/registry.mjs): a key the schema does not know is INVALID.
      // Check the input against the real schema here too, so a key the page route adds but the op no longer takes fails these tests (it once went unseen).
      const real = opsRegistry.get(id), parsed = real?.input.safeParse(input ?? {});
      if (!parsed?.success) return { ok:false, code:real ? 'INVALID' : 'NOT_FOUND', error:parsed?.error?.message ?? `unknown op: ${id}` };
      let result;
      if (id === 'git.status') result = { git:{ root:cwd, branch:'feat/browser-unify' } };
      else if (id === 'git.changes') result = { git:{ root:cwd, branch:'feat/browser-unify', head:'a'.repeat(40) }, changes:{ range:'uncommitted', files:[{ path:'app.mjs', state:'M', add:1, del:1 }], total:{ files:1, add:1, del:1 } } };
      else if (id === 'git.history') result = { history:{ root:cwd, head:'a'.repeat(40), next:null, session:null, commits:[{ hash:'a'.repeat(40), short:'aaaaaaa', parents:[], author:'Pleiad', at:Date.now(), refs:[{ kind:'head', name:'feat/browser-unify' }], subject:'ファイルをページで開く' }] } };
      else if (id === 'git.commit') result = { commit:{ commit:{ hash:input.hash, short:input.hash.slice(0, 7), subject:'ファイルをページで開く', author:'Pleiad', at:Date.now(), parents:[] }, files:[{ path:'app.mjs', state:'M', add:1, del:1 }], total:{ files:1, add:1, del:1 } } };
      else if (id === 'git.worktrees') result = { worktrees:{ total:2, partial:input.only === 'list', base:{ path:input.sessionId === 'review' ? dataDir : cwd, branch:'main' }, rows:[{ path:cwd, branch:'feat/browser-unify', exists:true, kind:'here', main:true, dirty:1 }, { path:path.join(cwd, 'notes'), branch:'feat/notes', exists:true, kind:'left', leftover:{ id:'notes', mergeSessionId:'alpha' } }] } };
      else if (id === 'git.worktree') result = { worktree:{ committed:{ files:[] }, uncommitted:{ files:[{ path:'app.mjs', state:'M' }] } } };
      else if (id === 'git.prs') result = { prs:[] };
      else if (id === 'git.diff') result = { diff:{ hunks:[{ oldStart:1, oldCount:1, newStart:1, newCount:1, lines:[{ t:'-', s:'export const ready = false;' }, { t:'+', s:'export const ready = true;' }] }] } };
      else if (id === 'context.session') result = { report:{ entries:[{ id:'instruction', kind:'instruction', path:path.join(cwd, 'README.md'), name:'作業の指示', status:'supplied', content:'private injected context' }, { id:'secret', kind:'instruction', path:path.join(dataDir, 'secret.json'), name:'secret', status:'supplied' }, { id:'skill', kind:'skill', name:'画面の確認', status:'supplied' }, { id:'mcp', kind:'mcp', name:'Pleiad', status:'connected', env:{ SECRET:'must not leak' } }] } };
      else result = { git:null };
      return { ok:true, result };
    },
  };
  const routes = createPagesRoutes(deps);
  const server = http.createServer((req, res) => routes.handle(req, res, { url:new URL(req.url, 'http://localhost'), via:req.headers['x-test-via'] === 'main' ? 'main' : 'pages' }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = (route, params = {}, id = 'alpha') => `${origin}/_pleiad/s/${id}/${route}?${new URLSearchParams(params)}`;
  const close = async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); pageWatch.close(); await fs.rm(scratch, { recursive:true, force:true }); };
  return { cwd, scratch, dataDir, uploadDir, origin, url, close, calls, issued, watched, vizCalls, env, sessions, pageWatch, routes };
}

async function checkPageFrames(t, browser, f) {
  const token = 'read-only-page-browser-fixture';
  const listener = await startPagesServer({ token, routes:f.routes });
  const separate = `http://localhost:${listener.port}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    const url = `${separate}/_pleiad/s/alpha/file?path=README.md`;
    assert.equal((await page.request.get(url)).status(), 401);
    await page.context().addCookies([{ name:MAIN_COOKIE, value:token, url:separate }]);
    assert.equal((await page.request.get(url)).status(), 401);
    await page.context().addCookies([{ name:PAGES_COOKIE, value:pagesSecret(token), url:separate, httpOnly:true, sameSite:'Strict' }]);
    const built = new Set();
    page.on('response', response => {
      const resource = new URL(response.url());
      if (response.ok() && resource.origin === separate && resource.pathname.startsWith('/_pleiad/assets/generated/assets/')) built.add(resource.pathname);
    });
    assert.equal((await page.goto(url)).status(), 200);
    await page.locator('#content[aria-busy="false"] article h1').waitFor();
    assert([...built].some(path => /-[\w-]+\.mjs$/.test(path)));
    assert([...built].some(path => /-[\w-]+\.css$/.test(path)));
    assert.equal(await page.locator('link[href^="/generated/"]').count(), 0);
    t.ok('ページ専用オリジンは専用 Cookie で認証し、ハッシュ付きのモジュールと CSS を資材の口から取得する', true);

    const preview = f.url('file', { path:'README.md' });
    const attachment = f.url('attachment', { path:'app.mjs' });
    await page.route(`${f.origin}/_pleiad/**`, route => route.continue({ headers:{ ...route.request().headers(), 'x-test-via':'main' } }));
    await page.route(`${f.origin}/fixture-frame`, route => route.fulfill({ contentType:'text/html', body:'<!doctype html><title>Page frame fixture</title>' }));
    await page.goto(`${f.origin}/fixture-frame`);
    await page.evaluate(({ preview, attachment }) => {
      globalThis.pageMessages = [];
      addEventListener('message', event => globalThis.pageMessages.push({
        validSource:event.source === document.querySelector('iframe')?.contentWindow,
        origin:event.origin, data:event.data,
      }));
      const frame = document.createElement('iframe');
      frame.src = preview;
      document.body.append(frame);
      globalThis.showAttachment = () => { frame.src = attachment; };
    }, { preview, attachment });
    const frame = page.frameLocator('iframe');
    await frame.locator('article h1').waitFor();
    const child = page.frames().find(frame => frame.url() === preview);
    await child.evaluate(() => {
      const data = { type:'pleiad:page-command', command:{ type:'view', view:'source' } };
      dispatchEvent(new MessageEvent('message', { data, source:window, origin:location.origin }));
      dispatchEvent(new MessageEvent('message', { data, source:parent, origin:'https://outside.invalid' }));
    });
    assert.equal(await frame.locator('.source-line').count(), 0);
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({
      type:'pleiad:page-command', command:{ type:'view', view:'source' },
    }, location.origin));
    await frame.locator('.source-line').first().waitFor();
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({
      type:'pleiad:page-command', command:{ type:'view', view:'preview' },
    }, location.origin));
    t.ok('IFrame は親の出所とウィンドウを確かめてから表示切り替えを受け取る', true);
    // 読み取りページも束ねた React の CSS（preview.css）を読む。無いと Preview の面が overflow:hidden・中身が absolute にならず、
    // 100% で開く文書の translate(24px, 24px) が幅 360 の画面からはみ出す（tests/browser/pages.cjs の「Markdown fits 360 pixels」）
    const stageCss = await frame.locator('.pv-stage').evaluate(el => ({ overflow:getComputedStyle(el).overflowX, world:getComputedStyle(el.querySelector('.pv-world')).position }));
    t.ok('読み取りページは束ねた CSS を読み、Preview の面がはみ出しを切る', stageCss.overflow === 'hidden' && stageCss.world === 'absolute', JSON.stringify(stageCss));
    // プレビューの窓（OS の窓）の中身: 窓が pleiad:preview-window を知らせた iframe は、右パネルと同じ読み取り専用ページの共通の Preview を
    // where="modal" で描く（見出し・表示の切り替え・コピーが同じ。窓用の別の描き方は無く、ページ自身の見出しも二重に出ない）
    const panelParts = await frame.locator('.pv').evaluate(pv => ({ where:pv.dataset.where, head:Boolean(pv.querySelector('.pv-head')),
      views:pv.querySelectorAll('.pv-views button').length, copy:Boolean(pv.querySelector('.pv-copy')) }));
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({
      type:'pleiad:preview-window', window:{ max:false },
    }, location.origin));
    await frame.locator('.pv[data-where="modal"]').waitFor();
    const windowParts = await frame.locator('.pv').evaluate(pv => ({ where:pv.dataset.where, head:Boolean(pv.querySelector('.pv-head')),
      views:pv.querySelectorAll('.pv-views button').length, copy:Boolean(pv.querySelector('.pv-copy')) }));
    t.ok('窓の中のページは右パネルと同じ共通の Preview（見出し・表示の切り替え・コピー）を where="modal" で描く',
      panelParts.where === 'panel' && windowParts.where === 'modal' && windowParts.head && windowParts.copy
      && windowParts.views >= 2 && windowParts.views === panelParts.views && panelParts.copy, JSON.stringify({ panelParts, windowParts }));
    // 手元の PC のファイルの別窓（iframe、where="modal"）でも、中を押す前の body フォーカスのまま C などのツールのキーと Esc が効く
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({
      type:'pleiad:env', env:{ comments:true, commentScope:'alpha' },
    }, location.origin));
    await frame.locator('.pv-clist-btn:enabled').waitFor();
    const beforeBody = await frame.locator('body').evaluate(body => {
      const ok = document.activeElement === body;
      body.dispatchEvent(new KeyboardEvent('keydown', { key:'c', bubbles:true, cancelable:true }));
      return ok;
    });
    await frame.locator('.pv-stage[data-tool="comment"]').waitFor();
    await frame.locator('body').evaluate(body => body.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true })));
    await frame.locator('.pv-stage[data-tool="select"]').waitFor();
    t.ok('手元の別窓（iframe・where="modal"）でも開いた直後の body フォーカスのまま C でコメント道具へ切り替わり Esc で戻る', beforeBody);
    await frame.locator('.pv').waitFor();
    await frame.getByRole('link', { name:'メモ' }).click();
    await page.waitForFunction(origin => globalThis.pageMessages.some(({ validSource, origin:from, data }) =>
      validSource && from === origin && data.type === 'pleiad:page-open' && data.sessionId === 'alpha'
      && new URL(data.url).searchParams.get('path') === 'notes/note.md'), f.origin);
    await page.evaluate(() => globalThis.showAttachment());
    await frame.getByRole('button', { name:'この会話で使う' }).click();
    await page.waitForFunction(origin => globalThis.pageMessages.some(({ validSource, origin:from, data }) =>
      validSource && from === origin && data.type === 'pleiad:page-request' && data.request.type === 'use-file'
      && data.request.sessionId === 'alpha' && data.request.path.endsWith('app.mjs')), f.origin);
    t.ok('同一オリジンの IFrame からファイル相対リンクと入力の操作を対象の会話とともに親へ返す', true);

    await page.evaluate(url => { document.querySelector('iframe').src = url; }, f.url('new'));
    await frame.getByRole('link', { name:'図' }).click();
    await page.waitForFunction(origin => globalThis.pageMessages.some(({ validSource, origin:from, data }) =>
      validSource && from === origin && data.type === 'pleiad:page-request' && data.request.type === 'open-viz'
      && data.request.sessionId === 'alpha' && data.request.viz.hash === 'a'.repeat(64)
      && data.request.viz.entry === 'index.html'), f.origin);
    t.ok('可視化は束の識別子と対象の会話を付けて親へ開くように依頼する', true);

    await page.route('**/api/raw?*', route => route.fulfill({ status:403, body:'' }));
    await page.evaluate(url => {
      document.querySelector('iframe').src = url;
      globalThis.pageMessages.length = 0;
    }, f.url('file', { path:'app.mjs' }));
    await frame.locator('#content[aria-busy="false"] [role=alert]').waitFor();
    await page.waitForFunction(() => globalThis.pageMessages.some(({ validSource, data }) =>
      validSource && data.type === 'pleiad:page-state' && data.state === 'failed'));
    t.ok('IFrame の原本の読み取りが失敗するとエラーと失敗の状態が親に届く', true);

    let finishRead;
    const waiting = new Promise(resolve => { finishRead = resolve; });
    await page.route('**/api/plugins', async route => {
      await waiting;
      await route.fulfill({ json:{ report:{ entries:[] } } });
    });
    await page.evaluate(url => { document.querySelector('iframe').src = url; }, f.url('plugins'));
    try { await frame.locator('#content[aria-busy="true"] .sk-plug').waitFor(); }
    finally { finishRead(); }
    await frame.locator('#content[aria-busy="false"] .empty').first().waitFor();
    assert.equal(await frame.locator('.plugin-row').count(), 0);
    t.ok('読み取り中の骨組みを表示し、項目がないときは空の状態に切り替わる', true);
  } finally {
    await page.context().close();
    await listener.close();
  }
}

export default async function (t) {
  // 接続を使い回さない。global の fetch（undici）は keep-alive の接続をプールし、その接続がサーバー側で閉じられていると
  // 「TypeError: fetch failed」（cause は ECONNRESET など）になる。61 本が並列に走った CI で一度だけ出た。毎回 connection: close で張る
  const realFetch = globalThis.fetch;
  const fetch = (input, init = {}) => realFetch(input, { ...init, headers: { ...init.headers, connection: 'close' } });
  const build = '0123456789ab';
  const packaged = await createFixture(build);
  try {
    const read = async url => {
      const response = await fetch(url, { headers:{ 'x-test-via':'main' } });
      return { status:response.status, cache:response.headers.get('cache-control'), body:await response.text() };
    };
    const document = await read(packaged.url('file', { path:'README.md' }));
    const returned = path => read(packaged.url('file', { path, panelReturn:'0123456789abcdef' }));
    const inline = body => body.match(/id="panel-return">([^<]+)<\/script>/)?.[1];
    assert.equal(inline(document.body), undefined);
    const small = await returned('README.md');
    assert.equal(small.cache, 'private, no-store');
    const data = JSON.parse(inline(small.body));
    assert.equal(data.env.lang, 'ja');
    assert.match(data.file.text, /<script>/);
    assert.ok(!small.body.includes('<script>globalThis.untrusted'));
    await fs.writeFile(path.join(packaged.cwd, 'large.md'), 'a'.repeat(300000));
    const large = JSON.parse(inline((await returned('large.md')).body));
    assert.equal(large.file.content.text, true);
    assert.equal(large.file.text, undefined);
    assert.equal(inline((await returned('missing.md')).body), undefined);
    assert.equal(inline(await (await fetch(packaged.url('file', { path:'README.md', panelReturn:'0123456789abcdef' }))).text()), undefined);
    t.ok('戻したページは小さい本文を安全にまとめ、大きい本文は分け、別ポートには載せない', true);
    const html = document.body;
    const app = new URL(html.match(/src="([^"]+app\.mjs)"/)[1], packaged.origin);
    const style = new URL(html.match(/href="([^"]+tokens\.css)"/)[1], packaged.origin);
    assert.equal(app.pathname, '/_pleiad/assets/' + build + '/pages/app.mjs');
    const i18n = await read(new URL('../i18n.mjs', app));
    const vendor = new URL(i18n.body.match(/from '([^']+i18next\.mjs)'/)[1], packaged.origin);
    for (const url of [app, style, new URL('../locales/ja/pages.json', app), vendor]) {
      const response = await read(url);
      assert.equal(response.status, 200);
      assert.equal(response.cache, 'private, max-age=31536000, immutable');
      assert.equal((await read(url.href.replace(build, 'abcdef012345'))).status, 404);
    }
    for (const response of [document, await read(packaged.url('api/preview', { path:'README.md' })),
      await read(packaged.url('api/raw', { path:'README.md' })), await read(packaged.origin + '/_pleiad/assets/pages/app.mjs')]) {
      assert.equal(response.status, 200);
      assert.equal(response.cache, 'private, no-store');
    }
    t.ok('本体のページは現行版の静的ファイルだけを保存し、HTML と会話の内容は毎回読む', true);
  } finally { await packaged.close(); }
  const f = await createFixture();
  const get = async (route, params, id, headers) => { const r = await fetch(f.url(route, params, id), { headers }); return { status:r.status, body:await r.json(), headers:r.headers }; };
  try {
    const file = await get('api/preview', { path:'README.md' });
    t.ok('既存のプレビューで Markdown と取得時刻・大きさ・ツリーを返す', file.status === 200 && file.body.kind === 'markdown' && file.body.fetchedAt && file.body.size > 0 && file.body.tree.length === 1);
    const relative = await get('api/preview', { path:'note.md', base:path.join(f.cwd, 'notes/note.md') });
    t.ok('Markdown の資源は指定したファイルを基準に解決する', relative.body.name === 'note.md');
    const dir = await get('api/preview', { path:f.cwd });
    t.ok('フォルダーの一覧とツリーの読み取り', dir.body.kind === 'directory' && dir.body.items.some(i => i.name === 'notes'));
    const tree = await get('api/tree', { path:f.cwd });
    t.ok('遅延ツリー API は共通の検査とページングを使う', tree.status === 200 && tree.body.children.some(i => i.name === 'README.md'));
    await get('api/preview', { path:path.join(f.cwd, 'README.md'), watchOwner:'screen:1/page:preview' });
    await get('api/tree', { path:f.cwd, watchOwner:'screen:1/page:tree' });
    t.ok('ページ API はタブの所有者をファイル見張りへ渡す',
      f.watched.some(args => args[1] === path.join(f.cwd, 'README.md') && args[3] === 'screen:1/page:preview')
      && f.watched.some(args => args[1] === f.cwd && args[3] === 'screen:1/page:tree'));
    f.pageWatch.removeClient('screen:1');
    f.pageWatch.removeClient('·');
    const oldLocation = globalThis.location, oldFetch = globalThis.fetch, oldWindow = globalThis.window, oldMatchMedia = globalThis.matchMedia;
    const hadParent = Object.hasOwn(globalThis, 'parent'), oldParent = globalThis.parent;
    try {
      globalThis.location = new URL(f.url('file', { path:path.join(f.cwd, 'README.md'), watchOwner:'screen:1/page:real' }));
      globalThis.fetch = (input, init) => fetch(new URL(input, f.origin), init);
      globalThis.window = { addEventListener() {} };
      globalThis.parent = globalThis.window;   // bridge.mjs は読み込み時に parent !== window を見る（単体のタブ＝親が自分）
      globalThis.matchMedia = () => ({ matches:false, addEventListener() {} });
      const bridgeUrl = new URL('../../web/pages/bridge.mjs', import.meta.url); bridgeUrl.searchParams.set('test', String(Date.now()));
      const bridge = await import(bridgeUrl.href);
      const response = await bridge.api('preview', { path:path.join(f.cwd, 'README.md'), content:'raw' });
      t.ok('実ページの bridge.api → api/preview が URL の watchOwner を送り、タブ終了で見張りを外す',
        response.kind === 'markdown' && f.watched.some(args => args[1] === path.join(f.cwd, 'README.md') && args[3] === 'screen:1/page:real')
        && f.pageWatch.stats().targets === 1);
      f.pageWatch.remove('alpha', path.join(f.cwd, 'README.md'), 'file', 'screen:1/page:real');
      t.ok('ページのタブを閉じると、そのタブが作った見張りが 0 件になる', f.pageWatch.stats().targets === 0);
      globalThis.location = new URL(f.url('file', { path:path.join(f.cwd, 'README.md'), watchOwner:'screen:2/page:real' }));
      const otherBridgeUrl = new URL('../../web/pages/bridge.mjs', import.meta.url); otherBridgeUrl.searchParams.set('test', String(Date.now() + 1));
      const otherBridge = await import(otherBridgeUrl.href);
      await otherBridge.api('preview', { path:path.join(f.cwd, 'README.md'), content:'raw' });
      f.pageWatch.removeClient('screen:2');
      t.ok('画面を閉じるとその画面のページが作った見張りも 0 件になる', f.pageWatch.stats().targets === 0);
    } finally {
      globalThis.location = oldLocation; globalThis.fetch = oldFetch; globalThis.window = oldWindow; globalThis.matchMedia = oldMatchMedia;
      if (hadParent) globalThis.parent = oldParent; else delete globalThis.parent;
    }
    for (const route of ['api/preview', 'api/raw', 'api/file', 'api/tree', 'api/html-key']) {
      const denied = await get(route, { path:path.join(f.dataDir, 'secret.json') });
      t.ok(`${route}: 保護されたデータを表示しない`, denied.status === 403 && denied.body.error.code === 'protected-data' && !JSON.stringify(denied.body).includes('not public'));
      const confined = await get(route, { path:path.join(f.uploadDir, 'alpha.txt') }, 'review');
      t.ok(`${route}: レビューの作業フォルダーに閉じ込める`, confined.status === 403);
    }
    const baseDenied = await get('api/preview', { path:'README.md', base:path.join(f.dataDir, 'secret.json') });
    t.ok('相対パスの基準にも会話の検査をかける', baseDenied.status === 403);
    const owner = await get('api/raw', { path:path.join(f.uploadDir, 'beta.txt') });
    t.ok('ほかの会話だけが使える添付を断る', owner.status === 403);
    const missing = await get('api/env', {}, 'missing');
    const mismatch = await get('api/env', { sessionId:'beta' });
    t.ok('存在しない会話と URL と異なる会話の指定を断る', missing.status === 404 && mismatch.status === 403);
    for (const route of ['file', 'dir', 'git', 'plugins', 'new', 'attachment']) {
      const shell = await fetch(f.url(route, {}, 'missing'));
      t.ok(`存在しない会話の ${route} は API でなくページの殻を返す`, shell.status === 200 && (shell.headers.get('content-type') ?? '').startsWith('text/html') && !(await shell.text()).startsWith('{'));
    }
    const method = await fetch(f.url('api/git'), { method:'POST' });
    t.ok('書き込みの HTTP メソッドを受けない', method.status === 405 && method.headers.get('allow') === 'GET, HEAD');
    const main = await fetch(f.url('file', { path:'README.md' }), { headers:{ 'x-test-via':'main' } });
    const page = await fetch(f.url('file', { path:'README.md' }));
    t.ok('同じページを配り入口で frame-ancestors を変える', main.status === 200 && page.status === 200 && main.headers.get('content-security-policy').includes("frame-ancestors 'self'") && page.headers.get('content-security-policy').includes("frame-ancestors 'none'") && await main.text() === await page.text());
    t.ok('CSP は隔離 origin だけを iframe に許す', page.headers.get('content-security-policy').includes('frame-src http://localhost:49199') && page.headers.get('referrer-policy') === 'no-referrer' && page.headers.get('x-content-type-options') === 'nosniff');
    const head = await fetch(f.url('file'), { method:'HEAD' });
    t.ok('HEAD はヘッダーだけを返す', head.status === 200 && await head.text() === '' && Number(head.headers.get('content-length')) > 0);
    const raw = await fetch(f.url('api/raw', { path:'index.html' }));
    t.ok('HTML の原本を同じ origin で実行しない', raw.headers.get('content-type') === 'application/octet-stream' && raw.headers.get('content-disposition').startsWith('attachment') && raw.headers.get('content-security-policy').includes('sandbox'));
    const key = await get('api/html-key', { path:'index.html' });
    t.ok('HTML は A3 の鍵とフォルダーの印の出どころの隔離 URL を返す', /^http:\/\/f[0-9a-f]{16}\.localhost:49199\/f\/fixture-key\/index\.html$/.test(key.body.url) && f.issued[0].sessionId === 'alpha');
    t.ok('鍵に会話のファイルの検査の範囲を渡す（隔離の側も同じ範囲で読む）', f.issued[0].access?.dataDir === f.dataDir && Array.isArray(f.issued[0].once) && f.issued[0].once.length === 0);
    const onceParams = new URLSearchParams([['path', 'index.html'], ...Array.from({ length:60 }, (_, i) => ['once', `https://cdn${i}.example`])]);
    await fetch(`${f.origin}/_pleiad/s/alpha/api/html-key?${onceParams}`);
    t.ok('「一度だけ読み込む」の出どころを鍵へ渡す（50 まで）', f.issued.length === 2 && f.issued[1].once.length === 50 && f.issued[1].once[0] === 'https://cdn0.example');
    const invalidKey = await get('api/html-key', { path:'README.md' });
    t.ok('HTML 以外に鍵を発行しない', invalidKey.status === 400 && f.issued.length === 2);
    const devicePorts = JSON.stringify({ main:43001, pages:43001, isolated:43002 });
    const deviceKey = await get('api/html-key', { path:'index.html' }, 'alpha', { 'x-test-via':'main', 'x-pleiad-page-ports':devicePorts });
    const deviceEnv = await get('api/env', {}, 'alpha', { 'x-test-via':'main', 'x-pleiad-page-ports':devicePorts });
    t.ok('スマホの道（本体の入口の x-pleiad-page-ports）: 隔離の URL と api/env を端末の port にする',
      deviceKey.body.url === 'http://localhost:43002/f/fixture-key/index.html' && deviceEnv.body.isolatedPort === 43002);
    const pagesHeader = await get('api/env', {}, 'alpha', { 'x-pleiad-page-ports':devicePorts });
    const malformed = await Promise.all([
      JSON.stringify({ main:43001, pages:43001 }), JSON.stringify({ main:43001, pages:43001, isolated:70000 }), JSON.stringify({ main:43001, pages:43001, isolated:43002, extra:1 }),
      JSON.stringify([43001, 43001, 43002]), JSON.stringify({ main:'43001', pages:43001, isolated:43002 }), '{', 'x'.repeat(300),
    ].map(value => get('api/env', {}, 'alpha', { 'x-test-via':'main', 'x-pleiad-page-ports':value })));
    t.ok('x-pleiad-page-ports は本体の入口でだけ読み、形の違うもの（欠け・範囲外・余分・文字列・壊れた JSON・長すぎ）は使わない',
      pagesHeader.body.isolatedPort === 49199 && malformed.every(r => r.status === 200 && r.body.isolatedPort === 49199));
    const metadata = await get('api/preview', { path:'shape.svg', content:'raw' });
    const textMetadata = await get('api/preview', { path:'README.md', content:'raw' });
    t.ok('ページの本文は JSON の base64・エスケープで膨らませず原本の口で読む', metadata.body.content.binary && metadata.body.content.text && !metadata.body.data && !metadata.body.text && textMetadata.body.content.text && !textMetadata.body.text);
    await get('api/git', { kind:'diff', path:'app.mjs', sessionId:'alpha', cwd:f.scratch });
    const call = f.calls.at(-1);
    t.ok('git は URL の会話と許可した読み取り引数だけを渡す', call.id === 'git.diff' && call.input.sessionId === 'alpha' && !Object.hasOwn(call.input, 'cwd'));
    const write = await get('api/git', { kind:'commitRun' });
    t.ok('git の書き込み操作を選べない', write.status === 400);
    const deleted = await get('api/git', { kind:'diff', path:'deleted/sub/file.mjs' });
    t.ok('削除済みのファイルも実在する親を検査して差分を読める', deleted.status === 200 && deleted.body.diff.hunks.length > 0);
    f.sessions.alpha.cwd = path.join(f.cwd, 'notes');
    const nested = await get('api/git', { kind:'diff', path:'app.mjs' });
    t.ok('会話の作業場所がサブフォルダーでも Git のルートから検査する', nested.status === 200);
    f.sessions.alpha.cwd = f.cwd;
    const traversal = await get('api/git', { kind:'diff', path:'../data/secret.json' });
    const confinedGit = await get('api/git', { kind:'diff', path:'../elsewhere/deleted.txt' }, 'review');
    t.ok('削除パスの検査でもリポジトリ外の参照を断る', traversal.status === 400 && confinedGit.status === 400);
    const rename = await get('api/git', { kind:'diff', path:'app.mjs', orig:'../data/secret.json' });
    const worktreeDenied = await get('api/git', { kind:'worktree', worktree:f.dataDir });
    const worktree = await get('api/git', { kind:'worktree', worktree:f.cwd });
    t.ok('改名前のパスと Worktree も会話のファイル検査を通す', rename.status === 400 && worktreeDenied.status === 403 && worktree.body.worktree.uncommitted.files.length === 1);
    const literal = [];
    for (const value of ['notes/[ab].md', '[id].mjs', '*.mjs', 'file?.mjs']) {
      const r = await get('api/git', { kind:'diff', path:value });
      literal.push(r.status === 200 && f.calls.at(-1).id === 'git.diff' && f.calls.at(-1).input.path === value);
    }
    t.ok('記号を含む名前はそのまま git へ渡す（core/git-info.mjs が GIT_LITERAL_PATHSPECS=1 で文字どおりに読む）', literal.every(Boolean));
    const specs = await Promise.all([':(glob)**', 'a:b', 'notes\\note.md'].map(value => get('api/git', { kind:'diff', path:value })));
    const origSpec = await get('api/git', { kind:'diff', path:'app.mjs', orig:':(glob)*' });
    t.ok('`:`（Windows のドライブ相対）とバックスラッシュの名前は断る', specs.every(r => r.status === 400) && origSpec.status === 400);
    const confinedWorktrees = await get('api/git', { kind:'worktrees' }, 'review');
    t.ok('Worktree の基準の場所も閉じ込めの範囲外なら隠す', confinedWorktrees.body.worktrees.base === null);
    await get('api/git', { kind:'changes', only:'light' });
    t.ok('git の初回表示から暗黙の Worktree 整理を起こさない', f.calls.at(-1).input.only === 'changes');
    const history = await get('api/git', { kind:'history', cursor:'cursor' });
    t.ok('既存グラフの履歴の追加読み込み引数（cursor）を渡す', history.status === 200 && f.calls.at(-1).input.cursor === 'cursor' && f.calls.at(-1).input.limit === 50);
    // 本物の登録簿（strict）の検査に通る形で呼ぶ。以前は range・through を足して、変更・差分・履歴がいつも INVALID（502）になっていた
    const strictRange = await get('api/git', { kind:'changes', range:'session' });
    const strictDiff = await get('api/git', { kind:'diff', path:'app.mjs', range:'session', stage:'work' });
    const strictHistory = await get('api/git', { kind:'history', through:'true', cursor:'cursor' });
    const strictCalls = f.calls.filter(c => ['git.changes', 'git.diff', 'git.history'].includes(c.id)).slice(-3);
    t.ok('変更・差分・履歴は本物の操作の入力の検査（strict）を通って 200 を返す（range・through が付いても読める）',
      strictRange.status === 200 && strictRange.body.changes.files.length === 1 && strictDiff.status === 200 && strictDiff.body.diff.hunks.length > 0 && strictHistory.status === 200 && strictHistory.body.history.commits.length === 1, JSON.stringify([strictRange.status, strictDiff.status, strictHistory.status]));
    t.ok('操作へ渡す入力に range・through を足さない（操作の入力に無い鍵は INVALID になる）',
      strictCalls.length === 3 && strictCalls.every(c => !Object.hasOwn(c.input, 'range') && !Object.hasOwn(c.input, 'through')), JSON.stringify(strictCalls.map(c => c.input)));
    const realInvalid = await opsRegistry.invoke({ by:'human', via:'ui' }, 'git.changes', { sessionId:'alpha', range:'uncommitted' });
    t.ok('前提の確認: 本物の登録簿は、操作の入力に無い鍵（range）を INVALID にする', realInvalid.ok === false && realInvalid.code === 'INVALID', JSON.stringify(realInvalid));
    const pageKinds = await Promise.all(['changes', 'history', 'worktrees', 'prs'].map(kind => get('api/git', { kind })));
    t.ok('ページから使う git の読み取り（変更・履歴・Worktree 一覧・PR）はすべて本物の検査を通る', pageKinds.every(r => r.status === 200), JSON.stringify(pageKinds.map(r => r.status)));
    const plugins = await get('api/plugins');
    t.ok('プラグインの一覧は保護されたパス・設定・注入した本文を返さない', plugins.body.report.entries.length === 3 && !JSON.stringify(plugins.body).includes('SECRET') && !JSON.stringify(plugins.body).includes('private injected'));
    const recent = await get('api/recent');
    t.ok('最近のファイルは会話の範囲を検査し重複を除く', recent.body.files.some(e => e.name === 'README.md' && e.source === 'edited') && recent.body.files.filter(e => e.name === 'README.md').length === 1 && !recent.body.files.some(e => ['beta.txt', 'secret.json'].includes(e.name)));
    t.ok('可視化はこの会話の隔離の origin のものだけ出す', recent.body.visualizations.length === 3 && recent.body.visualizations[0].url === 'http://localhost:49199/viz/abc/index.html?embed=tab');
    const [vizRow, goneRow, noPathRow] = recent.body.visualizations;
    const realIndex = await fs.realpath(path.join(f.cwd, 'index.html'));
    t.ok('可視化は束の印・入口・時刻と、検査した実体の元のパスを載せる',
      vizRow.hash === 'a'.repeat(64) && vizRow.entry === 'index.html' && vizRow.path === realIndex && vizRow.at === '2026-11-06T00:10:00Z' && vizRow.missing !== true, JSON.stringify(vizRow));
    t.ok('元のファイルが消えたものだけ missing を付けてパスを残す（元の記録が無いものは missing ではない）',
      goneRow.missing === true && goneRow.path === path.join(f.cwd, 'gone.html') && !Object.hasOwn(noPathRow, 'path') && noPathRow.missing !== true, JSON.stringify(recent.body.visualizations));
    const vizSave = await fetch(f.url('api/viz', { hash:'a'.repeat(64), entry:'index.html' }));
    t.ok('api/viz は会話の記録にある束の HTML を返す', vizSave.status === 200 && (await vizSave.text()) === '<h1>saved viz</h1>' && f.vizCalls[0][0] === 'alpha');
    const vizBad = await Promise.all([{ hash:'d'.repeat(64), entry:'index.html' }, { hash:'a'.repeat(64), entry:'other.html' }, { hash:'not-a-hash', entry:'index.html' }]
      .map(async params => (await fetch(f.url('api/viz', params))).status));
    const vizOther = await fetch(f.url('api/viz', { hash:'a'.repeat(64), entry:'index.html' }, 'beta'));
    t.ok('api/viz は形の外・ほかの会話の束を 404 で断る', vizBad.every(status => status === 404) && vizOther.status === 404);
    const deviceRecent = await get('api/recent', {}, 'alpha', { 'x-test-via':'main', 'x-pleiad-page-ports':JSON.stringify({ main:43001, pages:43001, isolated:43002 }) });
    t.ok('スマホの道では可視化の URL を端末の隔離の port にする', deviceRecent.body.visualizations[0].url === 'http://localhost:43002/viz/abc/index.html?embed=tab');
    const other = await get('api/recent', {}, 'beta');
    t.ok('最近開いたファイルをほかの会話に混ぜない', other.body.files.length === 0 && recent.body.folders[0].path === f.cwd);
    const big = path.join(f.cwd, 'large.txt');
    const readPart = async (part = 'head') => (await get('api/preview', { path:big, part, content:'raw' })).body;
    await fs.writeFile(big, 'x'.repeat(TEXT_LIMIT));
    const edge = await readPart();
    assert(edge.content.text && !edge.partial);
    await fs.appendFile(big, 'x');
    const partial = await readPart();
    assert.equal(partial.partial, 'head');
    assert.equal(partial.text, 'x'.repeat(PARTIAL_TEXT_LIMIT));
    assert(!partial.content && Buffer.byteLength(JSON.stringify(partial)) < TEXT_LIMIT);
    const split = 'あ'.repeat(Math.ceil(TEXT_LIMIT / 3));
    await fs.writeFile(big, split);
    for (const part of ['head', 'tail']) {
      assert.equal((await readPart(part)).text, 'あ'.repeat(Math.floor(PARTIAL_TEXT_LIMIT / 3)));
    }
    await fs.appendFile(big, '\nlast\n');
    assert.equal((await readPart('tail')).text, 'last\n');
    await fs.appendFile(big, 'new');
    assert.equal((await readPart('tail')).text, 'last\nnew');
    await fs.writeFile(big, 'first\n' + split);
    assert.equal((await readPart()).text, 'first\n');
    for (const byte of [0, 255]) {
      await fs.writeFile(big, Buffer.concat([Buffer.from('ok\n'), Buffer.alloc(TEXT_LIMIT, byte)]));
      assert.equal((await readPart()).kind, 'unsupported');
    }
    t.ok('8 MiB を超えたら文字と行の境界を守って先頭・末尾だけを返す', true);
    const huge = path.join(f.cwd, 'huge.bin'); const h = await fs.open(huge, 'w'); await h.truncate(32 * 1024 * 1024 + 1); await h.close();
    const binary = (await get('api/preview', { path:huge })).body;
    const download = await fetch(f.url('api/file', { path:huge, download:'1' }), { method:'HEAD' });
    t.ok('32 MiB を超えるバイナリは表示できなくても原本を保存できる',
      binary.reasonCode === 'unsupported' && binary.downloadable && !binary.partial
      && download.status === 200 && download.headers.get('content-length') === String(FILE_LIMIT + 1)
      && download.headers.get('content-disposition').startsWith('attachment'));
    const rawLimit = await get('api/raw', { path:huge });
    t.ok('原本は 32 MiB を超えて読まない', rawLimit.status === 400);
    const sparse = async (name, size) => {
      const file = path.join(f.cwd, name);
      await fs.writeFile(file, '<!doctype html><html><body>boundary</body></html>');
      await fs.truncate(file, size);
      return file;
    };
    const svg = await get('api/preview', { path:await sparse('large.svg', FILE_LIMIT + 1) });
    assert.equal(svg.body.reasonCode, 'over-limit');
    const htmlLarge = await sparse('large.html', TEXT_LIMIT + 1);
    const htmlEdge = await sparse('edge.html', PRESENT_MAX_BYTES);
    const htmlOver = await sparse('over.html', PRESENT_MAX_BYTES + 1);
    const [largeHtmlPreview, edgeHtmlPreview, overHtmlPreview, largeKey, edgeKey, overKey] = await Promise.all([
      get('api/preview', { path:htmlLarge }), get('api/preview', { path:htmlEdge }), get('api/preview', { path:htmlOver }),
      get('api/html-key', { path:htmlLarge }), get('api/html-key', { path:htmlEdge }), get('api/html-key', { path:htmlOver }),
    ]);
    t.ok('HTML は 8 MiB+1・500,000,000 では本文を JSON に載せず表示の種類と鍵を返し、500,000,001 は保存だけ',
      largeHtmlPreview.body.kind === 'html' && largeHtmlPreview.body.sourceLimited === true && !largeHtmlPreview.body.text && !largeHtmlPreview.body.content
      && edgeHtmlPreview.body.kind === 'html' && edgeHtmlPreview.body.sourceLimited === true && edgeHtmlPreview.body.size === PRESENT_MAX_BYTES && !edgeHtmlPreview.body.text
      && overHtmlPreview.body.kind === 'unsupported' && overHtmlPreview.body.reasonCode === 'over-limit' && overHtmlPreview.body.downloadable === true
      && largeKey.status === 200 && edgeKey.status === 200 && overKey.status === 413,
      JSON.stringify({ large:largeHtmlPreview.body, edge:edgeHtmlPreview.body, over:overHtmlPreview.body, keys:[largeKey.status, edgeKey.status, overKey.status] }));
    for (const ext of ['png', 'pdf']) {
      const file = await sparse('boundary.' + ext, FILE_LIMIT);
      const small = await get('api/preview', { path:file, content:'raw' });
      const raw = await fetch(f.url('api/raw', { path:file }), { method:'HEAD' });
      t.ok(ext + ' は 32 MiB ちょうどで api/raw を使う', small.body.content?.binary === true
        && !small.body.data && raw.ok && Number(raw.headers.get('content-length')) === FILE_LIMIT);
      await fs.truncate(file, FILE_LIMIT + 1);
      const large = await get('api/preview', { path:file, content:'raw' });
      const part = await fetch(f.url('api/file', { path:file }), { headers:{ range:'bytes=0-1' } });
      t.ok(ext + ' は 32 MiB + 1 で api/file から範囲を読む', large.body.kind === (ext === 'png' ? 'image' : 'pdf')
        && large.body.downloadable && !large.body.content && !large.body.data && part.status === 206
        && (await part.arrayBuffer()).byteLength === 2);
    }
    const pdfEdge = await sparse('edge.pdf', PRESENT_MAX_BYTES);
    const pngEdge = await sparse('edge.png', PRESENT_MAX_BYTES);
    const [pdfPreview, pngPreview] = await Promise.all([get('api/preview', { path:pdfEdge }), get('api/preview', { path:pngEdge })]);
    t.ok('画像と PDF はファイルのページでも 500,000,000 まで中身を JSON に載せず返す',
      pdfPreview.body.kind === 'pdf' && !pdfPreview.body.data && pdfPreview.body.size === PRESENT_MAX_BYTES && pdfPreview.body.downloadable === true
      && pngPreview.body.kind === 'image' && !pngPreview.body.data && pngPreview.body.size === PRESENT_MAX_BYTES && pngPreview.body.downloadable === true,
      JSON.stringify({ pdf:pdfPreview.body, png:pngPreview.body }));
    // 動画は中身を JSON に載せず、api/file から範囲（Range）で読む（全体を読まず、大きさの上限も無い）
    const clip = path.join(f.cwd, 'clip.mp4');
    await fs.writeFile(clip, Buffer.from(Array.from({ length:1000 }, (_, i) => i % 251)));
    const clipPreview = await get('api/preview', { path:clip });
    const clipFile = (headers = {}, method = 'GET', params = {}) => fetch(f.url('api/file', { path:clip, ...params }), { method, headers });
    const clipHead = await clipFile({}, 'HEAD');
    const clipPart = await clipFile({ range:'bytes=10-19' });
    const clipBytes = Buffer.from(await clipPart.arrayBuffer());
    const clipTail = await clipFile({ range:'bytes=990-' });
    const clipAll = await clipFile();
    const clipDownload = await clipFile({}, 'GET', { download:'1' });
    const largeVideo = path.join(f.cwd, 'large.mp4');
    const vh = await fs.open(largeVideo, 'w'); await vh.truncate(40 * 1024 * 1024); await vh.close();
    const largePreview = await get('api/preview', { path:largeVideo });
    const largeHead = await fetch(f.url('api/file', { path:largeVideo }), { method:'HEAD' });
    const largeRange = await fetch(f.url('api/file', { path:largeVideo }), { headers:{ range:`bytes=${32 * 1024 * 1024}-${32 * 1024 * 1024 + 9}` } });
    const largeBytes = Buffer.from(await largeRange.arrayBuffer());
    t.ok('動画は streamable で返し、api/file は範囲（206）で必要な部分だけ返す（32 MiB を超える動画も開ける）',
      clipPreview.status === 200 && clipPreview.body.kind === 'unsupported' && clipPreview.body.streamable === true
      && !Object.hasOwn(clipPreview.body, 'text') && !Object.hasOwn(clipPreview.body, 'reasonCode')
      && clipHead.status === 200 && clipHead.headers.get('content-type') === 'video/mp4' && clipHead.headers.get('accept-ranges') === 'bytes'
      && clipHead.headers.get('content-length') === '1000' && (await clipHead.text()) === ''
      && clipPart.status === 206 && clipPart.headers.get('content-range') === 'bytes 10-19/1000'
      && clipPart.headers.get('content-type') === 'video/mp4' && clipPart.headers.get('content-length') === '10'
      && clipBytes.length === 10 && clipBytes[0] === 10 && clipBytes[9] === 19
      && clipTail.status === 206 && clipTail.headers.get('content-range') === 'bytes 990-999/1000'
      && (await clipTail.arrayBuffer()).byteLength === 10
      && clipAll.status === 200 && (await clipAll.arrayBuffer()).byteLength === 1000
      && clipDownload.headers.get('content-disposition').startsWith('attachment')
      && largePreview.status === 200 && largePreview.body.streamable === true && largePreview.body.size === 40 * 1024 * 1024 && largePreview.body.downloadable === false
      && largeHead.status === 200 && largeHead.headers.get('content-length') === String(40 * 1024 * 1024)
      && largeRange.status === 206 && largeRange.headers.get('content-range') === `bytes ${32 * 1024 * 1024}-${32 * 1024 * 1024 + 9}/${40 * 1024 * 1024}`
      && largeBytes.length === 10, JSON.stringify({ clipPreview:clipPreview.body, clipPart:clipPart.status, largePreview:largePreview.body, largeRange:largeRange.status }));
    const network = await get('api/preview', { path:'//host/share/file' });
    t.ok('UNC を解決する前に断る', network.body.error.code === 'network-path');
    for (const asset of ['pages/app.mjs', 'pages/pages.css', 'file-preview-content.mjs', 'git-diff-model.mjs', 'locales/ja/pages.json']) {
      const result = await fetch(`${f.origin}/_pleiad/assets/${asset}`); assert.equal(result.status, 200);
    }
    const module = await fetch(`${f.origin}/_pleiad/assets/i18n.mjs`);
    const bootstrap = await fetch(`${f.origin}/_pleiad/assets/pages/app.mjs`);
    t.ok('ページの入口は専用の束を読む', (await bootstrap.text()).includes('../generated/assets/file-page.mjs'));
    t.ok('共通の i18n は自己 origin のモジュールとして配る', (await module.text()).includes("from '/_pleiad/vendor/i18next.mjs'"));
    for (const suffix of ['%2e%2e%2fcore%2fserver.mjs', 'pages/index.html', 'locales/ja/../../index.html']) {
      const r = await fetch(`${f.origin}/_pleiad/assets/${suffix}`); assert.notEqual(r.status, 200);
    }
    t.ok('公開モジュールの口は任意のファイルや HTML を配らない', true);
    f.env.lang = 'en'; f.env.theme = 'dark';
    const env = await get('api/env');
    t.ok('言語・テーマをページへ渡す', env.body.lang === 'en' && env.body.theme === 'dark');
    if (process.env.BROWSER_PAGES_TEST === '1') {
      f.env.lang = 'ja'; f.env.theme = 'light';
      const require = createRequire(import.meta.url);
      const resolvePlaywright = process.env.BROWSER_PAGES_PLAYWRIGHT_PACKAGE ? createRequire(process.env.BROWSER_PAGES_PLAYWRIGHT_PACKAGE) : require;
      const { chromium } = resolvePlaywright('playwright-core');
      const browser = await chromium.launch({ executablePath:process.env.BROWSER_PAGES_CHROME });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        await page.goto(f.origin);
        for (const result of await require('../browser/pages.cjs')(page)) t.ok(result, true);
        await checkPageFrames(t, browser, f);
        const { checkFilePage } = await import('../lib/file-page.mjs');
        await checkFilePage(t, browser, createFixture);
      } finally { await browser.close(); }
    }
  } finally { await f.close(); }
}
