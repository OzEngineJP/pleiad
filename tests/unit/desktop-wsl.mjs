// WSL ホストの窓（desktop/wsl-windows.cjs・desktop/wsl-preload.cjs。docs/specs/desktop.md）。
// Electron も WSL も要らない。BrowserWindow・hosts（desktop/wsl.cjs の口）・trust は身代わりで、preload は読み込み器で読み、electron を差し替える。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { createWindowTrust } = require('../../desktop/window-trust.cjs');
const ww = require('../../desktop/wsl-windows.cjs');

export const name = 'desktop-wsl';
export const title = 'WSL ホストの窓: 引数の往復・セッションの分離・preload の出し分け・窓の信任・一覧と開くの口';

/** preload を偽の electron で走らせ、exposeInMainWorld に渡ったものと送った口を集める。
 * 読み込み器で読み、electron と process の argv・platform だけを差し替える（製品コードを文字列で読まない） */
function runPreload(file, argv = [], platform = 'win32') {
  const exposed = {}, sent = [], invoked = [];
  const listeners = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
    ipcRenderer: {
      send: (ch, ...a) => sent.push([ch, ...a]),
      invoke: (ch, ...a) => { invoked.push([ch, ...a]); return Promise.resolve(null); },
      sendSync: () => true,
      on: (ch, fn) => { (listeners[ch] ??= []).push(fn); }, removeListener: () => {},
    },
  };
  const target = require.resolve(path.join(ROOT, 'desktop', file));
  const load = Module._load;
  const savedArgv = process.argv;
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Module._load = function (id, ...rest) {
    if (id === 'electron') return electron;
    if (rest[0]?.filename === target) throw new Error(`preload は ${id} を読めない（sandbox）`);
    return load.call(this, id, ...rest);
  };
  process.argv = argv;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    delete require.cache[target];
    require(target);
  } finally {
    Module._load = load;
    process.argv = savedArgv;
    Object.defineProperty(process, 'platform', savedPlatform);
    delete require.cache[target];
  }
  return { exposed, sent, invoked, listeners };
}

export default async function (t) {
  // ---- 引数の往復とセッションの名前
  {
    const arg = ww.encodeWslArg({ distro: 'Ubuntu 22.04', hostName: 'Ubuntu 22.04' });
    const back = ww.decodeWslArg(['electron', arg]);
    t.ok('引数はディストロの名前を往復する（空白も保つ）', back?.distro === 'Ubuntu 22.04' && back?.hostName === 'Ubuntu 22.04');
    t.ok('壊れた引数・無い引数は null', ww.decodeWslArg(['electron']) === null && ww.decodeWslArg(['--pleiad-wsl=%7Bbad']) === null && ww.decodeWslArg(['--pleiad-wsl=' + encodeURIComponent('{"distro":""}')]) === null);
    const a = ww.partitionForWsl('Ubuntu-22.04'), b = ww.partitionForWsl('Ubuntu-22.04'), c = ww.partitionForWsl('Debian');
    t.ok('セッションの名前はディストロごとに決まった形で、別のディストロと混ざらない', /^persist:wsl-[0-9a-f]{16}$/.test(a) && a === b && a !== c);
  }

  // ---- preload の出し分け
  {
    const arg = ww.encodeWslArg({ distro: 'Ubuntu-22.04', hostName: 'Ubuntu-22.04' });
    const { exposed, listeners } = runPreload('wsl-preload.cjs', ['electron', arg]);
    const desk = exposed.pleiadDesktop ?? exposed.plyDesktop;
    const wsl = exposed.pleiadWsl ?? exposed.plyWsl;
    t.ok('WSL の窓には plyWsl と plyDesktop（縮小版）を渡す', wsl?.distro === 'Ubuntu-22.04' && wsl?.shell === 'desktop' && desk?.platform === 'win32');
    t.ok('窓の枠・前面・完了通知の口はある', typeof desk?.setTitleBar === 'function' && typeof desk?.notifyCompletion === 'function'
      && typeof desk?.windowFront?.get === 'function' && typeof desk?.onNotificationClick === 'function');
    t.ok('手元の PC のブリッジ（chooseFolder・update・hosts・hostConnections・loginItem・systemAudio・callShare）は渡さない',
      !desk?.chooseFolder && !desk?.update && !desk?.hosts && !desk?.hostConnections && !desk?.loginItem && !desk?.systemAudio && !desk?.callShare);
    t.ok('プレビューの窓と通話の窓の口も渡さない', !desk?.previewWindows && !desk?.callNotification && !desk?.callWindow);
    desk.onNotificationClick(() => {});
    t.ok('通知のクリックは pleiad:notification-click を聞く', typeof listeners['pleiad:notification-click']?.[0] === 'function');
    const bad = runPreload('wsl-preload.cjs', ['electron']);
    t.ok('引数が無ければ何も晒さない', Object.keys(bad.exposed).length === 0);
  }

  // ---- 窓の作成・信任・一覧と開くの口
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-desktop-wsl-'));
  try {
    const createdWindows = [];
    /** 次の loadURL の失敗の code（Electron の形。ERR_CONNECTION_REFUSED・ERR_ABORTED など）を順に */
    const loadFailures = [];
    const ipcHandles = new Map();
    const ipcListeners = new Map();
    class FakeWindow extends EventEmitter {
      constructor(opts = {}) {
        super();
        this.opts = opts;
        this._destroyed = false;
        this.webContents = new EventEmitter();
        this.webContents.mainFrame = { url: 'about:blank' };
        this.webContents.setWindowOpenHandler = handler => { this.openLink = handler; };
        this.webContents.send = () => {};
        this.webContents.reload = () => {};
        this.webContents.isDestroyed = () => this._destroyed;
        if (!opts._local) createdWindows.push(this);
      }
      isDestroyed() { return this._destroyed; }
      isMinimized() { return false; }
      isVisible() { return true; }
      isFocused() { return false; }
      removeMenu() {}
      show() {}
      focus() {}
      setTitle() {}
      setTitleBarOverlay() {}
      loadURL(u) {
        this.loaded = u; this.webContents.mainFrame.url = u; this.loads = (this.loads ?? 0) + 1;
        const fail = loadFailures.shift();
        return fail ? Promise.reject(Object.assign(new Error(`${fail} loading '${u}'`), { code: fail })) : Promise.resolve();
      }
      close() { if (this._destroyed) return; this._destroyed = true; this.emit('closed'); }
    }
    const trust = createWindowTrust();
    const localWin = new FakeWindow({ _local: true });
    localWin.webContents.mainFrame.url = 'http://127.0.0.1:7420/';
    trust.register(localWin, { kind: 'local', origin: 'http://127.0.0.1:7420' });

    const started = [];
    let distros = [
      { name: 'Ubuntu-22.04', isDefault: true, state: 'Running', version: 2, node: { major: 22, minor: 16, patch: 0 }, nodeOk: true, installed: true, running: false },
      { name: 'Debian', isDefault: false, state: 'Stopped', version: 2, node: null, nodeOk: false, installed: false, running: false },
    ];
    let startError = null;
    const hosts = {
      async listDistros() { return distros; },
      async start(distro) {
        started.push(distro);
        if (startError) throw startError;
        return { url: 'http://127.0.0.1:7531/?token=tok-1', origin: 'http://127.0.0.1:7531', token: 'tok-1', pid: 99, reused: false };
      },
      async stop() { return { stopped: true, wasRunning: true }; },
      async remove() { return { removed: true }; },
    };
    const instance = ww.createWslWindows({
      platform: 'win32', BrowserWindow: FakeWindow, session: { fromPartition: () => ({ setPermissionRequestHandler: () => {} }) },
      ipcMain: { handle: (ch, fn) => ipcHandles.set(ch, fn), on: (ch, fn) => ipcListeners.set(ch, fn) },
      nativeTheme: { shouldUseDarkColors: false }, Notification: class { static isSupported() { return false; } },
      trust, hosts, icon: 'icon.png', external: () => {}, onLoopPrompt: async () => 'restart', onRestart: async () => {},
    });
    instance.attach();

    const senderOf = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
    const invokeIpc = (ch, win, ...args) => ipcHandles.get(ch)(senderOf(win), ...args);
    const sendIpc = (ch, win, ...args) => ipcListeners.get(ch)(senderOf(win), ...args);

    // 一覧
    {
      const r = await invokeIpc('pleiad:wsl-list', localWin);
      t.ok('一覧はディストロの状態と窓の有無を返す', r.ok === true && r.distros.length === 2 && r.distros[0].name === 'Ubuntu-22.04'
        && r.distros[0].windowOpen === false && r.distros[1].nodeOk === false);
      let rejected = false;
      try { await invokeIpc('pleiad:wsl-list', new FakeWindow({ _local: true })); } catch { rejected = true; }
      t.ok('本体の窓以外（local でない送り元）から一覧は取れない', rejected);
    }

    // 開く
    {
      const r = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      t.ok('開くと WSL のサーバーを起こし、その画面を窓で読み込む', r.ok === true && started[0] === 'Ubuntu-22.04'
        && createdWindows.length === 1 && createdWindows[0].loaded === 'http://127.0.0.1:7531/?token=tok-1');
      const win = createdWindows[0];
      const opts = win.opts;
      t.ok('窓の preload は wsl-preload.cjs で、sandbox と contextIsolation で開く', opts.webPreferences.preload === path.join(ROOT, 'desktop', 'wsl-preload.cjs')
        && opts.webPreferences.sandbox === true && opts.webPreferences.contextIsolation === true && opts.webPreferences.nodeIntegration === false);
      t.ok('引数にディストロの名前を渡す', ww.decodeWslArg(opts.webPreferences.additionalArguments)?.distro === 'Ubuntu-22.04');
      t.ok('窓の信任は wsl の種類で、WSL のサーバーの origin に結び付ける', trust.find(senderOf(win), ['wsl'])?.distro === 'Ubuntu-22.04'
        && trust.find(senderOf(win), ['local']) === null && trust.find(senderOf(win), ['remote']) === null);
      t.ok('開いた後は一覧の windowOpen が立つ', (await invokeIpc('pleiad:wsl-list', localWin)).distros[0].windowOpen === true);
      const again = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      t.ok('もう一度開いても新しい窓は増やさず、サーバーも起こし直さない', again.ok === true && createdWindows.length === 1 && started.length === 1);
      const frontEvent = senderOf(win);
      ipcListeners.get('pleiad:wsl-window-front-get')(frontEvent);
      const localEvent = senderOf(localWin);
      ipcListeners.get('pleiad:wsl-window-front-get')(localEvent);
      t.ok('窓の前面の問いは wsl の窓には真偽を返し、本体の窓には既定の true を返す', typeof frontEvent.returnValue === 'boolean' && localEvent.returnValue === true);
      t.ok('完了通知は WSL の窓から受け付ける（通知が使えない環境では false）', (await invokeIpc('pleiad:wsl-notify-completion', win, { sessionId: 's1', body: 'done', completedAt: 1 })) === false);
      const closed = [];
      win.on('closed', () => closed.push(1));
      win.close();
      t.ok('閉じたら一覧から消える', (await invokeIpc('pleiad:wsl-list', localWin)).distros[0].windowOpen === false && closed.length === 1);
    }

    // 失敗の返し方
    {
      startError = Object.assign(new Error('no node'), { code: 'no-node' });
      const r = await invokeIpc('pleiad:wsl-open', localWin, 'Debian');
      t.ok('起こせなかったら ok: false と理由の code を返す', r.ok === false && r.code === 'no-node');
      startError = null;
      const r2 = await invokeIpc('pleiad:wsl-open', localWin, '');
      t.ok('名前の無いディストロは断る', r2.ok === false && r2.code === 'unknown-distro');
    }
    // 窓の読み込みの失敗: 成功と言わず、もう一度「開く」でサーバーを確かめ直して読み込み直す
    {
      loadFailures.push('ERR_CONNECTION_REFUSED');
      const before = started.length;
      const r = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      const win = createdWindows.at(-1);
      t.ok('初めの読み込みが失敗したら ok: false（load-failed）を返し、窓は残す', r.ok === false && r.code === 'load-failed' && !win.isDestroyed()
        && (await invokeIpc('pleiad:wsl-list', localWin)).distros[0].windowOpen === true);
      const again = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      t.ok('読み込みに失敗した窓は、もう一度開くとサーバーを確かめて読み込み直す（窓は増やさない）', again.ok === true && win.loads === 2
        && started.length === before + 2 && createdWindows.at(-1) === win);
      const third = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      t.ok('読み込めた後は前に出すだけ', third.ok === true && win.loads === 2 && started.length === before + 2);
      win.close();
      loadFailures.push('ERR_ABORTED');
      const aborted = await invokeIpc('pleiad:wsl-open', localWin, 'Ubuntu-22.04');
      t.ok('ほかの移動に取って代わられた読み込み（ERR_ABORTED）は失敗としない', aborted.ok === true);
      createdWindows.at(-1).close();
    }
    // 入口: 開発版（manifest の無い木）では一覧の口だけを付けて「使えない」を返す（区画を出さない）
    {
      const handles = new Map();
      const r = await ww.attachWslHosts({ app: { isPackaged: false }, ipcMain: { handle: (ch, fn) => handles.set(ch, fn), on() {} } });
      const reply = await handles.get('pleiad:wsl-list')?.();
      t.ok('開発版では WSL の一覧は wsl-unavailable を返し、ほかの口は付けない', r === null && reply?.ok === false && reply.code === 'wsl-unavailable'
        && handles.size === 1);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
