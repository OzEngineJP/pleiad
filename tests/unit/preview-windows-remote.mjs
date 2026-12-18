import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { createPreviewWindows } from '../../desktop/preview-windows.cjs';
import { remoteTab, pageSessionOf, viewPageRequest } from '../../desktop/preview-windows-logic.cjs';

export const name = 'preview-windows-remote';
export const title = 'プレビューの窓: つなぎ先の画面から開く（行き先の検査・ページの頼みの行き先・右パネルへ戻す）';

const requireHere = createRequire(import.meta.url);
const ORIGIN = 'http://127.0.0.1:7499';           // 手元の主の画面
const LOCAL_ISOLATED = 7520;                       // 手元の隔離のポート
const HOSTS = {
  h1: { origin: 'http://127.0.0.1:41001', isolated: 41501 },
  h2: { origin: 'http://127.0.0.1:41002', isolated: 41502 },
};
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const KEY = 'k'.repeat(43);
const page = (host, kind = 'file', sessionId = 's1', file = 'a.md') => `${HOSTS[host].origin}/_pleiad/s/${sessionId}/${kind}?path=${file}`;
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function setup() {
  let clock = 0;
  const wins = [];
  const timers = [];
  const ipc = { on: new Map(), handle: new Map() };
  const ipcMain = { on: (ch, fn) => ipc.on.set(ch, fn), handle: (ch, fn) => ipc.handle.set(ch, fn) };
  class FakeContents extends EventEmitter {
    constructor() { super(); this.sent = []; this.destroyed = false; this.url = ''; this.mainFrame = { url: '' }; }
    send(channel, payload) { this.sent.push({ channel, payload }); }
    isDestroyed() { return this.destroyed; }
    setWindowOpenHandler() {}
    loadURL(url) { this.url = url; this.mainFrame.url = url; return Promise.resolve(); }
    getURL() { return this.url; }
    getZoomFactor() { return 1; }
    close() { this.destroyed = true; }
  }
  class FakeWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options; this.webContents = new FakeContents();
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 800, height: options.height ?? 600 };
      this.parent = undefined; this.visible = false; this.destroyed = false; this.focused = 0;
      this.contentView = { children: [], addChildView: v => this.contentView.children.push(v), removeChildView: v => { this.contentView.children = this.contentView.children.filter(x => x !== v); } };
      wins.push(this);
    }
    isDestroyed() { return this.destroyed; } isMinimized() { return false; } isVisible() { return this.visible; } isFocused() { return false; }
    show() { this.visible = true; } focus() { this.focused++; } restore() {} removeMenu() {}
    getBounds() { return { ...this.bounds }; } getContentBounds() { return { ...this.bounds }; } setBounds(b) { this.bounds = { ...b }; }
    setParentWindow(parent) { this.parent = parent; } setOpacity() {}
    close() { if (this.destroyed) return; this.emit('close'); this.destroyed = true; this.webContents.destroyed = true; this.emit('closed'); }
    destroy() { this.close(); }
    isMaximized() { return false; }
  }
  const views = [];
  class FakeView {
    constructor(options) { this.options = options; this.webContents = new FakeContents(); this.visible = false; views.push(this); }
    setVisible(v) { this.visible = v; } setBounds(b) { this.bounds = b; }
  }
  // 窓の表（desktop/window-trust.cjs の代わり）。送り元の窓に載せた種類・origin・hostId を返す
  const metas = new WeakMap();
  const trust = {
    register: (win, meta) => metas.set(win, { ...meta, window: win }), update() {},
    find: (event, kinds) => { const meta = event?.sender && metas.get(event.sender); return meta && kinds.includes(meta.kind) ? meta : null; },
  };
  const mainWin = new FakeWindow({ x: 100, y: 50, width: 1000, height: 300 });
  mainWin.visible = true; wins.length = 0;
  metas.set(mainWin, { kind: 'local', origin: ORIGIN, window: mainWin });
  // つなぎ先の窓（desktop/remote-windows.cjs の windows の代わり）
  const remotes = new Map();
  const addRemote = (hostId, { y = 400 } = {}) => {
    const w = new FakeWindow({ x: 100, y, width: 1000, height: 300 });
    wins.splice(wins.indexOf(w), 1);
    w.visible = true;
    metas.set(w, { kind: 'remote', origin: HOSTS[hostId].origin, hostId, window: w });
    remotes.set(hostId, w);
    return w;
  };
  const manager = createPreviewWindows({
    BrowserWindow: FakeWindow, WebContentsView: FakeView, ipcMain, nativeTheme: { shouldUseDarkColors: false }, trust,
    session: { fromPartition: p => ({ partition: p }) },
    screen: { getDisplayMatching: () => ({ workArea: AREA }), getDisplayNearestPoint: () => ({ workArea: AREA }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    getMain: () => mainWin, origin: () => ORIGIN, external() {}, icon: 'i', platform: 'win32', log() {},
    remoteOrigin: id => (remotes.get(id) && !remotes.get(id).destroyed ? HOSTS[id].origin : null),
    remoteWindow: id => remotes.get(id) ?? null,
    remoteIsolatedPort: id => HOSTS[id]?.isolated ?? null,
    partitionFor: id => `persist:remote-${id}`,
    setTimeout: (fn, ms) => { const t = { fn, at: clock + ms }; timers.push(t); return t; }, clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn, ms) => { const t = { fn, at: clock + ms, every: ms }; timers.push(t); return t; }, clearInterval: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    now: () => clock,
  });
  manager.attach();
  const fire = (sender, channel, ...args) => ipc.on.get(channel)({ sender }, ...args);
  const invoke = (sender, channel, ...args) => ipc.handle.get(channel)({ sender }, ...args);
  const sentOf = (target, channel) => target.webContents.sent.filter(x => x.channel === channel).map(x => x.payload);
  /** 窓が描けて、帯と view の場所を知らせた状態にする */
  const boot = entry => {
    entry.shown = true; entry.win.visible = true; entry.win.bounds = { x: 0, y: 0, width: 600, height: 300 };
    fire(entry.win, 'pleiad:preview-ready');
    fire(entry.win, 'pleiad:preview-strip', { rect: { x: 0, y: 0, width: 600, height: 42 }, tabs: [] });
    fire(entry.win, 'pleiad:preview-pane', { x: 0, y: 42, width: 600, height: 258 });
  };
  /** view のページから頼む（送り元はその view の本体フレーム） */
  const fromView = (view, raw, { frame = view.webContents.mainFrame } = {}) =>
    ipc.on.get('pleiad:preview-view-page')({ sender: view.webContents, senderFrame: frame }, raw);
  const advanceTimers = ms => { clock += ms; for (const t of timers.filter(x => x.at <= clock)) { if (!t.every) timers.splice(timers.indexOf(t), 1); t.fn(); } };
  return { manager, wins, views, mainWin, addRemote, remotes, fire, invoke, sentOf, boot, fromView, metas, advanceTimers, setClock: v => { clock = v; } };
}

export default async function(t) {
  // ---- 純粋な検査: つなぎ先の画面のタブの行き先 ----
  {
    const ctx = { hostId: 'h1', origin: HOSTS.h1.origin, isolatedPort: HOSTS.h1.isolated, partition: 'persist:remote-h1' };
    const file = remoteTab({ url: page('h1'), title: 'a.md', sessionId: 's1' }, ctx);
    assert.deepEqual(file, { id: null, kind: 'view', url: page('h1'), title: 'a.md', partition: 'persist:remote-h1', hostId: 'h1', sessionId: 's1', panelSession: 's1' });
    assert.equal(remoteTab({ url: `http://abc.localhost:41501/f/${KEY}/x.html` }, ctx)?.kind, 'view', 'そのホストの隔離のポート（印の名前）は開ける');
    assert.equal(remoteTab({ url: `http://localhost:41501/viz/${'a'.repeat(64)}/index.html` }, ctx)?.sessionId, null, '隔離のページには会話の印を付けない');
    // 画面が言う hostId・partition は使わない（main の値になる）
    const claimed = remoteTab({ url: page('h1'), hostId: 'h2', partition: 'persist:remote-h2' }, ctx);
    assert.equal(claimed.hostId, 'h1'); assert.equal(claimed.partition, 'persist:remote-h1');
    const refused = [
      [{ url: page('h2') }, '別のホストの origin'],
      [{ url: `${ORIGIN}/_pleiad/s/s1/file?path=a.md` }, '手元の origin'],
      [{ url: `http://abc.localhost:${LOCAL_ISOLATED}/f/${KEY}/x.html` }, '手元の隔離のポート'],
      [{ url: `http://abc.localhost:${HOSTS.h2.isolated}/f/${KEY}/x.html` }, '別のホストの隔離のポート'],
      [{ url: `https://abc.localhost:${HOSTS.h1.isolated}/f/${KEY}/x.html` }, '隔離のポートでも https は通さない'],
      [{ url: `http://evil.example:${HOSTS.h1.isolated}/x` }, '隔離のポートでも localhost でない名前'],
      [{ url: 'https://example.com/' }, '外のサイト'],
      [{ url: Object.assign(new URL(page('h1')), { username: 'u', password: 'p' }).href }, '資格情報つきの URL'],
      [{ url: 'javascript:alert(1)' }, 'http(s) でない'],
      [{ kind: 'chrome', url: 'about:blank', sessionId: 's1', target: 't1' }, 'AI のブラウザーのタブ'],
      [{ kind: 'view', url: page('h1'), partition: 'persist:remote-h1', hostId: 'h1' }, '画面が組んだ view'],
      [null, '空'],
    ];
    for (const [raw, why] of refused) assert.equal(remoteTab(raw, ctx), null, why);
    assert.equal(remoteTab({ url: page('h1') }, { ...ctx, partition: 'persist:other host' }), null, 'partition の形が違えば断る');
    assert.equal(remoteTab({ url: `http://abc.localhost:41501/f/${KEY}/x.html` }, { ...ctx, isolatedPort: 0 }), null, '隔離のポートが分からなければ隔離のページは断る');
    assert.equal(pageSessionOf(page('h1', 'file', 'abc-1')), 'abc-1');
    assert.equal(pageSessionOf(`${HOSTS.h1.origin}/_pleiad/s/s1/api/raw`), null, 'ページの URL でなければ会話は無い');
    assert.equal(pageSessionOf('nope'), null);
    // view のページの頼み: 会話は URL から。file-menu の点は窓の座標へ
    const pane = { x: 0, y: 42, width: 600, height: 258 };
    const menu = viewPageRequest(JSON.stringify({ type: 'file-menu', sessionId: 's1', kind: 'file', path: 'a.md', x: 10, y: 20 }), { tabId: 'v1', url: page('h1'), pane });
    assert.deepEqual([menu.kind, menu.tabId, menu.sessionId, menu.request.x, menu.request.y], ['request', 'v1', 's1', 10, 62]);
    assert.equal(viewPageRequest(JSON.stringify({ type: 'jump', sessionId: 'other' }), { tabId: 'v1', url: page('h1'), pane }), null, 'URL と違う会話の頼みは捨てる');
    assert.equal(viewPageRequest('{bad', { tabId: 'v1', url: page('h1'), pane }), null);
    assert.equal(viewPageRequest(JSON.stringify({ type: 'jump', sessionId: 's1' }), { tabId: 'v1', url: `http://abc.localhost:41501/f/${KEY}/x.html`, pane }), null, 'ページでない URL からは受けない');
    assert.equal(viewPageRequest({ type: 'jump', sessionId: 's1' }, { tabId: 'v1', url: page('h1'), pane }), null, '文字でない頼みは捨てる');
    t.ok('つなぎ先のタブの行き先は、そのホストのプロキシの origin と隔離のポートだけ（手元・別のホスト・外・映像は断る）', true);
  }

  // ---- 入口: 登録済みのつなぎ先の窓からだけ。行き先と partition は main の値 ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    s.addRemote('h2', { y: 700 });
    const id = await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1', hostId: 'h2', partition: 'persist:remote-h2' }], pinned: true });
    assert.ok(id, 'つなぎ先の画面から、そのホストのファイルのページを窓で開ける');
    const entry = s.manager.entries.get(id);
    const tab = entry.tabs[0];
    assert.deepEqual([tab.kind, tab.hostId, tab.partition, tab.owner, tab.sessionId], ['view', 'h1', 'persist:remote-h1', 'host:h1', 's1'], '画面の言う hostId・partition は使わない');
    const view = entry.views.get(tab.id);
    assert.equal(view.options.webPreferences.session.partition, 'persist:remote-h1', 'view はそのホストの partition で読む');
    assert.equal(path.basename(view.options.webPreferences.preload), 'preview-view-preload.cjs');
    assert.ok(view.options.webPreferences.sandbox && view.options.webPreferences.contextIsolation && !view.options.webPreferences.nodeIntegration);
    assert.equal(view.webContents.url, page('h1'));
    const moved = target => { let stopped = false; const event = { url: target, preventDefault: () => { stopped = true; } }; return { event, stopped: () => stopped }; };
    for (const [name, target, stop] of [['will-navigate', `${ORIGIN}/`, true], ['will-redirect', `${ORIGIN}/`, true], ['will-redirect', page('h2'), true], ['will-navigate', page('h1', 'file', 's1', 'b.md'), false], ['will-redirect', page('h1', 'dir', 's1', '.'), false]]) {
      const m = moved(target);
      view.webContents.emit(name, m.event, target);
      assert.equal(m.stopped(), stop, `${name} ${target}`);
    }
    assert.equal(entry.win.parent, r1, 'ピンは開いたつなぎ先の窓を親にする（その窓の前に出る）');
    assert.ok(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: `http://abc.localhost:${HOSTS.h1.isolated}/f/${KEY}/x.html`, title: 'x' }], pinned: true }), 'そのホストの隔離のページも開ける');

    // 手元の隔離のポートを主の画面が知らせた後でも、つなぎ先の画面からは開けない
    await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `${ORIGIN}/p.html` }], ports: [LOCAL_ISOLATED] });
    const refused = [
      [{ url: page('h2') }, '別のホストの origin'],
      [{ url: `${ORIGIN}/_pleiad/s/s1/file?path=a.md` }, '手元の origin'],
      [{ url: `http://abc.localhost:${LOCAL_ISOLATED}/f/${KEY}/x.html` }, '手元の隔離のポート'],
      [{ url: `http://localhost:${HOSTS.h2.isolated}/viz/${'a'.repeat(64)}/i.html` }, '別のホストの隔離のポート'],
      [{ url: 'https://example.com/' }, '任意の URL'],
      [{ kind: 'view', url: page('h2'), hostId: 'h2', partition: 'persist:remote-h2' }, '別の hostId を名乗る view'],
      [{ kind: 'chrome', url: 'about:blank', sessionId: 's1', target: 't1' }, 'AI のブラウザーのタブ'],
    ];
    const before = s.manager.entries.size;
    for (const [raw, why] of refused) assert.equal(await s.invoke(r1, 'pleiad:preview-open', { tabs: [raw], pinned: true }), null, why);
    assert.equal(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1') }, { url: page('h2') }], pinned: true }), null, '1 つでも通らなければ全部断る');
    assert.equal(s.manager.entries.size, before, '断ったときは窓を作らない');
    // 画面が送るポートは、主の画面の隔離のポートの表に入らない
    await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'b.md') }], ports: [7777] });
    assert.equal(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: 'http://abc.localhost:7777/f/x' }] }), null, 'つなぎ先の画面のポートの知らせは使わない');

    // 送り元: 登録されていない・登録と合わない窓は断る
    await assert.rejects(async () => s.invoke(new EventEmitter(), 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, '登録されていない送り元');
    const stale = new EventEmitter(); stale.isDestroyed = () => false;
    s.metas.set(stale, { kind: 'remote', origin: HOSTS.h1.origin, hostId: 'h1', window: stale });
    await assert.rejects(async () => s.invoke(stale, 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, '今のそのホストの窓でない窓（閉じた・入れ替わった）');
    const liar = new EventEmitter(); liar.isDestroyed = () => false;
    s.metas.set(liar, { kind: 'remote', origin: HOSTS.h2.origin, hostId: 'h2', window: r1 });
    await assert.rejects(async () => s.invoke(liar, 'pleiad:preview-open', { tabs: [{ url: page('h2') }] }), /Invalid sender/, '登録の窓と送り元が合わない');
    s.metas.set(r1, { kind: 'remote', origin: 'http://127.0.0.1:49999', hostId: 'h1', window: r1 });
    await assert.rejects(async () => s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, '登録の origin が今のプロキシと合わない');
    s.metas.set(r1, { kind: 'remote', origin: HOSTS.h1.origin, hostId: 'h1', window: r1 });
    await assert.rejects(async () => s.invoke(entry.win, 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, '窓の画面からは開けない');
    await assert.rejects(async () => s.invoke(view.webContents, 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, 'view のページからは開けない');
    t.ok('つなぎ先の画面からは、そのホストの行き先だけ窓に開ける。登録されていない・合わない送り元は断る', true);
  }

  // ---- ページの頼み: view → そのタブを開いたつなぎ先の画面 → 返事は view へ、メニューは窓へ ----
  {
    const s = setup();
    const r1 = s.addRemote('h1'), r2 = s.addRemote('h2', { y: 700 });
    const id = await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md' }], pinned: true });
    const entry = s.manager.entries.get(id);
    s.boot(entry);
    const tabId = entry.tabs[0].id, view = entry.views.get(tabId);
    const asked = () => s.sentOf(r1, 'pleiad:preview-page-request');
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1', event: { file: 'a' } }));
    assert.equal(asked().length, 1, 'view のページの頼みは、そのタブを開いたつなぎ先の画面へ届く');
    assert.deepEqual([asked()[0].windowId, asked()[0].kind, asked()[0].tabId, asked()[0].sessionId, asked()[0].request.type], [id, 'request', tabId, 's1', 'jump']);
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').length, 0, '手元の主の画面へは渡さない');
    assert.equal(s.sentOf(r2, 'pleiad:preview-page-request').length, 0, 'ほかのホストの画面へは渡さない');
    // 捨てるもの
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 'other' }));                                   // URL と違う会話
    s.fromView(view, JSON.stringify({ type: 'bogus', sessionId: 's1' }));                                    // 知らない種類
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1' }), { frame: { url: page('h1') } });     // 本体でないフレーム
    view.webContents.mainFrame.url = `${ORIGIN}/_pleiad/s/s1/file`;
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1' }));                                     // 今のページが手元の origin
    view.webContents.mainFrame.url = page('h1');
    s.fromView({ webContents: Object.assign(new EventEmitter(), { mainFrame: { url: page('h1') } }) }, JSON.stringify({ type: 'jump', sessionId: 's1' }));   // 知らない送り元
    s.fire(entry.win, 'pleiad:preview-page', { kind: 'request', tabId, request: { type: 'jump', sessionId: 's1' } });   // 窓の画面が view のタブを名乗る
    assert.equal(asked().length, 1, '会話の違う・壊れた・本体でないフレーム・行き先の外・知らない送り元・窓の画面の名乗りは捨てる');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').length, 0);

    // 返事は view へ（窓の画面へは送らない）。タブを開いた画面からだけ
    s.fire(r1, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r1', ok: true, result: { done: 1 } } });
    assert.deepEqual(s.sentOf(view, 'pleiad:preview-view-result'), [{ requestId: 'r1', ok: true, result: { done: 1 } }]);
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-page-reply').length, 0);
    s.fire(r1, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r2', ok: false, error: 'だめ' } });
    assert.deepEqual(s.sentOf(view, 'pleiad:preview-view-result').at(-1), { requestId: 'r2', ok: false, error: 'だめ' });
    s.fire(s.mainWin, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r3', ok: true } });
    s.fire(r2, 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r4', ok: true } });
    s.fire(new EventEmitter(), 'pleiad:preview-page-reply', { windowId: id, message: { kind: 'reply', tabId, requestId: 'r5', ok: true } });
    assert.equal(s.sentOf(view, 'pleiad:preview-view-result').length, 2, '主の画面・ほかのホスト・知らない送り元の返事は届かない');

    // メニュー: file-menu の頼みに答えるときだけ窓に出せる。印は main が付け直し、選んだらその画面へ元の印で戻す
    const menu = { kind: 'menu', menuId: 'm1', x: 10, y: 62, items: [{ label: '開く' }, { sep: true }] };
    s.fire(r1, 'pleiad:preview-page-reply', { windowId: id, message: menu });
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-page-reply').length, 0, '頼まれていないメニューは出さない');
    s.fromView(view, JSON.stringify({ type: 'file-menu', sessionId: 's1', kind: 'file', path: 'a.md', x: 10, y: 20 }));
    assert.equal(asked().at(-1).request.y, 62, 'file-menu の点は view の位置を足して窓の座標へ');
    s.fire(r2, 'pleiad:preview-page-reply', { windowId: id, message: menu });
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-page-reply').length, 0, 'ほかのホストの画面はメニューを出せない');
    s.fire(r1, 'pleiad:preview-page-reply', { windowId: id, message: menu });
    const shown = s.sentOf(entry.win, 'pleiad:preview-page-reply');
    assert.equal(shown.length, 1); assert.equal(shown[0].kind, 'menu'); assert.notEqual(shown[0].menuId, 'm1');
    s.fire(r1, 'pleiad:preview-page-reply', { windowId: id, message: menu });
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-page-reply').length, 1, '頼み 1 つにメニュー 1 つ');
    s.fire(entry.win, 'pleiad:preview-page', { kind: 'menu-pick', menuId: shown[0].menuId, index: 0 });
    assert.deepEqual(asked().at(-1), { windowId: id, kind: 'menu-pick', menuId: 'm1', index: 0 }, '選んだらメニューを出した画面へ元の印で');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').length, 0, '手元の主の画面へは行かない');
    s.fire(entry.win, 'pleiad:preview-page', { kind: 'menu-pick', menuId: shown[0].menuId, index: 0 });
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').at(-1)?.menuId, shown[0].menuId, '使い終わった印は主の画面の扱い（つなぎ先へは二度と行かない）');
    assert.equal(asked().filter(m => m.kind === 'menu-pick').length, 1);

    // 頼みの数の上限（1 つの view から 10 秒に 30）
    const count = asked().length;
    for (let i = 0; i < 40; i++) s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1' }));
    assert.ok(asked().length - count <= 30, '頼みの数に上限がある');
    t.ok('view のページの頼みはそのタブを開いたつなぎ先の画面へ。返事は view、メニューは窓、選択はその画面へ', true);
  }

  // ---- 右パネルへ戻す: ⋮ と窓を閉じたとき、そのタブを開いたつなぎ先の画面へ ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    const id = await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }, { url: `http://abc.localhost:${HOSTS.h1.isolated}/f/${KEY}/x.html`, title: 'x', sessionId: 's1' }], pinned: true });
    const entry = s.manager.entries.get(id);
    s.boot(entry);
    const [fileTab, htmlTab] = entry.tabs;
    // view の中で同じ origin の別のファイルへ移っていたら、今の所を戻す
    entry.views.get(fileTab.id).webContents.url = page('h1', 'file', 's1', 'b.md');
    s.fire(entry.win, 'pleiad:preview-to-panel', fileTab.id);
    await tick();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-receive'), [{ url: page('h1', 'file', 's1', 'b.md'), title: 'a.md', sessionId: 's1', kind: null }], '⋮ の「右パネルに入れる」はそのつなぎ先の画面へ');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0, '手元の主の画面へは戻さない');
    assert.ok(r1.focused > 0, '戻した画面を前に出す');
    entry.win.close();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-receive').at(-1), { url: htmlTab.url, title: 'x', sessionId: 's1', kind: null }, '窓を閉じたら残りのタブも戻す');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0);
    // アプリを終えるときは戻さない
    const other = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'c.md') }], pinned: true }));
    const n = s.sentOf(r1, 'pleiad:preview-receive').length;
    s.manager.closeAll();
    assert.equal(other.win.destroyed, true); assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, n, 'アプリを終えるときは戻さない');
    t.ok('⋮ と窓を閉じたときは、そのタブを開いたつなぎ先の画面の右パネルへ戻す', true);
  }

  // ---- drag: つなぎ先の右パネルから外へ・窓どうし・右パネルへ落としたとき ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    // 右パネルの帯: 主の画面は y 50〜92、つなぎ先は y 400〜442（x 800〜1100）
    s.fire(s.mainWin, 'pleiad:preview-panel-strip', { x: 700, y: 0, width: 300, height: 42 });
    s.fire(r1, 'pleiad:preview-panel-strip', { x: 700, y: 0, width: 300, height: 42 });
    const dropped = await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: { url: page('h1'), title: 'a.md', sessionId: 's1' } });
    assert.deepEqual(dropped, { accepted: true }, 'つなぎ先の右パネルの外へ落とすと窓になる');
    const fresh = [...s.manager.entries.values()].find(e => e.tabs.length);
    assert.equal(fresh.tabs[0].owner, 'host:h1'); assert.equal(fresh.win.parent, r1); assert.equal(fresh.pinned, true);
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: { url: `${ORIGIN}/p.html` } }), { accepted: false }, '手元の行き先のタブは窓にしない');
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 900, y: 420 }, tab: { url: page('h1') } }), { accepted: false }, '自分の右パネルの帯の上なら動かさない');
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 900, y: 70 }, tab: { url: page('h1') } }), { accepted: false }, 'ほかの画面の右パネルへは入れない');
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-panel-notice').at(-1), { reason: 'foreign' }, '理由を出す');
    assert.deepEqual(await s.invoke(new EventEmitter(), 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: { url: page('h1') } }), { accepted: false }, '知らない送り元は落とせない');

    // 窓のタブ → 右パネル: つなぎ先のタブは drag では戻さない（理由を出し、窓に残す）。手元の右パネルへも入れない
    s.boot(fresh);
    const tabId = fresh.tabs[0].id;
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'start', tabId, screen: { x: 50, y: 20 } });
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'move', tabId, screen: { x: 900, y: 420 } });
    assert.equal(s.sentOf(r1, 'pleiad:preview-panel-hot').filter(h => h.on).length, 0, '受けない右パネルは光らせない');
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'end', tabId, screen: { x: 900, y: 420 } });
    await tick();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-panel-notice').at(-1), { reason: 'drag-back' }, 'つなぎ先の右パネルへ落とすと、⋮ から戻す案内');
    assert.equal(fresh.tabs.length, 1, 'タブは窓に残す'); assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, 0);
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'start', tabId, screen: { x: 50, y: 20 } });
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'end', tabId, screen: { x: 900, y: 70 } });
    await tick();
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-panel-notice').at(-1), { reason: 'foreign' }, '手元の右パネルへは入れない');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0); assert.equal(fresh.tabs.length, 1);
    // 手元のタブをつなぎ先の右パネルへ落としても入れない
    const local = s.manager.entries.get(s.manager.open({ tabs: [{ url: `${ORIGIN}/p.html` }], pinned: true }));
    s.boot(local); local.win.bounds = { x: 0, y: 600, width: 600, height: 300 };
    const localTab = local.tabs[0].id;
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'start', tabId: localTab, screen: { x: 50, y: 620 } });
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'end', tabId: localTab, screen: { x: 900, y: 420 } });
    await tick();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-panel-notice').at(-1), { reason: 'foreign' });
    assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, 0, 'つなぎ先の画面へ手元のタブを渡さない');
    // 窓どうしの移動は手元と同じ（view は読み直さず付け替える）
    const view = fresh.views.get(tabId);
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'start', tabId, screen: { x: 50, y: 20 } });
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'end', tabId, screen: { x: 100, y: 620 } });
    await tick();
    assert.equal(local.tabs.length, 2, '別の窓の帯へ落とすとその窓へ移る');
    assert.equal(local.views.get(tabId), view, 'view はそのまま付け替える');
    assert.equal(fresh.win.destroyed, true, '空になった窓は閉じる');
    assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, 0, '窓どうしの移動では右パネルへ戻さない');
    t.ok('drag: つなぎ先の右パネルから外へ出せる・窓どうしは手元と同じ・右パネルへ落としても入れず理由を出す', true);

    // つなぎ先の窓が閉じる: そのホストのタブを外し（プロキシが閉じる）、その窓を親にしていた窓は主の窓の子へ
    const mine = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'z.md') }], pinned: true }));
    const only = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'y.md') }], pinned: true }));
    assert.equal(mine.win.parent, r1);
    // 手元のタブを、つなぎ先が開いた窓へ入れておく
    s.boot(mine);
    const into = await s.invoke(s.mainWin, 'pleiad:preview-panel-drop', { screen: { x: 100, y: 20 }, tab: { url: `${ORIGIN}/s.html` } });
    assert.ok(into.accepted); assert.equal(mine.tabs.length, 2);
    const receivedBefore = s.sentOf(r1, 'pleiad:preview-receive').length;
    r1.close();
    assert.equal(local.tabs.some(x => x.owner === 'host:h1'), false, 'そのホストのタブは窓から外す');
    assert.deepEqual(mine.tabs.map(x => x.url), [`${ORIGIN}/s.html`], '手元のタブは残す');
    assert.equal(mine.win.destroyed, false); assert.equal(mine.win.parent, s.mainWin, '親を主の窓へ付け替える');
    assert.equal(only.win.destroyed, true, '空になった窓は閉じる');
    assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, receivedBefore, '閉じたつなぎ先の画面へは戻さない');
    await assert.rejects(async () => s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1') }] }), /Invalid sender/, '閉じた窓からは開けない');
    t.ok('つなぎ先の窓が閉じたら、そのホストのタブを外し、その窓を親にしていた窓は主の窓へ', true);
  }

  // ---- 窓の画面がメニューを出している間は view を隠す（view は画面の上に重なる） ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    const entry = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1') }], pinned: true }));
    s.boot(entry);
    const view = entry.views.get(entry.tabs[0].id);
    assert.equal(view.visible, true);
    s.fire(entry.win, 'pleiad:preview-overlay', true);
    assert.equal(view.visible, false, 'メニューの間は隠す');
    s.fire(entry.win, 'pleiad:preview-overlay', false);
    assert.equal(view.visible, true, '閉じたら戻す');
    s.fire(r1, 'pleiad:preview-overlay', true);
    assert.equal(view.visible, true, '窓の画面でない送り元からは受けない');
    t.ok('メニューを出している間は view を隠す（⋮ のメニューが view の裏にならない）', true);
  }

  // ---- view の preload: つなぎ先のファイルのページにだけ、頼みの口を出す ----
  // preload は electron の口とページの location・window だけを使う。読み込み器で読み、electron とページの globals を差し替える
  {
    const file = requireHere.resolve('../../desktop/preview-view-preload.cjs');
    const saved = ['location', 'window', 'CustomEvent'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    const load = Module._load;
    let electron = null;
    Module._load = function (id, ...rest) { return id === 'electron' ? electron : load.call(this, id, ...rest); };
    const run = url => {
      const exposed = {}, sent = [], listeners = {}, events = [];
      electron = {
        contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
        ipcRenderer: { send: (ch, ...a) => sent.push([ch, ...a]), on: (ch, fn) => { (listeners[ch] ??= []).push(fn); } },
      };
      const u = new URL(url);
      Object.defineProperty(globalThis, 'location', { value: { protocol: u.protocol, hostname: u.hostname, pathname: u.pathname }, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: { dispatchEvent: e => events.push(e) }, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'CustomEvent', { value: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } }, configurable: true, writable: true });
      delete requireHere.cache[file];
      requireHere(file);
      return { exposed, sent, listeners, events };
    };
    try {
      const filePage = run(page('h1'));
      assert.deepEqual(Object.keys(filePage.exposed).sort(), ['pleiadPage', 'plyPage']);
      assert.equal(filePage.exposed.pleiadPage(JSON.stringify({ type: 'jump' })), undefined, '送るだけで値を返さない（ページは返事の事件を待つ）');
      filePage.exposed.plyPage('x'.repeat(70000)); filePage.exposed.pleiadPage({ type: 'jump' });
      assert.deepEqual(filePage.sent, [['pleiad:preview-view-page', '{"type":"jump"}']], '長すぎる・文字でない頼みは送らない');
      filePage.listeners['pleiad:preview-view-result'][0]({}, { requestId: 'r1', ok: true, result: 1 });
      assert.deepEqual([filePage.events[0].type, filePage.events[0].detail], ['pleiad:page-result', { requestId: 'r1', ok: true, result: 1 }], '返事は pleiad:page-result の事件でページへ');
      for (const url of [`http://abc.localhost:41501/f/${KEY}/x.html`, 'https://example.com/_pleiad/s/s1/file', `${HOSTS.h1.origin}/_pleiad/s/s1/api/raw`]) {
        assert.equal(Object.keys(run(url).exposed).length, 0, `${url} には何も出さない`);
      }
    } finally {
      Module._load = load;
      delete requireHere.cache[file];
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    }
    t.ok('view の preload はファイルのページにだけ頼みの口を出し、返事を事件で返す', true);
  }
}
