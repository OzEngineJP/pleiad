// Electron と OS の境界を置き換え、main 全体を起動する（desktop-boot と同じ手順）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const source = fs.readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../desktop');
const tick = () => new Promise(resolve => setImmediate(resolve));
const load = createRequire(path.join(desktop, 'main.cjs'));
const workerMessages = load('./worker-messages.cjs');
const loginItem = load('./login-item.cjs');
const plusLink = load('./plus-link.cjs');
const devIdentity = load('./dev-identity.cjs');
const paths = load('../core/paths.cjs');
const rendererRecovery = load('./renderer-recovery.cjs');
const bootWait = load('./boot-wait.cjs');
const displayMedia = load('./display-media.cjs');
const bridge = () => ({ close() {} });

export async function bootDesktop({ linked = false, packaged = false, platform = 'linux', argv = [], execPath = 'Ply.exe', callToasts, explicitData, migtest } = {}) {
  const env = { PLEIAD_HANDOVER: linked ? 'on' : 'off' };
  if (explicitData) env.PLEIAD_DATA = explicitData;
  if (linked) env.PLEIAD_RUNTIME_RESOURCES = 'resources';
  const resourcesPath = 'resources';
  const calls = { logs: [], bootSteps: [], ipc: {}, actions: [], messages: [], relaunches: [], loads: [], crashStarts: [], switches: [] };
  const link = new EventEmitter();
  link.leave = () => {};
  link.connect = async () => {
    queueMicrotask(() => link.emit('message', { type: 'ready', port: 7611, token: 'attached-token' }));
    return { attached: true, pid: 4242 };
  };
  link.postMessage = message => calls.messages.push(message);
  const utility = new EventEmitter();
  utility.stdout = new EventEmitter();
  utility.stderr = new EventEmitter();
  utility.postMessage = message => {
    calls.messages.push(message);
    if (message.type === 'update-lock') queueMicrotask(() => utility.emit('message', { type: 'update-lock', id: message.id, ok: true }));
  };
  utility.kill = () => { calls.killed = true; };
  const app = new EventEmitter();
  calls.app = app;
  Object.assign(app, {
    setAppUserModelId: id => { calls.appId = id; }, isPackaged: packaged, exit: () => {}, quit: () => { calls.quit = true; }, setName: name => { calls.appName = name; }, getName: () => calls.appName || 'agent-host', relaunch: opts => { calls.relaunches.push(opts); }, whenReady: () => Promise.resolve(),
    requestSingleInstanceLock: () => {
      calls.lockName = app.getName();
      return true;
    },
    setAsDefaultProtocolClient: scheme => { calls.protocolClient = scheme; return true; },
    getPath: name => name === 'crashDumps' ? path.join(os.tmpdir(), 'ply-nonexistent-crashdumps') : name === 'userData' ? 'test-user' : 'test-home', getPreferredSystemLanguages: () => ['ja-JP'], getVersion: () => '1.2.3',
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      calls.window = this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = handler => { calls.open = handler; };
      this.webContents.session = { setPermissionRequestHandler: handler => { calls.requestPermission = handler; } };
      this.webContents.send = () => {};
    }
    isDestroyed() { return false; }
    restore() {}
    focus() {}
    removeMenu() {}
    setAppDetails() {}
    hide() { calls.hidden = true; }
    loadURL(url) { calls.loads.push(url); return Promise.resolve(); }
    showInactive() { calls.inactive = true; }
    minimize() { calls.minimized = true; }
    show() { calls.shown = (calls.shown ?? 0) + 1; }
  }
  const dialog = { showMessageBox: (...args) => { calls.dialog = args; return new Promise(() => {}); } };
  const electron = {
    app, BrowserWindow, WebContentsView: class {}, dialog,
    utilityProcess: { fork: (_file, _args, options) => { calls.forkOptions = options; calls.bootSteps.push('fork'); queueMicrotask(() => utility.emit('message', { type: 'ready', port: 7499, token: 'utility-token' })); return utility; } },
    shell: { openExternal: async url => { calls.actions.push(url); if (calls.fail) throw new Error('refused'); } },
    ipcMain: { on: () => {}, handle: (name, fn) => { calls.ipc[name] = fn; } },
    Notification: class {}, nativeTheme: { shouldUseDarkColors: false }, safeStorage: {}, session: {}, nativeImage: {}, Menu: {}, powerMonitor: new EventEmitter(), screen: calls.screen = new EventEmitter(),
    crashReporter: { start: opts => { calls.crashStarts.push(opts); } },
    autoUpdater: new EventEmitter(),
  };
  const autoUpdater = new EventEmitter();
  const serverBoot = {
    chooseServer: async options => { calls.chosen = options; calls.bootSteps.push('chooseServer'); return linked ? { link, logFile: 'C:\\rt\\logs\\server.log', connect: () => link.connect() } : null; },
    describeBootError: (error, t) => `described:${error.code}:${t('server.startTimeout')}`,
    reattachServer: async () => { return false; },
    resolveDataDir: () => 'D:\\data',
    readLogTail: () => 'tail of the log',
  };
  const modules = {
    './lifecycle.cjs': { claimQueuedResume: async () => null, createLifecycle: options => { calls.lifecycle = options; return calls.lifecycleState = { reconcile: async () => {} }; } },
    './updates.cjs': { Updates: class { constructor(options) { calls.updates = options; this.enabled = false; this.state = { phase: 'idle' }; } on() {} patch(value) { Object.assign(this.state, value); } async init() {} snapshot() { return {}; } }, isStoreBuild: () => false, updaterEnabled: () => false },
    './msix.cjs': { packagedIdentity: () => false, stableLauncher: () => 'C:\\inst\\Ply.exe' },
    './update-auth.cjs': { prepareUpdateCheck: () => {} },
    './update-log.cjs': { createUpdateLog: () => ({}) },
    './desktop-log.cjs': { createDesktopLog: () => ({ info(line) { calls.logs.push(line); }, warn() {}, error() {} }) },
    './renderer-recovery.cjs': rendererRecovery,
    './external-url.cjs': load('./external-url.cjs'),
    './update-signature.cjs': { installUpdateSignatureVerifier: () => false },
    './server-port.cjs': { savedPort: () => 7499, rememberPort: (_file, port) => { calls.remembered = port; } },
    './dev-identity.cjs': devIdentity,
    '../core/paths.cjs': { ...paths, settleDataDir: () => explicitData ?? process.env.PLEIAD_DATA },
    './identity-move.cjs': { applyWindowsIdentity: ({ app, explicitData }) => {
      calls.identity = { explicitData };
      app.setName('Pleiad');
      return { action: 'fresh', userData: app.getPath('userData') };
    } },
    './secret-bridge.cjs': { attachSecretBridge: (worker, options) => { calls.auth = options; return bridge(); }, warmSecretStorage: () => { calls.bootSteps.push('secret-warm'); return true; } },
    './mac-bridge.cjs': { createMacBridge: () => null, appPathOf: () => null, bridgeConfig: () => ({}), isNewIdApp: () => false },
    './mac-migration.cjs': { applyMacIdentity: () => null },
    './legacy-secrets.cjs': { isLegacySecretsMode: () => false, runLegacySecrets: () => {}, checkLegacyCaller: async () => false },
    './i18n.cjs': { t: key => key, setLocale: () => {}, resolveLocale: () => 'ja', initDesktopI18n: async () => {} },
    './file-bridge.cjs': { attachFileBridge: (_, options) => { calls.file = options; } },
    './resident.cjs': { attachResident: () => ({ keepOnClose: () => calls.keep }) },
    './window-trust.cjs': { createWindowTrust: () => ({ register: () => {}, check: () => {}, update: (_window, patch) => { calls.trusted = patch.origin; } }) },
    './panel-window.cjs': load('./panel-window.cjs'),
    './preview-windows.cjs': { createPreviewWindows: () => ({ attach() {}, start() {}, mainFocused() {}, mainHidden() {}, mainShown() {}, reconnect() {}, closeAll() {} }) },
    './remote-windows.cjs': { createRemoteWindows: options => ({ attach: () => { calls.remote = options; }, attachWorker: bridge, handleArgv: () => false }) },
    './wsl-connections.cjs': { createWslProvider: () => ({ use() {}, owns: () => false }), attachWslHosts: options => { calls.wsl = options; return Promise.resolve(null); } },
    './browser-partition-cleanup.cjs': { clearOldBrowserPartition: async options => { calls.partitionCleanup = options; return { state: 'done', attempts: 1 }; } },
    './computer/service.cjs': { attachComputerService: (worker, options) => { calls.service = { worker, ...options }; return { escape: data => { calls.escaped = data; } }; }, withPerMonitorDpi: win32 => win32 },
    './computer/win32.cjs': { loadWin32: () => { throw Object.assign(new Error('not windows'), { reason: 'platform' }); } },
    './computer/mac.cjs': { loadMac: () => { throw Object.assign(new Error('not macOS'), { reason: 'platform' }); } },
    './chrome-pill.cjs': { attachChromePill: (worker, options) => { calls.chromePillOptions = options; return bridge(); } },
    './chrome-os/index.cjs': { createChromeOs: () => ({ raiseVisibleBrowser: data => { calls.actions.push(data); return calls.raised; }, reconceal() {}, closeAllAgents() { return 0; } }), attachChromeOs: bridge },
    './computer-overlay.cjs': { attachComputerOverlay: (worker, options) => { calls.overlay = { worker, ...options }; return { suspendEscape: () => { calls.suspended = true; } }; } },
    './system-audio.cjs': { enableSystemAudioFeatures: () => {}, attachSystemAudio: () => ({ allowsPermission: () => false }) },
    './display-media.cjs': { createDisplayMedia: () => ({ allowsPermission: () => false }), userMediaOnly: displayMedia.userMediaOnly },
    './call-share.cjs': { createCallShare: () => ({ register: () => {}, allowsPermission: () => false }) },
    './agent-browser-bin.cjs': { prepareAgentBrowserBin: () => '' },
    './shell-env.cjs': { applyLoginShellEnv: () => { calls.bootSteps.push('shell-env:start'); return Promise.resolve(); } },
    './notifications.cjs': { createDesktopNotifications: () => notice => { calls.notification = notice; } },
    './window-front.cjs': { watchWindowFront: () => ({ get: () => true, check: () => true, dispose: () => {} }) },
    './server-boot.cjs': serverBoot,
    './boot-wait.cjs': { waitForServerReady(options) {
      calls.bootSteps.push('wait');
      return bootWait.waitForServerReady(options);
    } },
    './utility-server.cjs': load('./utility-server.cjs'),
    './process.cjs': { forkUtility: (file, args, options) => electron.utilityProcess.fork(file, args, options) },
    './server-restart.cjs': { createServerRestarter: options => { calls.restarterOptions = options; return { restart: async () => { return {}; } }; }, createUtilityRestarter: () => ({ restart: async () => ({ ok: false, reason: 'failed' }) }) },
    './worker-messages.cjs': workerMessages,
    './login-item.cjs': { ...loginItem, createLoginItem(options) { calls.login = options; return loginItem.createLoginItem(options); } },
    './legacy-cleanup.cjs': { removeLegacyUpdaterCache: () => false },
    './plus-link.cjs': plusLink,
    './call-window.cjs': { attachCallWindows() {} },
    './call-toast.cjs': callToasts ? { createCallToasts: () => callToasts } : load('./call-toast.cjs'),
    './switch.cjs': {
      // 本物（desktop/switch.cjs の createSwitch）と同じ形: onState は購読を外す関数を返し、retry は断られた切り替えのやり直し（待っていなければ false）
      startSwitch: options => {
        const listeners = new Set();
        const control = { replacing: false, cancelled: false, cancel() { this.cancelled = true; }, options,
          onState(listener) { listeners.add(listener); return () => listeners.delete(listener); }, retry() { return false; } };
        calls.switches.push(control);
        return control;
      },
      incompatibleDialog: () => async () => 'later',
      pendingNotice: () => null,
    },
    'electron-updater': { autoUpdater },
    '../core/legacy-names.mjs': { adoptLegacyEnv: () => [], legacyBootEnv: env => env },
  };
  const require = id => {
    if (id === 'electron') return electron;
    if (id.startsWith('node:')) return load(id);
    if (id === '../package.json') return { migtest };
    if (id in modules) return modules[id];
    throw new Error(`unexpected require ${id}`);
  };
  vm.runInNewContext(source, { require, __dirname: desktop, process: { platform, argv, env, resourcesPath, execPath },
    console: { error: (...args) => calls.logs.push(args.join(' ')), warn: (...args) => calls.logs.push(args.join(' ')) }, setTimeout, clearTimeout, setInterval, queueMicrotask, URL });
  calls.worker = linked ? link : utility;
  for (let i = 0; i < 4; i++) await tick();

  if (!calls.window || !calls.loads.length || calls.dialog) throw new Error('desktop boot: '+calls.logs.join(', '));
  return calls;
}
