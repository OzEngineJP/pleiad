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

function setup({ platform = 'win32', connected = [] } = {}) {
  // 主の画面がつないでいるホスト（desktop/host-pages.cjs の代わり）。リモートの窓とは別
  const linked = new Set(connected), released = [], prepared = [];
  const contextOf = id => (linked.has(id) ? { hostId: id, origin: HOSTS[id].origin, isolatedPort: HOSTS[id].isolated, partition: `persist:remote-${id}` } : null);
  let clock = 0;
  const wins = [];
  const raised = [];   // moveTop の順（Mac のピン）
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
    isDestroyed() { return this.destroyed; } isMinimized() { return this.minimized === true; } isVisible() { return this.visible; } isFocused() { return false; }
    show() { this.visible = true; this.emit('show'); } focus() { this.focused++; } removeMenu() {}
    hide() { this.visible = false; this.emit('hide'); } showInactive() { this.visible = true; this.inactive = (this.inactive ?? 0) + 1; }
    minimize() { this.minimized = true; this.emit('minimize'); } restore() { this.minimized = false; this.emit('restore'); }
    getBounds() { return { ...this.bounds }; } getContentBounds() { return { ...this.bounds }; } setBounds(b) { this.bounds = { ...b }; }
    setParentWindow(parent) { this.parent = parent; } setOpacity() {} moveTop() { raised.push(this); }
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
    getMain: () => mainWin, origin: () => ORIGIN, external() {}, icon: 'i', platform, log() {},
    remoteOrigin: id => (remotes.get(id) && !remotes.get(id).destroyed ? HOSTS[id].origin : null),
    remoteWindow: id => remotes.get(id) ?? null,
    remoteIsolatedPort: id => HOSTS[id]?.isolated ?? null,
    partitionFor: id => `persist:remote-${id}`,
    hostPages: { prepare: async id => { prepared.push(id); return contextOf(id); }, context: contextOf, release: id => released.push(id) },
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
  const fireView = (view, channel, message, frame = view.webContents.mainFrame) => ipc.on.get(channel)({ sender: view.webContents, senderFrame: frame }, message);
  const advanceTimers = ms => { clock += ms; for (const t of timers.filter(x => x.at <= clock)) { if (!t.every) timers.splice(timers.indexOf(t), 1); t.fn(); } };
  return { manager, wins, views, mainWin, addRemote, remotes, fire, invoke, sentOf, boot, fromView, fireView, metas, advanceTimers, raised, linked, released, prepared, setClock: v => { clock = v; } };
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
      [{ kind: 'chrome', url: 'about:blank', sessionId: 'bad id', target: 't1' }, '会話の印の形が違う AI のブラウザーのタブ'],
      [{ kind: 'view', url: page('h1'), partition: 'persist:remote-h1', hostId: 'h1' }, '画面が組んだ view'],
      [null, '空'],
    ];
    for (const [raw, why] of refused) assert.equal(remoteTab(raw, ctx), null, why);
    // AI のブラウザーのタブは映像のタブとして通す（URL は見出しだけ。印は main が付ける）
    assert.deepEqual(remoteTab({ kind: 'chrome', id: 'forged', url: 'https://example.com/', title: 'v', sessionId: 's1', target: 't1', hostId: 'h2', partition: 'persist:remote-h2' }, ctx),
      { id: null, kind: 'chrome', url: 'https://example.com/', title: 'v', sessionId: 's1', target: 't1' });
    assert.equal(remoteTab({ kind: 'chrome', url: 'about:blank', sessionId: 's1', target: 't1' }, { ...ctx, origin: '' }), null, '登録の値が無ければ映像のタブも断る');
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
    t.ok('つなぎ先のタブの行き先は、そのホストのプロキシの origin と隔離のポートだけ（手元・別のホスト・外は断る。映像のタブは読み込まずに通す）', true);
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
      [{ kind: 'chrome', url: 'about:blank', sessionId: 'bad id', target: 't1' }, '会話の印の形が違う AI のブラウザーのタブ'],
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

  // ---- 右パネルへ戻す: ⋮ はそのタブを開いたつなぎ先の画面へ。窓を閉じたときは戻さない ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    const id = await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }, { url: `http://abc.localhost:${HOSTS.h1.isolated}/f/${KEY}/x.html`, title: 'x', sessionId: 's1' }], pinned: true });
    const entry = s.manager.entries.get(id);
    s.boot(entry);
    const [fileTab] = entry.tabs;
    // view の中で同じ origin の別のファイルへ移っていたら、今の所を戻す
    entry.views.get(fileTab.id).webContents.url = page('h1', 'file', 's1', 'b.md');
    s.fire(entry.win, 'pleiad:preview-to-panel', fileTab.id);
    await tick();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-receive'), [{ url: page('h1', 'file', 's1', 'b.md'), title: 'a.md', sessionId: 's1', kind: null }], '⋮ の「右パネルに入れる」はそのつなぎ先の画面へ');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0, '手元の主の画面へは戻さない');
    assert.ok(r1.focused > 0, '戻した画面を前に出す');
    entry.win.close();
    assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, 1, '窓を閉じても残りのタブは右パネルへ戻さない');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0);
    // アプリを終えるときは戻さない
    const other = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'c.md') }], pinned: true }));
    const n = s.sentOf(r1, 'pleiad:preview-receive').length;
    s.manager.closeAll();
    assert.equal(other.win.destroyed, true); assert.equal(s.sentOf(r1, 'pleiad:preview-receive').length, n, 'アプリを終えるときは戻さない');
    t.ok('⋮「右パネルに入れる」はそのタブを開いたつなぎ先の画面へ戻し、窓を閉じたときは戻さない', true);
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

    // 窓のタブ → ほかの画面の右パネル: つなぎ先のタブは手元の右パネルへ入れない（光らせず、理由を出し、窓に残す）
    s.boot(fresh);
    const tabId = fresh.tabs[0].id;
    const mainHot = () => s.sentOf(s.mainWin, 'pleiad:preview-panel-hot').filter(h => h.on).length;
    const mainHotBefore = mainHot();
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'start', tabId, screen: { x: 50, y: 20 } });
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'move', tabId, screen: { x: 900, y: 70 } });
    assert.equal(mainHot(), mainHotBefore, '受けない右パネル（ほかの画面）は光らせない');
    s.fire(fresh.win, 'pleiad:preview-drag', { phase: 'end', tabId, screen: { x: 900, y: 70 } });
    await tick();
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-panel-notice').at(-1), { reason: 'foreign' }, '手元の右パネルへは入れない');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0); assert.equal(fresh.tabs.length, 1);
    // 手元のタブをつなぎ先の右パネルへ落としても入れない（光らせない）
    const local = s.manager.entries.get(s.manager.open({ tabs: [{ url: `${ORIGIN}/p.html` }], pinned: true }));
    s.boot(local); local.win.bounds = { x: 0, y: 600, width: 600, height: 300 };
    const localTab = local.tabs[0].id;
    const remoteHot = () => s.sentOf(r1, 'pleiad:preview-panel-hot').filter(h => h.on).length;
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'start', tabId: localTab, screen: { x: 50, y: 620 } });
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'move', tabId: localTab, screen: { x: 900, y: 420 } });
    assert.equal(remoteHot(), 0, '手元のタブでは、つなぎ先の右パネルを光らせない');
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
    // 窓のタブ → それを開いたつなぎ先の右パネル: ⋮「右パネルに入れる」と同じに戻す（光らせ、view の今の所を戻し、その画面を前に出す）
    const noticesBefore = s.sentOf(r1, 'pleiad:preview-panel-notice').length, focusedBefore = r1.focused;
    view.webContents.url = page('h1', 'file', 's1', 'b.md');
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'start', tabId, screen: { x: 50, y: 620 } });
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'move', tabId, screen: { x: 900, y: 420 } });
    assert.equal(remoteHot(), 1, 'タブを開いたつなぎ先の右パネルは光らせる');
    s.fire(local.win, 'pleiad:preview-drag', { phase: 'end', tabId, screen: { x: 900, y: 420 } });
    await tick();
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-receive'), [{ url: page('h1', 'file', 's1', 'b.md'), title: 'a.md', sessionId: 's1', kind: null }], 'つなぎ先の右パネルへ戻す（⋮ と同じ形）');
    assert.equal(s.sentOf(r1, 'pleiad:preview-panel-notice').length, noticesBefore, '断りの案内は出さない');
    assert.equal(local.tabs.some(x => x.id === tabId), false, '窓から外す'); assert.equal(local.views.has(tabId), false);
    assert.ok(r1.focused > focusedBefore, '戻した画面を前に出す');
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 0, '手元の主の画面へは戻さない');
    t.ok('drag: つなぎ先の右パネルから外へ出せる・窓どうしは手元と同じ・開いた画面の右パネルへ落とすと戻り、ほかの画面の右パネルは理由を出す', true);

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

  // ---- AI のブラウザーのタブ（chrome）: 映像と入力は、そのタブを開いた画面とだけやり取りする ----
  {
    const s = setup();
    const video = (sessionId, extra = {}) => ({ kind: 'chrome', url: 'https://example.com/', title: 'v', sessionId, target: 't1', ...extra });
    const openFrom = async (sender, tabs) => s.manager.entries.get(await s.invoke(sender, 'pleiad:preview-open', { tabs, pinned: true }));
    const b = await openFrom(s.mainWin, [video('s1'), video('m2')]);
    s.boot(b);
    const asked = w => s.sentOf(w, 'pleiad:preview-chrome-request');
    const shown = e => s.sentOf(e.win, 'pleiad:preview-chrome');
    const frame = seq => ({ type: 'frame', seq, data: 'AAA' });
    // 同じ主の画面から、同じ会話番号の別ホストの映像も出せる。
    const hostId = 'b'.repeat(26), ref = { hostId, sessionId: 's1' };
    const far = await openFrom(s.mainWin, [video('s1', { hostId })]);
    assert.notEqual(far, b);
    s.boot(far);
    const tabId = far.tabs[0].id;
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-chrome-held'), ['s1', 'm2', ref]);
    s.fire(far.win, 'pleiad:preview-chrome', { tabId, method: 'input', hostId: 'forged', sessionId: 'm2' });
    assert.equal(asked(s.mainWin).at(-1).hostId, hostId);
    assert.equal(asked(s.mainWin).at(-1).sessionId, 's1');
    s.fire(s.mainWin, 'pleiad:preview-chrome-send', { ...ref, message: frame(7) });
    assert.deepEqual(shown(far), [{ tabId, message: frame(7) }]);
    assert.equal(shown(b).length, 0);
    s.fire(far.win, 'pleiad:preview-to-panel', tabId);
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').at(-1).hostId, hostId);
    assert.equal(b.tabs.length, 2);
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-chrome-held'), ['s1', 'm2']);

    t.ok('主の画面で手元と別ホストの同じ会話番号の映像・入力・戻す先を分ける', true);
  }

  // 会話の印は画面ごと。つなぎ先 h1・h2 と手元の主の画面が、同じ会話の印 s1 のタブを持っても混ざらない・触れない
  {
    const s = setup();
    const r1 = s.addRemote('h1'), r2 = s.addRemote('h2', { y: 700 });
    const video = (sessionId, extra = {}) => ({ kind: 'chrome', url: 'https://example.com/', title: 'v', sessionId, target: 't1', ...extra });
    const openFrom = async (sender, tabs) => s.manager.entries.get(await s.invoke(sender, 'pleiad:preview-open', { tabs, pinned: true }));
    const a = await openFrom(r1, [video('s1', { id: 'forged', hostId: 'h2' })]);
    const b = await openFrom(s.mainWin, [video('s1'), video('m2')]);
    const c = await openFrom(r2, [video('s1')]);
    for (const e of [a, b, c]) s.boot(e);
    const [ta] = a.tabs, [tb] = b.tabs, [tc] = c.tabs;
    assert.deepEqual([ta.kind, ta.owner, ta.sessionId, ta.target], ['chrome', 'host:h1', 's1', 't1'], 'つなぎ先の画面から映像のタブを窓に開ける');
    assert.notEqual(ta.id, 'forged', 'タブの印は main が付ける');
    assert.equal(a.views.size, 0, '映像のタブは何も読み込まない（view を作らない）');
    assert.equal(tb.owner, undefined); assert.equal(tc.owner, 'host:h2');
    assert.ok(a !== b && b !== c && a !== c, '同じ会話の印でも、画面が違えば別のタブ');
    assert.equal(await s.invoke(r1, 'pleiad:preview-open', { tabs: [video('s1')], pinned: true }), a.id, '同じ画面の同じ会話は、もうある窓を前に出す');
    assert.equal(a.tabs.length, 1);

    // 窓 → タブを開いた画面だけ（会話の印は main の記録）
    const asked = w => s.sentOf(w, 'pleiad:preview-chrome-request');
    for (const method of ['start', 'ack', 'input', 'navigate', 'takeOver', 'resume']) {
      s.fire(a.win, 'pleiad:preview-chrome', { tabId: ta.id, method, args: {}, reqId: 'q-' + method, sessionId: 'forged' });
    }
    assert.deepEqual(asked(r1).map(m => [m.windowId, m.tabId, m.sessionId, m.method]),
      ['start', 'ack', 'input', 'navigate', 'takeOver', 'resume'].map(m => [a.id, ta.id, 's1', m]), '入力・行き先・引き継ぐ・AI に戻すは、開いたつなぎ先の画面へだけ');
    assert.equal(asked(s.mainWin).length, 0, '手元の主の画面へは渡さない'); assert.equal(asked(r2).length, 0, 'ほかのホストの画面へは渡さない');
    s.fire(b.win, 'pleiad:preview-chrome', { tabId: tb.id, method: 'input', args: {} });
    s.fire(c.win, 'pleiad:preview-chrome', { tabId: tc.id, method: 'input', args: {} });
    assert.deepEqual([asked(s.mainWin).length, asked(r1).length, asked(r2).length], [1, 6, 1], '主の画面のタブは主の画面へ、h2 のタブは h2 へ');
    s.fire(a.win, 'pleiad:preview-chrome', { tabId: tb.id, method: 'input', args: {} });   // 別の窓のタブを名乗る
    s.fire(r1, 'pleiad:preview-chrome', { tabId: ta.id, method: 'input', args: {} });       // 窓の画面でない送り元
    assert.deepEqual([asked(s.mainWin).length, asked(r1).length, asked(r2).length], [1, 6, 1], '別の窓のタブの名乗り・窓でない送り元は捨てる');

    // 画面 → 窓: その画面が開いたその会話のタブへだけ
    const shown = e => s.sentOf(e.win, 'pleiad:preview-chrome');
    const frame = seq => ({ type: 'frame', seq, data: 'AAA' });
    s.fire(r1, 'pleiad:preview-chrome-send', { sessionId: 's1', message: frame(1) });
    assert.deepEqual(shown(a), [{ tabId: ta.id, message: frame(1) }], 'h1 の映像は h1 が開いたタブへ');
    assert.deepEqual([shown(b).length, shown(c).length], [0, 0], '同じ会話の印でも、手元・h2 のタブには届かない');
    s.fire(s.mainWin, 'pleiad:preview-chrome-send', { sessionId: 's1', message: frame(2) });
    s.fire(r2, 'pleiad:preview-chrome-send', { sessionId: 's1', message: frame(3) });
    assert.deepEqual([shown(a).length, shown(b).at(-1)?.tabId, shown(c).at(-1)?.tabId], [1, tb.id, tc.id], '手元の映像は手元のタブへ、h2 の映像は h2 のタブへ');
    s.fire(r1, 'pleiad:preview-chrome-send', { sessionId: 'm2', message: frame(4) });     // 手元だけが持つ会話
    s.fire(new EventEmitter(), 'pleiad:preview-chrome-send', { sessionId: 's1', message: frame(5) });
    s.fire(a.win, 'pleiad:preview-chrome-send', { sessionId: 's1', message: frame(6) });
    s.fire(r1, 'pleiad:preview-chrome-send', { sessionId: 's1', message: { type: 'eval', code: 'x' } });
    assert.deepEqual([shown(a).length, shown(b).length, shown(c).length], [1, 1, 1], 'ほかの画面の会話・知らない送り元・窓の画面・知らない知らせは届かない');

    // 読み直し: 持っている会話・映し直しは、その画面が開いたタブだけ
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-chrome-held'), ['s1']);
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-chrome-held'), ['s1', 'm2']);
    assert.deepEqual(await s.invoke(r2, 'pleiad:preview-chrome-held'), ['s1']);
    assert.deepEqual(await s.invoke(new EventEmitter(), 'pleiad:preview-chrome-held'), [], '知らない送り元には何も返さない');
    assert.deepEqual(await s.invoke(a.win, 'pleiad:preview-chrome-held'), [], '窓の画面には何も返さない');
    s.fire(r1, 'pleiad:preview-chrome-sync');
    assert.deepEqual(shown(a).at(-1), { tabId: ta.id, message: { type: 'restart' } }, 'h1 の読み直しは h1 のタブに映し直してもらう');
    assert.deepEqual([shown(b).length, shown(c).length], [1, 1], '手元・h2 のタブには映し直しを頼まない');
    s.fire(new EventEmitter(), 'pleiad:preview-chrome-sync');
    assert.equal(shown(a).length, 2);

    // 右パネルが開き直した（移動）: その画面のタブだけ外す
    s.fire(r1, 'pleiad:preview-chrome-drop', { sessionId: 'm2' });
    assert.equal(b.tabs.length, 2, 'ほかの画面のタブは外せない');
    s.fire(r2, 'pleiad:preview-chrome-drop', { sessionId: 's1' });
    assert.equal(c.win.destroyed, true, 'h2 のタブを外し、空の窓を閉じる');
    assert.deepEqual([a.tabs.length, b.tabs.length], [1, 2], 'h1・手元の同じ会話のタブは残る');
    assert.equal(s.sentOf(r2, 'pleiad:preview-receive').length, 0, '移動なので右パネルへの知らせは送らない');
    t.ok('映像のタブ: 頼みは開いた画面へだけ、映像・読み直し・外すのは、その画面が開いたタブだけ（ほかのホスト・手元と混ざらない）', true);

    // 右パネルへ戻す: ✕・⋮・窓を閉じる・drag で、そのタブを開いた画面の右パネルへ（映像のタブとして）
    const back = { url: 'https://example.com/', title: 'v', sessionId: 's1', kind: 'chrome' };
    const received = w => s.sentOf(w, 'pleiad:preview-receive');
    s.fire(a.win, 'pleiad:preview-tab-closed', ta.id);
    assert.deepEqual(received(r1), [back], '✕ はそのつなぎ先の画面の右パネルへ戻す');
    assert.equal(a.win.destroyed, true);
    const d = await openFrom(r1, [video('s1')]);
    s.boot(d);
    s.fire(d.win, 'pleiad:preview-to-panel', d.tabs[0].id);
    await tick();
    assert.deepEqual(received(r1).at(-1), back, '⋮「右パネルに入れる」も同じ');
    const e = await openFrom(r1, [video('s1')]);
    s.boot(e);
    e.win.close();
    assert.deepEqual(received(r1).at(-1), back, '窓を閉じても同じ');
    s.fire(r1, 'pleiad:preview-panel-strip', { x: 700, y: 0, width: 300, height: 42 });
    const f = await openFrom(r1, [video('s1')]);
    s.boot(f);
    s.fire(f.win, 'pleiad:preview-drag', { phase: 'start', tabId: f.tabs[0].id, screen: { x: 50, y: 20 } });
    s.fire(f.win, 'pleiad:preview-drag', { phase: 'end', tabId: f.tabs[0].id, screen: { x: 900, y: 420 } });
    await tick();
    assert.deepEqual(received(r1).at(-1), back, 'drag で右パネルへ落としても同じ');
    assert.equal(received(r1).length, 4);
    assert.equal(received(s.mainWin).length, 0, '手元の主の画面へは戻さない'); assert.equal(received(r2).length, 0, 'ほかのホストへは戻さない');
    // 右パネルから drag で窓へ出す（同じ会話がもう窓にあれば、そちらを前に出す）
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: video('s1') }), { accepted: true });
    const g = [...s.manager.entries.values()].find(x => x.tabs.some(tab => tab.kind === 'chrome' && tab.owner === 'host:h1'));
    assert.ok(g, '右パネルの映像のタブを drag で窓へ出せる');
    const before = s.manager.entries.size;
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: video('s1') }), { accepted: true });
    assert.equal(s.manager.entries.size, before, '2 つ目は作らない');
    // 手元の主の画面の窓を閉じると、手元のタブは手元の右パネルへ（つなぎ先へは行かない）
    b.win.close();
    assert.deepEqual(received(s.mainWin).map(m => m.sessionId), ['s1', 'm2']);
    assert.equal(received(r1).length, 4);
    // つなぎ先の窓が閉じたら、そのホストの映像のタブは外すだけ（戻す先が無い）
    r1.close();
    assert.equal(g.win.destroyed, true);
    assert.equal(received(s.mainWin).length, 2, '手元の主の画面へは戻さない');
    t.ok('映像のタブ: ✕・⋮・窓を閉じる・drag は開いた画面の右パネルへ戻す。つなぎ先の窓が閉じたらそのホストのタブは外す', true);
  }

  // ---- 頼みの後にタブを別の窓へ移しても、返事はその view へ届く（view は読み直さずに付け替えるので、ページは返事を待っている） ----
  {
    const s = setup();
    const r1 = s.addRemote('h1'), r2 = s.addRemote('h2', { y: 700 });
    const open = async (...files) => s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: files.map(f => ({ url: page('h1', 'file', 's1', f), title: f })), pinned: true }));
    const a = await open('a.md', 'b.md'), b = await open('c.md');
    s.boot(a); s.boot(b);
    const tabId = a.tabs[0].id, view = a.views.get(tabId);
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1', event: {} }));
    assert.equal(s.sentOf(r1, 'pleiad:preview-page-request').at(-1).windowId, a.id, '頼みは元の窓の印で届く');
    await s.manager._internals.moveTabs(a, [tabId], b, null);
    assert.equal(b.views.get(tabId), view, 'view はそのまま移る');
    const reply = requestId => ({ windowId: a.id, message: { kind: 'reply', tabId, requestId, ok: true, result: { held: true } } });
    const results = () => s.sentOf(view, 'pleiad:preview-view-result');
    s.fire(s.mainWin, 'pleiad:preview-page-reply', reply('x1'));
    s.fire(r2, 'pleiad:preview-page-reply', reply('x2'));
    s.fire(new EventEmitter(), 'pleiad:preview-page-reply', reply('x3'));
    assert.equal(results().length, 0, '移した後も、タブを開いた画面のほか（主の画面・ほかのホスト・知らない送り元）の返事は届かない');
    s.fire(r1, 'pleiad:preview-page-reply', reply('q1'));
    assert.deepEqual(results(), [{ requestId: 'q1', ok: true, result: { held: true } }], '元の窓の印の返事でも、移した先の view へ届く');
    assert.equal(s.sentOf(a.win, 'pleiad:preview-page-reply').length + s.sentOf(b.win, 'pleiad:preview-page-reply').length, 0, '窓の画面へは送らない');
    // 元の窓が閉じた後（最後のタブも移した）でも届く
    await s.manager._internals.moveTabs(a, [a.tabs[0].id], b, null);
    assert.equal(a.win.destroyed, true);
    s.fire(r1, 'pleiad:preview-page-reply', reply('q2'));
    assert.deepEqual(results().at(-1), { requestId: 'q2', ok: true, result: { held: true } }, '元の窓が閉じていても届く');
    // タブを閉じた後は、どこへも送らない
    s.fire(b.win, 'pleiad:preview-tab-closed', tabId);
    s.fire(r1, 'pleiad:preview-page-reply', reply('q3'));
    assert.equal(results().length, 2);
    t.ok('頼みの後にタブを別の窓へ移しても、返事は移した先の view へ届く（持ち主の照合はそのまま）', true);
  }

  // ---- 窓から外した view は webContents（描画のプロセス）まで閉じる。窓どうしで移すときは閉じない ----
  {
    const s = setup();
    const r1 = s.addRemote('h1');
    const open = async (...files) => s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: files.map(f => ({ url: page('h1', 'file', 's1', f), title: f })), pinned: true }));
    const a = await open('a.md', 'b.md', 'c.md', 'd.md', 'e.md'), b = await open('f.md');
    s.boot(a); s.boot(b);
    const [ta, tb, tc, td] = a.tabs.map(x => x.id);
    const views = new Map([...a.views, ...b.views]);
    const closed = id => views.get(id).webContents.destroyed;
    s.fire(a.win, 'pleiad:preview-tab-closed', ta);
    assert.equal(closed(ta), true, 'タブの ✕ で閉じる');
    s.fire(a.win, 'pleiad:preview-to-panel', tb);
    await tick();
    assert.equal(closed(tb), true, '右パネルへ戻したら閉じる');
    assert.equal(s.sentOf(r1, 'pleiad:preview-receive').at(-1)?.url, page('h1', 'file', 's1', 'b.md'), '戻す知らせは閉じる前の view から作る');
    await s.manager._internals.moveTabs(a, [tc], b, null);
    assert.equal(closed(tc), false, '窓どうしで移すときは閉じない'); assert.equal(b.views.get(tc), views.get(tc));
    s.fire(a.win, 'pleiad:preview-drag', { phase: 'start', tabId: td, screen: { x: 50, y: 20 } });
    s.fire(a.win, 'pleiad:preview-drag', { phase: 'end', tabId: td, screen: { x: 1500, y: 900 } });
    await tick();
    const spawned = [...s.manager.entries.values()].find(e => e.views.get(td));
    assert.ok(spawned && spawned !== a, '空き地へ落とすと新しい窓へ移る');
    assert.equal(closed(td), false, '空き地へ落として新しい窓へ移すときも閉じない');
    // 移す先がいっぱいなら元の窓へ戻す（外した view を浮かせない）
    for (let i = 0; b.tabs.length < 40; i++) assert.ok(s.manager._internals.addTab(b, { kind: 'frame', url: `${ORIGIN}/p${i}.html`, title: '' }));
    const [te] = a.tabs.map(x => x.id);
    await s.manager._internals.moveTabs(a, [te], b, null);
    assert.equal(a.views.get(te), views.get(te), 'いっぱいの窓へは移さず、元の窓に残す'); assert.equal(closed(te), false);
    // 手元の主の画面が開く view（リモートの会話の画面）も、外したら閉じる
    const m = s.manager.entries.get(s.manager.open({ tabs: [1, 2].map(i => ({ kind: 'view', url: `${HOSTS.h1.origin}/r${i}`, partition: 'persist:remote-h1', hostId: 'h1' })), pinned: true }));
    s.boot(m);
    const [m1, m2] = m.tabs.map(x => x.id), mv1 = m.views.get(m1), mv2 = m.views.get(m2);
    s.fire(m.win, 'pleiad:preview-tab-closed', m1);
    assert.equal(mv1.webContents.destroyed, true, '主の画面の view もタブの ✕ で閉じる');
    s.fire(m.win, 'pleiad:preview-to-panel', m2);
    await tick();
    assert.equal(mv2.webContents.destroyed, true, '主の画面の view も右パネルへ戻したら閉じる');
    // つなぎ先の窓が閉じたら、そのホストの view を全部閉じる
    r1.close();
    for (const id of [tc, td, te]) assert.equal(closed(id), true, 'つなぎ先の窓を閉じたら、そのホストの view を閉じる');
    assert.ok([...views.values()].every(v => v.webContents.destroyed), '窓に残った view は無い');
    t.ok('閉じる・右パネルへ戻す・つなぎ先の窓を閉じると view の webContents を閉じる。窓どうしで移すときは閉じない', true);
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
      assert.deepEqual(Object.keys(filePage.exposed).sort(), ['pleiadPage', 'pleiadPreviewView', 'plyPage']);
      assert.equal(filePage.exposed.pleiadPreviewView, true, 'ファイルのページに、窓の view で開いている印を出す（コメントの道具の条件を、開いた画面の中継から受ける）');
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

  // ---- Mac: つなぎ先の画面が開いたピンの窓も、その窓の子にしない。その窓が前に来たら、その窓のピンだけを上へ戻す ----
  {
    const s = setup({ platform: 'darwin' });
    const r1 = s.addRemote('h1');
    const remoteEntry = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }], pinned: true }));
    s.boot(remoteEntry);
    const mainEntry = s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `${ORIGIN}/_pleiad/s/m1/file?path=a.md`, title: 'a.md', sessionId: 'm1' }], pinned: true }));
    s.boot(mainEntry);
    assert.equal(remoteEntry.pinned, true);
    assert.equal(remoteEntry.win.parent, undefined, 'Mac はつなぎ先の窓を親にしない（子の窓は別の画面へ動かすと消える）');
    assert.equal(mainEntry.win.parent, undefined, 'Mac は主の窓も親にしない');
    // ドロップ先の判定と窓ごとの結合が使う順（前に出ている順）
    const windowsOf = m => m._internals.targets().filter(t => t.kind === 'window').map(t => t.entry);
    const panelsOf = m => m._internals.targets().filter(t => t.kind === 'panel').map(t => t.id);
    s.raised.length = 0;
    r1.emit('focus');
    assert.deepEqual(s.raised, [remoteEntry.win], 'つなぎ先の窓が前に来たら、その窓が開いたピンの窓だけを上へ戻す');
    assert.deepEqual(windowsOf(s.manager), [remoteEntry, mainEntry], '上へ戻したピンの窓は、ドロップ先の順でも先頭（見た目と同じ）');
    assert.ok(panelsOf(s.manager).indexOf('panel:h1') < panelsOf(s.manager).indexOf('panel'), 'つなぎ先の窓は主の窓より前');
    s.raised.length = 0;
    s.manager.mainFocused();
    assert.deepEqual(s.raised, [mainEntry.win], '主の窓が前に来たら、主の窓が開いたピンの窓だけを上へ戻す');
    assert.deepEqual(windowsOf(s.manager), [mainEntry, remoteEntry], '主の窓のピンの窓が、ドロップ先の順でも先頭に戻る');
    assert.ok(panelsOf(s.manager).indexOf('panel') < panelsOf(s.manager).indexOf('panel:h1'), '主の窓はつなぎ先の窓より前');
    // 同じ持ち主のピンの窓が 2 枚あるときは、前に出ていた順のまま上へ戻す（ドロップ先の順も同じ）
    const second = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1', 'file', 's1', 'b.md'), title: 'b.md', sessionId: 's1' }], pinned: true }));
    s.boot(second);
    s.manager.mainFocused();
    assert.deepEqual(windowsOf(s.manager)[0], mainEntry);
    s.raised.length = 0;
    r1.emit('focus');
    assert.deepEqual(s.raised, [remoteEntry.win, second.win], '奥のものから上へ戻す（最後に戻した窓がいちばん前）');
    assert.deepEqual(windowsOf(s.manager), [second, remoteEntry, mainEntry], 'ドロップ先の順も見た目と同じ');
    // Windows は今までどおりつなぎ先の窓の子（OS が前に出す）。moveTop は使わない
    const w = setup();
    const wr = w.addRemote('h1');
    const wEntry = w.manager.entries.get(await w.invoke(wr, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }], pinned: true }));
    w.boot(wEntry);
    wr.emit('focus'); w.manager.mainFocused();
    assert.equal(wEntry.win.parent, wr); assert.equal(w.raised.length, 0);
    t.ok('Mac: つなぎ先の画面が開いたピンの窓も子にせず、その窓が前に来たら上へ戻す。ドロップ先の順も見た目と同じ（Windows は親子のまま）', true);
  }

  // ---- Mac: つなぎ先の窓を最小化・隠すと、その窓のピンの窓だけを隠し、戻すと出す。閉じたら、残る窓は主の窓に合わせる ----
  {
    const s = setup({ platform: 'darwin' });
    const r1 = s.addRemote('h1');
    const remoteEntry = s.manager.entries.get(await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }], pinned: true }));
    s.boot(remoteEntry);
    const mainEntry = s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `${ORIGIN}/_pleiad/s/m1/file?path=a.md`, title: 'a.md', sessionId: 'm1' }], pinned: true }));
    s.boot(mainEntry);
    for (const e of [remoteEntry, mainEntry]) { e.shown = true; e.win.visible = true; }
    r1.minimize();
    assert.equal(remoteEntry.win.visible, false, 'つなぎ先の窓を最小化すると、その窓のピンの窓を隠す');
    assert.equal(mainEntry.win.visible, true, '主の窓のピンの窓はそのまま');
    s.raised.length = 0;
    r1.restore();
    assert.equal(remoteEntry.win.visible, true, '戻すと出す'); assert.equal(remoteEntry.win.focused, 0, 'フォーカスは取らない');
    assert.deepEqual(s.raised, [remoteEntry.win], 'その窓の前へ戻す');
    r1.visible = false; r1.emit('hide');
    assert.equal(remoteEntry.win.visible, false, '隠しても同じ');
    r1.show();
    assert.equal(remoteEntry.win.visible, true);
    // 主の窓のタブも入ったつなぎ先のピンの窓: つなぎ先の窓を隠したまま閉じると、残る窓は主の窓のピンになり、主の窓に合わせて出す
    s.manager._internals.addTab(remoteEntry, { id: 'm2', kind: 'frame', url: `${ORIGIN}/_pleiad/s/m1/file?path=b.md`, title: 'b.md', sessionId: 'm1' });
    r1.minimize();
    assert.equal(remoteEntry.win.visible, false);
    r1.close();
    assert.equal(remoteEntry.win.destroyed, false); assert.equal(remoteEntry.parent, 'main');
    assert.equal(remoteEntry.win.visible, true, '主の窓が出ていれば出す');
    // Windows: つなぎ先の窓を最小化しても触らない（OS が親子で隠す）
    const w = setup();
    const wr = w.addRemote('h1');
    const wEntry = w.manager.entries.get(await w.invoke(wr, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }], pinned: true }));
    w.boot(wEntry); wEntry.shown = true; wEntry.win.visible = true;
    wr.minimize(); assert.equal(wEntry.win.visible, true);
    wr.restore(); assert.equal(wEntry.win.inactive, undefined); assert.equal(w.raised.length, 0);
    t.ok('Mac: つなぎ先の窓の最小化・隠すにその窓のピンの窓が連動し、閉じたら残る窓は主の窓に合わせる（Windows は変わらない）', true);
  }

  // ---- windows の枠の一覧は、タブを開いた画面ごと。ほかの画面が開いたタブの会話は渡さない ----
  {
    const s = setup();
    const r1 = s.addRemote('h1'), r2 = s.addRemote('h2', { y: 700 });
    await s.invoke(r1, 'pleiad:preview-open', { tabs: [{ url: page('h1'), title: 'a.md', sessionId: 's1' }], pinned: true });
    await s.invoke(r2, 'pleiad:preview-open', { tabs: [{ url: page('h2', 'file', 's2'), title: 'b.md', sessionId: 's2' }], pinned: true });
    await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `${ORIGIN}/_pleiad/s/m1/file?path=a.md`, title: 'a.md', sessionId: 'm1' }] });
    await tick();
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-sessions'), ['m1'], '主の画面には主の画面が開いたタブの会話だけを返す');
    assert.deepEqual(await s.invoke(r1, 'pleiad:preview-sessions'), ['s1'], 'つなぎ先の画面にはその画面が開いたタブの会話だけを返す');
    assert.deepEqual(await s.invoke(r2, 'pleiad:preview-sessions'), ['s2'], '別のつなぎ先の画面には別の一覧を返す');
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-sessions').at(-1), ['m1'], '主の画面への知らせにも、つなぎ先の画面が開いたタブの会話は入れない');
    assert.deepEqual(s.sentOf(r1, 'pleiad:preview-sessions').at(-1), ['s1'], 'つなぎ先の画面への知らせにも、ほかの画面のタブの会話は入れない');
    assert.deepEqual(s.sentOf(r2, 'pleiad:preview-sessions').at(-1), ['s2'], '別のつなぎ先の画面への知らせも分ける');
    t.ok('windows の枠の一覧はタブを開いた画面ごとに届き、主の画面・別のつなぎ先の画面の会話は届かない', true);
  }

  // ---- 主の画面から開く別ホストのページ（リモートの窓は無い。行き先は main の接続の記録から） ----
  const hostFile = (hostId, sessionId = 's1', file = 'a.md') => ({ url: `/_pleiad/s/${sessionId}/file?path=${file}`, title: file, sessionId, hostId });
  {
    const s = setup({ connected: ['h1', 'h2'] });
    const id = await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1')], pinned: false });
    const entry = s.manager.entries.get(id);
    assert.ok(entry, 'リモートの窓が無くても開く');
    assert.equal(s.views.length, 1);
    assert.equal(s.views[0].webContents.url, page('h1'), '行き先はそのホストのプロキシの origin');
    assert.equal(s.views[0].options.webPreferences.session.partition, 'persist:remote-h1', 'そのホストの partition で読む');
    assert.equal(s.views[0].options.webPreferences.sandbox, true);
    s.boot(entry);
    const viz = await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `http://vabc.localhost:41501/viz/${'a'.repeat(64)}/index.html?embed=tab`, title: 'v', sessionId: 's1', hostId: 'h1' }] });
    assert.equal(viz, id, 'ピンの無い窓を使い回す');
    assert.equal(s.views[1].webContents.url.startsWith('http://vabc.localhost:41501/viz/'), true, '可視化はそのホストの隔離のポート');
    assert.equal(s.views[1].options.webPreferences.session.partition, 'persist:remote-h1');

    // 会話の宣言は、手元の会話と混ぜずホストを付ける
    await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `${ORIGIN}/_pleiad/s/s1/file?path=b.md`, title: 'b', sessionId: 's1' }] });
    assert.deepEqual(s.invoke(s.mainWin, 'pleiad:preview-sessions'), ['s1', { hostId: 'h1', sessionId: 's1' }], '同じ印の会話も、ホストで分ける');
    const remote = s.addRemote('h2');
    assert.deepEqual(s.invoke(remote, 'pleiad:preview-sessions'), [], 'つなぎ先の画面へは渡さない');

    // ページの頼み: 主の画面へ、main の記録のホストを付けて渡す。返事はそのページへだけ戻る
    s.fromView(s.views[0], JSON.stringify({ type: 'use-text', text: 'x', sessionId: 's1', requestId: 'r1' }));
    const asked = s.sentOf(s.mainWin, 'pleiad:preview-page-request');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].hostId, 'h1'); assert.equal(asked[0].sessionId, 's1'); assert.equal(asked[0].request.type, 'use-text');
    assert.equal(s.sentOf(remote, 'pleiad:preview-page-request').length, 0);
    const reply = { windowId: asked[0].windowId, message: { kind: 'reply', tabId: asked[0].tabId, requestId: 'r1', ok: true, result: 1 } };
    s.fire(remote, 'pleiad:preview-page-reply', reply);
    assert.equal(s.sentOf(s.views[0], 'pleiad:preview-view-result').length, 0, 'ほかの画面からの返事は通さない');
    s.fire(s.mainWin, 'pleiad:preview-page-reply', reply);
    assert.equal(s.sentOf(s.views[0], 'pleiad:preview-view-result').length, 1);
    assert.equal(s.sentOf(s.views[1], 'pleiad:preview-view-result').length, 0, '別のタブへは行かない');
    // 行き先の外へ動いたページ・隔離のページ・iframe からの頼みは捨てる
    s.views[0].webContents.mainFrame.url = page('h2');
    s.fromView(s.views[0], JSON.stringify({ type: 'use-text', text: 'x', sessionId: 's1' }));
    s.fromView(s.views[1], JSON.stringify({ type: 'use-text', text: 'x', sessionId: 's1' }));
    s.views[0].webContents.mainFrame.url = page('h1');
    s.fromView(s.views[0], JSON.stringify({ type: 'use-text', text: 'x', sessionId: 's1' }), { frame: { url: page('h1') } });
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').length, 1);

    // コメント類の写し合い: 同じホストの view は 1 つだけを通し、主の画面だけがそのホストの view へ返せる
    const said = { type: 'hello', sender: 'x' };
    await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1', 's1', 'c.md')] });
    const second = s.views.at(-1), extra = entry.tabs.at(-1);
    for (const view of [s.views[0], second, s.views[1]]) s.fireView(view, 'pleiad:preview-view-channel', { channel: 'pleiad-preview-ink', data: said });
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-host-channel'), [{ hostId: 'h1', channel: 'pleiad-preview-ink', data: said }], '1 つの view の知らせだけが、ホストを付けて主の画面へ届く');
    for (const from of [remote, s.mainWin]) s.fire(from, 'pleiad:preview-host-channel', { hostId: 'h1', channel: 'pleiad-preview-ink', data: said });
    s.fire(s.mainWin, 'pleiad:preview-host-channel', { hostId: 'h2', channel: 'pleiad-preview-ink', data: said });
    assert.deepEqual([s.views[0], second, s.views[1]].map(view => s.sentOf(view, 'pleiad:preview-view-channel').length), [1, 0, 0], 'つなぎ先の画面からは流せず、ほかのホストの分は届かない');
    assert.equal(s.sentOf(remote, 'pleiad:preview-host-channel').length, 0);
    s.fireView(s.views[0], 'pleiad:preview-view-channel', { channel: 'pleiad-preview-ink', data: said }, { url: page('h1') });
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-host-channel').length, 1, '本体のフレーム以外からは受けない');
    s.fire(s.mainWin, 'pleiad:preview-host-channel', {});
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-host-channel').slice(1), [{ hostId: 'h1', channel: 'pleiad.preview', data: { type: 'session-wanted' } }], '読み直した主の画面は、開いたままの窓のホストを知る');
    s.fire(entry.win, 'pleiad:preview-tab-closed', extra.id);

    // 右パネルに入れる: 見ているページを、ホストを付けて主の画面へ
    const [fileTab, vizTab] = entry.tabs;
    s.fire(entry.win, 'pleiad:preview-to-panel', fileTab.id);
    assert.deepEqual(s.sentOf(s.mainWin, 'pleiad:preview-receive'), [{ url: page('h1'), title: 'a.md', sessionId: 's1', kind: null, hostId: 'h1' }]);

    // 登録解除・取り消し: そのホストのタブだけ閉じ、接続を手放す
    await tick();
    assert.equal(s.manager.showsHost('h1'), true, '可視化が残っている間は接続を保つ');
    assert.deepEqual(s.released, []);
    assert.equal(entry.tabs.includes(vizTab), true);
    s.manager.dropHost('h1');
    await tick();
    assert.equal(s.manager.showsHost('h1'), false);
    assert.deepEqual(s.released, ['h1']);
    assert.deepEqual(entry.tabs.map(tab => tab.url), [`${ORIGIN}/_pleiad/s/s1/file?path=b.md`], '手元のタブは残る');
    assert.equal(s.views.every(view => view.webContents.destroyed), true);
    t.ok('主の画面から、別ホストのファイル・可視化を別窓で開く（リモートの窓は要らない。頼み・返事・会話の宣言はホストを付ける）', true);
  }

  {
    const s = setup({ connected: ['h1'] });
    const open = tabs => s.invoke(s.mainWin, 'pleiad:preview-open', { tabs, ports: [LOCAL_ISOLATED] });
    const bad = {
      'つないでいないホスト': hostFile('h2'),
      '知らないホスト': hostFile('h9'),
      '画面が組んだ行き先（そのホストの origin）': { ...hostFile('h1'), url: page('h1') },
      '手元の origin': { ...hostFile('h1'), url: `${ORIGIN}/_pleiad/s/s1/file?path=a.md` },
      '別のホストの origin': { ...hostFile('h1'), url: page('h2') },
      '別のホストの隔離のポート': { ...hostFile('h1'), url: `http://vabc.localhost:41502/viz/x/index.html` },
      '手元の隔離のポート': { ...hostFile('h1'), url: `http://vabc.localhost:${LOCAL_ISOLATED}/viz/x/index.html` },
      '外のサイト': { ...hostFile('h1'), url: 'https://example.com/' },
      '偽の会話（ページの会話と違う）': { ...hostFile('h1'), sessionId: 's2' },
      '会話の無いページ': { ...hostFile('h1'), sessionId: null },
      '会話のページの外へ上るパス': { ...hostFile('h1'), url: '/_pleiad/s/../../?token=x' },
      'ホストの画面そのもの': { ...hostFile('h1'), url: '/' },
      'ホストの印の形が違う': { ...hostFile('h1'), hostId: { toString: () => 'h1' } },
      '画面が組んだ view': { kind: 'view', url: page('h1'), title: 'x', partition: 'persist:remote-h1', hostId: 'h1', hostPage: true },
    };
    for (const [what, tab] of Object.entries(bad)) assert.equal(await open([tab]), null, what);
    assert.equal(await open([hostFile('h1'), bad['別のホストの origin']]), null, '1 つでも通らなければ全部開かない');
    assert.equal(s.views.length, 0);
    // 登録したつなぎ先の画面が、主の画面の別ホストの口を名乗っても使えない
    const remote = s.addRemote('h2');
    assert.equal(await s.invoke(remote, 'pleiad:preview-open', { tabs: [hostFile('h1')] }), null);
    assert.equal(s.prepared.includes('h1') && s.prepared.every(id => id !== 'h9' || typeof id === 'string'), true);
    // タブを外へ drag して作る道でも、リモートの窓の無い view は通さない
    const dropped = await s.invoke(s.mainWin, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: bad['画面が組んだ view'] });
    assert.deepEqual(dropped, { accepted: false });
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: hostFile('h1') }), { accepted: false });
    assert.equal(s.views.length, 0);
    t.ok('主の画面から開く道も、別ホストの混入・任意の URL・偽の会話を通さない', true);
  }
}
