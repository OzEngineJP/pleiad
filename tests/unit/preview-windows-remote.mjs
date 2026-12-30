import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { createPreviewWindows } from '../../desktop/preview-windows.cjs';
import { remoteTab, pageSessionOf, viewPageRequest } from '../../desktop/preview-windows-logic.cjs';

export const name = 'preview-windows-remote';
export const title = 'プレビューの窓: 主の画面から別ホストのページを開く（行き先の検査・ページの頼みの行き先・右パネルへ戻す）';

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
  // 主の画面がつないでいるホスト（desktop/host-pages.cjs の代わり）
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
  const manager = createPreviewWindows({
    BrowserWindow: FakeWindow, WebContentsView: FakeView, ipcMain, nativeTheme: { shouldUseDarkColors: false }, trust,
    session: { fromPartition: p => ({ partition: p }) },
    screen: { getDisplayMatching: () => ({ workArea: AREA }), getDisplayNearestPoint: () => ({ workArea: AREA }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    getMain: () => mainWin, origin: () => ORIGIN, external() {}, icon: 'i', platform, log() {},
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
  return { manager, wins, views, mainWin, fire, invoke, sentOf, boot, fromView, fireView, metas, advanceTimers, raised, linked, released, prepared, setClock: v => { clock = v; } };
}

export default async function(t) {
  const hostFile = (hostId, sessionId = 's1', file = 'a.md') => ({ url: `/_pleiad/s/${sessionId}/file?path=${file}`, title: file, sessionId, hostId });
  // ---- 純粋な検査: 別ホストのページのタブの行き先 ----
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
    t.ok('つなぎ先のタブの行き先は、そのホストのプロキシの origin と隔離のポートだけ（手元・別のホスト・外は断る）', true);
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

  // ---- 頼みの後にタブを別の窓へ移しても、返事はその view へ届く（view は読み直さずに付け替えるので、ページは返事を待っている） ----
  {
    const s = setup({ connected: ['h1'] });
    const open = async (...files) => s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: files.map(f => hostFile('h1', 's1', f)), pinned: true }));
    const a = await open('a.md', 'b.md'), b = await open('c.md');
    s.boot(a); s.boot(b);
    const tabId = a.tabs[0].id, view = a.views.get(tabId);
    s.fromView(view, JSON.stringify({ type: 'jump', sessionId: 's1', event: {} }));
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-page-request').at(-1).windowId, a.id, '頼みは元の窓の印で届く');
    await s.manager._internals.moveTabs(a, [tabId], b, null);
    assert.equal(b.views.get(tabId), view, 'view はそのまま移る');
    const reply = requestId => ({ windowId: a.id, message: { kind: 'reply', tabId, requestId, ok: true, result: { held: true } } });
    const results = () => s.sentOf(view, 'pleiad:preview-view-result');
    s.fire(b.win, 'pleiad:preview-page-reply', reply('x1'));
    s.fire(new EventEmitter(), 'pleiad:preview-page-reply', reply('x3'));
    assert.equal(results().length, 0, '移した後も主の画面以外の返事は届かない');
    s.fire(s.mainWin, 'pleiad:preview-page-reply', reply('q1'));
    assert.deepEqual(results(), [{ requestId: 'q1', ok: true, result: { held: true } }], '元の窓の印の返事でも、移した先の view へ届く');
    assert.equal(s.sentOf(a.win, 'pleiad:preview-page-reply').length + s.sentOf(b.win, 'pleiad:preview-page-reply').length, 0, '窓の画面へは送らない');
    // 元の窓が閉じた後（最後のタブも移した）でも届く
    await s.manager._internals.moveTabs(a, [a.tabs[0].id], b, null);
    assert.equal(a.win.destroyed, true);
    s.fire(s.mainWin, 'pleiad:preview-page-reply', reply('q2'));
    assert.deepEqual(results().at(-1), { requestId: 'q2', ok: true, result: { held: true } }, '元の窓が閉じていても届く');
    // タブを閉じた後は、どこへも送らない
    s.fire(b.win, 'pleiad:preview-tab-closed', tabId);
    s.fire(s.mainWin, 'pleiad:preview-page-reply', reply('q3'));
    assert.equal(results().length, 2);
    t.ok('頼みの後にタブを別の窓へ移しても、返事は移した先の view へ届く（持ち主の照合はそのまま）', true);
  }

  // ---- 窓から外した view は webContents（描画のプロセス）まで閉じる。窓どうしで移すときは閉じない ----
  {
    const s = setup({ connected: ['h1'] });
    const open = async (...files) => s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: files.map(f => hostFile('h1', 's1', f)), pinned: true }));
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
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').at(-1)?.url, page('h1', 'file', 's1', 'b.md'), '戻す知らせは閉じる前の view から作る');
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
    s.manager.dropHost('h1');
    for (const id of [tc, td, te]) assert.equal(closed(id), true, 'ホストの登録を外したら、そのホストの view を閉じる');
    assert.ok([...views.values()].every(v => v.webContents.destroyed), '窓に残った view は無い');
    t.ok('閉じる・右パネルへ戻す・ホストの登録を外すと view の webContents を閉じる。窓どうしで移すときは閉じない', true);
  }

  // ---- 窓の画面がメニューを出している間は、view の絵を敷いてから view を隠し、閉じたら view を戻してから絵を外す ----
  {
    const s = setup({ connected: ['h1'] });
    const entry = s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1')], pinned: true }));
    s.boot(entry);
    const tabId = entry.tabs[0].id;
    const view = entry.views.get(tabId);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    let captureResult = () => Promise.resolve({ isEmpty: () => false, toPNG: () => png });
    view.webContents.capturePage = () => captureResult();
    assert.equal(view.visible, true);

    // 絵が取れて窓が敷き終えた合図で初めて view を隠す（白い瞬間を出さない）
    s.fire(entry.win, 'pleiad:preview-overlay', true);
    assert.equal(view.visible, true, '絵を敷き終える前は view をまだ隠さない');
    await tick();
    const sent = s.sentOf(entry.win, 'pleiad:preview-backdrop');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].tabId, tabId);
    assert.deepEqual(sent[0].png, png);
    assert.equal(view.visible, true, '敷き終えの合図を待つ間は view を隠さない');
    s.fire(entry.win, 'pleiad:preview-backdrop-ready', sent[0].seq + 99);
    assert.equal(view.visible, true, '違う seq の合図では隠さない');
    s.fire(entry.win, 'pleiad:preview-backdrop-ready', sent[0].seq);
    assert.equal(view.visible, false, '敷き終えたら view を隠す');

    // 閉じたら先に view を戻し、短い間の後に絵を外す
    s.fire(entry.win, 'pleiad:preview-overlay', false);
    assert.equal(view.visible, true, '閉じたらすぐ view を戻す');
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-backdrop').length, 1, 'view を戻した直後はまだ絵を外さない');
    s.advanceTimers(100);
    assert.equal(s.sentOf(entry.win, 'pleiad:preview-backdrop').at(-1), null, '戻した後に絵を外す');

    // 絵が取れない（失敗・空）・遅いときは待たせずに view を隠す
    captureResult = () => Promise.reject(new Error('capture failed'));
    s.fire(entry.win, 'pleiad:preview-overlay', true);
    await tick();
    assert.equal(view.visible, false, 'capturePage が失敗しても待たずに隠す');
    s.fire(entry.win, 'pleiad:preview-overlay', false);
    assert.equal(view.visible, true);

    captureResult = () => new Promise(() => {});   // 返らない
    s.fire(entry.win, 'pleiad:preview-overlay', true);
    assert.equal(view.visible, true);
    s.advanceTimers(300);
    assert.equal(view.visible, false, '遅いときはタイムアウトで絵なしのまま隠す');
    s.fire(entry.win, 'pleiad:preview-overlay', false);
    assert.equal(view.visible, true);

    s.fire(s.mainWin, 'pleiad:preview-overlay', true);
    assert.equal(view.visible, true, '窓の画面でない送り元からは受けない');
    t.ok('メニューの間は直前の view の絵を敷いてから隠し、閉じたら戻してから外す。失敗・遅延でも待たせない', true);
  }

  // ---- 窓の view は窓の状態（最大化）と操作（右パネルへ・最大化・閉じる）を main とやり取りする ----
  {
    const s = setup({ connected: ['h1'] });
    const entry = s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1')], pinned: true }));
    s.boot(entry);
    const view = entry.views.get(entry.tabs[0].id);
    let maxState = false;
    entry.win.isMaximized = () => maxState;
    entry.win.maximize = () => { maxState = true; entry.win.emit('maximize'); };
    entry.win.unmaximize = () => { maxState = false; entry.win.emit('unmaximize'); };
    s.fireView(view, 'pleiad:preview-view-window', 'hello');
    assert.deepEqual(s.sentOf(view, 'pleiad:preview-view-window'), [{ max: false }], 'hello で今の最大化の状態を返す');
    s.fireView(view, 'pleiad:preview-view-window', 'max');
    assert.equal(maxState, true, 'max で窓を最大化する');
    assert.deepEqual(s.sentOf(view, 'pleiad:preview-view-window').at(-1), { max: true }, '最大化の変化を view へ知らせる');
    s.fireView(view, 'pleiad:preview-view-window', 'max');
    assert.equal(maxState, false, 'もう 1 度 max で元に戻す');
    assert.deepEqual(s.sentOf(view, 'pleiad:preview-view-window').at(-1), { max: false });
    // 本体のフレーム以外・別の origin からは受けない
    s.fireView(view, 'pleiad:preview-view-window', 'max', { url: page('h1') });
    assert.equal(maxState, false, 'iframe からの窓の操作は受けない');
    view.webContents.mainFrame.url = page('h2');
    s.fireView(view, 'pleiad:preview-view-window', 'max');
    assert.equal(maxState, false, '行き先の外へ動いたページからの操作は受けない');
    view.webContents.mainFrame.url = page('h1');
    s.fireView(view, 'pleiad:preview-view-window', 'toPanel');
    await tick();
    assert.equal(s.sentOf(s.mainWin, 'pleiad:preview-receive').length, 1, 'toPanel で右パネルへ戻す');
    assert.equal(entry.win.destroyed, true, '最後のタブを戻したら窓を閉じる');
    t.ok('別ホストの view も窓の最大化状態と toPanel / max / close をやり取りする', true);
  }

  // ---- 窓の view の遷移: page-title-updated を今の窓へ知らせ、窓移動・右パネルへ戻すときも今の題と今のファイルになる ----
  {
    const s = setup({ connected: ['h1'] });
    const entryA = s.manager.entries.get(await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1', 's1', 'dir')], pinned: true }));
    s.boot(entryA);
    const tab = entryA.tabs[0];
    const view = entryA.views.get(tab.id);
    const nextUrl = page('h1', 'file', 's1', 'next.md');
    view.webContents.url = nextUrl;
    view.webContents.mainFrame.url = nextUrl;
    view.webContents.emit('did-navigate', {}, nextUrl);
    view.webContents.emit('page-title-updated', {}, 'next.md · Pleiad');
    const titlesA = s.sentOf(entryA.win, 'pleiad:preview-tab-title');
    assert.deepEqual(titlesA, [{ id: tab.id, title: 'next.md · Pleiad' }], 'hostPage の view の題の変化を窓へ知らせる');
    // 文字列以外・長すぎる題・行き先の外へ動いた view は守る
    view.webContents.emit('page-title-updated', {}, 123);
    view.webContents.emit('page-title-updated', {}, 'x'.repeat(500));
    assert.equal(s.sentOf(entryA.win, 'pleiad:preview-tab-title').length, 2);
    assert.ok(s.sentOf(entryA.win, 'pleiad:preview-tab-title')[1].title.length <= 220, '長い題は上限で切る');
    view.webContents.url = page('h2', 'file', 's1', 'evil.md');
    view.webContents.emit('page-title-updated', {}, 'evil.md · Pleiad');
    assert.equal(s.sentOf(entryA.win, 'pleiad:preview-tab-title').length, 2, '行き先の外へ動いた view の題は送らない');
    view.webContents.url = nextUrl;
    // 隔離のページ（viz）の view は対象外
    await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [{ url: `http://vabc.localhost:41501/viz/${'a'.repeat(64)}/index.html`, title: 'v', sessionId: 's1', hostId: 'h1' }], pinned: false });
    const vizEntry = [...s.manager.entries.values()].find(e => e !== entryA && !e.spare);
    s.boot(vizEntry);
    const vizView = vizEntry.views.get(vizEntry.tabs[0].id);
    vizView.webContents.emit('page-title-updated', {}, 'changed');
    assert.equal(s.sentOf(vizEntry.win, 'pleiad:preview-tab-title').length, 0, '隔離のページの view は題を伝えない');
    // 窓の画面が整えた題を tabInfo で main に戻す（A の setTitle と同じ道）
    s.fire(entryA.win, 'pleiad:preview-tab-info', { id: tab.id, title: 'next.md' });
    assert.equal(tab.title, 'next.md');
    assert.equal(tab.url, nextUrl, 'did-navigate でタブの記録の URL も今のファイルへ更新する');
    // 別の窓へ移したあとも、新しい題と URL が引き継がれ、その後の遷移も移した先の窓へ届く
    await s.manager._internals.moveTabs(entryA, [tab.id], vizEntry, null);
    const moved = vizEntry.tabs.find(t => t.id === tab.id);
    assert.equal(moved.title, 'next.md');
    assert.equal(moved.url, nextUrl);
    const thirdUrl = page('h1', 'file', 's1', 'third.md');
    view.webContents.url = thirdUrl;
    view.webContents.emit('did-navigate', {}, thirdUrl);
    view.webContents.emit('page-title-updated', {}, 'third.md · Pleiad');
    assert.deepEqual(s.sentOf(vizEntry.win, 'pleiad:preview-tab-title'), [{ id: tab.id, title: 'third.md · Pleiad' }], '移した先の窓へ題の変化が届く');
    s.fire(vizEntry.win, 'pleiad:preview-tab-info', { id: tab.id, title: 'third.md' });
    // 右パネルへ戻すと、今のファイル（third.md）と今の題（third.md）で戻る
    s.fire(vizEntry.win, 'pleiad:preview-to-panel', tab.id);
    await tick();
    const received = s.sentOf(s.mainWin, 'pleiad:preview-receive').at(-1);
    assert.equal(received.url, thirdUrl, '右パネルへ戻すと今のファイルが開く');
    assert.equal(received.title, 'third.md', '右パネルへ戻すと今の題になる');
    assert.equal(received.hostId, 'h1');
    t.ok('別ホストの view で別ファイルへ移るとタブ名・URL が追従し、窓移動・右パネル戻しでも今のファイルと題になる', true);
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
      assert.deepEqual(Object.keys(filePage.exposed).sort(), ['pleiadPage', 'pleiadPreviewView', 'pleiadPreviewWindow', 'plyPage']);
      assert.equal(filePage.exposed.pleiadPreviewView, true, 'ファイルのページに、窓の view で開いている印を出す（コメントの道具の条件を、開いた画面の中継から受ける）');
      assert.equal(filePage.exposed.pleiadPage(JSON.stringify({ type: 'jump' })), undefined, '送るだけで値を返さない（ページは返事の事件を待つ）');
      filePage.exposed.plyPage('x'.repeat(70000)); filePage.exposed.pleiadPage({ type: 'jump' });
      filePage.exposed.pleiadPreviewWindow('hello'); filePage.exposed.pleiadPreviewWindow('max'); filePage.exposed.pleiadPreviewWindow('evil');
      assert.deepEqual(filePage.sent, [
        ['pleiad:preview-view-page', '{"type":"jump"}'],
        ['pleiad:preview-view-window', 'hello'],
        ['pleiad:preview-view-window', 'max'],
      ], '長すぎる・文字でない頼みと知らない窓の操作は送らない');
      filePage.listeners['pleiad:preview-view-result'][0]({}, { requestId: 'r1', ok: true, result: 1 });
      assert.deepEqual([filePage.events[0].type, filePage.events[0].detail], ['pleiad:page-result', { requestId: 'r1', ok: true, result: 1 }], '返事は pleiad:page-result の事件でページへ');
      filePage.listeners['pleiad:preview-view-window'][0]({}, { max: true });
      assert.deepEqual([filePage.events[1].type, filePage.events[1].detail], ['pleiad:preview-window', { max: true }], '窓の状態は pleiad:preview-window の事件でページへ');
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

  // ---- 主の画面から開く別ホストのページ（行き先は main の接続の記録から） ----
  {
    const s = setup({ connected: ['h1', 'h2'] });
    const id = await s.invoke(s.mainWin, 'pleiad:preview-open', { tabs: [hostFile('h1')], pinned: false });
    const entry = s.manager.entries.get(id);
    assert.ok(entry, '主の画面から開く');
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
    const remote = s.views[0];
    assert.deepEqual(s.invoke(remote, 'pleiad:preview-sessions'), [], '別ホストのページへは渡さない');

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
    assert.deepEqual([s.views[0], second, s.views[1]].map(view => s.sentOf(view, 'pleiad:preview-view-channel').length), [1, 0, 0], '別ホストのページからは流せず、ほかのホストの分は届かない');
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
    t.ok('主の画面から、別ホストのファイル・可視化を別窓で開く（頼み・返事・会話の宣言はホストを付ける）', true);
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
    // 主の画面以外からは接続先を用意しない。
    const before = s.prepared.length;
    assert.throws(() => s.invoke({}, 'pleiad:preview-open', { tabs: [hostFile('h1')] }), /Invalid sender/);
    assert.equal(s.prepared.length, before);
    assert.equal(s.prepared.includes('h1') && s.prepared.every(id => id !== 'h9' || typeof id === 'string'), true);
    // タブを外へ drag して作る道でも、画面が組んだ view は通さない
    const dropped = await s.invoke(s.mainWin, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: bad['画面が組んだ view'] });
    assert.deepEqual(dropped, { accepted: false });
    assert.deepEqual(await s.invoke(s.mainWin, 'pleiad:preview-panel-drop', { screen: { x: 1500, y: 900 }, tab: hostFile('h1') }), { accepted: false });
    assert.equal(s.views.length, 0);
    t.ok('主の画面から開く道も、別ホストの混入・任意の URL・偽の会話を通さない', true);
  }
}
