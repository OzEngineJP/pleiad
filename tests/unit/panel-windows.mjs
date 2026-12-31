import assert from 'node:assert/strict';
import { windowTab, popupUrl, createWindowPage, createPanelWindows, createPreviewSessionRelay, createWindowSessionWatch, holdPreviewSession, PREVIEW_CHANNEL } from '../../web/panel-windows.mjs';
import { createPageRequestHandler } from '../../web/ui/data/side-tools.mjs';
import { pageCapsForHost } from '../../web/ui/side-tools/panel-host.mjs';
import { pageWindowAllowed } from '../../web/page-frame.mjs';
import { configureHostIsolatedOrigins, configureIsolatedOrigin, isolatedVisualizationUrl } from '../../web/visualize-frame.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'panel-windows';
export const title = '右パネルと窓: 窓へ渡せるタブの選別・popup の URL';
export default async function(t) {
  const label = tab => tab.title;
  // 端末内のページだけ窓へ渡せる。映像（chromeId）・リモートでない・URL なしは渡せない
  assert.deepEqual(windowTab({ local: true, url: '/files/a.html', title: 'A', sessionId: 's1' }, label), { url: '/files/a.html', title: 'A', sessionId: 's1' });
  assert.equal(windowTab({ local: true, url: '/x', title: '' }, label).sessionId, null);
  assert.equal(windowTab({ local: true, url: '/x', chromeId: 'c', title: 'x' }, label), null, '中継の無い窓（ブラウザー版）へ映像のタブは持ち出せない');
  assert.equal(windowTab({ local: false, url: '/x', title: 'x' }, label), null);
  assert.equal(windowTab({ local: true, url: '', title: 'x' }, label), null);
  assert.equal(windowTab(null, label), null);
  t.ok('窓へ渡せるタブを選ぶ', true);

  // PC 版（中継がある）: AI のブラウザーの映像のタブは kind: 'chrome' で渡す。会話とタブの印が無ければ渡さない
  const chrome = { chrome: true, sessionId: 's9' };
  assert.deepEqual(windowTab({ local: false, targetId: 't1', url: 'https://example.com/', title: 'Ex', sessionId: 's1' }, label, chrome),
    { kind: 'chrome', url: 'https://example.com/', title: 'Ex', sessionId: 's1', target: 't1' });
  assert.equal(windowTab({ local: true, mode: 'chrome', chromeId: 'c7', url: '/x', title: 'X' }, label, chrome).target, 'c7', '端末内のページを映像で見ているタブも映像として渡す');
  assert.equal(windowTab({ local: true, mode: 'chrome', chromeId: 'c7', url: '/x', title: 'X' }, label, chrome).sessionId, 's9', '会話はタブに無ければ今の会話');
  assert.equal(windowTab({ local: false, targetId: 't1', sessionId: 's1' }, label, { ...chrome, hostOf: () => undefined }), null, 'ホストが分からない映像は手元に送らない');
  assert.equal(windowTab({ local: false, targetId: 't1', sessionId: 's1' }, label, { ...chrome, hostOf: () => 'far' }).hostId, 'far', '別ホストの映像はホストを付けて渡す');
  assert.equal(windowTab({ local: false, url: 'https://example.com/', title: 'Ex', sessionId: 's1' }, label, chrome), null, 'タブの印が無い映像は渡さない');
  assert.equal(windowTab({ local: false, targetId: 't1', url: 'https://example.com/', title: 'Ex' }, label, { chrome: true }), null, '会話の分からない映像は渡さない');
  assert.equal(windowTab({ local: false, targetId: 't1', url: 'https://example.com/', title: 'Ex', sessionId: 's1' }, label), null, '中継が無ければ映像は渡さない');
  t.ok('PC 版では AI のブラウザーの映像を窓のタブ（chrome）として渡す', true);

  // popup の URL: タブは query の JSON で、窓は 1 枚
  const tabs = [{ url: '/files/a.html', title: '日本語 & "引用"', sessionId: null }];
  const href = popupUrl(tabs, 'http://127.0.0.1:9999');
  const url = new URL(href);
  assert.equal(url.pathname, '/preview-window.html');
  assert.deepEqual(JSON.parse(url.searchParams.get('tabs')), tabs, 'JSON のまま往復する');
  assert.equal(url.searchParams.get('ports'), null, 'ポートが無ければ載せない');
  assert.equal(new URL(popupUrl(tabs, 'http://127.0.0.1:9999', [7520])).searchParams.get('ports'), '7520', '隔離のリスナーのポートを載せる');
  assert.equal(PREVIEW_CHANNEL, 'pleiad.preview');
  t.ok('popup の URL にタブを載せて読み戻せる', true);

  // ---- 窓の中のページの頼み: 検査を通ったものだけ、右パネルと同じ処理へ入る ----
  const calls = [], sent = [];
  const windowPage = createWindowPage({
    pageRequest: async (request, scope) => {
      calls.push({ request, scope });
      if (request.type === 'file-menu') scope.menu(request.x, request.y, [{ label: '開く', onClick: () => calls.push('picked') }, { sep: true }, { label: '別' }]);
      if (request.type === 'worktree' && request.action === 'boom') throw new Error('だめ');
      return { done: true };
    },
  });
  const respond = m => sent.push(m);
  const ask = (request, extra = {}) => windowPage({ kind: 'request', tabId: 'tab1', sessionId: 's1', request: { sessionId: 's1', ...request }, ...extra }, 'win1', respond);
  await ask({ type: 'jump', event: { file: 'a' } });
  assert.equal(calls.length, 1, '窓のページの頼みが主の処理へ届く');
  assert.deepEqual(calls[0].scope.sessionId, 's1'); assert.equal(calls[0].scope.targetId, 'tab1');
  assert.equal(sent.length, 0, 'requestId が無ければ返事は返さない');
  await ask({ type: 'worktree', action: 'keep', id: 'w', requestId: 'r1' });
  assert.deepEqual(sent.at(-1), { kind: 'reply', tabId: 'tab1', requestId: 'r1', ok: true, result: { done: true } }, 'requestId の返事は窓へ');
  await ask({ type: 'worktree', action: 'boom', requestId: 'r2' });
  assert.equal(sent.at(-1).ok, false); assert.equal(sent.at(-1).error, 'だめ');
  // 形が壊れた頼みは捨てる
  const before = calls.length;
  await ask({ type: 'nothing' });                                              // 知らない種類
  await ask({ type: 'use-file' });                                             // path が無い
  await ask({ type: 'file-menu', kind: 'file', path: '/a', x: 'a', y: 1 });    // 座標が数でない
  await windowPage({ kind: 'request', tabId: 't', sessionId: 's1', request: { type: 'jump', sessionId: 'other' } }, 'win1', respond);   // 会話が違う
  await windowPage({ kind: 'request', tabId: 't', request: { type: 'jump', sessionId: 's1' } }, 'win1', respond);                        // 会話の印なし
  await windowPage({ kind: 'bogus' }, 'win1', respond); await windowPage(null, 'win1', respond); await windowPage('x', 'win1', respond);
  assert.equal(calls.length, before, '壊れた頼みは処理に届かない');
  // file-menu: メニューは窓へ出す。選ぶと元の onClick が走る。ほかの窓の選択は受けない
  await ask({ type: 'file-menu', kind: 'file', path: '/a', x: 10, y: 20 });
  const menu = sent.at(-1);
  assert.equal(menu.kind, 'menu'); assert.deepEqual(menu.items, [{ label: '開く' }, { sep: true }, { label: '別' }]);
  await windowPage({ kind: 'menu-pick', menuId: menu.menuId, index: 0 }, 'other-win', respond);
  assert.ok(!calls.includes('picked'), '別の窓からの選択は無効');
  await windowPage({ kind: 'menu-pick', menuId: menu.menuId, index: 0 }, 'win1', respond);
  assert.ok(!calls.includes('picked'), '別の窓が触ったメニューは消える');
  await ask({ type: 'file-menu', kind: 'file', path: '/a', x: 10, y: 20 });
  const menu2 = sent.at(-1);
  await windowPage({ kind: 'menu-pick', menuId: menu2.menuId, index: 1 }, 'win1', respond);
  assert.ok(!calls.includes('picked'), '区切りは選べない');
  await ask({ type: 'file-menu', kind: 'file', path: '/a', x: 10, y: 20 });
  await windowPage({ kind: 'menu-pick', menuId: sent.at(-1).menuId, index: 0 }, 'win1', respond);
  assert.ok(calls.includes('picked'), '選ぶと元の処理が走る');
  t.ok('窓の中のページの頼み: 検査・返事・メニューの経路', true);

  // スマホの殻・PC 版・ブラウザーのプレビュー
  const fakeEl = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, dataset: {}, setAttribute(k, v) { this.attrs = { ...this.attrs, [k]: v }; }, append() {}, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 }) });
  const savedDocument = globalThis.document;
  const savedWindow = globalThis.window;
  globalThis.document = { createElement: fakeEl, createElementNS: fakeEl };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const make = (hostExtra, notes, extra = {}) => createPanelWindows({
      strip: fakeEl(), tabs: () => [], current: () => ({ local: true, url: '/files/a.html', title: 'a', targetId: 1 }), label: tab => tab.title,
      release: async () => {}, receive: async () => {}, notify: text => notes.push(text),
      host: { screenX: 0, screenY: 0, addEventListener() {}, removeEventListener() {}, open: () => { throw new Error('remote screens must not call window.open'); }, ...hostExtra }, ...extra,
    });
    for (const hostExtra of [{ plyRemote: {} }, { pleiadRemote: {} }]) {
      const notes = [];
      const panel = make(hostExtra, notes);
      assert.equal(panel.available(), false, '窓は開けない');
      assert.equal(panel.desktop(), false);
      assert.equal(panel.button.attrs['aria-disabled'], 'true'); assert.match(panel.button.title, /openWindowRemote|開けません|can't be opened/);
      assert.equal(await panel.openCurrent(), false);
      assert.equal(notes.length, 1, '押すと理由が出る（何も起きない押下は無い）');
      assert.match(notes[0], /openWindowRemote|開けません|can't be opened/);
      panel.dispose();
    }
    // PC 版の主の画面は映像のタブも窓へ出せる。
    {
      const notes = [], opened = [];
      const preview = { open: async request => { opened.push(request); return 'w1'; }, onReceive() {}, onPanelHot() {}, onPageRequest() {}, panelStrip() {}, panelDrag() {}, panelDrop() {},
        chromeSend() {}, onChromeRequest: () => () => {} };
      const panel = make({ pleiadDesktop: { previewWindows: preview } }, notes);
      assert.equal(panel.available(), true);
      assert.equal(panel.desktop(), true, 'クリックで開く道（unify.openWindow）も手元と同じに窓を使う（決まりは previewWindowAvailable の 1 か所）');
      assert.equal(panel.button.attrs['aria-disabled'], undefined, '押せる');
      assert.equal(await panel.openCurrent(), true);
      assert.deepEqual(opened[0].tabs, [{ url: '/files/a.html', title: 'a', sessionId: null }]); assert.equal(opened[0].pinned, true);
      assert.equal(notes.length, 0);
      const videoTab = () => ({ local: false, targetId: 't9', url: 'https://example.com/', title: 'v', sessionId: 's1' });
      const video = make({ pleiadDesktop: { previewWindows: preview } }, notes, { current: videoTab });
      assert.equal(await video.openCurrent(), true);
      assert.deepEqual(opened[1].tabs, [{ kind: 'chrome', url: 'https://example.com/', title: 'v', sessionId: 's1', target: 't9' }], 'AI のブラウザーのタブも窓へ出す（映像はこの画面から main を通って窓へ）');
      panel.dispose(); video.dispose();
    }
    // ふつうのブラウザー版: 映像のタブは窓へ出せないが、押せば理由が出る。popup が許可されなければ案内が出る
    const notes = [];
    let opened = 0;
    const panel = make({ open: () => { opened++; return null; } }, notes);
    assert.equal(panel.available(), true); assert.equal(panel.button.attrs['aria-disabled'], undefined);
    assert.equal(await panel.openCurrent(), false); assert.equal(opened, 1); assert.equal(notes.length, 1, 'popup が塞がれていれば案内');
    const chrome = [];
    const video = make({ open: () => { throw new Error('no popup for video tabs'); } }, chrome, { current: () => ({ local: true, chromeId: 'c', url: '/x', title: 'v', targetId: 2 }) });
    assert.equal(await video.openCurrent(), false); assert.equal(chrome.length, 1, '映像のタブは窓に出せない案内が出る');
    assert.match(chrome[0], /openWindowVideo|窓に出せません|can't be moved/);
    // PC で main が断ったとき（null）も、案内が出る
    const failedNotes = [];
    const desktop = make({ pleiadDesktop: { previewWindows: { open: async () => null, onReceive() {}, onPanelHot() {}, onPageRequest() {}, panelStrip() {}, panelDrag() {}, panelDrop() {} } } }, failedNotes);
    assert.equal(await desktop.openCurrent(), false); assert.equal(failedNotes.length, 1, 'PC で窓を開けなかったときも案内が出る');
    // PC: 窓の経路（タイムラインの「窓で開く」）。ピンの指定を main へ渡し、PC 版でなければ窓を開けない（modal へ戻す）
    const calls = [];
    const bridge = { open: async request => { calls.push(request); return 'w1'; }, onReceive() {}, onPanelHot() {}, onPageRequest() {}, panelStrip() {}, panelDrag() {}, panelDrop() {} };
    const withBridge = make({ pleiadDesktop: { previewWindows: bridge } }, []);
    assert.equal(withBridge.desktop(), true);
    assert.equal(await withBridge.openTabs([{ local: true, url: '/files/a.html', title: 'a', targetId: 1 }], null, { pinned: false }), true);
    assert.equal(calls[0].pinned, false, '「窓で開く」はピンの無い窓（1 枚の使い回し）として開く');
    assert.equal(await withBridge.openCurrent(), true); assert.equal(calls[1].pinned, true, '右パネルのボタンはピン付きの窓');
    // 窓は開いたが、パネルからの後始末（release）が失敗しても「開けなかった」にしない（呼び手がモーダル・右パネルへ戻さない）
    const releaseFailed = make({ pleiadDesktop: { previewWindows: bridge } }, [], { release: async () => { throw Object.assign(new Error('NO_WINDOW'), { code: 'NO_WINDOW' }); } });
    assert.equal(await releaseFailed.openTabs([{ local: true, url: '/files/a.html', title: 'a', targetId: 1 }], null, { pinned: false }), true, 'release の失敗で窓を開けなかったことにしない');
    releaseFailed.dispose();
    assert.equal(panel.desktop(), false, 'ブラウザー版は OS の窓が無い');
    withBridge.dispose();
    panel.dispose(); video.dispose(); desktop.dispose();
  } finally { globalThis.document = savedDocument; globalThis.window = savedWindow; }
  t.ok('リモートの画面では窓へ出さず理由を示す・押して何も起きないことが無い', true);

  // ---- 主の画面の会話を窓へ届ける中継: 窓からの session-wanted に答え、会話が替わったら知らせる ----
  // ---- 束の見えている会話（スレッド・子の会話）も窓へ届ける: 窓のページはその束の scope へコメントを入れる ----
  {
    let scopes = { s1: 's1' };
    const listener = new BroadcastChannel(PREVIEW_CHANNEL);
    const got = [];
    listener.addEventListener('message', event => got.push(event.data));
    const relay = createPreviewSessionRelay({ session: () => 's1', scopes: () => scopes });
    const waitFor = async predicate => {
      for (const end = Date.now() + 2000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10))) if (predicate()) return;
      throw new Error(`timed out waiting for ${JSON.stringify(got)}`);
    };
    await waitFor(() => got.some(m => m.type === 'session' && m.scopes?.s1 === 's1'));
    // スレッドを開いた（bot の会話 → thread:…）・子の会話のダイアログを開いた後に、窓が聞き直す
    scopes = { s1: 's1', bot1: 'thread:c1/p1', child1: 'child1' };
    listener.postMessage({ type: 'session-wanted' });
    await waitFor(() => got.some(m => m.type === 'session' && m.scopes?.bot1 === 'thread:c1/p1' && m.scopes?.child1 === 'child1'));
    relay.dispose();
    listener.close();
    t.ok('窓へ束の見えている会話とその scope（スレッドは thread:…）を知らせる', true);
  }

  // ---- 窓のタブの会話を、サーバーの windows の枠へ宣言する（主の画面が別の会話へ移っても、窓のタブの会話を開ける） ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    let held = ['a'], listener = null, fail = false;
    const declared = [];
    const bridge = { sessions: async () => held, onSessions: fn => { listener = fn; return () => { listener = null; }; } };
    const watch = createWindowSessionWatch({ bridge, declare: async ids => { declared.push(ids); if (fail) throw new Error('NO_HOST'); } });
    await tick();
    assert.deepEqual(declared, [['a']], '立ち上がりに、窓に残っているタブの会話を宣言する');
    listener(['a', 'b']); listener(['a', 'b']);
    assert.deepEqual(declared.at(-1), ['a', 'b'], 'タブが増えたら一覧ごと宣言し直す');
    assert.equal(declared.length, 2, '同じ一覧は送り直さない');
    listener([]);
    assert.deepEqual(declared.at(-1), [], '窓を閉じた・タブを外したら空で宣言し、枠を外す');
    held = ['c'];
    watch.reconnected(); await tick();
    assert.deepEqual(declared.at(-1), ['c'], 'つなぎ直した接続へ、今の一覧を送り直す');
    const before = declared.length;
    held = [];
    watch.reconnected(); await tick();
    assert.equal(declared.length, before, 'つなぎ直した接続の枠は空なので、空の一覧は送らない');
    fail = true; listener(['d']); await tick();
    fail = false; listener(['d']);
    assert.deepEqual(declared.slice(-2), [['d'], ['d']], '届かなかった宣言は、次の知らせで送り直す');
    watch.dispose();
    assert.equal(listener, null, 'dispose で知らせの購読を外す');
    const none = createWindowSessionWatch({ bridge: { open() {} }, declare: () => { throw new Error('called'); } });
    none.reconnected(); none.dispose();
    t.ok('窓のタブの会話を windows の枠へ宣言する（増減・つなぎ直し・届かなかったときの送り直し。橋が無ければ何もしない）', true);
  }

  // ---- 右パネルのページが出している会話も、同じ windows の枠へ宣言する（ブラウザー版は OS の窓の橋が無い） ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const calls = [];
    const watch = createWindowSessionWatch({ bridge: null, declare: (ids, hostId) => {
      const gate = Promise.withResolvers();
      calls.push({ hostId, ids: [...ids], gate });
      return gate.promise;
    } });
    const settled = promise => { let done = false; promise.then(() => { done = true; }, () => { done = true; }); return () => done; };

    const hold = holdPreviewSession('a');
    await tick();
    assert.deepEqual(calls.map(call => [call.hostId, call.ids]), [[null, ['a']]], '橋が無くても、ページが出している会話を宣言する');
    const firstReady = settled(hold.ready());
    await tick();
    assert.equal(firstReady(), false, '宣言の返事が来るまで ready にならない（pageOpen との競り合いを作らない）');
    calls.at(-1).gate.resolve();
    await tick();
    assert.equal(firstReady(), true, '宣言の返事で ready になる');

    const second = holdPreviewSession('a');
    const before = calls.length;
    hold.release();
    await tick();
    assert.equal(calls.length, before, '同じ会話を 2 か所で出している間は、片方を閉じても枠を外さない');
    second.release();
    await tick();
    assert.deepEqual(calls.at(-1).ids, [], '両方閉じたら枠を外す');
    calls.at(-1).gate.resolve();

    const again = holdPreviewSession('a');
    await tick();
    calls.at(-1).gate.resolve();
    await tick();
    watch.reconnected();
    await tick();
    const reconnectedReady = settled(again.ready());
    await tick();
    assert.equal(reconnectedReady(), false, 'つなぎ直した後は、新しい接続への宣言の返事を待ち直す');
    calls.at(-1).gate.resolve();
    await tick();
    assert.equal(reconnectedReady(), true, '新しい接続への宣言で再び ready になる');
    again.release();
    await tick();
    calls.at(-1).gate.resolve();

    // 宣言が一時的に失敗した後でも、もう一度 ready() を待てば送り直されて止まらない
    const retry = holdPreviewSession('retry-a');
    await tick();
    calls.at(-1).gate.reject(new Error('temporary'));
    await assert.rejects(retry.ready(), /temporary/);
    const secondWait = retry.ready();
    await tick();
    assert.deepEqual(calls.at(-1).ids, ['retry-a'], '前の宣言が失敗していたら、次の ready() で送り直す');
    calls.at(-1).gate.resolve();
    await secondWait;
    retry.release();
    await tick();
    calls.at(-1).gate.resolve();

    watch.dispose();
    t.ok('右パネルのページの会話を windows の枠へ宣言する（橋なし・二重表示・再接続・失敗後の送り直し）', true);
  }

  // ---- 別ホストの会話のページは、そのホストの口へ宣言する ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const H = 'h'.repeat(26);
    const calls = [];
    const watch = createWindowSessionWatch({ bridge: null, declare: async (ids, hostId) => { calls.push([hostId, [...ids]]); } });
    const far = holdPreviewSession('far', H);
    await tick();
    assert.deepEqual(calls, [[H, ['far']]], '別ホストの会話は手元へ宣言せず、そのホストの口へ宣言する');
    far.release();
    await tick();
    assert.deepEqual(calls.at(-1), [H, []], '閉じたらそのホストの枠を外す');
    watch.dispose();
    t.ok('別ホストのページの会話宣言はホストごと', true);
  }

  // ---- OS の窓が同じ会話を出している間は、右パネルの宣言を外しても枠は残る ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const declared = [];
    const bridge = { sessions: async () => ['a'], onSessions: () => () => {} };
    const watch = createWindowSessionWatch({ bridge, declare: async ids => { declared.push([...ids]); } });
    await tick();
    const before = declared.length;
    const hold = holdPreviewSession('a');
    hold.release();
    await tick();
    assert.deepEqual(declared, [['a']], '窓の一覧にある会話は、右パネル側の持ち分を外しても空で宣言し直さない');
    assert.equal(declared.length, before, '一覧が変わらない宣言は送り直さない');
    watch.dispose();
    t.ok('同じ会話を窓と右パネルで出しているとき、片方を閉じても宣言は残る', true);
  }

  // ---- 窓から右パネルへ戻している間は、戻す先の会話を windows の枠に残す（先に外すと、戻す開きがサーバーの関所で断られる） ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const declared = [];
    let onSessions = null, onReceive = null;
    const bridge = {
      open: async () => 'w1', panelStrip() {}, panelDrag() {}, panelDrop() {}, onPanelHot() {}, onPageRequest() {},
      sessions: async () => ['a'], onSessions: fn => { onSessions = fn; return () => { onSessions = null; }; },
      onReceive: fn => { onReceive = fn; return () => { onReceive = null; }; },
    };
    const watch = createWindowSessionWatch({ bridge, declare: async ids => { declared.push([...ids]); } });
    await tick();
    assert.deepEqual(declared, [['a']], '前提: 窓にある会話 a を宣言している');
    declared.length = 0;
    let finish = null;
    const restoring = new Promise(resolve => { finish = resolve; });
    const savedDocument = globalThis.document;
    const savedWindow = globalThis.window;
    globalThis.document = { createElement: fakeEl, createElementNS: fakeEl };
    globalThis.window = { addEventListener() {}, removeEventListener() {}, pleiadDesktop: { previewWindows: bridge } };
    let panel = null;
    try {
      panel = createPanelWindows({
        strip: fakeEl(), tabs: () => [], current: () => null, label,
        release: async () => {}, receive: async () => { await restoring; }, notify: () => {},
        host: globalThis.window,
      });
      onReceive({ url: 'http://127.0.0.1:8787/_pleiad/s/a/file?path=%2Fw%2Fa.md', title: 'a', sessionId: 'a' });
      onSessions([]);   // 窓を閉じた知らせ。右パネルへの開き直しはまだ終わっていない
      await tick();
      assert.deepEqual(declared, [], '開き直しが終わるまで、窓の一覧を空で宣言し直さない');
      finish();
      await tick(); await tick();
      assert.deepEqual(declared, [[]], '開き直しが終わってから枠を外す');
    } finally {
      panel?.dispose(); watch.dispose();
      globalThis.document = savedDocument;
      globalThis.window = savedWindow;
    }
    t.ok('窓から右パネルへ戻す間は windows の枠へ残し、終わってから外す', true);
  }

  // ---- 手元の口の ready のたびに windows の枠を宣言し直す。ワークスペースの切り替えで新しい接続になったとき（右パネルのつなぎ直しを飛ばす道）も ----
  {
    const { app } = await import('../../web/client-app.mjs');
    const saved = { ...app };
    const previous = globalThis.addEventListener;
    const win = globalThis.window;
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const pagehide = [];
    try {
      const requests = [];
      let onFrame = null;
      const previewWindows = { sessions: async () => ['w1'], onSessions: () => () => {} };
      globalThis.window = { pleiadDesktop: { previewWindows } };
      globalThis.addEventListener = (type, fn) => { if (type === 'pagehide') pagehide.push(fn); };
      const { wireHosts } = await import('../../web/client-wire/hosts.mjs');
      const transport = { helloHostId: 'local', subscribe: fn => { onFrame = fn; return () => {}; },
        request: async (command, args) => { requests.push([command, args]); return {}; } };
      Object.assign(app, { transport, requestHost: async () => ({}), taskIndex: { reconnect() {} }, state: { current: 's1', work: {} } });
      wireHosts({ protocolVersion: 4 });
      const windows = () => requests.filter(([command, args]) => command === 'watchSession' && args?.slot === 'windows').map(([, args]) => args.sessionIds);
      await tick();
      requests.length = 0;
      onFrame({ kind: 'ready', protocolVersion: 4 });
      await tick();
      assert.deepEqual(windows(), [['w1']], 'つないだ接続へ、窓のタブの会話を宣言する');
      requests.length = 0;
      onFrame({ kind: 'ready', protocolVersion: 4, workspaceSwitch: { workspaceId: 'w-b' } });
      await tick();
      assert.deepEqual(windows(), [['w1']], 'ワークスペースを切り替えて新しくつないだ接続へも、宣言し直す');
      requests.length = 0;
      onFrame({ kind: 'ready', protocolVersion: 4, workspaceSwitch: { workspaceId: 'w-a' } });
      await tick();
      assert.deepEqual(windows(), [['w1']], '元のワークスペースへ戻ったときも、宣言し直す');
      for (const fn of pagehide.splice(0)) fn({ persisted: false });
      t.ok('手元の口の ready のたびに（ワークスペースの切り替えを含め）windows の枠を宣言し直す', true);

      // 別ホストの宣言: 開いていない口は開かずに NO_HOST、口が開いて ready になったら command('watchSession') で送り直す（invoke の request ではない）
      const H = 'h'.repeat(26);
      const remoteCommands = [], remoteInvokes = [];
      let notifyPeer = null;
      const peer = {
        ready: null,
        generation: 1,
        subscribe: () => () => {},
        request: async (command, args) => {
          if (command === 'invoke') remoteInvokes.push([args?.op, args?.args]);
          else remoteCommands.push([command, args]);
          return {};
        },
        close() {},
      };
      for (const k of Object.keys(app)) delete app[k];
      Object.assign(app, {
        transport: { helloHostId: 'o'.repeat(26), subscribe: () => () => {}, request: async () => ({}) },
        plusHost: {
          status: { state: 'ready', host: { id: 'o'.repeat(26), kind: 'cloud' } },
          hosts: [{ id: H, kind: 'pc' }],
          subscribeStatus: () => () => {},
          openConnection: (_id, { onState }) => { notifyPeer = onState; return peer; },
        },
        requestHost: async () => ({}),
        taskIndex: { reconnect() {} },
        state: { current: 's1', work: {} },
      });
      globalThis.window = { pleiadDesktop: { previewWindows: { sessions: async () => [], onSessions: () => () => {} } } };
      wireHosts({ protocolVersion: 4 });
      const holdFar = holdPreviewSession('far-1', H);
      await assert.rejects(holdFar.ready(), /NO_HOST|window sessions/, '開いていない別ホストには NO_HOST で失敗し、口を勝手に開かない');
      assert.equal(app.hostConnections.openHosts().includes(H), false, '宣言のためだけに別ホストの口を開かない');
      app.hostConnections.hostConnection(H);
      notifyPeer({ state: 'ready' });
      await holdFar.ready();
      const farWindows = remoteCommands.filter(([command, args]) => command === 'watchSession' && args?.slot === 'windows').map(([, args]) => args.sessionIds);
      assert.deepEqual(farWindows, [['far-1']], '口が開いて ready になったら、そのホストへ command(watchSession) で送り直す');
      assert.equal(remoteInvokes.some(([op]) => op === 'watchSession'), false, 'watchSession を invoke の op として送らない');
      holdFar.release();
      await tick();
      const afterRelease = remoteCommands.filter(([command, args]) => command === 'watchSession' && args?.slot === 'windows').map(([, args]) => args.sessionIds);
      assert.deepEqual(afterRelease.at(-1), [], '閉じたら別ホストの windows の枠からも外す');
      t.ok('別ホストの宣言は口が開いたときに command(watchSession) で送り直し、閉じたら外す', true);
    } finally {
      for (const fn of pagehide.splice(0)) fn({ persisted: false });
      for (const k of Object.keys(app)) delete app[k];
      Object.assign(app, saved);
      if (previous === undefined) delete globalThis.addEventListener;
      else globalThis.addEventListener = previous;
      if (win === undefined) delete globalThis.window;
      else globalThis.window = win;
    }
  }

  // ---- 別ホストの会話のページ ----
  {
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const H = 'h'.repeat(26), OWN = 'o'.repeat(26), origin = 'http://127.0.0.1:7499';
    const hostOf = id => (id === 'far' ? H : null);
    const tab = (url, sessionId) => ({ local: true, url, title: 'A', sessionId });
    assert.deepEqual(windowTab(tab(`${origin}/_pleiad/s/far/file?path=a.md#L2`, 'far'), label, { hostOf, originOf: () => origin }),
      { url: '/_pleiad/s/far/file?path=a.md#L2', title: 'A', sessionId: 'far', hostId: H }, '行き先は言わず、パスとホストだけを渡す');
    assert.equal(windowTab(tab('http://vabc.localhost:41501/viz/x/i.html', 'far'), label, { hostOf, originOf: () => origin }).url, 'http://vabc.localhost:41501/viz/x/i.html');
    assert.deepEqual(windowTab(tab(`${origin}/_pleiad/s/near/file?path=a.md`, 'near'), label, { hostOf, originOf: () => origin }),
      { url: `${origin}/_pleiad/s/near/file?path=a.md`, title: 'A', sessionId: 'near' }, '手元の会話は今までの形のまま');
    t.ok('別ホストの会話のページは、ホストとパスだけを窓へ渡す', true);

    let listener = null;
    const declared = [];
    const bridge = { sessions: async () => ['near', { hostId: H, sessionId: 'far' }, { hostId: 'bad', sessionId: 'x' }], onSessions: fn => { listener = fn; return () => {}; } };
    const watch = createWindowSessionWatch({ bridge, declare: async (ids, hostId) => { declared.push([hostId, ids]); } });
    await tick();
    assert.deepEqual(declared.splice(0), [[null, ['near']], [H, ['far']]], '会話はそのホストの口へ宣言する（形の違うホストは捨てる）');
    watch.reconnected(H);
    await tick();
    assert.deepEqual(declared.splice(0), [[H, ['far']]], 'つなぎ直したホストにだけ送り直す');
    listener([]);
    assert.deepEqual(declared.splice(0), [[null, []], [H, []]], '窓のタブが無くなったら、どちらも外す');
    watch.dispose();
    t.ok('窓のタブの会話を、ホストごとにそのホストの口へ宣言する', true);

    const seen = [];
    const page = createWindowPage({ pageRequest: async (request, scope) => { seen.push(scope); return 'ok'; } });
    await page({ kind: 'request', tabId: 't1', sessionId: 'far', hostId: H, request: { type: 'use-text', text: 'x', sessionId: 'far', requestId: 'r' } }, 'w1', () => {});
    assert.equal(seen[0].hostId, H, '頼みを処理する所まで、ページのホストを渡す');
    const asked = [];
    const handle = createPageRequestHandler({
      operations: { files: {}, git: (op, at) => {
        assert.equal(op, 'gitWorktrees');
        assert.deepEqual(at, { sessionId: 'far', hostId: H });
        return { worktrees: { rows: [{ leftover: { id: 'tree', mergeSessionId: 'far2' } }] } };
      } }, currentSession: () => 'far', hostOfSession: id => (id === 'far' || id === 'far2' ? H : OWN),
      useText: text => asked.push(['text', text]), worktrees: {
        ask: (row, host) => { asked.push(['ask', row.mergeSessionId, host]); return { sessionId: row.mergeSessionId, messageId: 'sent', hostId: host }; },
        unask: ask => { asked.push(['unask', ask.sessionId, ask.hostId]); return true; },
      },
    });
    assert.equal(await handle({ type: 'use-text', text: 'x' }, { sessionId: 'far', hostId: H }), true);
    await assert.rejects(handle({ type: 'use-text', text: 'x' }, { sessionId: 'near', hostId: H }), /unavailable/, '別ホストのページは、手元の会話を名乗れない');
    await assert.rejects(handle({ type: 'worktree', action: 'ask', row: { mergeSessionId: 'near' } }, { sessionId: 'far', hostId: H }), /unavailable/, '手元の会話へ頼みを送らせない');
    assert.equal(await handle({ type: 'worktree', action: 'unask', ask: { sessionId: 'near', messageId: 'm' } }, { sessionId: 'far', hostId: H }), false);
    const receipt = await handle({ type: 'worktree', action: 'ask', row: { id: 'tree', mergeSessionId: 'near' } }, { sessionId: 'far', hostId: H });
    assert.equal(await handle({ type: 'worktree', action: 'unask', ask: { ...receipt, sessionId: 'near' } }, { sessionId: 'far', hostId: H }), true);
    assert.deepEqual(asked, [['text', 'x'], ['ask', 'far2', H], ['unask', 'far2', H]]);
    t.ok('別ホストのページの頼みは、そのホストの会話にだけ効く', true);

    setOwnHostSource(() => OWN);
    try {
      const caps = { pages: 7499, isolated: 7520 };
      assert.equal(pageCapsForHost(caps, OWN), caps);
      const far = pageCapsForHost(caps, H);
      assert.equal(far.pages, false, '右パネルには埋め込めない');
      assert.equal(pageWindowAllowed(far), true, '窓では開ける');
      assert.equal(pageWindowAllowed(caps), true);
      assert.equal(pageWindowAllowed(pageCapsForHost({ isolated: 1 }, H)), false, 'ページの口を持たない古いホストでは開かない');
      assert.equal(pageWindowAllowed(null), false);
      t.ok('「右パネルに埋め込める」と「窓で開ける」を分ける', true);

      const bundle = { hash: 'a'.repeat(64), entry: 'index.html' };
      configureIsolatedOrigin({ port: 7520 });
      configureHostIsolatedOrigins(id => (id === H ? { port: 41501 } : null));
      const portOf = hostId => { const url = isolatedVisualizationUrl(bundle, { hostId }); return url && new URL(url).port; };
      assert.deepEqual([portOf(null), portOf(OWN), portOf(H), portOf('z'.repeat(26))], ['7520', '7520', '41501', null], '束は記録の持ち主のホストのポートから読む');
      t.ok('可視化の束を、記録の持ち主のホストから読む', true);
    } finally { setOwnHostSource(null); configureIsolatedOrigin(null); configureHostIsolatedOrigins(null); }
  }
}
