// 右パネルの別ウィンドウ（desktop/panel-windows.cjs）の、Electron を起こさずに確かめられる部分。
//   - 置き場所: メインの窓の横、画面の作業領域の中（screen.getDisplayMatching）
//   - 口: メインの窓（ローカルの本体）だけが開く・前に出すを通る。URL は主プロセスが組む。組の名前の形を確かめる
//   - 窓の信頼の種類は panel（ローカルの窓の口は通らない）
//   - メインの窓に付いて隠れる・出る・読み直す・閉じる。窓が消えたらメインへ知らせる
//   - preload の plyDesktop.panelWindow
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { createPanelWindows, isPairId, panelWindowUrl, placeBeside, MAX_WINDOWS } = require('../../desktop/panel-windows.cjs');
const { createWindowTrust } = require('../../desktop/window-trust.cjs');

export const name = 'desktop-panel-windows';
export const title = 'デスクトップ版の右パネルの別ウィンドウ: 置き場所・口の信頼・メインの窓に付いて動く';

const PAIR = 'abcdef0123456789abcdef01';
const ORIGIN = 'http://127.0.0.1:7420';

class FakeWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.destroyed = false; this.visible = false; this.minimized = false; this.focused = 0;
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1200, height: options.height ?? 850 };
    this.loaded = [];
    const contents = new EventEmitter();
    contents.sent = [];
    contents.send = (channel, ...args) => contents.sent.push([channel, ...args]);
    contents.setWindowOpenHandler = fn => { contents.openHandler = fn; };
    contents.mainFrame = { url: '' };
    this.webContents = contents;
  }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  show() { this.visible = true; this.emit('show'); }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; this.emit('hide'); }
  focus() { this.focused++; }
  removeMenu() {}
  getBounds() { return { ...this.bounds }; }
  async loadURL(url) { this.loaded.push(url); this.webContents.mainFrame.url = url; }
  close() { this.destroyed = true; this.emit('closed'); }
}

function setup({ area = { x: 0, y: 0, width: 2560, height: 1400 } } = {}) {
  const trust = createWindowTrust();
  const main = new FakeWindow({ x: 100, y: 80, width: 1200, height: 850 });
  main.webContents.mainFrame.url = `${ORIGIN}/?token=t1`;
  trust.register(main, { kind: 'local', origin: ORIGIN });
  const handlers = {};
  const created = [];
  const external = [];
  let target = { origin: ORIGIN, token: 't1' };
  const panels = createPanelWindows({
    BrowserWindow: class extends FakeWindow { constructor(options) { super(options); created.push(this); } },
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    screen: { getDisplayMatching: () => ({ workArea: area }) },
    trust, getMainWindow: () => main, target: () => target, preload: '/x/preload.cjs', external: url => external.push(url),
  });
  panels.attach();
  const from = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  return { trust, main, handlers, created, external, panels, from, setTarget: next => { target = next; } };
}

export default async function (t) {
  // ---- 純粋な部品
  {
    assert.ok(isPairId(PAIR)); assert.equal(isPairId('a/b'), false); assert.equal(isPairId(''), false); assert.equal(isPairId(7), false);
    const url = new URL(panelWindowUrl(ORIGIN, PAIR, 'secret'));
    assert.equal(url.origin, ORIGIN); assert.equal(url.pathname, '/');
    assert.equal(url.searchParams.get('panelWindow'), PAIR); assert.equal(url.searchParams.get('token'), 'secret');
    const webLink = fs.readFileSync(path.join(ROOT, 'web', 'panel-window-link.mjs'), 'utf8');
    assert.ok(webLink.includes(String(/^[A-Za-z0-9_-]{8,64}$/)), '組の名前の形は画面と同じ');
    t.ok('組の名前と URL の形は画面（web/panel-window-link.mjs）と同じ', true);

    const area = { x: 0, y: 0, width: 1920, height: 1080 };
    assert.deepEqual(placeBeside({ x: 100, y: 50, width: 1000, height: 900 }, area), { x: 1100, y: 50, width: 720, height: 860 }, '右に入れば右');
    assert.deepEqual(placeBeside({ x: 1000, y: 50, width: 900, height: 900 }, area), { x: 280, y: 50, width: 720, height: 860 }, '右に入らなければ左');
    const full = placeBeside({ x: 0, y: 0, width: 1920, height: 1080 }, area);
    assert.equal(full.x, 1200, '両側に入らなければメインの右端に重ねる'); assert.ok(full.x + full.width <= 1920);
    const small = placeBeside({ x: -50, y: -40, width: 800, height: 600 }, { x: 0, y: 25, width: 1024, height: 700 });
    assert.ok(small.x >= 0 && small.x + small.width <= 1024 && small.y >= 25 && small.y + small.height <= 725, `作業領域の中（${JSON.stringify(small)}）`);
    const second = placeBeside({ x: 2000, y: 100, width: 1200, height: 900 }, { x: 1920, y: 0, width: 2560, height: 1400 });
    assert.ok(second.x >= 1920, '2 枚目の画面ではその画面の中');
    t.ok('置き場所: メインの窓の右・左・重ねる。いつも作業領域の中', true);
  }

  // ---- 口の信頼
  {
    const { trust, main, handlers, created, from } = setup();
    assert.equal(await handlers['pleiad:panel-window-open'](from(main), PAIR), true);
    assert.equal(created.length, 1);
    const win = created[0];
    assert.equal(win.loaded[0], panelWindowUrl(ORIGIN, PAIR, 't1'), 'URL は主プロセスがメインの窓の先とトークンで組む');
    assert.equal(win.options.webPreferences.sandbox, true); assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.session, undefined, 'メインと同じ保存領域（BroadcastChannel が届く）');
    assert.equal(win.options.x, 1300, 'メインの窓の右に置く');
    assert.throws(() => handlers['pleiad:panel-window-open'](from(win), PAIR), /Invalid sender/, '別ウィンドウからは開けない');
    assert.equal(trust.find(from(win), ['local']), null, '別ウィンドウはローカルの窓の口（フォルダーの選択・更新・帯の色）を通らない');
    assert.equal(trust.find(from(win), ['panel'])?.pairId, PAIR);
    await assert.rejects(async () => handlers['pleiad:panel-window-open'](from(main), '../evil'), /invalid pairId/);
    const remote = new FakeWindow(); remote.webContents.mainFrame.url = 'http://127.0.0.1:51001/';
    trust.register(remote, { kind: 'remote', origin: 'http://127.0.0.1:51001' });
    assert.throws(() => handlers['pleiad:panel-window-open'](from(remote), PAIR), /Invalid sender/, 'リモートの窓からは開けない');
    assert.throws(() => handlers['pleiad:panel-window-focus'](from(remote), PAIR), /Invalid sender/);
    t.ok('口: メインの窓だけが開く・前に出すを通る。別ウィンドウの信頼の種類は panel', true);

    win.emit('ready-to-show');
    assert.equal(win.visible, true);
    win.visible = false; win.minimized = true;
    assert.equal(await handlers['pleiad:panel-window-focus'](from(main), PAIR), true);
    assert.equal(win.visible && !win.minimized, true, '前に出すは最小化を戻す');
    assert.equal(await handlers['pleiad:panel-window-open'](from(main), PAIR), true);
    assert.equal(created.length, 1, '同じ組をもう一度開いたら前に出すだけ');
    assert.equal(await handlers['pleiad:panel-window-focus'](from(main), 'zzzzzzzzzzzz'), false);
    t.ok('前に出す・同じ組は 1 枚', true);
  }

  // ---- リンク・移動
  {
    const { main, handlers, created, external, from } = setup();
    await handlers['pleiad:panel-window-open'](from(main), PAIR);
    const win = created[0];
    assert.deepEqual(win.webContents.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
    let prevented = false;
    win.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://example.com/x');
    assert.equal(prevented, true); assert.deepEqual(external, ['https://example.com/', 'https://example.com/x']);
    prevented = false;
    win.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, `${ORIGIN}/?panelWindow=${PAIR}`);
    assert.equal(prevented, false, '同じオリジンの中の移動は通す');
    t.ok('リンク: 新しい窓は開かせず既定のブラウザーへ', true);
  }

  // ---- メインの窓に付いて動く
  {
    const { main, handlers, created, from, panels, setTarget } = setup();
    await handlers['pleiad:panel-window-open'](from(main), PAIR);
    const win = created[0];
    win.emit('ready-to-show');
    main.hide();
    assert.equal(win.visible, false, 'メインを隠したら（トレイに残る）一緒に隠れる');
    main.show();
    assert.equal(win.visible, true, 'メインを出したら一緒に出る');

    panels.retarget({ origin: ORIGIN, token: 't1' });
    assert.equal(win.loaded.length, 1, '先が同じなら読み直さない');
    setTarget({ origin: 'http://127.0.0.1:7421', token: 't2' });
    panels.retarget({ origin: 'http://127.0.0.1:7421', token: 't2' });
    assert.equal(win.loaded.at(-1), panelWindowUrl('http://127.0.0.1:7421', PAIR, 't2'), 'サーバーが替わったら同じ組で読み直す');

    win.close();
    assert.deepEqual(main.webContents.sent.at(-1), ['pleiad:panel-window-closed', PAIR], '窓が消えたらメインへ知らせる');
    assert.equal(panels.size, 0);

    for (let i = 0; i < MAX_WINDOWS; i++) await handlers['pleiad:panel-window-open'](from(main), `${PAIR.slice(0, 20)}000${i}`);
    assert.equal(await handlers['pleiad:panel-window-open'](from(main), `${PAIR.slice(0, 20)}9999`), false, '数の上限で止める');
    main.close();
    assert.equal(created.slice(1).every(w => w.isDestroyed()), true, 'メインの窓が消えたら閉じる');
    t.ok('メインの窓に付いて隠れる・出る・読み直す・閉じる', true);
  }

  // ---- main.cjs の配線
  {
    const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.cjs'), 'utf8');
    assert.ok(main.includes('panelWindows?.retarget({ origin, token: next.token })'), '読み直し（reloadWindow）で別ウィンドウも新しい先へ');
    assert.ok(/will-quit'[^\n]*panelWindows\?\.closeAll\(\)/.test(main), '終了で閉じる');
    assert.ok(/'pleiad:open-external'[\s\S]{0,80}\['local', 'panel'\]/.test(main), 'リンクを開く口だけは別ウィンドウも通る');
    t.ok('main.cjs: 読み直し・終了・リンクの口', true);
  }

  // ---- preload
  {
    const exposed = {}, invoked = [], listeners = {};
    const electron = {
      contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
      ipcRenderer: {
        send: () => {}, sendSync: () => true,
        invoke: (channel, ...args) => { invoked.push([channel, ...args]); return Promise.resolve(true); },
        on: (channel, fn) => { (listeners[channel] ??= []).push(fn); }, removeListener: () => {},
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'desktop', 'preload.cjs'), 'utf8'), {
      require: m => { if (m === 'electron') return electron; throw new Error(m); }, process: { platform: 'darwin' },
    }, { filename: 'preload.cjs' });
    const bridge = exposed.plyDesktop.panelWindow;
    await bridge.open(PAIR); await bridge.focus(PAIR);
    assert.deepEqual(invoked, [['pleiad:panel-window-open', PAIR], ['pleiad:panel-window-focus', PAIR]]);
    const gone = [];
    bridge.onClosed(id => gone.push(id));
    for (const fn of listeners['pleiad:panel-window-closed']) fn({}, PAIR);
    assert.deepEqual(gone, [PAIR]);
    t.ok('preload: plyDesktop.panelWindow の開く・前に出す・消えた知らせ', true);
  }
}
