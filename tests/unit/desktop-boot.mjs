// desktop/main.cjs の boot() の、サーバーの起こし方の選び方（無停止の更新 1-4。docs/specs/desktop.md）。
// 既存の desktop-exit-dialog.mjs と同じく vm で main.cjs を評価し、Electron と desktop/ の部品は偽物に差し替える。
//   - パッケージ版は既定で名前付きパイプ、開発版は utilityProcess。utilityProcess も同じ保持役の場所を渡す
//   - on（既定を含む）のパッケージ版: パイプの包みを worker にして、つなぐ前に message を付け、ready のポート・トークンで窓を読み込む。utilityProcess は起こさない
//   - 起動の失敗: 文は describeBootError。パイプのサーバーは kill（shutdown）せず leave で切る
//   - サーバーが居なくなったとき: bye 'replaced' なら静かに終わる・つながりだけ切れたなら付け直す・居なければ起こし直して窓を 1 回読み直す（2e。desktop/server-restart.cjs）・
//     起こし直せない・続けて落ちるなら server-exited。切り替え中・bye closing・off は起こし直さない//   - 更新: 更新ロック → 旧サーバーの通常停止 → 新サーバーの通常起動。
//     付け直した後は切り替え（desktop/switch.cjs）を始め、S1 を手放している間はサーバーの終了を知らせない
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const name = 'desktop-boot';
export const title = 'main の boot: PLEIAD_HANDOVER の選び方（utilityProcess のまま・パイプの包み）と、サーバーが居なくなったときの扱い';

const source = fs.readFileSync(new URL('../../desktop/main.cjs', import.meta.url), 'utf8');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../desktop');
const tick = () => new Promise(resolve => setImmediate(resolve));
const workerMessages = createRequire(import.meta.url)('../../desktop/worker-messages.cjs');
const loginItem = createRequire(import.meta.url)('../../desktop/login-item.cjs');
const plusLink = createRequire(import.meta.url)('../../desktop/plus-link.cjs');
const devIdentity = createRequire(import.meta.url)('../../desktop/dev-identity.cjs');
const paths = createRequire(import.meta.url)('../../core/paths.cjs');
const rendererRecovery = createRequire(import.meta.url)('../../desktop/renderer-recovery.cjs');
const bootWait = createRequire(import.meta.url)('../../desktop/boot-wait.cjs');
const displayMedia = createRequire(import.meta.url)('../../desktop/display-media.cjs');
const desktopLogMock = { createDesktopLog: () => ({ info() {}, warn() {}, error() {} }) };
// 本物の橋と同じに message の受け手を 1 つ付ける偽物（受け手が worker の listener を増やさないことを見る）
const listens = (calls, key) => worker => { worker.on('message', () => {}); if (key) calls[key] = worker; return { keepOnClose: () => false, close: () => {} }; };

class FakeLink extends EventEmitter {
  constructor(calls) {
    super();
    this.calls = calls;
    this.exitReason = null;
    this.connectError = null;
  }
  postMessage(message) {
    this.calls.messages.push(message);
    if (message.type === 'shutdown') this.calls.order.push('shutdown');
    if (message.type === 'shutdown' && this.exitOnShutdown) queueMicrotask(() => {
      this.exitReason = 'closing';
      this.emit('exit', 0);
    });
    return true;
  }
  leave(reason) { this.calls.left = reason; this.calls.order.push(`leave:${reason}`); }
  kill() { this.calls.killed = true; }
  async connect() {
    this.calls.connects++;
    if (this.connectError) throw this.connectError;
    queueMicrotask(() => this.emit('message', { type: 'ready', port: 7611, token: 'attached-token' }));
    return { attached: true, pid: 4242 };
  }
}

async function start({ env = {}, packaged = false, primaryInstance = true, choice = 'link', connectError = null, reattach = false, resourcesPath = 'C:\\inst\\resources', quitFails = false, hangInstall = false, restart = { ok: false, reason: 'failed' }, shellEnv = async () => false, onLoadURL = null, dialogResponse = null, beforeReady = null, platform = 'linux' } = {}) {
  const calls = { dialogs: [], messages: [], quits: 0, forks: 0, connects: 0, loads: [], left: null, killed: false, chosen: null, reattaches: 0, logs: [], order: [], bootSteps: [], switches: [], updates: null, restarts: 0, restarterOptions: null, crashStarts: [], relaunches: [], relaunchMarks: [], relaunchClears: [] };
  const link = new FakeLink(calls);
  link.connectError = connectError;
  const utility = new EventEmitter();
  utility.stdout = new EventEmitter();
  utility.stderr = new EventEmitter();
  utility.postMessage = message => {
    calls.messages.push(message);
    if (message.type === 'update-lock') queueMicrotask(() => utility.emit('message', { type: 'update-lock', id: message.id, ok: true }));
  };
  utility.kill = () => { calls.killed = true; };
  const app = new EventEmitter();
  Object.assign(app, {
    setAppUserModelId: () => {}, isPackaged: packaged, exit: () => {}, quit: () => { calls.quits++; }, setName: name => { calls.appName = name; }, getName: () => calls.appName || 'agent-host', relaunch: opts => { calls.relaunches.push(opts); }, whenReady: () => Promise.resolve(),
    requestSingleInstanceLock: () => {
      calls.lockName = app.getName();
      return primaryInstance;
    },
    setAsDefaultProtocolClient: scheme => { calls.protocolClient = scheme; return true; },
    getPath: name => name === 'crashDumps' ? path.join(os.tmpdir(), 'ply-nonexistent-crashdumps') : name === 'userData' ? 'test-user' : 'test-home', getPreferredSystemLanguages: () => ['ja-JP'], getVersion: () => '1.2.3',
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      calls.window = this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.session = { setPermissionRequestHandler: handler => { calls.requestPermission = handler; } };
      this.webContents.send = () => {};
    }
    isDestroyed() { return false; }
    removeMenu() {}
    setAppDetails() {}
    loadURL(url) { calls.loads.push(url); return onLoadURL ? onLoadURL(url, calls) : Promise.resolve(); }
    show() { calls.shown = (calls.shown ?? 0) + 1; }
  }
  const dialog = { showMessageBox: (...args) => { calls.dialogs.push(args); return dialogResponse == null ? new Promise(() => {}) : Promise.resolve({ response: dialogResponse }); } };
  const electron = {
    app, BrowserWindow, WebContentsView: class {}, dialog,
    utilityProcess: { fork: (_file, _args, options) => { calls.forks++; calls.forkOptions = options; calls.bootSteps.push('fork'); queueMicrotask(() => utility.emit('message', { type: 'ready', port: 7499, token: 'utility-token' })); return utility; } },
    shell: { openExternal: () => Promise.resolve() },
    ipcMain: { on: () => {}, handle: (name, fn) => { if (name === 'pleiad:update') calls.updateIPC = fn; } },
    Notification: class {}, nativeTheme: { shouldUseDarkColors: false }, safeStorage: {}, session: {}, nativeImage: {}, Menu: {}, powerMonitor: new EventEmitter(), screen: calls.screen = new EventEmitter(),
    crashReporter: { start: opts => { calls.crashStarts.push(opts); } },
    autoUpdater: new EventEmitter(),
  };
  // electron-updater の quitAndInstall: インストーラーを起こした後に before-quit-for-update を出して終わる（node_modules/electron-updater の BaseUpdater）
  const autoUpdater = new EventEmitter();
  autoUpdater.installerPath = 'C:\\cache\\pending\\Pleiad-1.2.4-win-x64.exe';
  autoUpdater.quitAndInstall = () => { calls.order.push('quitAndInstall'); if (hangInstall) return; if (quitFails) throw new Error('installer did not start'); electron.autoUpdater.emit('before-quit-for-update'); };
  const serverBoot = {
    chooseServer: async options => { calls.chosen = options; calls.bootSteps.push('chooseServer'); return choice === 'link' ? { link, logFile: 'C:\\rt\\logs\\server.log', connect: () => link.connect() } : null; },
    describeBootError: (error, t) => `described:${error.code}:${t('server.startTimeout')}`,
    reattachServer: async () => { calls.reattaches++; return reattach; },
    resolveDataDir: () => 'D:\\data',
    readLogTail: () => 'tail of the log',
  };
  const modules = {
    './identity-move.cjs': { applyWindowsIdentity: ({ app }) => ({ action: 'fresh', userData: app.getPath('userData') }) },
    '../core/holder/relaunch-mark.cjs': { armRelaunch: mark => { calls.order.push('armRelaunch'); calls.relaunchMarks.push(mark); }, clearRelaunch: dataDir => { calls.relaunchClears.push(dataDir); return true; } },
    './lifecycle.cjs': { createLifecycle: options => { calls.lifecycle = options; return calls.lifecycleState = { reconcile: async () => {} }; } },
    './updates.cjs': { Updates: class { constructor(options) { calls.updates = options; calls.updatesInstance = this; this.enabled = false; this.state = { phase: 'idle' }; } on() {} patch(value) { Object.assign(this.state, value); } async init() {} snapshot() { return {}; } }, isStoreBuild: () => false, updaterEnabled: () => false },
    './msix.cjs': { packagedIdentity: () => false, stableLauncher: () => 'C:\\inst\\Ply.exe' },
    './update-auth.cjs': { prepareUpdateCheck: () => {} },
    './update-log.cjs': { createUpdateLog: () => ({}) },
    './desktop-log.cjs': desktopLogMock,
    './renderer-recovery.cjs': rendererRecovery,
    './external-url.cjs': { externalUrl: url => url },
    './update-signature.cjs': { installUpdateSignatureVerifier: () => false },
    './server-port.cjs': { savedPort: () => 7499, rememberPort: (_file, port) => { calls.remembered = port; } },
    './dev-identity.cjs': devIdentity,
    '../core/paths.cjs': { ...paths, settleDataDir: options => paths.settleDataDir({ ...options, home: path.join(os.tmpdir(), 'desktop-boot-fixture') }) },
    './secret-bridge.cjs': { attachSecretBridge: listens(calls, 'secretBridge'), warmSecretStorage: () => { calls.bootSteps.push('secret-warm'); return true; } },
    './mac-bridge.cjs': { createMacBridge: () => null, appPathOf: () => null, bridgeConfig: () => ({}), isNewIdApp: () => false },
    './mac-migration.cjs': { applyMacIdentity: () => null },
    './legacy-secrets.cjs': { isLegacySecretsMode: () => false, runLegacySecrets: () => {}, checkLegacyCaller: async () => false },
    './i18n.cjs': { t: key => key, setLocale: () => {}, resolveLocale: () => 'ja', initDesktopI18n: async () => {} },
    './file-bridge.cjs': { attachFileBridge: listens(calls) },
    './resident.cjs': { attachResident: ({ worker }) => listens(calls)(worker) },
    './window-trust.cjs': { createWindowTrust: () => ({ register: () => {}, check: () => {}, update: (_window, patch) => { calls.trusted = patch.origin; } }) },
    './call-window.cjs': { attachCallWindows() {} },
    './call-toast.cjs': createRequire(import.meta.url)('../../desktop/call-toast.cjs'),
    './preview-windows.cjs': { createPreviewWindows: () => ({ attach() {}, start() {}, mainFocused() {}, mainHidden() {}, mainShown() {}, reconnect() {}, closeAll() {} }) },
    './remote-windows.cjs': { createRemoteWindows: () => ({ attach() {} }) },
    './remote-hosts.cjs': { createRemoteHosts: () => ({ attach: () => {}, attachWorker: listens(calls) }) },
    './browser-partition-cleanup.cjs': { clearOldBrowserPartition: async options => { calls.partitionCleanup = options; return { state: 'done', attempts: 1 }; } },
    './computer/service.cjs': { attachComputerService: listens(calls), withPerMonitorDpi: win32 => win32 },
    './computer/win32.cjs': { loadWin32: () => { throw Object.assign(new Error('not windows'), { reason: 'platform' }); } },
    './computer/mac.cjs': { loadMac: () => { throw Object.assign(new Error('not macOS'), { reason: 'platform' }); } },
    './chrome-pill.cjs': { attachChromePill: (worker, options) => { calls.chromePillOptions = options; return listens(calls, 'chromePill')(worker); } },
    './chrome-os/index.cjs': { createChromeOs: () => ({ reconceal: () => { calls.reconceals = (calls.reconceals ?? 0) + 1; }, closeAllAgents: () => { calls.closeAlls = (calls.closeAlls ?? 0) + 1; if (calls.failCloseAll) throw new Error('boom'); return 0; } }), attachChromeOs: listens(calls) },
    './computer-overlay.cjs': { attachComputerOverlay: listens(calls) },
    './system-audio.cjs': { enableSystemAudioFeatures: () => {}, attachSystemAudio: () => ({ allowsPermission: () => false }) },
    './display-media.cjs': { createDisplayMedia: () => ({ allowsPermission: () => false }), userMediaOnly: displayMedia.userMediaOnly },
    './call-share.cjs': { createCallShare: () => ({ register: () => {}, allowsPermission: () => false }) },
    './agent-browser-bin.cjs': { prepareAgentBrowserBin: () => '' },
    './shell-env.cjs': { applyLoginShellEnv: options => { calls.bootSteps.push('shell-env:start'); return shellEnv({ env, options }).then(result => { calls.bootSteps.push('shell-env:done'); return result; }); } },
    './notifications.cjs': { createDesktopNotifications: () => notice => { calls.notification = notice; } },
    './window-front.cjs': { watchWindowFront: () => ({ get: () => true, check: () => true, dispose: () => {} }) },
    './server-boot.cjs': serverBoot,
    './boot-wait.cjs': bootWait,
    './utility-server.cjs': createRequire(import.meta.url)('../../desktop/utility-server.cjs'),
    './process.cjs': { forkUtility: (file, args, options) => electron.utilityProcess.fork(file, args, options) },
    './server-restart.cjs': { createServerRestarter: options => { calls.restarterOptions = options; return { restart: async () => { calls.restarts++; calls.order.push('restart'); return typeof restart === 'function' ? restart(calls) : restart; } }; },
      createUtilityRestarter: options => { calls.utilityRestarter = options; return { restart: async () => { calls.restarts++; return typeof restart === 'function' ? restart(calls) : restart; } }; } },
    './worker-messages.cjs': workerMessages,
    './login-item.cjs': loginItem,
    './legacy-cleanup.cjs': { removeLegacyUpdaterCache: () => false },
    './plus-link.cjs': plusLink,
    './switch.cjs': {
      startSwitch: options => {
        const listeners = new Set();
        const control = { replacing: false, cancelled: false, cancel() { this.cancelled = true; }, options, retries: 0, retryResult: false,
          retry() { this.retries++; return this.retryResult; },
          onState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
          emit(snap) { for (const listener of [...listeners]) listener(snap); } };
        calls.switches.push(control);
        return control;
      },
      incompatibleDialog: () => async () => 'later',
      pendingNotice: snap => snap?.state === 'waiting' ? { state: 'waiting', reason: snap.error ?? null, blockers: snap.blockers ?? [], nextRetryAt: snap.nextRetryAt ?? null, retryable: true } : null,
    },
    'electron-updater': { autoUpdater },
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
  vm.runInNewContext(source, { require, __dirname: desktop, process: { platform, argv: [], env, resourcesPath, execPath: 'C:\\inst\\Ply.exe' },
    console: { error: () => {}, warn: (...args) => calls.logs.push(args.join(' ')) }, setTimeout, clearTimeout, setInterval, queueMicrotask, URL });
  beforeReady?.(app);
  for (let i = 0; i < 4; i++) await tick();
  return { app, link, utility, calls };
}

export default async function (t) {
  {
    const dev = await start();
    const installed = await start({ packaged: true });
    t.ok('単一起動のロックを取る前に開発版とインストール版でアプリの名前を分ける',
      dev.calls.lockName === 'Pleiad Dev' && installed.calls.lockName === 'agent-host');
    const duplicate = await start({ primaryInstance: false });
    t.ok('開発版を二重に起動するとサーバーや画面を開く前に終了する',
      duplicate.calls.lockName === 'Pleiad Dev' && duplicate.calls.quits === 1
      && duplicate.calls.forks === 0 && duplicate.calls.loads.length === 0);
  }
  {
    const { calls } = await start();
    const requestingUrl = new URL('/conversation', calls.loads[0]).href;
    const requestMedia = (details) => {
      let allowed;
      calls.requestPermission(null, 'media', value => { allowed = value; },
        { requestingUrl, isMainFrame: true, mediaTypes: ['audio'], ...details });
      return allowed;
    };
    t.ok('デスクトップでは本体と同じオリジンのメインフレームだけがマイク・カメラを使える（画面の取り込みは開けたときだけ）',
      requestMedia({}) === true
      && requestMedia({ mediaTypes: ['audio', 'video'] }) === true
      && requestMedia({ isMainFrame: false }) === false
      && requestMedia({ requestingUrl: 'https://example.invalid/conversation' }) === false
      && requestMedia({ mediaTypes: [] }) === false);
  }
  {
    let prevented = false;
    let sentBeforeLoad;
    const { calls } = await start({
      beforeReady: app => app.emit('open-url', { preventDefault: () => { prevented = true; } }, 'pleiad://plus/enable'),
      onLoadURL: (_url, state) => { sentBeforeLoad = state.messages.some(message => message.type === 'plus-entrance'); },
    });
    t.ok('開発版は OS にプロトコルを登録しない', calls.protocolClient === undefined);
    const packaged = await start({ packaged: true });
    t.ok('インストール版は Pleiad のプロトコルを OS に登録する', packaged.calls.protocolClient === 'pleiad');
    const entrances = calls.messages.filter(message => message.type === 'plus-entrance');
    t.ok('起動前に届いたプロトコルのリンクは画面を読み込んでから一度だけ処理する',
      prevented && sentBeforeLoad === false && calls.shown === 1
      && entrances.length === 1 && entrances[0].action === 'enable');
  }
  // サーバーへ渡す env はログインシェルの環境を読み込んだ後に作る（desktop/shell-env.cjs）
  {
    const shellEnv = async ({ env }) => { await tick(); env.PATH = '/opt/homebrew/bin:/usr/bin'; env.FROM_SHELL = '1'; return true; };
    const { calls } = await start({ env: { PATH: '/usr/bin' }, shellEnv });
    t.ok('utilityProcess は、ログインシェルの環境を読み終えてから起こす',
      calls.bootSteps.indexOf('shell-env:start') === 1 && calls.bootSteps.indexOf('shell-env:done') < calls.bootSteps.indexOf('fork'), calls.bootSteps.join());
    // キーチェーンの確認で main が止まっても起動の待ちが走っていないよう、safeStorage の鍵は boot の最初に取り出す（desktop/secret-bridge.cjs）
    t.ok('safeStorage の鍵の取り出しは、ログインシェルの読み込み・サーバーの起動より前', calls.bootSteps[0] === 'secret-warm' && calls.bootSteps.filter(s => s === 'secret-warm').length === 1, calls.bootSteps.join());
    t.ok('utilityProcess の env にログインシェルの PATH と変数が入る（agent-browser の場所はその前に足す）',
      calls.forkOptions?.env?.FROM_SHELL === '1' && calls.forkOptions.env.PATH.endsWith('/opt/homebrew/bin:/usr/bin'), calls.forkOptions?.env?.PATH);
  }
  {
    const shellEnv = async ({ env }) => { await tick(); env.FROM_SHELL = '1'; return true; };
    const { calls } = await start({ env: {}, packaged: true, shellEnv });
    t.ok('パイプのサーバー（chooseServer）も、ログインシェルの環境を読み終えてから選ぶ',
      calls.bootSteps.indexOf('shell-env:done') >= 0 && calls.bootSteps.indexOf('shell-env:done') < calls.bootSteps.indexOf('chooseServer'), calls.bootSteps.join());
  }
  {
    const { calls } = await start({ env: {}, shellEnv: async () => { throw new Error('shell broke'); } });
    t.ok('読み込みが例外でも起動は続け、理由をログに残す', calls.forks === 1 && calls.loads.length === 1 && calls.logs.some(line => line.includes('[shell-env]') && line.includes('shell broke')), calls.logs.join(' | '));
  }
  {
    const { calls } = await start({ env: {} });
    t.ok('開発（パッケージ版でない）は utilityProcess を使い、同じ保持役の root を渡す', calls.forks === 1 && calls.chosen === null && calls.loads[0] === 'http://127.0.0.1:7499/?token=utility-token' && calls.forkOptions?.env?.PLEIAD_RUNTIME_ROOT === path.join('test-user', 'holder'));
    t.ok('off: サーバーの出力を userData の logs/server-dev.log へ向ける（開発版。core/server-log.mjs がサーバーの中で書く）', calls.forkOptions?.env?.PLEIAD_SERVER_LOG === path.join('test-user', 'logs', 'server-dev.log'));
    // 開発版はインストール版と別のアプリとして起こす（desktop/dev-identity.cjs。#126）
    t.ok('開発版: アプリの名前を Pleiad Dev にする（キーチェーンの項目と userData をインストール版と分ける）', calls.appName === 'Pleiad Dev', calls.appName);
    const expectedDev = path.resolve(paths.devDataDir({ home: path.join(os.tmpdir(), 'desktop-boot-fixture') }));
    t.ok('開発版: 既定のデータ置き場は ~/.pleiad-dev（AGENT_HOST_DATA と PLEIAD_DATA の両方をサーバーへ渡す）',
      calls.forkOptions?.env?.AGENT_HOST_DATA === expectedDev && calls.forkOptions?.env?.PLEIAD_DATA === expectedDev,
      JSON.stringify({ old: calls.forkOptions?.env?.AGENT_HOST_DATA, next: calls.forkOptions?.env?.PLEIAD_DATA, expectedDev }));
    t.ok('旧ブラウザー領域の掃除に、設定とデータの保存先と session を渡す',
      calls.partitionCleanup?.userData === 'test-user' && calls.partitionCleanup.dataDir === expectedDev
      && typeof calls.partitionCleanup.session === 'object' && typeof calls.partitionCleanup.log === 'function');
  }
  {
    const custom = path.join(os.tmpdir(), 'pleiad-dev-data');
    const expected = path.resolve(custom);
    const { calls } = await start({ env: { AGENT_HOST_DATA: custom } });
    t.ok('開発版: AGENT_HOST_DATA を渡せばその場所を AGENT_HOST_DATA・PLEIAD_DATA の両方で渡す',
      calls.appName === 'Pleiad Dev' && calls.forkOptions?.env?.AGENT_HOST_DATA === expected && calls.forkOptions?.env?.PLEIAD_DATA === expected,
      JSON.stringify({ old: calls.forkOptions?.env?.AGENT_HOST_DATA, next: calls.forkOptions?.env?.PLEIAD_DATA }));
  }
  {
    const custom = path.join(os.tmpdir(), 'pleiad-dev-new-data');
    const expected = path.resolve(custom);
    const { calls } = await start({ env: { PLEIAD_DATA: custom } });
    t.ok('旧ブラウザー領域の掃除にも明示した保存先を渡す', calls.partitionCleanup?.dataDir === expected);
    t.ok('開発版: PLEIAD_DATA を渡せばその場所を AGENT_HOST_DATA・PLEIAD_DATA の両方で渡す',
      calls.appName === 'Pleiad Dev' && calls.forkOptions?.env?.AGENT_HOST_DATA === expected && calls.forkOptions?.env?.PLEIAD_DATA === expected,
      JSON.stringify({ old: calls.forkOptions?.env?.AGENT_HOST_DATA, next: calls.forkOptions?.env?.PLEIAD_DATA }));
  }
  {
    const expectedDefault = paths.dataDir({ env: {}, home: path.join(os.tmpdir(), 'desktop-boot-fixture'), absolute: true });
    const { calls, utility } = await start({ env: { PLEIAD_HANDOVER: 'off' }, packaged: true });
    t.ok('パッケージ版: アプリの名前は変えず、既定のデータ置き場を AGENT_HOST_DATA・PLEIAD_DATA の両方で渡す',
      calls.appName === undefined && calls.forkOptions?.env?.AGENT_HOST_DATA === expectedDefault && calls.forkOptions?.env?.PLEIAD_DATA === expectedDefault,
      JSON.stringify({ appName: calls.appName, old: calls.forkOptions?.env?.AGENT_HOST_DATA, next: calls.forkOptions?.env?.PLEIAD_DATA, expectedDefault }));
    t.ok('off のパッケージ版: 出力は userData の logs/server.log', calls.forks === 1 && calls.forkOptions?.env?.PLEIAD_SERVER_LOG === path.join('test-user', 'logs', 'server.log'));
    t.ok('橋が 9 つ message を受けても、worker の message の listener は 1 つ（MaxListenersExceededWarning を出さない。desktop/worker-messages.cjs）', utility.listenerCount('message') === 1 && calls.secretBridge !== utility);
    const seen = [];
    calls.secretBridge.on('message', message => seen.push(message.type));
    utility.emit('message', { type: 'probe' });
    calls.secretBridge.postMessage({ type: 'probe-out' });
    t.ok('橋に渡すのは worker の包み: message は届き、postMessage は worker へ', seen.join() === 'probe' && calls.messages.some(m => m.type === 'probe-out'));
  }
  {
    const custom = path.join(os.tmpdir(), 'pleiad-packaged-data');
    const expected = path.resolve(custom);
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'off', PLEIAD_DATA: custom }, packaged: true });
    t.ok('パッケージ版: PLEIAD_DATA を渡せばその場所を AGENT_HOST_DATA・PLEIAD_DATA の両方で渡す',
      calls.appName === undefined && calls.forkOptions?.env?.AGENT_HOST_DATA === expected && calls.forkOptions?.env?.PLEIAD_DATA === expected,
      JSON.stringify({ old: calls.forkOptions?.env?.AGENT_HOST_DATA, next: calls.forkOptions?.env?.PLEIAD_DATA }));
  }
  {
    const { calls } = await start({ env: { PLEIAD_SERVER_LOG: 'D:/x/mine.log' } });
    t.ok('PLEIAD_SERVER_LOG があればそれを使う', calls.forkOptions?.env?.PLEIAD_SERVER_LOG === 'D:/x/mine.log');
  }
  {
    const { calls, link } = await start({ env: {}, packaged: true });
    t.ok('パッケージ版の既定は on: env が無くてもパイプの包みを worker にし、utilityProcess は起こさない', calls.forks === 0 && calls.connects === 1 && link.listenerCount('message') === 1 && (calls.secretBridge.postMessage({ type: 'via-hub' }), calls.messages.at(-1)?.type === 'via-hub') && calls.chosen !== null);
    const snapshots = calls.messages.filter(message => message.type === 'chrome-pill-snapshot').length;
    link.emit('message', { type: 'ready', port: 7611, token: 'attached-token' });
    t.ok('サーバーへ付け直した後も Chrome ピルの引き継ぎ状態を取り直す', calls.messages.filter(message => message.type === 'chrome-pill-snapshot').length === snapshots + 1);
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: '  ' }, packaged: true });
    t.ok('パッケージ版で空の値も「無い」と同じ（on）', calls.forks === 0 && calls.chosen !== null);
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'false' }, packaged: true });
    t.ok('パッケージ版で on でも空でもない値（false など）は off と同じ: utilityProcess に落とし、chooseServer は呼ばない', calls.forks === 1 && calls.chosen === null);
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'off' }, packaged: true });
    t.ok('off を明示すると、パッケージ版でも utilityProcess（今の流れ。戻し道）', calls.forks === 1 && calls.chosen === null);
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'off' }, packaged: true });
    calls.screen.emit('display-added'); calls.screen.emit('display-removed'); calls.screen.emit('display-metrics-changed');
    t.ok('画面の構成が変わったら（display-added・display-removed・display-metrics-changed）、隠しているエージェントの Chrome の窓を置き直す（chromeOs.reconceal）', calls.reconceals === 3, String(calls.reconceals));
    // ピルはモニターの上端より上に出さない（最大化した窓の上端は見えない枠の分だけ画面の外）。その判定に electron の screen が要る
    t.ok('Chrome のピルに electron の screen を渡す（無いと最大化した窓でピルが画面の上にはみ出る）', calls.chromePillOptions?.electron?.screen === calls.screen);
  }
  {
    // 画面の外に隠したエージェントの窓は、Pleiad が終わると誰にも戻せない。終了の道で片付ける（閉じる。閉じられなければ戻す）
    const { app, calls } = await start({ env: { PLEIAD_HANDOVER: 'off' }, packaged: true });
    t.ok('前提: 起動しただけでは片付けない', calls.closeAlls === undefined);
    app.emit('will-quit');
    t.ok('will-quit で、隠しているエージェントの Chrome の窓を片付ける（chromeOs.closeAllAgents）', calls.closeAlls === 1, String(calls.closeAlls));
    app.exit(0);
    t.ok('will-quit を通らない app.exit（再起動・致命的な終了）でも片付ける', calls.closeAlls === 2, String(calls.closeAlls));
    calls.failCloseAll = true;
    let threw = null;
    try { app.emit('will-quit'); app.exit(0); } catch (error) { threw = error; }
    t.ok('片付けが投げても、終了を妨げない（ログに残す）', threw === null && calls.closeAlls === 4 && calls.logs.some(line => line.includes('closeAllAgents failed')), String(threw?.message));
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: false });
    t.ok('on でもパッケージ版でなく、確認用の resources の指定も無ければ utilityProcess のまま（理由を記録する）', calls.forks === 1 && calls.chosen === null && calls.logs.some(line => /needs a packaged app/.test(line)));
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, choice: 'none' });
    t.ok('on のパッケージ版でも、chooseServer が null（Job が許さない・実行場所を組めない）なら utilityProcess に落ちる', calls.chosen !== null && calls.forks === 1 && calls.loads[0].includes('utility-token'));
  }
  {

    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true });
    t.ok('on のパッケージ版: パイプの包みを worker にし、utilityProcess は起こさない', calls.forks === 0 && calls.connects === 1 && link.listenerCount('message') === 1 && (calls.secretBridge.postMessage({ type: 'via-hub' }), calls.messages.at(-1)?.type === 'via-hub'));
    t.ok('on: 付け直した ready のトークン・ポートで窓を読み込み、ポートを覚える', calls.loads[0] === 'http://127.0.0.1:7611/?token=attached-token' && calls.remembered === 7611);
    t.ok('on: chooseServer に配布物の resources・実行ファイル・版・保存したポート・cwd を渡す', calls.chosen.resourcesPath === 'C:\\inst\\resources' && calls.chosen.execPath === 'C:\\inst\\Ply.exe' && calls.chosen.appVersion === '1.2.3' && calls.chosen.port === 7499 && calls.chosen.cwd === 'test-home' && calls.chosen.dataDir === 'D:\\data');
  }
  {
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'ON', PLEIAD_RUNTIME_RESOURCES: 'D:\\pack\\resources' }, packaged: false });
    t.ok('確認用: PLEIAD_RUNTIME_RESOURCES があればパッケージ版でなくても使え、その resources から組む（大文字の ON も on）', calls.chosen?.resourcesPath === 'D:\\pack\\resources' && calls.forks === 0);
  }
  {
    const error = Object.assign(new Error('x'), { code: 'timeout' });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, connectError: error });
    t.ok('起動の失敗: 文は describeBootError で作り、起動の失敗のダイアログを出す', calls.dialogs.length === 1 && calls.dialogs[0][0].title === 'boot.failedTitle' && calls.dialogs[0][0].message === 'described:timeout:server.startTimeout', JSON.stringify(calls.dialogs[0]));
    t.ok('起動の失敗: パイプのサーバーは shutdown（kill）せず、つながりだけ切る（居続けるのは孤児の見張りが終わらせる）', calls.left === 'boot-failed' && calls.killed === false);
    t.ok('起動の失敗: ダイアログは「やり直す」「終了」を出し、選ぶまで終わらない',
      JSON.stringify(calls.dialogs[0][0].buttons) === JSON.stringify(['boot.retry', 'boot.quit']) && calls.dialogs[0][0].cancelId === 1 && calls.quits === 0, JSON.stringify(calls.dialogs[0]));
  }
  {
    const error = Object.assign(new Error('x'), { code: 'timeout' });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, connectError: error, dialogResponse: 0 });
    for (let i = 0; i < 4; i++) await tick();
    t.ok('起動の失敗で「やり直す」: アプリを起こし直してから終わる（パイプのサーバーは止めない）', calls.relaunches.length === 1 && calls.quits === 1 && calls.left === 'boot-failed' && calls.killed === false);
  }
  {
    const error = Object.assign(new Error('x'), { code: 'timeout' });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, connectError: error, dialogResponse: 1 });
    for (let i = 0; i < 4; i++) await tick();
    t.ok('起動の失敗で「終了」: 起こし直さずに終わる', calls.relaunches.length === 0 && calls.quits === 1);
  }
  {
    const error = Object.assign(new Error('stopped waiting'), { code: 'cancelled' });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, connectError: error });
    t.ok('「まだ起動中」で待つのをやめた（cancelled）: 失敗のダイアログを出さずに終わり、パイプのサーバーは止めない',
      calls.dialogs.length === 0 && calls.quits === 1 && calls.relaunches.length === 0 && calls.left === 'boot-failed' && calls.killed === false);
  }
  // 最初の loadURL の間に renderer が落ちると、復帰の読み直し（desktop/renderer-recovery.cjs）が最初の読み込みを中断する（ERR_ABORTED・-3）。
  // その中断だけは起動の失敗にしない。ほかの失敗（つながらない等）と、復帰が読み直していない中断は今までどおり起動の失敗
  {
    const aborted = () => Object.assign(new Error("ERR_ABORTED (-3) loading 'http://127.0.0.1/'"), { code: 'ERR_ABORTED', errno: -3 });
    let rejectFirst = null;
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, onLoadURL: (_url, c) => {
      if (c.loads.length === 1) {
        // 読み込みの途中で renderer が落ちる。Electron は次の loadURL が始まった時点で、前の loadURL を ERR_ABORTED で reject する
        queueMicrotask(() => c.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }));
        return new Promise((_resolve, reject) => { rejectFirst = reject; });
      }
      rejectFirst?.(aborted());
      return Promise.resolve();
    } });
    t.ok('起動中の renderer 落ち: 復帰の読み直しで最初の loadURL が中断されても、起動の失敗にせず窓を出して初期化を続ける',
      calls.loads.length === 2 && calls.dialogs.length === 0 && calls.quits === 0 && calls.shown === 1 && calls.updates !== null,
      JSON.stringify({ loads: calls.loads, dialogs: calls.dialogs.map(d => d.at(-1)?.title), shown: calls.shown }));
  }
  {
    // ページの確定後に落ちると、Electron 44 は render-process-gone より先に最初の loadURL を ERR_FAILED（-2）で reject する（実測）
    const failed = Object.assign(new Error("ERR_FAILED (-2) loading 'http://127.0.0.1/'"), { code: 'ERR_FAILED', errno: -2 });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, onLoadURL: (_url, c) => {
      if (c.loads.length === 1) {
        setTimeout(() => c.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }), 15);
        return Promise.reject(failed);
      }
      return Promise.resolve();
    } });
    await new Promise(resolve => setTimeout(resolve, 60));
    for (let i = 0; i < 4; i++) await tick();
    t.ok('起動中の renderer 落ち: 確定後に落ちて最初の loadURL が ERR_FAILED になり、その後 render-process-gone が届いたら、起動を続けて復帰が読み直す',
      calls.loads.length === 2 && calls.dialogs.length === 0 && calls.quits === 0 && calls.shown === 1 && calls.updates !== null,
      JSON.stringify({ loads: calls.loads, dialogs: calls.dialogs.map(d => d.at(-1)?.title), shown: calls.shown }));
  }
  {
    const failed = Object.assign(new Error('ERR_FAILED (-2)'), { code: 'ERR_FAILED', errno: -2 });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, onLoadURL: () => Promise.reject(failed) });
    const before = calls.dialogs.length;
    await new Promise(resolve => setTimeout(resolve, 1_100));
    for (let i = 0; i < 4; i++) await tick();
    t.ok('ERR_FAILED でも renderer 落ちが 1 秒以内に届かなければ、起動の失敗にする',
      before === 0 && calls.dialogs.length === 1 && calls.dialogs[0].at(-1).title === 'boot.failedTitle' && calls.shown === undefined,
      JSON.stringify(calls.dialogs.map(d => d.at(-1))));
  }
  {
    const refused = Object.assign(new Error('ERR_CONNECTION_REFUSED (-102)'), { code: 'ERR_CONNECTION_REFUSED', errno: -102 });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, onLoadURL: () => Promise.reject(refused) });
    t.ok('最初の loadURL のほかの失敗（つながらない）は、今までどおり起動の失敗のダイアログを出して終わる',
      calls.dialogs.length === 1 && calls.dialogs[0].at(-1).title === 'boot.failedTitle' && calls.left === 'boot-failed' && calls.shown === undefined,
      JSON.stringify(calls.dialogs.map(d => d.at(-1))));
  }
  {
    const aborted = Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED', errno: -3 });
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, onLoadURL: () => Promise.reject(aborted) });
    t.ok('復帰が読み直していないのに中断（ERR_ABORTED）で終わった最初の loadURL も、起動の失敗にする',
      calls.dialogs.length === 1 && calls.dialogs[0].at(-1).title === 'boot.failedTitle' && calls.shown === undefined,
      JSON.stringify(calls.dialogs.map(d => d.at(-1))));
  }
  {
    const { calls, utility } = await start({ env: {} });
    utility.emit('exit', 0);
    await tick();
    t.ok('off の経路: サーバーが自分で終えた（終了コード 0）なら起こし直さず「サーバーが終了しました」', calls.restarts === 0 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.exited');
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true });
    link.exitReason = 'replaced';
    link.emit('exit', 0);
    await tick();
    t.ok('パイプの経路: 別の main が付け直した（bye replaced）なら、ダイアログを出さずに静かに終わる', calls.dialogs.length === 0 && calls.quits === 1 && calls.reattaches === 0);
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    link.emit('exit', 1);
    await tick();
    t.ok('パイプの経路: つながりだけが切れた（サーバーは居る）なら付け直し、ダイアログを出さない', calls.reattaches === 1 && calls.dialogs.length === 0 && calls.quits === 0);
    link.emit('exit', 1);
    await tick();
    t.ok('パイプの経路: 付け直した後の次の切断も見張っている', calls.reattaches === 2 && calls.dialogs.length === 0);
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: false });
    link.emit('exit', 1);
    await tick();
    t.ok('パイプの経路: サーバーが居なくて起こし直しにも失敗したら、致命的なダイアログ（起こし直せなかった文）', calls.reattaches === 1 && calls.restarts === 1 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.restartFailed' && calls.quits === 0);
  }
  {
    // 落ちた（付け直せない）→ 同じ版・トークン・ポートで起こし直す（2e）。窓は 1 回だけ読み直し、次の落ちも見張る
    const next = { type: 'ready', port: 7611, token: 'attached-token', locale: 'ja' };
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: false, restart: { ok: true, ready: next } });
    t.ok('起こし直し: 起こす部品に、最後の ready・実行場所の置き場・データ置き場・resources を渡す', calls.restarterOptions.getReady().token === 'attached-token' && calls.restarterOptions.link === link && calls.restarterOptions.dataDir === 'D:\\data' && calls.restarterOptions.resourcesPath === 'C:\\inst\\resources');
    const loads = calls.loads.length;
    link.emit('exit', 1);
    await tick();
    t.ok('起こし直し: 落ちたら付け直しを試してから起こし直し、ダイアログを出さず終了もしない', calls.order.filter(step => step === 'restart').length === 1 && calls.reattaches === 1 && calls.dialogs.length === 0 && calls.quits === 0);
    t.ok('起こし直し: 窓は 1 回だけ、起こし直したサーバーの ready のポート・トークンで読み直す', calls.loads.length === loads + 1 && calls.loads.at(-1) === 'http://127.0.0.1:7611/?token=attached-token' && calls.remembered === 7611);
    link.emit('exit', 1);
    await tick();
    t.ok('起こし直し: 起こし直した後の次の落ちも見張る（もう一度起こし直す）', calls.restarts === 2 && calls.loads.length === loads + 2 && calls.dialogs.length === 0);
  }
  {
    // 起こし直したサーバーの port が変わったとき（同じポートが取れなかった）は origin を替えて読み直す
    const next = { type: 'ready', port: 7777, token: 'attached-token' };
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, restart: { ok: true, ready: next } });
    link.emit('exit', 1);
    await tick();
    t.ok('起こし直し: ポートが変わったら新しい origin で読み直し、信頼する origin も替える', calls.loads.at(-1) === 'http://127.0.0.1:7777/?token=attached-token' && calls.trusted === 'http://127.0.0.1:7777' && calls.remembered === 7777);
  }
  {
    // サーバーが起こし直されたとき、最後の ready は新しいサーバーのもの（次に落ちたとき、その版・トークンで起こす）
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, restart: { ok: true, ready: { type: 'ready', port: 7611, token: 'attached-token' } } });
    link.emit('message', { type: 'ready', port: 7611, token: 'attached-token', runtimeKey: 'v2' });
    t.ok('起こし直し: つながり直すたびに届く ready を、次の起こし直しの材料として持つ', calls.restarterOptions.getReady().runtimeKey === 'v2');
  }
  {
    // 続けて落ちる（起こす部品が loop で断る）なら起こし直しをやめてダイアログ
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, restart: { ok: false, reason: 'loop' } });
    link.emit('exit', 1);
    await tick();
    t.ok('起こし直し: 短い間に続けて落ちて起こし直しを断られたら、窓を読み直さずダイアログ', calls.loads.length === 1 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.restartFailed');
  }
  {
    // 起こし直している間に利用者が終了した: 起こしたサーバーに shutdown を送って終わらせ、窓は読み直さない
    let finish;
    const next = { type: 'ready', port: 7611, token: 'attached-token' };
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, restart: () => new Promise(resolve => { finish = () => resolve({ ok: true, ready: next }); }) });
    const loads = calls.loads.length;
    link.emit('exit', 1);
    await tick();
    // 終了の流れ（closeSafely）は running の問い合わせに答える相手が居ないので、quitting を立てる session-end で代える
    calls.window.emit('session-end');
    calls.messages.length = 0;
    finish();
    await tick();
    t.ok('起こし直し中に終了が始まったら、起こしたサーバーを終わらせ、窓は読み直さない', calls.messages.some(m => m.type === 'shutdown') && calls.loads.length === loads && calls.dialogs.length === 0);
  }
  {
    // サーバー自身が終わるところ（bye closing）・切り替え中・off は起こし直さない
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    link.exitReason = 'closing';
    link.emit('exit', 0);
    await tick();
    t.ok('起こし直さない: サーバーが終わるところ（bye closing）', calls.restarts === 0 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.exited');
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, restart: { ok: true, ready: { type: 'ready', port: 7611, token: 't' } } });
    calls.switches[0].replacing = true;
    link.emit('exit', 0);
    await tick();
    t.ok('起こし直さない: 切り替えが古いサーバーを手放している間', calls.restarts === 0 && calls.reattaches === 0 && calls.dialogs.length === 0);
  }
  {
    const { calls, utility, app } = await start({ env: {}, restart: { ok: true, ready: { type: 'ready', port: 7611, token: 't' } } });
    const listeners = utility.listenerCount('message');
    for (const code of [9, 6]) { utility.emit('exit', code); await tick(); calls.utilityRestarter.server.start({ port: 7611, token: 't' }); }
    t.ok('utilityProcess: 落ちるたびに起こし直し、新しいポートとトークンで窓を読み直す', calls.restarterOptions === null && calls.restarts === 2 && calls.dialogs.length === 0 && calls.quits === 0
      && calls.loads.length === 3 && calls.loads.slice(1).every(url => url === 'http://127.0.0.1:7611/?token=t'), JSON.stringify([calls.restarts, calls.loads]));
    t.ok('utilityProcess: 起こし直したプロセスの env に前のポートとトークンを渡す', calls.forks === 3 && calls.forkOptions.env.PLEIAD_PORT === '7611' && calls.forkOptions.env.PLEIAD_TOKEN === 't' && calls.forkOptions.env.PLEIAD_QUEUED_RESUME_VERSION === '');
    t.ok('utilityProcess: 起こし直しても受け手は増えない', listeners === 1 && utility.listenerCount('message') === 1 && utility.listenerCount('exit') === 1);
    app.emit('will-quit');
    utility.emit('exit', 9);
    await tick();
    t.ok('utilityProcess: アプリの終了が始まった後は、落ちても起こし直さない', calls.restarts === 2 && calls.dialogs.length === 0 && calls.utilityRestarter.stopping() === true);
  }
  {
    const { calls, utility } = await start({ env: {}, restart: { ok: false, reason: 'loop' } });
    utility.emit('exit', 9);
    await tick();
    t.ok('utilityProcess: 上限に達したら、起こし直せなかったことをダイアログで出す', calls.restarts === 1 && calls.loads.length === 1 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.restartFailed');
  }
  {
    // 更新中の通常 shutdown 後の切断は、旧サーバーの再起動を試みない
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, hangInstall: true, restart: { ok: true, ready: { type: 'ready', port: 7611, token: 'attached-token' } } });
    link.exitOnShutdown = true;
    void calls.updates.install().catch(() => {});
    await tick();
    link.emit('exit', 1);
    await tick();
    t.ok('update uses normal shutdown', calls.messages.some(m => m.type === 'shutdown') && calls.closeAlls === undefined, String(calls.closeAlls));
  }
  {
    // 更新で離れるときは、隠したエージェントの Chrome の窓を閉じない（新しい main が印から引き継ぐ）
    const { app, calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, hangInstall: true });
    link.exitOnShutdown = true;
    void calls.updates.install().catch(() => {});
    await tick();
    app.emit('will-quit');
    app.exit(0);
    t.ok('update uses normal shutdown', calls.messages.some(m => m.type === 'shutdown') && calls.closeAlls === undefined, String(calls.closeAlls));
  }

  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    link.exitReason = 'closing';
    link.emit('exit', 0);
    await tick();
    t.ok('パイプの経路: サーバーが終わるところ（bye closing）は付け直さず「サーバーが終了しました」', calls.reattaches === 0 && calls.dialogs.length === 1 && calls.dialogs[0][1].message === 'server.exited');
  }
  {
    const { calls, link, app } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    app.exit(0);
    link.emit('exit', 0);
    await tick();
    t.ok('パイプの経路: app.exit の後のつながりの切断は何もしない', calls.reattaches === 0 && calls.dialogs.length === 0);
  }

  // ---- 更新の流れ（1-6）
  {
    const { calls, link, app } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true });
    const mismatch = await calls.lifecycle.lock('lease').then(() => '', error => error.message);
    t.ok('本体とサーバーの版が違う間は、ロックを頼む前に版の違いを伝える', mismatch === 'lifecycle.serverVersionPending' &&
      !calls.messages.some(message => message.type === 'update-lock'));
    Object.assign(calls.lifecycleState, { busy: true, stopping: true });
    const stop = calls.lifecycle.stop('restart', '00000000-0000-0000-0000-000000000041');
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => { prevented = true; } });
    t.ok('サーバーを停止している最中の終了を抑え、通知で理由を伝える',
      prevented && calls.notification?.body === 'lifecycle.quitPending' && calls.quits === 0);
    for (const action of ['check', 'download']) {
      const reason = await calls.updateIPC({}, action).then(() => '', error => error.message);
      t.ok(`再起動中の ${action} は再起動処理中と伝える`, reason === 'lifecycle.inProgress');
    }
    link.exitReason = 'closing';
    link.emit('exit', 0);
    await stop;
  }
  {
    // 本体とサーバーの版が違う間（切り替えが断られて待っている）の行き止まりを作らない
    const { calls } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true });
    const control = calls.switches[0];
    control.retryResult = true;
    const retried = await calls.lifecycle.lock('lease').then(() => '', error => error.message);
    t.ok('版が違う間の再起動・更新は、切り替えの待ちを切り上げてやり直し、その旨を伝える（行き止まりにしない）',
      retried === 'lifecycle.serverVersionRetry' && control.retries === 1 && !calls.messages.some(message => message.type === 'update-lock'), retried);
    control.emit({ state: 'waiting', error: 'busy', blockers: [{ sessionId: 's1' }], nextRetryAt: 5 });
    const shown = calls.updatesInstance.state.serverSwitch;
    t.ok('切り替えが待っている理由・止めている会話を、更新の状態に載せて画面へ送る',
      shown?.state === 'waiting' && shown.reason === 'busy' && shown.blockers[0]?.sessionId === 's1' && shown.retryable === true, JSON.stringify(shown));
    control.emit({ state: 'current' });
    t.ok('切り替えが済んだら、載せた知らせを消す', calls.updatesInstance.state.serverSwitch === null);
    t.ok('自動のやり直しは、利用者の更新・再起動が動いていない間だけ', control.options.canRetry() === true && (calls.lifecycleState.busy = true) && control.options.canRetry() === false);
    calls.lifecycleState.busy = false;
    const snapshot = await calls.updateIPC({}, 'switch').then(() => 'ok', error => error.message);
    t.ok('画面の「今すぐ切り替える」（switch）は切り替えのやり直しを頼む', snapshot === 'ok' && control.retries === 2, snapshot);
    control.retryResult = false;
    const idle = await calls.updateIPC({}, 'switch').then(() => 'ok', error => error.message);
    t.ok('待っていない切り替えの switch は断り、理由を updater.log に 1 行残す',
      idle === 'update.switchNotWaiting' && calls.logs.some(line => line.includes('switch refused (screen)') && line.includes('update.switchNotWaiting')), calls.logs.slice(-3).join(' | '));
    calls.lifecycleState.busy = true;
    await calls.updateIPC({}, 'install').then(() => '', () => '');
    t.ok('更新の適用を断ったときも updater.log に 1 行残す', calls.logs.some(line => line.includes('install refused (screen)') && line.includes('update.busy')), calls.logs.slice(-3).join(' | '));
    calls.lifecycleState.busy = false;
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true });
    link.exitOnShutdown = true;
    const id = '00000000-0000-0000-0000-000000000042';
    await calls.lifecycle.stop('restart', id);
    t.ok('同じ版の再起動は独立サーバーを通常停止し、本体を再起動する',
      calls.order.join() === 'shutdown' && calls.relaunches.length === 1 &&
      calls.relaunches[0].args.includes(`--lifecycle-restart=${id}`) && calls.quits === 1 && !calls.killed);
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    link.exitOnShutdown = true;
    calls.messages.length = 0;
    link.exitOnShutdown = true;
    await calls.updates.install();
    const types = calls.messages.map(m => m.type);
    t.ok('on update sends normal shutdown', types.join() === 'shutdown', types.join());
    t.ok('installer starts after shutdown', calls.order.join() === 'shutdown,quitAndInstall', calls.killed === false);
    link.emit('exit', 0);
    await tick();
    t.ok('on の更新: 切った後のつながりの切断で付け直さず、ダイアログも出さない', calls.reattaches === 0 && calls.dialogs.length === 0);
  }
  {
    // installer の起動に失敗したら、通常起動で旧サーバーを戻す
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true, quitFails: true });
    link.exitOnShutdown = true;
    calls.messages.length = 0;
    const failed = await calls.updates.install().then(() => false, () => true);
    const types = calls.messages.map(m => m.type);
    t.ok('failed update restarts the old server normally', failed && types.join() === 'shutdown' && calls.restarts === 1, types.join());
  }
  {
    const { calls, utility } = await start({ env: {} });
    await calls.updates.install();
    const types = calls.messages.map(m => m.type);
    t.ok('off の更新は共通の事前確認後、インストーラーの起動を待ってから shutdown', types.join() === 'shutdown' && calls.order.join() === 'quitAndInstall', types.join());
    void utility;
  }
  {
    const { calls } = await start({ env: {} });
    t.ok('off: 切り替えは始めない', calls.switches.length === 0);
  }
  // Windows の更新の後に起動し直らないときの印（core/holder/relaunch.mjs。Issue #1469）
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true, platform: 'win32' });
    const cleared = calls.relaunchClears.join();
    link.exitOnShutdown = true;
    calls.updatesInstance.state.target = '1.2.4';
    await calls.updates.install();
    const mark = calls.relaunchMarks[0];
    t.ok('起こし直し: 起きた本体は前の印を消す', cleared === 'D:\\data', cleared);
    t.ok('起こし直し: 更新の適用で閉じるときに印を置く（今の exe・適用する版・インストーラー・データ置き場）',
      calls.order.join() === 'shutdown,quitAndInstall,armRelaunch' && mark?.exe === 'C:\\inst\\Ply.exe' && mark.version === '1.2.4' && mark.installer.endsWith('Pleiad-1.2.4-win-x64.exe') && mark.dataDir === 'D:\\data', calls.order.join());
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true, quitFails: true, platform: 'win32' });
    link.exitOnShutdown = true;
    await calls.updates.install().catch(() => {});
    t.ok('起こし直し: インストーラーを起こせなかったら印を置かない', calls.relaunchMarks.length === 0);
  }
  {
    const off = await start({ env: {}, platform: 'win32' });
    await off.calls.updates.install();
    const mac = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true, platform: 'darwin' });
    mac.link.exitOnShutdown = true;
    await mac.calls.updates.install();
    t.ok('起こし直し: 保持役が残らない経路（utilityProcess）と Windows 以外では印を置かない', off.calls.relaunchMarks.length === 0 && mac.calls.relaunchMarks.length === 0);
  }
  {
    const second = await start({ primaryInstance: false, platform: 'win32' });
    t.ok('起こし直し: 単一起動の鎖を取れない 2 つ目は印を消さない', second.calls.relaunchClears.length === 0);
  }
  {
    const { calls, link } = await start({ env: { PLEIAD_HANDOVER: 'on' }, packaged: true, reattach: true });
    const control = calls.switches[0];
    t.ok('on: 付け直した後に切り替えを始め、S1 の ready・resources・main の部品を渡す', calls.switches.length === 1 && control.options.ready.token === 'attached-token' && control.options.resourcesPath === 'C:\\inst\\resources'
      && typeof control.options.reload === 'function' && !('abortAll' in control.options) && !('runningWork' in control.options));
    t.ok('互換性に問題がある場合だけダイアログで「あとで」を選べる', await control.options.ask({ reason: 'schema', waiting: null }) === 'later');
    control.replacing = true;
    link.emit('exit', 0);
    await tick();
    t.ok('切り替えが S1 を手放している間は、サーバーの終了を知らせず付け直さない', calls.reattaches === 0 && calls.dialogs.length === 0 && calls.quits === 0);
    control.replacing = false;
    control.options.rearm();
    link.emit('exit', 1);
    await tick();
    t.ok('S2 につないだ後は（rearm）、次の切断をまた見張る', calls.reattaches === 1);
    await control.options.reload({ port: 7612, token: 'new-token' });
    t.ok('読み直し: S2 の ready のトークン・ポートで窓を読み込み、ポートを覚える', calls.loads.at(-1) === 'http://127.0.0.1:7612/?token=new-token' && calls.remembered === 7612 && calls.trusted === 'http://127.0.0.1:7612');
  }
}
