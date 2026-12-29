import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const name = 'desktop-exit-dialog';
export const title = 'サーバー終了の通知は非同期で、終了中は表示しない';

const source = fs.readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../desktop');
const workerMessages = createRequire(import.meta.url)('../../desktop/worker-messages.cjs');
const loginItem = createRequire(import.meta.url)('../../desktop/login-item.cjs');
const plusLink = createRequire(import.meta.url)('../../desktop/plus-link.cjs');
const devIdentity = createRequire(import.meta.url)('../../desktop/dev-identity.cjs');
const paths = createRequire(import.meta.url)('../../core/paths.cjs');
const rendererRecovery = createRequire(import.meta.url)('../../desktop/renderer-recovery.cjs');
const bootWait = createRequire(import.meta.url)('../../desktop/boot-wait.cjs');
const desktopLogMock = { createDesktopLog: () => ({ info() {}, warn() {}, error() {} }) };
const tick = () => new Promise(resolve => setImmediate(resolve));

async function start({ ready = true, work = { count: 0 }, argv = [], tray = false } = {}) {
  const calls = { restarts: 0, dialogs: [], messages: [], quits: 0, syncDialogs: 0, shows: 0, inactive: 0, minimized: 0 };
  const worker = new EventEmitter();
  worker.stdout = new EventEmitter();
  worker.stderr = new EventEmitter();
  worker.postMessage = message => {
    calls.messages.push(message);
    if (message.type === 'running') queueMicrotask(() => worker.emit('message', { type: 'running', work }));
  };
  worker.kill = () => {};
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false,
    setName: () => {},
    getName: () => 'Pleiad Dev',
    relaunch: () => {},
    exit: () => {},
    quit: () => { calls.quits++; },
    requestSingleInstanceLock: () => true,
    setAsDefaultProtocolClient: scheme => { calls.protocolClient = scheme; return true; },
    whenReady: () => Promise.resolve(),
    getPath: name => name === 'crashDumps' ? path.join(os.tmpdir(), 'ply-nonexistent-crashdumps') : name === 'userData' ? 'test-user' : 'test-home',
    getPreferredSystemLanguages: () => ['ja-JP'],
    getVersion: () => '0.1.0',
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      calls.window = this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.session = { setPermissionRequestHandler: () => {} };
      this.webContents.send = () => {};
    }
    isDestroyed() { return false; }
    removeMenu() {}
    loadURL() { return Promise.resolve(); }
    show() { calls.shows++; }
    showInactive() { calls.inactive++; }
    minimize() { calls.minimized++; }
    restore() {}
    focus() {}
  }
  let resolveDialog;
  const dialog = {
    showErrorBox: () => { calls.syncDialogs++; throw new Error('synchronous dialog'); },
    showMessageBox: (...args) => {
      calls.dialogs.push(args);
      return new Promise(resolve => { resolveDialog = resolve; });
    },
  };
  const electron = {
    app, BrowserWindow, WebContentsView: class {}, dialog,
    utilityProcess: { fork: () => { queueMicrotask(() => worker.emit(ready ? 'message' : 'exit', ready ? { type: 'ready', port: 7499, token: 'test' } : undefined)); return worker; } },
    shell: { openExternal: () => Promise.resolve() },
    ipcMain: { on: () => {}, handle: () => {} },
    Notification: class {}, nativeTheme: { shouldUseDarkColors: false }, safeStorage: {}, session: {}, nativeImage: {}, Menu: {}, powerMonitor: new EventEmitter(), screen: new EventEmitter(),
    crashReporter: { start: () => {} },
  };
  const modules = {
    './lifecycle.cjs': { createLifecycle: () => ({ reconcile: async () => {} }) },
    './updates.cjs': { Updates: class { constructor() { this.enabled = false; this.state = { phase: 'idle' }; } on() {} async init() {} snapshot() { return {}; } }, isStoreBuild: () => false, updaterEnabled: () => false },
    './msix.cjs': { packagedIdentity: () => false, stableLauncher: () => 'C:\\inst\\Ply.exe' },
    './update-auth.cjs': { prepareUpdateCheck: () => {} },
    './update-log.cjs': { createUpdateLog: () => ({}) },
    './desktop-log.cjs': desktopLogMock,
    './renderer-recovery.cjs': rendererRecovery,
    './external-url.cjs': { externalUrl: url => url },
    './update-signature.cjs': { installUpdateSignatureVerifier: () => false },
    './server-port.cjs': { savedPort: () => 7499, rememberPort: () => {} },
    './dev-identity.cjs': devIdentity,
    '../core/paths.cjs': paths,
    './secret-bridge.cjs': { attachSecretBridge: () => {}, warmSecretStorage: () => true },
    './mac-bridge.cjs': { createMacBridge: () => null, appPathOf: () => null, bridgeConfig: () => ({}), isNewIdApp: () => false },
    './mac-migration.cjs': { applyMacIdentity: () => null },
    './legacy-secrets.cjs': { isLegacySecretsMode: () => false, runLegacySecrets: () => {}, checkLegacyCaller: async () => false },
    './i18n.cjs': { t: key => key, setLocale: () => {}, resolveLocale: () => 'ja', initDesktopI18n: async () => {} },
    './file-bridge.cjs': { attachFileBridge: () => {} },
    './resident.cjs': { attachResident: () => ({ keepOnClose: () => tray }) },
    './login-item.cjs': loginItem,
    './legacy-cleanup.cjs': { removeLegacyUpdaterCache: () => false },
    './window-trust.cjs': { createWindowTrust: () => ({ register: () => {} }) },
    './call-window.cjs': { attachCallWindows() {} },
    './call-toast.cjs': createRequire(import.meta.url)('../../desktop/call-toast.cjs'),
    './preview-windows.cjs': { createPreviewWindows: () => ({ attach() {}, start() {}, mainFocused() {}, mainHidden() {}, mainShown() {}, reconnect() {}, closeAll() {} }) },
    './remote-windows.cjs': { createRemoteWindows: () => ({ attach() {} }) },
    './remote-hosts.cjs': { createRemoteHosts: () => ({ attach: () => {}, attachWorker: () => {} }) },
    './browser-partition-cleanup.cjs': { clearOldBrowserPartition: async () => ({ state: 'done', attempts: 1 }) },
    './computer/service.cjs': { attachComputerService: () => ({}), withPerMonitorDpi: w => w },
    './computer/win32.cjs': { loadWin32: () => { throw Object.assign(new Error('not windows'), { reason: 'platform' }); } },
    './computer/mac.cjs': { loadMac: () => { throw Object.assign(new Error('not macOS'), { reason: 'platform' }); } },
    './chrome-os/index.cjs': { createChromeOs: () => ({}), attachChromeOs: () => {} },
    './computer-overlay.cjs': { attachComputerOverlay: () => ({ close: () => {} }) },
    './system-audio.cjs': { enableSystemAudioFeatures: () => {}, attachSystemAudio: () => ({ allowsPermission: () => false }) },
    './display-media.cjs': { createDisplayMedia: () => ({ allowsPermission: () => false }), userMediaOnly: () => false },
    './call-share.cjs': { createCallShare: () => ({ register: () => {}, allowsPermission: () => false }) },
    './chrome-pill.cjs': { attachChromePill: () => ({ close: () => {} }) },
    './agent-browser-bin.cjs': { prepareAgentBrowserBin: () => '' },
    './shell-env.cjs': { applyLoginShellEnv: async () => false },
    './notifications.cjs': { createDesktopNotifications: () => () => {} },
    './window-front.cjs': { watchWindowFront: () => ({ get: () => true, check: () => true, dispose: () => {} }) },
    './worker-messages.cjs': workerMessages,
    './plus-link.cjs': plusLink,
    // 起動の失敗の理由は、サーバーが書いた logs\server.log の末尾（core/server-log.mjs）
    './server-boot.cjs': { readLogTail: () => 'tail of the log', resolveDataDir: () => 'D:\\data' },
    './boot-wait.cjs': bootWait,
    './utility-server.cjs': createRequire(import.meta.url)('../../desktop/utility-server.cjs'),
    './server-restart.cjs': { createUtilityRestarter: () => ({ restart: async () => { calls.restarts++; return { ok: false, reason: 'loop' }; } }) },
    './process.cjs': { forkUtility: (file, args, options) => electron.utilityProcess.fork(file, args, options) },
    'electron-updater': { autoUpdater: {} },
    '../core/legacy-names.mjs': { adoptLegacyEnv: () => [], legacyBootEnv: env => env },
  };
  const require = id => {
    if (id === 'electron') return electron;
    if (id === 'node:crypto') return crypto;
    if (id.startsWith('node:')) return id === 'node:path' ? path : fs;
    if (id === '../package.json') return {};
    if (id in modules) return modules[id];
    throw new Error(`unexpected require ${id}`);
  };
  vm.runInNewContext(source, { require, __dirname: desktop, process: { platform: 'linux', argv, env: {}, resourcesPath: '' },
    console: { error: () => {}, warn: () => {} }, setTimeout, clearTimeout, setInterval, queueMicrotask, URL });
  await tick();
  await tick();
  return { app, worker, calls, resolveDialog: () => resolveDialog?.({ response: 0 }) };
}

export default async function (t) {
  {
    // 自動起動（--hidden）は静かに上がる: 窓を前面に出さない。トレイが無ければタスクバーに最小化、トレイがあれば窓は出さない
    const normal = await start({ argv: ['Ply.exe'] });
    t.ok('普通の起動は窓を前面に出す', normal.calls.shows === 1 && normal.calls.inactive === 0 && normal.calls.minimized === 0);
    const quiet = await start({ argv: ['Ply.exe', '--hidden'] });
    t.ok('--hidden の起動は窓を前面に出さず、タスクバーに最小化で置く（トレイが無い構成）', quiet.calls.shows === 0 && quiet.calls.inactive === 1 && quiet.calls.minimized === 1, JSON.stringify(quiet.calls.shows));
    const resident = await start({ argv: ['Ply.exe', '--hidden'], tray: true });
    t.ok('--hidden の起動でトレイに残る構成なら、窓は出さない（トレイから開く）', resident.calls.shows === 0 && resident.calls.inactive === 0 && resident.calls.minimized === 0);
    // すでに動いている Pleiad に自動起動が重なっても、窓を前に出さない
    const running = await start({ argv: ['Ply.exe'] });
    running.app.emit('second-instance', {}, ['Ply.exe', '--hidden']);
    t.ok('second-instance の --hidden は窓を前に出さない', running.calls.shows === 1);
    running.app.emit('second-instance', {}, ['Ply.exe']);
    t.ok('普通の second-instance は窓を前に出す', running.calls.shows === 2);
    // pleiad://plus/enable|disable リンク（desktop/plus-link.cjs）: 印をサーバーへ渡して窓を前に出す
    running.app.emit('second-instance', {}, ['Ply.exe', 'pleiad://plus/enable']);
    t.ok('plus リンクの second-instance は plus-entrance を送り窓を前に出す',
      running.calls.messages.some(m => m.type === 'plus-entrance' && m.action === 'enable') && running.calls.shows === 3);
    running.app.emit('second-instance', {}, ['Ply.exe', 'pleiad://pair?x']);
    t.ok('ほかの pleiad://… は plus-entrance を送らない（今までどおり窓を前に出すだけ）',
      running.calls.messages.filter(m => m.type === 'plus-entrance').length === 1 && running.calls.shows === 4);
  }
  {
    // 初回起動の argv にリンクがあっても同じ（窓を開いたあとでサーバーへ渡す）
    const linked = await start({ argv: ['Ply.exe', 'pleiad://plus/disable'] });
    t.ok('起動の argv のリンクも plus-entrance を送る', linked.calls.messages.some(m => m.type === 'plus-entrance' && m.action === 'disable'));
  }
  {
    const { worker, calls, resolveDialog } = await start();
    worker.emit('exit', 9);
    await tick();
    t.ok('サーバーの異常終了で起こし直せなければ、本体の窓を親に非同期の通知を出す', calls.restarts === 1 && calls.dialogs.length === 1 && calls.dialogs[0][0] === calls.window && calls.dialogs[0][1].message === 'server.restartFailed');
    t.ok('通知を閉じるまでイベントループとアプリが動く', calls.syncDialogs === 0 && calls.quits === 0);
    resolveDialog();
    await tick();
    t.ok('通知を閉じると終了する', calls.quits === 1);
  }
  for (const [label, begin] of [
    ['app.exit', ({ app }) => app.exit(0)],
    ['before-quit', ({ app }) => app.emit('before-quit', { preventDefault() {} })],
    ['will-quit', ({ app }) => app.emit('will-quit')],
  ]) {
    const state = await start();
    begin(state);
    state.worker.emit('exit', 9);
    await tick();
    t.ok(`${label} の後は起こし直さず、通知もしない`, state.calls.restarts === 0 && state.calls.dialogs.length === 0 && state.calls.syncDialogs === 0);
  }
  {
    const { worker, calls } = await start();
    calls.window.emit('session-end');
    worker.emit('exit', 9);
    await tick();
    t.ok('session-end は shutdown を送り、起こし直しも通知もしない', calls.restarts === 0 && calls.messages.some(m => m.type === 'shutdown') && calls.dialogs.length === 0);
  }
  {
    // 作業が無くても、送信予定があれば終了の前に確かめる（終了している間は送られない）
    const { calls, resolveDialog } = await start({ work: { count: 0, scheduled: { send: 2, held: 0, nextSendAt: Date.UTC(2026, 9, 4, 0, 0) } } });
    calls.window.emit('close', { preventDefault() {} });
    await tick();
    const dialog = calls.dialogs[0]?.[1];
    t.ok('予定があれば、作業が無くても終了の前に確かめる', dialog?.title === 'quit.scheduledTitle' && dialog.buttons.join() === 'quit.backToWork,quit.quitAnyway', JSON.stringify(dialog));
    t.ok('確認には送信予定の件数と次の時刻・遅れの扱いが入る', ['quit.scheduledSend', 'quit.scheduledTail', 'quit.scheduledLate'].every(key => dialog.message.includes(key)), dialog?.message);
    resolveDialog();
    await tick();
    t.ok('「作業に戻る」なら終了しない', calls.quits === 0 && !calls.messages.some(m => m.type === 'shutdown'));
  }
  {
    const { calls } = await start({ work: { count: 0, scheduled: { send: 0, held: 0 } } });
    calls.window.emit('close', { preventDefault() {} });
    await tick(); await tick();
    t.ok('予定が無ければ確認なしで終了する', calls.dialogs.length === 0 && calls.quits === 1);
  }
  {
    const { calls, resolveDialog } = await start({ ready: false });
    t.ok('起動失敗も親なしの非同期通知を出す', calls.dialogs.length === 1 && calls.dialogs[0][0].message === 'server.startFailed' && calls.syncDialogs === 0);
    resolveDialog();
    await tick();
    t.ok('起動失敗の通知を閉じると終了する', calls.quits === 1);
  }
}
