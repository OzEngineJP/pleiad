import assert from 'node:assert/strict';
import { createFilePageRouter, pageRequestOf, framePoint, MERMAID_SOURCE_MAX } from '../../web/page-frame.mjs';
import { pageLinkOf } from '../../web/page-request.mjs';
import { fileMenuItems } from '../../web/file-actions.mjs';
import { linkMenuItems, statusParts } from '../../web/link-menu.mjs';
import { configureIsolatedOrigin, isolatedVisualizationUrl, configureVisualizationTabs, openVisualizationTab, visualizationBundleNotice } from '../../web/visualize-frame.mjs';

export const name = 'browser-unify-b3';
export const title = 'Chrome の有無によるファイルの行き先・iframe の境界・共通メニュー・隔離可視化';
const labels = rows => rows.map(row => row.sep ? '—' : row.label);

export default async function(t) {
  const request = { type:'file-menu', sessionId:'s1', path:'D:/doc.md', kind:'file', x:20, y:30 };
  assert.equal(pageRequestOf({ type:'pleiad:page-request', request }, 's2'), null);
  assert.equal(pageRequestOf({ type:'pleiad:page-request', request:{ ...request, type:'openDefault' } }, 's1'), null);
  assert.deepEqual(framePoint(request, { left:100, top:50, width:500, height:400 }), { ...request, x:120, y:80 });
  t.ok('ページの要求は会話と種類を検査し、座標を親の画面へ移す', true);
  const mermaid = { type:'mermaid', sessionId:'s1', source:'graph TD; A-->B', requestId:'r1' };
  const of = request => pageRequestOf({ type:'pleiad:page-request', request }, 's1');
  assert.equal(of({ ...request, prepare:'token-1', prepareOnly:true })?.prepare, 'token-1');
  assert.equal(of({ ...request, prepare:'token-1', prepareOnly:true })?.prepareOnly, true);
  assert.equal(of({ ...request, prepare:'x'.repeat(129), prepareOnly:true })?.prepare, undefined);
  assert.equal(of({ ...request, prepare:true, prepareOnly:true })?.prepareOnly, undefined);
  t.ok('file-menu の先読みの印は 128 字までの文字だけ通し、印の無い prepareOnly は落とす', true);
  assert.equal(of(mermaid)?.source, 'graph TD; A-->B');
  assert.equal(of({ ...mermaid, source:'x'.repeat(MERMAID_SOURCE_MAX + 1) }), null);
  assert.equal(of({ ...mermaid, source:{ text:'graph' } }), null);
  assert.equal(of({ ...mermaid, requestId:undefined }), null);
  t.ok('Mermaid の頼みは、上限までの文字の原文と結果の返し先があるものだけ通す', true);
  // プレビューの窓の中のページのリンク（pleiad:page-open）: 同じ origin で、そのタブの会話のページだけへ移る
  const origin = 'http://localhost:8123';
  const link = (url, sessionId = 's1') => pageLinkOf({ type:'pleiad:page-open', sessionId, url, newTab:false }, 's1', origin);
  assert.equal(link(`${origin}/_pleiad/s/s1/file?path=%2FUsers%2Fa%2Fnote.md`), `${origin}/_pleiad/s/s1/file?path=%2FUsers%2Fa%2Fnote.md`);
  assert.equal(link('/_pleiad/s/s1/dir?path=D%3A%5Cwork'), `${origin}/_pleiad/s/s1/dir?path=D%3A%5Cwork`);
  assert.equal(link(`${origin}/_pleiad/s/s2/file?path=x`), null);              // ほかの会話のページ
  assert.equal(link(`${origin}/_pleiad/s/s1/file?path=x`, 's2'), null);        // 言い分の会話がタブの会話と違う
  assert.equal(link(`${origin}/_pleiad/s/s1/../s2/file?path=x`), null);        // 登って別の会話へ
  assert.equal(link('http://localhost:9999/_pleiad/s/s1/file?path=x'), null);   // 別の origin
  assert.equal(link(`http://u:p@localhost:8123/_pleiad/s/s1/file?path=x`), null);
  assert.equal(link(`${origin}/api/sessions`), null);
  assert.equal(link(42), null);
  assert.equal(pageLinkOf({ type:'pleiad:page-request', sessionId:'s1', url:`${origin}/_pleiad/s/s1/file` }, 's1', origin), null);
  assert.equal(pageLinkOf({ type:'pleiad:page-open', sessionId:'', url:`${origin}/_pleiad/s//file` }, '', origin), null);
  t.ok('窓の中のページのリンクは、同じ origin のそのタブの会話のページだけ通す', true);
  let connected = false;
  const opened = [], focused = [], flashed = [], iframe = [];
  let existing = [];
  const route = createFilePageRouter({ pageOpen:async () => ({ path:'D:/work/doc.md', kind:'file', cwd:'D:/work' }),
    frame:{ open:(...args) => { iframe.push(args); return true; } }, caps:() => ({ pages:8124 }), connected:() => connected,
    openTab:async args => opened.push(args), tabs:() => existing, focusTab:async tab => focused.push(tab.id), flashTab:tab => flashed.push(tab.id) });
  await route({ path:'./doc.md', line:9 }, { sessionId:'s1', at:'now' });
  assert.equal(opened.length, 1); assert.equal(iframe.length, 0); assert.equal(opened[0].line, 9); assert.equal(opened[0].path, 'D:/work/doc.md');
  connected = true; await route({ path:'alias.md' }, { sessionId:'s1' });
  assert.equal(opened[1].kind, 'file'); assert.equal(opened[1].sessionId, 's1');
  existing = [{ id:'tab1', local:true, page:{ path:'d:\\WORK\\doc.md' } }];
  await route({ path:'./doc.md' }, { sessionId:'s1' });
  assert.equal(opened.length, 2); assert.deepEqual(focused, ['tab1']); assert.deepEqual(flashed, ['tab1']);
  assert.equal(await route({ path:'doc.md' }), false);
  t.ok('Chrome の接続によらずページのタブへ。同じ実体のファイルは再利用して強調する', true);

  // 「窓で開く」: options.window を渡すと、タブではなくプレビューの窓（D）の経路へ。窓が開けなければ false（呼んだ側が E の窓へ戻す）
  const windows = [];
  let windowOpens = true;
  const viaWindow = createFilePageRouter({ pageOpen:async () => ({ path:'D:/work/doc.md', kind:'file', cwd:'D:/work' }),
    caps:() => ({ pages:8124 }), openTab:async args => opened.push(args), tabs:() => [{ id:'tab1', local:true, page:{ path:'D:/work/doc.md' } }],
    focusTab:async tab => focused.push(tab.id), openWindow:async (input, options) => { windows.push([input, options]); return windowOpens; } });
  const before = opened.length;
  assert.equal(await viaWindow({ path:'./doc.md', line:4 }, { sessionId:'s1' }, undefined, { window:{ pinned:false } }), true);
  assert.deepEqual(windows[0], [{ sessionId:'s1', path:'D:/work/doc.md', kind:'file', line:4 }, { pinned:false }]);
  assert.equal(opened.length, before, '窓で開くときは右パネルのタブを作らず、既にあるタブも前に出さない');
  await viaWindow({ path:'./doc.md' }, { sessionId:'s1' }, undefined, { window:{} });
  assert.equal(windows[1][1].pinned, true, 'ピンの指定が無ければピン付き（窓で開く）');
  windowOpens = false;
  assert.equal(await viaWindow({ path:'./doc.md' }, { sessionId:'s1' }, undefined, { window:{ pinned:false } }), false);
  let asked = 0;
  const noWindow = createFilePageRouter({ pageOpen:async () => { asked++; return { path:'D:/work/doc.md', kind:'file' }; }, caps:() => ({ pages:8124 }), openTab:async () => true });
  assert.equal(await noWindow({ path:'doc.md' }, { sessionId:'s1' }, undefined, { window:{} }), false, '窓の経路が無い（ブラウザー・スマホ）ときはタブを作らず false');
  assert.equal(asked, 0, '窓の経路が無いときはサーバーへ問い合わせる前に抜ける（モーダルが遅れない）');
  t.ok('窓で開く: 窓の経路へ渡し、開けないときは false（タブへ流さず呼んだ側が戻す）', true);

  let finishResolve, generation = 0;
  const delayed = createFilePageRouter({ pageOpen:() => new Promise(resolve => { finishResolve = resolve; }),
    caps:() => ({ pages:8124 }), frame:{ open:() => { throw Error('stale iframe'); } }, getGeneration:() => generation });
  const pending = delayed({ path:'doc.md' }, { sessionId:'s1' });
  generation++;
  finishResolve({ path:'D:/work/doc.md', kind:'file' });
  assert.equal(await pending, false);
  t.ok('パスの解決を待つ間に会話が変わったら、遅れたページを出さない', true);

  const cases = [
    [{ path:'D:/page.html' }, false, ['エクスプローラーで表示', '既定のブラウザーで開く', '—', 'パスをコピー', '相対パスをコピー', '—', '保存', '会話で使う']],
    [{ path:'D:/doc.md' }, true, ['エクスプローラーで表示', '既定のアプリで開く', '—', 'パスをコピー', '相対パスをコピー', '—', '保存', '会話で使う']],
    [{ path:'D:/run.ps1' }, false, ['エクスプローラーで表示', '—', 'パスをコピー', '相対パスをコピー', '—', '保存', '会話で使う']],
    [{ path:'D:/folder', kind:'directory' }, false, ['エクスプローラーで開く', '既定のブラウザーで開く', '—', 'パスをコピー', '相対パスをコピー', '—', '会話で使う']],
  ];
  for (const [target, allowed, expected] of cases) {
    const env = { osActions:true, defaultAppAllowed:allowed, platform:'Win32', run(){} };
    assert.deepEqual(labels(fileMenuItems(target, env)), expected);
    assert(!labels(fileMenuItems(target, { ...env, osActions:false })).some(label => /エクスプローラー|既定の/.test(label)));
  }
  assert.equal(labels(fileMenuItems({ path:'/doc.md' }, { osActions:true, platform:'MacIntel', run(){} }))[0], 'Finder で表示');
  t.ok('ファイルのメニューの順序。フォルダーは保存なし、非許可拡張子は既定アプリなし、遠隔は外部操作なし', true);

  assert.deepEqual(statusParts({ href:'https://example.test' }), ['既定のブラウザーで開く', 'example.test']);
  assert.equal(linkMenuItems({ act:{} }).length, 3);
  configureIsolatedOrigin({ port:8125 });
  const bundle = { hash:'a'.repeat(64), entry:'図/index.html', htmlOnly:true, reason:'too-large' };
  assert.match(isolatedVisualizationUrl(bundle), /^http:\/\/v[0-9a-f]{24}\.localhost:8125\/viz\//, '画面が 127.0.0.1 でも隔離は束の印の localhost の出どころ（Host の検査に通る名前）');
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { plyRemote: {} };
    for (const embed of ['conversation', 'panel', 'tab']) {
      const remoteUrl = new URL(isolatedVisualizationUrl(bundle, { embed, theme:'dark' }));
      assert.equal(remoteUrl.origin, 'http://localhost:8125', '端末の可視化は許可済み localhost と端末の隔離 port で読む');
      assert.equal(remoteUrl.searchParams.get('embed'), embed);
      assert.equal(remoteUrl.searchParams.get('theme'), 'dark');
      assert.match(remoteUrl.pathname, /%E5%9B%B3\/index.html$/);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  assert.match(isolatedVisualizationUrl(bundle), /^http:\/\/v[a-f0-9]{24}\.localhost:8125\//, 'PC はページ別の origin を維持する');
  assert.equal(isolatedVisualizationUrl({ ...bundle, entry:'../x' }), null);
  const viz = [];
  configureVisualizationTabs({ sessionId:() => 's1', connected:() => true, openTab:args => viz.push(args) });
  assert.equal(openVisualizationTab(bundle, {}), true); await new Promise(resolve => setTimeout(resolve));
  assert.equal(viz.length, 1); assert.equal(viz[0].sessionId, 's1'); assert.equal(viz[0].kind, 'viz');
  assert.equal(viz[0].vizHash, bundle.hash); assert.equal(viz[0].entry, bundle.entry);
  assert.equal(openVisualizationTab(bundle, {}, '月ごとの売上', 'D:/work/sales.html'), true); await new Promise(resolve => setTimeout(resolve));
  assert.equal(viz.length, 2); assert.equal(viz[1].title, '月ごとの売上'); assert.equal(viz[1].path, 'D:/work/sales.html', '元のファイルをページタブへ渡す（アドレスバーとツリー用）');
  assert.match(visualizationBundleNotice(bundle), /合計サイズ/);
  assert.equal(visualizationBundleNotice({ ...bundle, reason:'constructor' }), '画像などの関連ファイルは含めていません。');
  configureVisualizationTabs({ sessionId:() => 's1', connected:() => false, openTab:args => viz.push(args) });
  assert.equal(openVisualizationTab(bundle, {}), false, '右の欄が無ければ開かない（呼び出し元がフォールバックへ回す）');
  assert.equal(visualizationBundleNotice({ ...bundle, htmlOnly:false }), '');
  configureIsolatedOrigin(null); configureVisualizationTabs(null);
  t.ok('Web は既定ブラウザー。可視化はサーバーが決める隔離 URL のページタブへ。LAN は端末から届くホスト名', true);
}
