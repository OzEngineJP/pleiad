import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPreviewWindows } from '../../desktop/preview-windows.cjs';
import { MERMAID_SOURCE_MAX } from '../../web/page-request.mjs';

export const name = 'preview-windows';
export const title = 'プレビューの窓: ピンの決まり・先に作る窓・タブの移動・窓の重ね合わせ';

const ORIGIN = 'http://127.0.0.1:7499';
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

function setup({ platform = 'win32' } = {}) {
  let clock = 0;
  const wins = [];
  const raised = [];   // moveTop の順
  const timers = [];
  const ipc = { on: new Map(), handle: new Map() };
  const ipcMain = { on: (ch, fn) => ipc.on.set(ch, fn), handle: (ch, fn) => ipc.handle.set(ch, fn) };
  class FakeContents extends EventEmitter {
    constructor() { super(); this.sent = []; this.destroyed = false; }
    send(channel, payload) { this.sent.push({ channel, payload }); }
    isDestroyed() { return this.destroyed; }
    setWindowOpenHandler() {} loadURL() { return Promise.resolve(); } getZoomFactor() { return 1; }
  }
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options; this.webContents = new FakeContents(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.parent = undefined; this.opacity = 1; this.visible = false; this.destroyed = false; this.focused = 0; this.contentView = { children: [], addChildView: v => this.contentView.children.push(v), removeChildView: v => { this.contentView.children = this.contentView.children.filter(x => x !== v); } };
      wins.push(this);
    }
    isDestroyed() { return this.destroyed; } isMinimized() { return this.minimized === true; } isVisible() { return this.visible; }
    show() { this.visible = true; } focus() { this.focused++; } removeMenu() {}
    hide() { this.visible = false; this.emit('hide'); } showInactive() { this.visible = true; this.inactive = (this.inactive ?? 0) + 1; }
    minimize() { this.minimized = true; this.emit('minimize'); } restore() { this.minimized = false; this.emit('restore'); }
    getBounds() { return { ...this.bounds }; } getContentBounds() { return { ...this.bounds }; } setBounds(b) { this.bounds = { ...b }; }
    setParentWindow(parent) { this.parent = parent; } setOpacity(v) { this.opacity = v; } moveTop() { raised.push(this); }
    close() { if (this.destroyed) return; this.destroyed = true; this.webContents.destroyed = true; this.emit('closed'); }
    destroy() { this.close(); }
    isMaximized() { return this.maximized === true; }
    maximize() { this.maximized = true; this.emit('maximize'); }
    unmaximize() { this.maximized = false; this.emit('unmaximize'); }
  }
  class FakeView { constructor() { this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, loadURL: () => Promise.resolve(), close() {} }); this.visible = false; } setVisible(v) { this.visible = v; } setBounds(b) { this.bounds = b; } }
  const metas = new WeakMap();
  const trust = { register: (win, meta) => metas.set(win, meta), update() {}, find: (event, kinds) => { const meta = event.sender && metas.get(event.sender); return meta && kinds.includes(meta.kind) ? meta : null; } };
  const mainWin = new FakeWindow({ x: 100, y: 50, width: 1000, height: 800 });
  mainWin.visible = true; wins.length = 0;
  metas.set(mainWin, { kind: 'local' });
  const cursor = { x: 0, y: 0 };
  const manager = createPreviewWindows({
    BrowserWindow: FakeWindow, WebContentsView: FakeView, ipcMain, nativeTheme: { shouldUseDarkColors: false }, trust,
    session: { fromPartition: p => ({ partition: p }) },
    screen: { getDisplayMatching: () => ({ workArea: AREA }), getDisplayNearestPoint: () => ({ workArea: AREA }), getCursorScreenPoint: () => ({ ...cursor }) },
    getMain: () => mainWin, origin: () => ORIGIN, external() {}, icon: 'i', platform, log() {},
    remoteOrigin: id => id === 'h1' ? 'https://relay.example' : null, partitionFor: id => `persist:remote-${id}`,
    setTimeout: (fn, ms) => { const t = { fn, ms, at: clock + ms }; timers.push(t); return t; }, clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn, ms) => { const t = { fn, ms, every: true, at: clock + ms }; timers.push(t); return t; }, clearInterval: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    now: () => clock,
  });
  manager.attach();
  const advance = ms => {
    const end = clock + ms;
    for (;;) {
      const next = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      clock = next.at;
      if (next.every) next.at += next.ms; else timers.splice(timers.indexOf(next), 1);
      next.fn();
    }
    clock = end;
  };
  const from = win => ({ sender: win });
  const fire = (win, channel, ...args) => ipc.on.get(channel)(from(win), ...args);
  /** 窓の画面が立ち上がって帯の位置を知らせた状態にする */
  const boot = (win, { stripRect = { x: 0, y: 0, width: 600, height: 42 }, tabRects = [] } = {}) => {
    fire(win, 'pleiad:preview-ready');
    fire(win, 'pleiad:preview-strip', { rect: stripRect, tabs: tabRects });
  };
  const sentOf = (win, channel) => win.webContents.sent.filter(x => x.channel === channel).map(x => x.payload);
  return { manager, wins, raised, mainWin, advance, fire, boot, sentOf, ipc, cursor, from, now: () => clock, setClock: v => { clock = v; } };
}

const tab = (n, extra = {}) => ({ url: `${ORIGIN}/p${n}.html`, title: `T${n}`, ...extra });

export default async function(t) {
  // ---- 先に作る窓（prewarm） ----
  {
    const s = setup();
    s.manager.start();
    assert.equal(s.wins.length, 1, '始めると隠した窓が 1 枚できる');
    assert.equal(s.wins[0].visible, false); assert.ok(s.wins[0].options.show === false);
    const id = s.manager.open({ tabs: [tab(1)], pinned: true });
    assert.ok(id); assert.equal(s.wins.length, 1, '開くときは先に作った窓を使う');
    assert.equal(s.wins[0].parent, s.mainWin, 'ピンは主の窓を親にする');
    s.advance(200);
    assert.equal(s.wins.length, 2, '使ったら次の 1 枚を裏で作る');
    assert.equal(s.wins[1].visible, false);
    const second = s.manager.open({ tabs: [tab(2)], pinned: true });
    assert.notEqual(second, id); assert.equal(s.wins.length, 2);
    t.ok('隠した窓を 1 枚先に作り、使うと次を裏で作る', true);
  }

  // ---- ピンの決まり ----
  {
    const s = setup();
    s.manager.start();
    const a = s.manager.open({ tabs: [tab(1)], pinned: false });
    const winA = s.wins[0];
    assert.equal(winA.parent ?? null, null, 'ピン無しは親なし（主の窓を押せば後ろへ回る）');
    s.fire(winA, 'pleiad:preview-ready'); s.fire(winA, 'pleiad:preview-rendered'); s.advance(10);
    assert.equal(winA.visible, true);
    const again = s.manager.open({ tabs: [tab(2)], pinned: false });
    assert.equal(again, a, 'ピン無しの窓は 1 枚だけ。次のサムネイルは同じ窓のタブになる');
    assert.equal(s.manager.entries.get(a).tabs.length, 2);
    // 窓で開く（ピン付き）は別の窓
    const b = s.manager.open({ tabs: [tab(3)], pinned: true });
    assert.notEqual(b, a); assert.equal(s.manager.entries.get(b).pinned, true); assert.equal(s.manager.entries.get(a).pinned, false);
    // ピン無しにする窓がほかのピン無しを押し出す
    const entryB = s.manager.entries.get(b); entryB.shown = true;
    s.fire(s.wins.find(w => w === entryB.win), 'pleiad:preview-pin', false);
    assert.equal(entryB.pinned, false); assert.equal(s.manager.entries.get(a).pinned, true, '前のピン無しはピンになる');
    assert.equal(entryB.win.parent, null);
    assert.deepEqual(sentOf(s, entryB.win).slice(-1), [false]);
    // 同じ URL は前に出すだけ
    const n = entryB.tabs.length;
    s.manager.open({ tabs: [tab(3)], pinned: false });
    assert.equal(entryB.tabs.length, n, '同じ URL のタブは増やさない');
    t.ok('ピン無しは 1 枚だけ・ピンは主の窓の前だけ（親）・ピンを外すと前のピン無しがピンに', true);
  }
  function sentOf(s, win) { return s.sentOf(win, 'pleiad:preview-pinned'); }

  // ---- 共通のプレビューの最大化（中の画面から）: OS の最大化と同じ状態を反転し、窓の画面へ知らせる ----
  {
    const s = setup();
    s.manager.start();
    s.manager.open({ tabs: [tab(1)], pinned: false });
    const win = s.wins[0];
    s.fire(win, 'pleiad:preview-ready');
    assert.deepEqual(s.sentOf(win, 'pleiad:preview-maximized').slice(-1), [false], '立ち上がりで今の最大化の状態を届ける');
    s.fire(win, 'pleiad:preview-maximize');
    assert.equal(win.maximized, true); assert.deepEqual(s.sentOf(win, 'pleiad:preview-maximized').slice(-1), [true]);
    s.fire(win, 'pleiad:preview-maximize');
    assert.equal(win.maximized, false); assert.deepEqual(s.sentOf(win, 'pleiad:preview-maximized').slice(-1), [false]);
    s.fire(s.mainWin, 'pleiad:preview-maximize');
    assert.ok(!s.mainWin.maximized, '窓でない画面からの最大化は受けない');
    t.ok('共通のプレビューの最大化は OS の最大化を反転し、窓の画面へ状態を返す', true);
  }

  // ---- 開く: 検査 ----
  {
    const s = setup();
    assert.equal(s.manager.open({ tabs: [{ url: 'https://example.com/' }] }), null, '外のサイトは開かない');
    assert.equal(s.manager.open({ tabs: [] }), null);
    assert.equal(s.manager.open({ tabs: 'x' }), null);
    const view = { kind: 'view', url: 'https://relay.example/a', partition: 'persist:remote-h1', hostId: 'h1' };
    assert.ok(s.manager.open({ tabs: [view], pinned: true }), 'リモートの接続が開いていれば view を入れられる');
    assert.equal(s.manager.open({ tabs: [{ ...view, url: 'https://evil.example/a' }], pinned: true }), null, '行き先がそのリレーの origin でなければ断る');
    assert.equal(s.manager.open({ tabs: [{ ...view, hostId: 'h2', partition: 'persist:remote-h2' }], pinned: true }), null, '接続の窓が無いホストは断る');
    assert.equal(s.manager.open({ tabs: [{ ...view, partition: 'persist:remote-h9' }], pinned: true }), null, 'partition がホストと合わなければ断る');
    t.ok('開く入口の検査（外のサイト・リモートの partition と origin）', true);
  }

  // ---- IPC は信用した窓からだけ ----
  {
    const s = setup();
    const stranger = new EventEmitter();
    await assert.rejects(async () => s.ipc.handle.get('pleiad:preview-open')({ sender: stranger }, { tabs: [tab(1)] }), /Invalid sender/);
    await assert.rejects(async () => s.ipc.handle.get('pleiad:preview-open')({ sender: s.wins[0] ?? new EventEmitter() }, { tabs: [tab(1)] }));
    const id = await s.ipc.handle.get('pleiad:preview-open')({ sender: s.mainWin }, { tabs: [tab(1)], pinned: true });
    assert.ok(id, '主の画面からは開ける');
    // 窓の画面は、ほかの窓のタブを触れない
    const winA = s.wins[0];
    s.fire(winA, 'pleiad:preview-close');
    assert.equal(winA.destroyed, true);
    t.ok('信用した主の画面からだけ開ける', true);
  }

  // ---- 窓の中のページの頼み: 窓 → 主の画面、返事・メニューは 主の画面 → その窓だけ ----
  {
    const s = setup();
    s.manager.start();
    const id = s.manager.open({ tabs: [tab(1, { sessionId: 's1' }), tab(2)], pinned: true });
    const winA = s.manager.entries.get(id).win;
    s.fire(winA, 'pleiad:preview-ready');
    const tabId = s.manager.entries.get(id).tabs[0].id, bareId = s.manager.entries.get(id).tabs[1].id;
    const relayed = () => s.sentOf(s.mainWin, 'pleiad:preview-page-request');
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'jump', sessionId: 's1', event: {} } });
    assert.equal(relayed().length, 1, '窓のページの頼みは主の画面へ届く');
    assert.equal(relayed()[0].windowId, id); assert.equal(relayed()[0].sessionId, 's1'); assert.equal(relayed()[0].tabId, tabId);
    // 検査で落ちるものは届かない
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'jump', sessionId: 'other' } });
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'bogus', sessionId: 's1' } });
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId: bareId, request: { type: 'jump', sessionId: 's1' } });
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId: 'nope', request: { type: 'jump', sessionId: 's1' } });
    s.fire(winA, 'pleiad:preview-page', null);
    assert.equal(relayed().length, 1, '壊れた頼み・会話の違う頼み・会話の分からないタブの頼みは捨てる');
    // 窓でない送り手（主の画面・知らない相手）からは受けない
    s.fire(s.mainWin, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'jump', sessionId: 's1' } });
    s.fire(new EventEmitter(), 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'jump', sessionId: 's1' } });
    assert.equal(relayed().length, 1);
    s.fire(winA, 'pleiad:preview-page', { kind: 'menu-pick', menuId: 'm1', index: 0 });
    assert.equal(relayed().length, 2); assert.equal(relayed()[1].kind, 'menu-pick');
    // Mermaid の頼み（B2）も右パネルと同じ pageRequestOf を通って主の画面へ届く。原文が無い・長すぎるものは捨てる
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'mermaid', sessionId: 's1', source: 'graph TD; A-->B', requestId: 'm1' } });
    assert.equal(relayed().length, 3, 'Mermaid の頼みも窓から主の画面へ届く');
    assert.equal(relayed()[2].request.type, 'mermaid'); assert.equal(relayed()[2].request.source, 'graph TD; A-->B');
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'mermaid', sessionId: 's1', requestId: 'm2' } });
    s.fire(winA, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'mermaid', sessionId: 's1', source: 'x'.repeat(MERMAID_SOURCE_MAX + 1), requestId: 'm3' } });
    assert.equal(relayed().length, 3, '原文の無い・上限を超える Mermaid の頼みは捨てる');
    // 返事・メニューは主の画面からだけ、その窓へ
    const back = () => s.sentOf(winA, 'pleiad:preview-page-reply');
    s.fire(s.mainWin, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r1', ok: true, result: 1 } });
    assert.equal(back().length, 1); assert.equal(back()[0].requestId, 'r1');
    s.fire(s.mainWin, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'menu', menuId: 'm2', x: 5, y: 6, items: [{ label: 'a' }] } });
    assert.equal(back().length, 2);
    s.fire(winA, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r2', ok: true } });   // 窓から自分へは偽装できない
    s.fire(s.mainWin, 'pleiad:preview-page-reply', { windowId: 'nope', message: { kind: 'reply', tabId, requestId: 'r3', ok: true } });
    s.fire(s.mainWin, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId: 'nope', requestId: 'r4', ok: true } });
    assert.equal(back().length, 2);
    t.ok('窓の中のページの頼みを主の画面へ渡し、返事とメニューをその窓へ返す', true);
  }

  // ---- AI のブラウザーのタブ（chrome）: 窓 ⇄ 主の画面の中継、閉じたら右パネルへ戻す（移動であって複製ではない） ----
  {
    const s = setup();
    s.manager.start();
    const chrome = { kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's1', target: 't1' };
    const id = s.manager.open({ tabs: [chrome, tab(1)], pinned: true });
    assert.ok(id, 'AI のブラウザーのタブは外のサイトの URL でも開ける（読み込まず、見出しに出すだけ）');
    const entry = s.manager.entries.get(id), winA = entry.win;
    s.fire(winA, 'pleiad:preview-ready');
    const chromeId = entry.tabs.find(t => t.kind === 'chrome').id, frameId = entry.tabs.find(t => t.kind === 'frame').id;
    assert.equal(s.manager.open({ tabs: [chrome], pinned: true }), id, '同じ会話の 2 つ目は作らず、前の窓を前に出す');
    assert.equal(entry.tabs.filter(t => t.kind === 'chrome').length, 1);
    // 窓 → 主の画面
    const requests = () => s.sentOf(s.mainWin, 'pleiad:preview-chrome-request');
    s.fire(winA, 'pleiad:preview-chrome', { tabId: chromeId, method: 'input', args: { input: { type: 'tap', x: 1, y: 2 } }, reqId: 'r1', sessionId: 'forged' });
    assert.deepEqual(requests(), [{ windowId: id, tabId: chromeId, sessionId: 's1', method: 'input', args: { input: { type: 'tap', x: 1, y: 2 } }, reqId: 'r1' }], '入力は主の画面へ。会話の印は main の記録');
    s.fire(winA, 'pleiad:preview-chrome', { tabId: frameId, method: 'input', args: {} });
    s.fire(winA, 'pleiad:preview-chrome', { tabId: chromeId, method: 'evaluate', args: {} });
    s.fire(s.mainWin, 'pleiad:preview-chrome', { tabId: chromeId, method: 'input', args: {} });
    assert.equal(requests().length, 1, 'ファイルのタブ・知らない頼み・窓でない送り手は渡さない');
    // 主の画面 → 窓（その会話のタブを持つ窓へだけ）
    const toWindow = () => s.sentOf(winA, 'pleiad:preview-chrome');
    s.fire(s.mainWin, 'pleiad:preview-chrome-send', { sessionId: 's1', message: { type: 'frame', seq: 3, data: 'AAA' } });
    assert.deepEqual(toWindow(), [{ tabId: chromeId, message: { type: 'frame', seq: 3, data: 'AAA' } }], '映像の 1 枚が窓のタブへ届く');
    s.fire(s.mainWin, 'pleiad:preview-chrome-send', { sessionId: 's2', message: { type: 'frame', seq: 3, data: 'A' } });
    s.fire(s.mainWin, 'pleiad:preview-chrome-send', { sessionId: 's1', message: { type: 'eval', code: 'x' } });
    s.fire(winA, 'pleiad:preview-chrome-send', { sessionId: 's1', message: { type: 'frame', seq: 4, data: 'A' } });
    assert.equal(toWindow().length, 1, 'ほかの会話・知らない種類・窓からの偽装は届かない');
    s.fire(s.mainWin, 'pleiad:preview-chrome-sync');
    assert.deepEqual(toWindow().at(-1), { tabId: chromeId, message: { type: 'restart' } }, '主の画面が読み直したら映し直しを頼む');
    // ✕ で閉じる: 右パネルへ戻す
    const received = () => s.sentOf(s.mainWin, 'pleiad:preview-receive');
    s.fire(winA, 'pleiad:preview-tab-closed', chromeId);
    assert.deepEqual(received(), [{ url: 'https://example.com/', title: 'Example', sessionId: 's1', kind: 'chrome' }], '✕ は会話の Chrome を閉じず右パネルへ戻す');
    assert.equal(winA.destroyed, false, 'ほかのタブがあれば窓は残る');
    t.ok('AI のブラウザーのタブ: 頼みと映像を中継し、✕ で右パネルへ戻す', true);

    // 窓ごと閉じる: 右パネルへ戻す。右パネルが開き直したら外す（知らせは返さない）
    const b = s.manager.open({ tabs: [{ ...chrome, sessionId: 's2' }], pinned: true });
    const winB = s.manager.entries.get(b).win;
    winB.close();
    assert.deepEqual(received().at(-1), { url: 'https://example.com/', title: 'Example', sessionId: 's2', kind: 'chrome' }, '窓を閉じたら右パネルへ戻す');
    const c = s.manager.open({ tabs: [{ ...chrome, sessionId: 's3' }, tab(2)], pinned: true });
    const before = received().length;
    s.fire(s.mainWin, 'pleiad:preview-chrome-drop', { sessionId: 's3' });
    assert.equal(s.manager.entries.get(c).tabs.some(t => t.kind === 'chrome'), false, '右パネルが開き直したら窓のタブを外す');
    assert.equal(received().length, before, '外すときは右パネルへ知らせない（移動）');
    s.fire(s.manager.entries.get(c).win, 'pleiad:preview-chrome-drop', { sessionId: 's1' });
    // 右パネルに入れる
    const d = s.manager.open({ tabs: [{ ...chrome, sessionId: 's4' }], pinned: true });
    s.fire(s.manager.entries.get(d).win, 'pleiad:preview-to-panel', s.manager.entries.get(d).tabs[0].id);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received().filter(r => r.sessionId === 's4'), [{ url: 'https://example.com/', title: 'Example', sessionId: 's4', kind: 'chrome' }], '「右パネルに入れる」で 1 度だけ戻す');
    // アプリを閉じるときは戻さない
    const e = s.manager.open({ tabs: [{ ...chrome, sessionId: 's5' }], pinned: true });
    assert.ok(e);
    s.manager.closeAll();
    assert.equal(received().some(r => r.sessionId === 's5'), false, 'アプリの終わりには右パネルへ戻さない');
    t.ok('AI のブラウザーのタブ: 窓を閉じる・右パネルに入れるで戻し、右パネルが開き直したら外す', true);
  }

  // ---- 主の画面のページのタブ: 窓を閉じても右パネルへ戻さない。タブの ✕ とアプリの終了でも戻さない ----
  {
    const s = setup();
    const page = (n, sessionId) => ({ url: `${ORIGIN}/p${n}.html`, title: `P${n}`, sessionId });
    const chrome = { kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's9', target: 't9' };
    const received = () => s.sentOf(s.mainWin, 'pleiad:preview-receive');
    const a = s.manager.open({ tabs: [page(1, 's1'), page(4, 's4'), chrome], pinned: true });
    const ea = s.manager.entries.get(a);
    s.fire(ea.win, 'pleiad:preview-to-panel', ea.tabs[0].id);
    assert.deepEqual(received(), [{ url: `${ORIGIN}/p1.html`, title: 'P1', sessionId: 's1', kind: 'frame' }], '⋮「右パネルに入れる」はページのタブを持ち主の会話へ戻す');
    ea.win.close();
    assert.deepEqual(received(), [
      { url: `${ORIGIN}/p1.html`, title: 'P1', sessionId: 's1', kind: 'frame' },
      { url: 'https://example.com/', title: 'Example', sessionId: 's9', kind: 'chrome' },
    ], '窓を閉じたら残ったページのタブは戻さず、AI のブラウザーのタブだけを戻す');
    const b = s.manager.open({ tabs: [page(2, 's2')], pinned: true });
    const eb = s.manager.entries.get(b);
    s.fire(eb.win, 'pleiad:preview-tab-closed', eb.tabs[0].id);
    assert.equal(received().some(r => r.sessionId === 's2'), false, 'タブの ✕ は閉じるだけで右パネルへ戻さない');
    const c = s.manager.open({ tabs: [page(3, 's3')], pinned: true });
    assert.ok(c);
    s.manager.closeAll();
    assert.equal(received().some(r => r.sessionId === 's3'), false, 'アプリを閉じるときは戻さない');
    t.ok('主の画面のページのタブ: 窓を閉じても右パネルへ戻さない（AI のブラウザーのタブは戻す）', true);
  }

  // ---- 同じ URL でも種類の違うタブは別のタブ・既にある Chrome のタブはそちらの窓を前に出す ----
  {
    const s = setup();
    const sameUrl = `${ORIGIN}/p1.html`;
    const chrome = { kind: 'chrome', url: sameUrl, title: 'Example', sessionId: 's1', target: 't1' };
    const id = s.manager.open({ tabs: [chrome, { url: sameUrl, title: 'P1' }], pinned: true });
    const entry = s.manager.entries.get(id), winA = entry.win;
    assert.deepEqual(entry.tabs.map(t => t.kind).sort(), ['chrome', 'frame'], '同じ URL でも Chrome のタブとファイルのタブは別に開く');
    const s3 = setup();
    const id5 = s3.manager.open({ tabs: [chrome, { ...chrome, sessionId: 's2' }], pinned: true });
    assert.deepEqual(s3.manager.entries.get(id5).tabs.map(t => t.sessionId), ['s1', 's2'], '同じ URL でも会話が違う Chrome のタブは別に開く');
    const id2 = s.manager.open({ tabs: [{ url: sameUrl, title: 'P1' }, { url: sameUrl, title: 'P1' }], pinned: true });
    assert.equal(s.manager.entries.get(id2).tabs.length, 1, '同じ URL の同じ種類のタブは増やさない');
    const s2 = setup();
    const id3 = s2.manager.open({ tabs: [{ url: sameUrl, title: 'P1' }, chrome], pinned: true });
    assert.deepEqual(s2.manager.entries.get(id3).tabs.map(t => t.kind).sort(), ['chrome', 'frame'], '順番が逆でも同じ');
    // もうある AI のブラウザーのタブは、そちらの窓を前に出し、残りのタブだけを別の窓に開く
    const focused = winA.focused;
    const id4 = s.manager.open({ tabs: [chrome, tab(9)], pinned: true });
    assert.notEqual(id4, id);
    assert.ok(winA.focused > focused, 'もうある Chrome のタブの窓を前に出す');
    assert.equal(entry.tabs.filter(t => t.kind === 'chrome').length, 1);
    assert.deepEqual(s.manager.entries.get(id4).tabs.map(t => t.url), [`${ORIGIN}/p9.html`], '残りのタブは新しい窓へ');
    t.ok('同じ URL でも種類が違えば別のタブ・既にある Chrome のタブはそちらの窓を前に出す', true);
  }

  // ---- 主の画面が読み直したとき、窓に残っている AI のブラウザーのタブの会話を返す ----
  {
    const s = setup();
    s.manager.start();
    const chrome = { kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's1', target: 't1' };
    const a = s.manager.open({ tabs: [chrome, { ...chrome, sessionId: 's2' }, tab(1)], pinned: true });
    const winA = s.manager.entries.get(a).win;
    const held = win => s.ipc.handle.get('pleiad:preview-chrome-held')(s.from(win));
    assert.deepEqual(await held(s.mainWin), ['s1', 's2'], '窓に残っている会話の印を返す');
    assert.deepEqual(await held(winA), [], '主の画面以外には返さない');
    s.fire(s.mainWin, 'pleiad:preview-chrome-drop', { sessionId: 's1' });
    assert.deepEqual(await held(s.mainWin), ['s2'], '外したタブの会話は返さない');
    winA.close();
    assert.deepEqual(await held(s.mainWin), [], '閉じた窓のタブは返さない');
    t.ok('読み直した主の画面へ、窓に残っている AI のブラウザーのタブの会話を返す', true);
  }

  // ---- 窓のタブの会話の一覧: 主の画面がサーバーの windows の枠へ宣言する。タブの出し入れ・窓を閉じると知らせ直す ----
  {
    const s = setup();
    s.manager.start();
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const told = () => s.sentOf(s.mainWin, 'pleiad:preview-sessions');
    const list = win => s.ipc.handle.get('pleiad:preview-sessions')(s.from(win));
    const page = (n, sessionId) => ({ url: `${ORIGIN}/p${n}.html`, title: `P${n}`, sessionId });
    const chrome = { kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's3', target: 't1' };
    const a = s.manager.open({ tabs: [page(1, 's1'), page(2, 's1'), page(3, null)], pinned: true });
    const b = s.manager.open({ tabs: [page(4, 's2'), chrome], pinned: true });
    await settle();
    assert.deepEqual(told(), [['s1', 's2', 's3']], '窓を開いたら、タブの会話の一覧を 1 回にまとめて知らせる（会話の無いタブは数えない）');
    assert.deepEqual(await list(s.mainWin), ['s1', 's2', 's3'], '主の画面が聞けば今の一覧を返す');
    assert.deepEqual(await list(s.manager.entries.get(a).win), [], '主の画面以外には返さない');
    const ea = s.manager.entries.get(a);
    s.fire(ea.win, 'pleiad:preview-tab-closed', ea.tabs[0].id);
    await settle();
    assert.equal(told().length, 1, '同じ会話のタブがまだあれば知らせない');
    s.fire(ea.win, 'pleiad:preview-tab-closed', ea.tabs[0].id);
    await settle();
    assert.deepEqual(told().at(-1), ['s2', 's3'], 'その会話の最後のタブを閉じたら外す');
    s.manager.entries.get(b).win.close();
    await settle();
    assert.deepEqual(told().at(-1), [], '窓を閉じたら、その窓のタブの会話を外す');
    t.ok('窓のタブの会話の一覧を主の画面へ知らせる（開く・タブを閉じる・窓を閉じる）', true);
  }

  // ---- タブを窓から窓へ ----
  {
    const s = setup();
    const a = s.manager.open({ tabs: [tab(1), tab(2)], pinned: true });
    const b = s.manager.open({ tabs: [tab(3)], pinned: true });
    const ea = s.manager.entries.get(a), eb = s.manager.entries.get(b);
    for (const e of [ea, eb]) { e.shown = true; e.win.visible = true; }
    ea.win.bounds = { x: 0, y: 0, width: 600, height: 500 }; eb.win.bounds = { x: 700, y: 0, width: 600, height: 500 };
    s.boot(ea.win, { tabRects: [{ id: ea.tabs[0].id, rect: { x: 0, width: 100, y: 0, height: 42 } }, { id: ea.tabs[1].id, rect: { x: 100, width: 100, y: 0, height: 42 } }] });
    s.boot(eb.win, { tabRects: [{ id: eb.tabs[0].id, rect: { x: 0, width: 100, y: 0, height: 42 } }] });
    const moving = ea.tabs[0].id;
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'start', tabId: moving, screen: { x: 50, y: 20 } });
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'move', tabId: moving, screen: { x: 720, y: 20 } });
    assert.deepEqual(s.sentOf(eb.win, 'pleiad:preview-hot').slice(-1), [{ on: true, index: 0 }], '落とす先の窓に挿入位置を知らせる');
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'end', tabId: moving, screen: { x: 720, y: 20 } });
    await new Promise(r => setTimeout(r, 5));
    // capture の返事を待つので、返す
    const req = s.sentOf(ea.win, 'pleiad:preview-capture').at(-1);
    if (req) s.fire(ea.win, 'pleiad:preview-captured', { reqId: req.reqId, states: { [moving]: { scroll: 40 } } });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(eb.tabs.length, 2, '移した先にタブが増える'); assert.equal(ea.tabs.length, 1);
    const add = s.sentOf(eb.win, 'pleiad:preview-add-tab').at(-1);
    assert.deepEqual(add.state, { scroll: 40 }, 'スクロールなどの状態を引き継ぐ');
    assert.equal(add.index, 0, '落とした位置に入る');
    // 最後のタブを移すと元の窓が消える
    const last = ea.tabs[0].id;
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'start', tabId: last, screen: { x: 50, y: 20 } });
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'end', tabId: last, screen: { x: 760, y: 20 } });
    await new Promise(r => setTimeout(r, 5));
    const req2 = s.sentOf(ea.win, 'pleiad:preview-capture').at(-1);
    if (req2 && req2.ids.includes(last)) s.fire(ea.win, 'pleiad:preview-captured', { reqId: req2.reqId, states: {} });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(ea.win.destroyed, true, '空になった窓は閉じる'); assert.equal(eb.tabs.length, 3);
    t.ok('タブを別の窓へ: 挿入位置・状態の引き継ぎ・空になった窓を閉じる', true);
  }

  // ---- 状態の応えが無くても移せる（700ms で諦める） ----
  {
    const s = setup();
    const a = s.manager.open({ tabs: [tab(1), tab(2)], pinned: true });
    const b = s.manager.open({ tabs: [tab(3)], pinned: true });
    const ea = s.manager.entries.get(a), eb = s.manager.entries.get(b);
    for (const e of [ea, eb]) { e.shown = true; e.win.visible = true; }
    ea.win.bounds = { x: 0, y: 0, width: 600, height: 500 }; eb.win.bounds = { x: 700, y: 0, width: 600, height: 500 };
    s.boot(ea.win); s.boot(eb.win);
    const moved = s.manager._internals ? ea.tabs[0].id : null;
    const done = s.manager._internals.moveTabs(ea, [moved], eb, null);
    s.advance(800);
    assert.equal(await done, true); assert.equal(eb.tabs.length, 2);
    t.ok('画面が答えなくてもタブは移る', true);
  }

  // ---- 空き地に落とす: ピン付きの新しい窓 ----
  {
    const s = setup();
    s.manager.start();
    const a = s.manager.open({ tabs: [tab(1), tab(2)], pinned: true });
    const ea = s.manager.entries.get(a); ea.shown = true; ea.win.visible = true; ea.win.bounds = { x: 0, y: 0, width: 600, height: 500 };
    s.boot(ea.win);
    const first = ea.tabs[0].id;
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'start', tabId: first, screen: { x: 50, y: 20 } });
    s.fire(ea.win, 'pleiad:preview-drag', { phase: 'end', tabId: first, screen: { x: 1700, y: 900 } });
    await new Promise(r => setTimeout(r, 5));
    const req = s.sentOf(ea.win, 'pleiad:preview-capture').at(-1);
    if (req) s.fire(ea.win, 'pleiad:preview-captured', { reqId: req.reqId, states: {} });
    await new Promise(r => setTimeout(r, 5));
    const fresh = [...s.manager.entries.values()].find(e => e !== ea && e.tabs.length);
    assert.ok(fresh, '新しい窓ができる'); assert.equal(fresh.pinned, true); assert.equal(fresh.win.parent, s.mainWin);
    assert.ok(fresh.win.bounds.x + fresh.win.bounds.width <= AREA.width && fresh.win.bounds.y + fresh.win.bounds.height <= AREA.height, '作業領域に収まる');
    // タブが 1 枚だけなら、窓ごと動かしてピンを付ける
    const solo = fresh;
    solo.shown = true; solo.win.visible = true; s.boot(solo.win);
    s.manager._internals.setPinned(solo, false);
    s.fire(solo.win, 'pleiad:preview-drag', { phase: 'start', tabId: solo.tabs[0].id, screen: { x: 1700, y: 900 } });
    s.fire(solo.win, 'pleiad:preview-drag', { phase: 'end', tabId: solo.tabs[0].id, screen: { x: 300, y: 700 } });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(solo.pinned, true, '窓ごと動かしたらピンが付く');
    assert.equal(solo.win.destroyed, false);
    t.ok('空き地へ: ピン付きの窓を作る・作業領域に収める・1 枚なら窓ごと動かす', true);
  }

  // ---- 右パネルから窓へ・窓から右パネルへ ----
  {
    const s = setup();
    s.fire(s.mainWin, 'pleiad:preview-panel-strip', { x: 700, y: 0, width: 300, height: 42 });
    const dropped = await s.ipc.handle.get('pleiad:preview-panel-drop')(s.from(s.mainWin), { screen: { x: 1500, y: 700 }, tab: tab(1) });
    assert.deepEqual(dropped, { accepted: true }, '右パネルの外へ落とすと窓になる');
    const fresh = [...s.manager.entries.values()].at(-1);
    assert.equal(fresh.pinned, true); assert.equal(fresh.tabs.length, 1);
    const same = await s.ipc.handle.get('pleiad:preview-panel-drop')(s.from(s.mainWin), { screen: { x: 900, y: 60 }, tab: tab(2) });
    assert.deepEqual(same, { accepted: false }, '右パネルの帯の上なら動かさない');
    const bad = await s.ipc.handle.get('pleiad:preview-panel-drop')(s.from(s.mainWin), { screen: { x: 1500, y: 700 }, tab: { url: 'https://example.com/' } });
    assert.deepEqual(bad, { accepted: false }, '外のサイトのタブは窓にしない');
    // 窓 → 右パネル
    fresh.shown = true; fresh.win.visible = true; s.boot(fresh.win);
    s.fire(fresh.win, 'pleiad:preview-to-panel', fresh.tabs[0].id);
    await new Promise(r => setTimeout(r, 5));
    const got = s.sentOf(s.mainWin, 'pleiad:preview-receive').at(-1);
    assert.equal(got.url, `${ORIGIN}/p1.html`); assert.equal(fresh.win.destroyed, true, '最後のタブなら窓を閉じる');
    t.ok('右パネル⇄窓: 外へ落とすと窓・戻すと右パネルへ届く', true);
  }

  // ---- 窓ごと動かして別の窓の帯へ重ねる（Windows） ----
  {
    const s = setup();
    const a = s.manager.open({ tabs: [tab(1)], pinned: true });
    const b = s.manager.open({ tabs: [tab(2)], pinned: true });
    const ea = s.manager.entries.get(a), eb = s.manager.entries.get(b);
    for (const e of [ea, eb]) { e.shown = true; e.win.visible = true; }
    ea.win.bounds = { x: 0, y: 300, width: 600, height: 500 }; eb.win.bounds = { x: 700, y: 0, width: 600, height: 500 };
    s.boot(ea.win); s.boot(eb.win);
    ea.win.emit('will-move');
    assert.equal(ea.win.opacity, 0.55, '動かしている間は半透明');
    s.cursor.x = 900; s.cursor.y = 20;
    s.advance(40);
    assert.deepEqual(s.sentOf(eb.win, 'pleiad:preview-hot').slice(-1), [{ on: true, index: null }], '重なった窓の帯が光る');
    ea.win.emit('moved');
    await new Promise(r => setTimeout(r, 5));
    const req = s.sentOf(ea.win, 'pleiad:preview-capture').at(-1);
    if (req) s.fire(ea.win, 'pleiad:preview-captured', { reqId: req.reqId, states: {} });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(eb.tabs.length, 2, '離すとタブが入る'); assert.equal(ea.win.destroyed, true, '動かした窓は消える');
    t.ok('窓ごと動かして別の窓の帯へ重ねるとタブがまとまる（Windows）', true);

    // 空き地で離せば何も起きない
    const c = s.manager.open({ tabs: [tab(5)], pinned: true });
    const ec = s.manager.entries.get(c); ec.shown = true; ec.win.visible = true; ec.win.bounds = { x: 0, y: 300, width: 600, height: 500 }; s.boot(ec.win);
    ec.win.emit('will-move'); s.cursor.x = 1800; s.cursor.y = 900; s.advance(40); ec.win.emit('moved');
    assert.equal(ec.win.destroyed, false); assert.equal(ec.win.opacity, 1, '離したら元の濃さに戻る');
  }

  // ---- 同じ操作が Mac でも通る（moved が続けて来て、止まったら離したとみなす） ----
  {
    const s = setup({ platform: 'darwin' });
    const a = s.manager.open({ tabs: [tab(1)], pinned: true });
    const b = s.manager.open({ tabs: [tab(2)], pinned: true });
    const ea = s.manager.entries.get(a), eb = s.manager.entries.get(b);
    for (const e of [ea, eb]) { e.shown = true; e.win.visible = true; }
    ea.win.bounds = { x: 0, y: 300, width: 600, height: 500 }; eb.win.bounds = { x: 700, y: 0, width: 600, height: 500 };
    s.boot(ea.win); s.boot(eb.win);
    s.cursor.x = 900; s.cursor.y = 20;
    for (let i = 0; i < 10; i++) { ea.win.emit('moved'); s.advance(16); }
    assert.equal(eb.tabs.length, 1, '動いている間はまだ重ねない');
    assert.equal(ea.win.destroyed, false);
    s.advance(300);
    await new Promise(r => setTimeout(r, 5));
    const req = s.sentOf(ea.win, 'pleiad:preview-capture').at(-1);
    if (req) s.fire(ea.win, 'pleiad:preview-captured', { reqId: req.reqId, states: {} });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(eb.tabs.length, 2, '止まって一定時間たつとタブが入る'); assert.equal(ea.win.destroyed, true);
    t.ok('Mac: moved が続く間は動かしている・止まれば離した', true);
  }

  // ---- Mac: ピンの窓を主の窓の子にしない（子の窓は別の画面へ動かすと消える）。主の窓が前に来たら、ピンの窓をその上へ戻す ----
  {
    const s = setup({ platform: 'darwin' });
    const a = s.manager.open({ tabs: [tab(1)], pinned: true });
    const b = s.manager.open({ tabs: [tab(2)], pinned: true });
    const c = s.manager.open({ tabs: [tab(3)], pinned: false });
    const [ea, eb, ec] = [a, b, c].map(id => s.manager.entries.get(id));
    for (const e of [ea, eb, ec]) { e.shown = true; e.win.visible = true; }
    assert.ok([ea, eb, ec].every(e => (e.win.parent ?? null) === null), 'Mac はピンの窓も親なし');
    ea.win.emit('focus'); eb.win.emit('focus');
    s.manager.mainFocused();
    assert.deepEqual(s.raised.map(w => w === ea.win ? 'a' : w === eb.win ? 'b' : 'c'), ['a', 'b'], 'ピンの窓だけを、前に出した順を保って主の窓の上へ戻す');
    s.fire(eb.win, 'pleiad:preview-pin', false);
    assert.equal(ec.pinned, true, '前のピン無しはピンになる');
    assert.ok([ea, eb, ec].every(e => (e.win.parent ?? null) === null), 'ピンを付け替えても親は付けない');
    const w = setup();
    const p = w.manager.open({ tabs: [tab(1)], pinned: true });
    const ep = w.manager.entries.get(p); ep.shown = true; ep.win.visible = true;
    w.manager.mainFocused();
    assert.equal(ep.win.parent, w.mainWin); assert.equal(w.raised.length, 0, 'Windows は親子で前に保つので戻さない');
    t.ok('Mac: ピンの窓は子にせず、主の窓が前に来たらその上へ戻す（Windows は今までどおり親子）', true);
  }

  // ---- Mac: 主の窓を最小化・隠すと、出ているピンの窓も隠し、戻すと一緒に隠した窓だけを出す（Windows は OS が親子で隠すので何もしない） ----
  {
    const s = setup({ platform: 'darwin' });
    s.manager.start();
    const a = s.manager.open({ tabs: [tab(1)], pinned: true });
    const b = s.manager.open({ tabs: [tab(2)], pinned: true });
    const c = s.manager.open({ tabs: [tab(3)], pinned: false });
    const hiddenBefore = s.manager.open({ tabs: [tab(4)], pinned: true });
    const [ea, eb, ec, ed] = [a, b, c, hiddenBefore].map(id => s.manager.entries.get(id));
    for (const e of [ea, eb, ec]) { e.shown = true; e.win.visible = true; }
    ed.shown = true; ed.win.visible = true; ed.win.minimized = true;   // 自分で最小化したピンの窓は触らない
    s.advance(500);
    const spare = [...s.wins].find(w => ![ea, eb, ec, ed].some(e => e.win === w));
    ea.win.emit('focus'); eb.win.emit('focus');
    const names = list => list.map(w => w === ea.win ? 'a' : w === eb.win ? 'b' : w === ec.win ? 'c' : 'd');
    s.mainWin.minimize(); s.manager.mainHidden();
    assert.equal(ea.win.visible, false); assert.equal(eb.win.visible, false, '出ているピンの窓は主の窓と一緒に隠す');
    assert.equal(ec.win.visible, true, 'ピン無しの窓は主の窓と一緒に隠さない');
    assert.equal(ed.win.visible, true, '最小化してあるピンの窓は隠さない');
    assert.equal(spare.visible, false, '先に作った隠した窓はそのまま');
    assert.ok(!s.manager._internals.targets().some(x => x.entry === ea || x.entry === eb), '隠した窓は drop 先にしない');
    s.raised.length = 0;
    s.manager.mainFocused();
    assert.deepEqual(s.raised, [], '隠れている間は上へ戻さない');
    s.mainWin.restore(); s.manager.mainShown();
    assert.equal(ea.win.visible, true); assert.equal(eb.win.visible, true, '戻すと一緒に隠した窓を出す');
    assert.equal(ea.win.inactive, 1); assert.equal(ea.win.focused, 0, 'フォーカスは取らない');
    assert.deepEqual(names(s.raised), ['a', 'b'], '主の窓の前へ、前に出していた順のまま戻す');
    assert.equal(ed.win.inactive, undefined, '一緒に隠していない窓は出さない');
    assert.equal(spare.visible, false, '先に作った隠した窓は出さない');
    // 二度目の restore（show）では何もしない
    s.raised.length = 0; s.manager.mainShown();
    assert.equal(ea.win.inactive, 1); assert.deepEqual(s.raised, []);
    // 隠す（閉じて常駐する）→ 隠れている間に閉じた窓・タブの無くなった窓・ピンを外した窓は出さない
    s.mainWin.visible = false; s.manager.mainHidden();
    assert.equal(ea.win.visible, false); assert.equal(eb.win.visible, false);
    eb.win.close();
    ea.pinned = false;
    s.mainWin.visible = true; s.manager.mainShown();
    assert.equal(ea.win.visible, false, 'ピンを外した窓は出さない');
    assert.equal(ea.hiddenWith ?? null, null, '印は外す');
    assert.equal(s.manager.entries.has(b), false);
    // 主の窓がまだ最小化のまま show が来ても出さない
    ea.pinned = true; ea.win.visible = true;
    s.mainWin.minimize(); s.manager.mainHidden();
    s.manager.mainShown();
    assert.equal(ea.win.visible, false, '主の窓がまだ隠れていれば待つ');
    s.mainWin.restore(); s.manager.mainShown();
    assert.equal(ea.win.visible, true);
    // 隠れている間に、その窓を開く操作をした（会話の AI のブラウザーのタブを開き直す）: その場で出す。ほかの窓を開いても隠したまま
    const chrome = { kind: 'chrome', url: 'https://example.com/', title: 'Example', sessionId: 's1', target: 't1' };
    const ef = s.manager.entries.get(s.manager.open({ tabs: [chrome], pinned: true }));
    ef.shown = true; ef.win.visible = true;
    s.mainWin.minimize(); s.manager.mainHidden();
    assert.equal(ea.win.visible, false); assert.equal(ef.win.visible, false);
    assert.equal(s.manager.open({ tabs: [tab(6)], pinned: false }), c, 'ピン無しの窓（c）に入る');
    assert.equal(ea.win.visible, false, 'ほかの窓を開いても隠したまま');
    assert.equal(s.manager.open({ tabs: [chrome], pinned: true }), ef.id);
    assert.equal(ef.win.visible, true, 'その窓を開くときはその場で出す'); assert.equal(ef.hiddenWith ?? null, null);
    s.mainWin.restore(); s.manager.mainShown();
    assert.equal(ea.win.visible, true);
    // Windows: 主の窓を最小化しても窓には触らない（OS が親子で隠す）
    const w = setup();
    const p = w.manager.open({ tabs: [tab(1)], pinned: true });
    const ep = w.manager.entries.get(p); ep.shown = true; ep.win.visible = true;
    w.mainWin.minimize(); w.manager.mainHidden();
    assert.equal(ep.win.visible, true); assert.equal(ep.hiddenWith ?? null, null);
    w.mainWin.restore(); w.manager.mainShown();
    assert.equal(ep.win.inactive, undefined); assert.equal(w.raised.length, 0);
    t.ok('Mac: 主の窓の最小化・隠すにピンの窓が連動し、戻すと一緒に隠した窓だけをフォーカスを取らずに前へ出す（Windows は変わらない）', true);
  }

  // ---- 先に作った窓は動かしても重ねの対象にならない・閉じる処理 ----
  {
    const s = setup();
    s.manager.start();
    const spare = s.wins[0];
    spare.emit('will-move'); spare.emit('moved');
    assert.equal(spare.opacity, 1, '隠した窓の移動は無視');
    s.manager.closeAll();
    assert.ok(s.wins.every(w => w.destroyed), 'アプリを閉じるとすべて閉じる');
    s.advance(500);
    assert.equal(s.wins.length, 1, '閉じた後に新しい窓は作らない');
    t.ok('隠した窓の移動は無視し、閉じるときは全部閉じる', true);
  }
}
