const { adoptLegacyEnv, legacyBootEnv } = require('../core/legacy-names.mjs');
adoptLegacyEnv(process.env);
const { app, BrowserWindow, WebContentsView, shell, dialog, ipcMain, Notification, nativeTheme, safeStorage, session, nativeImage, Menu, screen, powerMonitor, crashReporter, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { createLifecycle, claimQueuedResume } = require('./lifecycle.cjs');
const { forkUtility } = require('./process.cjs');
// データの場所を確定してから子へ渡す。開発版が既定を環境に書く前、保持役を探す前に行う。
const paths = require('../core/paths.cjs');
const explicitData = paths.dataDirFromEnv(process.env);
const settled = paths.settleDataDir({ env: process.env, dev: !app.isPackaged, platform: process.platform });
paths.publishDataDir(path.resolve(settled), process.env);
require('./dev-identity.cjs').applyDevIdentity({ app, env: process.env });
// データ置き場を指定した人にも、設定と秘密の引き継ぎが必要。試験用の配布物だけは独自の userData を保つ。
const pkg = require('../package.json');
const macIdentity = require('./mac-migration.cjs').applyMacIdentity({ app, pkg, explicitData });
const windowsIdentity = process.platform === 'win32' && app.isPackaged && pkg.migtest !== true
  && require('./identity-move.cjs').applyWindowsIdentity({ app, dataDir: settled, explicitData });
const processStartedAt = Date.now();
const { createDesktopLog } = require('./desktop-log.cjs');
const { startCrashReporting, attachChildProcessCrashLogging, attachWindowHealth, createLoopPrompter, pruneCrashDumps } = require('./renderer-recovery.cjs');
const { Updates, isStoreBuild, updaterEnabled, defaultChannel } = require('./updates.cjs');
const { packagedIdentity, stableLauncher } = require('./msix.cjs');
const { prepareUpdateCheck } = require('./update-auth.cjs');
const { createUpdateLog } = require('./update-log.cjs');
const { externalUrl, mailUrl } = require('./external-url.cjs');
const { installUpdateSignatureVerifier } = require('./update-signature.cjs');
const { savedPort, rememberPort } = require('./server-port.cjs');
const { attachSecretBridge, warmSecretStorage } = require('./secret-bridge.cjs');
const { createMacBridge, appPathOf, bridgeConfig, isNewIdApp } = require('./mac-bridge.cjs');
const macMigration = require('./mac-migration.cjs');
const { isLegacySecretsMode, runLegacySecrets, checkLegacyCaller } = require('./legacy-secrets.cjs');
const { t, setLocale, resolveLocale, initDesktopI18n } = require('./i18n.cjs');
const { attachFileBridge } = require('./file-bridge.cjs');
// ホストとして常駐する（リモートが有効な間、窓を閉じてもトレイに残す・スリープを防ぐ。docs/specs/remote-relay.md）
const { attachResident } = require('./resident.cjs');
let resident;
// OS にサインインしたら起動する設定（desktop/login-item.cjs）。OS の状態を読み書きし、--hidden の起動では窓を前面に出さない
const { createLoginItem, attachLoginItem, launchedHidden } = require('./login-item.cjs');
const { removeLegacyUpdaterCache } = require('./legacy-cleanup.cjs');
// 窓ごとのオリジンの表と、ほかのホストへつなぐ端末の窓（docs/specs/remote-relay.md。desktop/remote-windows.cjs）
const { createWindowTrust } = require('./window-trust.cjs');
const { createRemoteHosts, partitionFor: remotePartitionFor } = require('./remote-hosts.cjs');
const { createRemoteWindows } = require('./remote-windows.cjs');
const { createPreviewWindows } = require('./preview-windows.cjs');
// 前の版の内蔵ブラウザーの保存領域を 1 回だけ消す（desktop/browser-partition-cleanup.cjs）
const { clearOldBrowserPartition } = require('./browser-partition-cleanup.cjs');
const { prepareAgentBrowserBin } = require('./agent-browser-bin.cjs');
const { applyLoginShellEnv } = require('./shell-env.cjs');
// pleiad://plus/enable|disable リンクの解析
const { plusLinkAction, plusLinkArgv, isAppReturnLink, openLinkTarget, openLinkArgv } = require('./plus-link.cjs');
// コンピューターの操作（Windows）の Win32 の層: 撮影・入力・アプリの特定（docs/specs/desktop.md、desktop/computer/service.cjs）
const { attachComputerService, withPerMonitorDpi } = require('./computer/service.cjs');
const { loadWin32 } = require('./computer/win32.cjs');
// macOS の層（Swift のヘルパーに頼む）
const { loadMac } = require('./computer/mac.cjs');
// Chrome への接続（エージェントのブラウザー）の OS の層: 確認の窓を見つけて前に出す・閉じる（docs/specs/web.md）
const { createChromeOs, attachChromeOs } = require('./chrome-os/index.cjs');
const { attachChromePill } = require('./chrome-pill.cjs');
const { createWorkerMessages } = require('./worker-messages.cjs');
// ノートテイカーの PC の音（desktop/system-audio.cjs）。macOS の loopback は起動の前に機能の切り替えが要る
const { attachSystemAudio, enableSystemAudioFeatures } = require('./system-audio.cjs');
const { createDisplayMedia, userMediaOnly } = require('./display-media.cjs');
const { createCallShare } = require('./call-share.cjs');
enableSystemAudioFeatures({ app, platform: process.platform });
let computerService;
// コンピューターの操作中のオーバーレイと Esc（docs/specs/desktop.md）。画面を撮る・入力する側（desktop/computer）はこの overlay を受け取って使う
const { attachComputerOverlay } = require('./computer-overlay.cjs');
let computerOverlay;
const trust = createWindowTrust();
let remoteHosts;
// messages はサーバーの message を 1 つの listener で受けて橋へ配る（desktop/worker-messages.cjs）。橋は worker でなくこれに付ける
let worker, messages, linked = null, window, origin, updates, quitting = false, closing = false, exitInProgress = false;
let serverRestarter = null, serverExitHandler = null, activePortFile = null, updateInProgress = false, utilityRestarting = false;
let lifecycle, draftReply;
let keepAgentWindows = false, crashRestarting = false, mainHealth = null;
let chromePill = null;
let chromeOs = null;   // Chrome の OS の層（boot が作る）。終了のときに、画面の外へ隠したエージェントの窓を片付けるために main が持つ
// 無停止の更新で、付け直したサーバーが古い版のときの新しい版への切り替え（desktop/switch.cjs）
let serverSwitch = null;
// 切り替えが断られて待っている・止まっているあいだの知らせ（desktop/switch.cjs の pendingNotice）。updates が出来るまでは持っておく
let switchNotice = null;
// 最後に届いたサーバーの ready。サーバーが落ちたとき、同じトークン・ポート・版で起こし直す材料（desktop/server-restart.cjs）
let serverReady = null;
let updateRestartNotice = false;
let updateRequest;
// macOS の橋（別の製品 id の版への入れ替え。desktop/mac-bridge.cjs）。mac の配布版のときだけ boot が作る
let macBridge = null;
// サーバーの起こし方の記録。updater.log（desktop/update-log.cjs）が出来るまでは溜め、出来たら流す（Job が抜け道を許さず今の流れに落ちた理由などを残す）
let bootLogger = null;
let desktopLog = null, crashReporting = null;
const pendingServerLog = [];
const log = line => { console.warn('[server]', line); if (bootLogger) bootLogger.info?.(`[server] ${line}`); else pendingServerLog.push(line); };
/** 更新の適用・再起動・切り替えを断ったとき、理由を 1 行 updater.log に残す（画面にしか出ないと、後から原因が追えない） */
function logRefusal(action, error, via) {
  if (['status', 'prepare', 'check', 'download', 'dismiss', 'preferences'].includes(action)) return;
  log(`${action} refused (${via}): ${error?.code ? `${error.code}: ` : ''}${String(error?.message ?? error).slice(0, 300)}`);
}
// サーバーの起こし方・付け直し。配布版の名前付きパイプ経路で使い、utilityProcess 経路も保持役と通常起動復元を使う。
const serverBoot = () => require('./server-boot.cjs');
// 配布物の resources\。開発の確認用に PLEIAD_RUNTIME_RESOURCES（desktop:pack の win-unpacked\resources など）で差し替えられる
const runtimeResources = () => process.env.PLEIAD_RUNTIME_RESOURCES || process.resourcesPath;
const nativeExit = app.exit.bind(app);
app.exit = (...args) => { exitInProgress = true; closeAgentWindows(); return nativeExit(...args); };   // app.exit は will-quit を通らない
function showFatalError(title, message) {
  const options = { type: 'error', title, message };
  return window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}
// 起動でサーバーの ready を待っている間の待ち（desktop/boot-wait.cjs）。二重起動で、知らせを前に出すのに使う
let bootWait = null;
/** サーバーの起動が遅いときの知らせ。待つ・ログを開く・やめる。ready が届いたら signal で閉じる（戻り値は boot-wait.cjs の notice） */
async function showSlowBootNotice({ elapsedMs, signal, logFile }) {
  for (;;) {
    const { response } = await dialog.showMessageBox({ type: 'info', title: 'Pleiad', message: t('server.slowTitle'),
      detail: t('server.slowDetail', { seconds: Math.round(elapsedMs / 1000) }),
      buttons: [t('server.slowWait'), t('server.slowOpenLog'), t('server.slowQuit')], defaultId: 0, cancelId: 0, noLink: true, signal });
    if (signal.aborted) return null;
    if (response === 1) { if (logFile) void shell.openPath(logFile).catch?.(() => {}); continue; }
    return response === 2 ? 'quit' : 'wait';
  }
}
/** 起動の失敗。やり直す（アプリを起こし直す。起動中のサーバーが居れば付け直す）か終える。やり直すなら true */
async function showBootFailure(message) {
  const { response } = await dialog.showMessageBox({ type: 'error', title: t('boot.failedTitle'), message,
    buttons: [t('boot.retry'), t('boot.quit')], defaultId: 0, cancelId: 1, noLink: true });
  return response === 0;
}
// pleiad://plus/enable|disable を受けたときの動き。配布版はプロトコルを OS に登録している（electron-builder.yml の protocols）。
// サーバー（worker）が居る前に届いたリンクは起動後に流す
let pendingPlusLink = null;
function handlePlusLink(url) {
  const action = plusLinkAction(url);
  if (!action) return false;
  if (worker) worker.postMessage({ type: 'plus-entrance', action });
  else pendingPlusLink = action;
  return true;
}
// 外から押した組織のリンク（app.pleiad.dev が渡す pleiad://open?workspace=…&hash=…）は、PC 版の中でそのまま開く。
// 画面は渡されたリンクを窓の待ち行列（window.__pleiadOpenLinks）へ積み、画面側（web/frame-bridge.mjs）が準備できた時に取り出す。
// 読み込みの終わりの後でも、画面の準備が終わるまで待つ時間の見込みは置かない
let pendingOpenLink = null;
function dispatchOpenLink(target) {
  if (!target) return;
  if (!window || window.isDestroyed()) { pendingOpenLink = target; return; }
  if (window.webContents.isLoading()) { window.webContents.once('did-finish-load', () => dispatchOpenLink(target)); return; }
  const script = `(window.__pleiadOpenLinks ??= []).push(${JSON.stringify(target)}); window.dispatchEvent(new Event('pleiad:open-link'))`;
  void window.webContents.executeJavaScript(script).catch(() => {});
}
function handleOpenLink(url) {
  const target = openLinkTarget(url);
  if (!target) return false;
  dispatchOpenLink(target);
  return true;
}
function frontMainWindow() {
  if (!window || window.isDestroyed()) return;
  window.restore(); window.show(); window.focus();
}
let requestId = 0;
const { createDesktopNotifications, windowInFront } = require('./notifications.cjs');
const { createCallToasts } = require('./call-toast.cjs');
const callToasts = createCallToasts({ Notification, trust, frontMainWindow,
  markTray: active => resident?.setRinging(active) });
ipcMain.on('callNotification.update', callToasts.update);
// OS の前面の窓（Win32 が読めたときだけ。下の loadWin32 で入る）。通知を止める「見ている」は、窓が実際に前面のときだけ
let foregroundWindow = null, windowFrontWatch = null;
const { watchWindowFront } = require('./window-front.cjs');
const notifyCompletion = createDesktopNotifications({ Notification, getWindow: () => window, icon: path.join(__dirname, 'icon.png'),
  isInFront: () => windowInFront(window, foregroundWindow) });
// electron-builder.yml の appId と、スタートメニューのショートカットの AUMID（build/installer.nsh）に揃える。
// 開発起動（electron.exe）が同じ ID で「Electron」としてシェルに覚えられないよう、別の ID にする
const APP_USER_MODEL_ID = app.isPackaged ? 'dev.pleiad.desktop' : 'dev.pleiad.desktop.dev';
// 内部名を変える前の版の AUMID（Run の値の名前）。起動のたびに reconcile が、旧い名前の登録を今の名前へ引き継いで消す
const LEGACY_APP_USER_MODEL_ID = 'jp.ply.desktop'; // legacy-name-ok
// Microsoft Store の MSIX として動くときは、Windows がパッケージの AUMID（<パッケージファミリー名>!Pleiad）を付ける。
// dev.pleiad.desktop を付けると、窓がスタートメニューのタイルとは別のアプリとしてタスクバーに並ぶ（docs/microsoft-store.md）
const PACKAGED_IDENTITY = packagedIdentity();
if (process.platform === 'win32' && !PACKAGED_IDENTITY) app.setAppUserModelId(APP_USER_MODEL_ID);
// 登録するのは process.execPath（インストーラーが置いた $INSTDIR\Pleiad.exe。更新で版が替わっても同じパス）。Store の版は対象外
const loginItem = createLoginItem({ app, platform: process.platform, execPath: process.execPath, appUserModelId: APP_USER_MODEL_ID, legacyUserModelId: LEGACY_APP_USER_MODEL_ID,
  store: Boolean(PACKAGED_IDENTITY) || isStoreBuild({ pkg: require('../package.json'), windowsStore: process.windowsStore }) });

// ローカルの窓の本体フレームで、ローカルのサーバーの画面からの IPC だけを通す（リモートの窓・同梱の窓は別の口）
function trusted(event) { trust.check(event, ['local']); }
function workerRequest(type, extra = {}, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const done = message => {
      if (message.type !== type || message.id !== id) return;
      clearTimeout(timer); messages.off('message', done);
      // 更新のために承認の依頼を取り下げたとき、数と種類を updater.log に残す（取り下げは元に戻さない。後で更新が別の理由で失敗しても追えるように）
      if (type === 'update-lock' && message.ok && message.withdrawn?.count > 0) log(`update-lock: withdrew ${message.withdrawn.count} approval request(s) (${message.withdrawn.kinds.join(', ')}); the AI is told to ask again after the update`);
      resolve(message);
    };
    const timer = setTimeout(() => { messages.off('message', done); reject(new Error(t('errors.runningCheckFailed'))); }, timeoutMs);
    messages.on('message', done); worker.postMessage({ ...extra, type, id });
  });
}

/** 実行中の作業（core/server.mjs の runningWork）。10 秒で答えが無ければ失敗 */
function runningWork() {
  return new Promise((resolve, reject) => {
    const onMessage = message => { if (message.type === 'running') { clearTimeout(timer); messages.off('message', onMessage); resolve(message.work); } };
    const timer = setTimeout(() => { messages.off('message', onMessage); reject(new Error(t('quit.checkFailed'))); }, 10_000);
    messages.on('message', onMessage); worker.postMessage({ type: 'running' });
  });
}

// 「中断して終了」で作業が止まり終えるのを待つ上限（画面の「中断して更新」と同じ 30 秒。docs/desktop-releases.md）
const ABORT_WAIT_MS = 30_000;
/**
 * 全部の作業を reason 付きで中断し、実行中の数が 0 になるまで待つ。止まった会話は中断として残り、次の起動で「再開」できる。
 * 待つ間に始まったターン（別の端末からの送信・委譲の完了の届け・送信待ち）も止めるため、残っている間は見るたびに
 * 中断を送り直す（止め始めたものには何もしない。理由も最初のまま）。上限までに止まらなければ、残っている数を理由にして失敗する（終了しない）
 */
async function abortAll(reason, onProgress) {
  const until = Date.now() + ABORT_WAIT_MS;
  for (;;) {
    const result = await workerRequest('abort', { reason });
    if (result.error) throw new Error(result.error);
    const work = await runningWork();
    onProgress?.(work);
    if (work.count === 0) return;
    if (Date.now() >= until) throw new Error(t('quit.abortTimeout', { count: work.count, seconds: ABORT_WAIT_MS / 1000 }));
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

/** 画面は端末に下書きを残し、サーバーへは 2〜3 秒だけ試す（web/ui/data/conversation-writes.mjs）。返事が来ないのは、端末に書けたか確かめられないときだけ */
const DRAFT_REPLY_MS = 8_000;
async function flushLifecycleDrafts() {
  // 窓が無い・読み込み中なら、画面の中に保存していない入力は無い
  if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) return () => {};
  const contents = window.webContents;
  const id = randomUUID();
  const release = () => {
    try { if (!contents.isDestroyed()) contents.send('pleiad:release-update-drafts', id); }
    catch (error) { log(`release update drafts: ${error.message}`); }
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(t('lifecycle.drafts'))), DRAFT_REPLY_MS);
      draftReply = { id, finish: (ok, error) => {
        clearTimeout(timer);
        if (ok) resolve();
        else reject(new Error(error || t('lifecycle.drafts')));
      } };
      try { contents.send('pleiad:flush-update-drafts', id); }
      catch (error) { clearTimeout(timer); reject(error); }
    });
  } catch (error) { release(); throw error; }
  finally { draftReply = null; }
  return release;
}

/** 管理者権限が要る入れ先では、zip を落とさず DMG からの入れ直しを案内する（同じ版では mac-bridge.cjs が 1 回に抑える） */
async function showMacBridgeAdminGuidance({ version, url }) {
  try {
    const { response } = await dialog.showMessageBox(window && !window.isDestroyed() ? window : undefined, {
      type: 'warning', title: 'Pleiad', message: t('update.bridgeAdminTitle'), detail: t('update.bridgeAdmin', { version, url }),
      buttons: [t('update.bridgeOpenPage'), t('update.bridgeClose')], defaultId: 0, cancelId: 1,
    });
    if (response === 0 && /^https:\/\//.test(url)) await shell.openExternal(url);
  } catch (error) { log(`mac bridge guidance: ${error?.message ?? error}`); }
}

/**
 * 起動時の橋の後始末。旧い版だけが残っていれば /Applications へ戻し、前回の入れ替えが失敗していたら
 * 元の版へ戻した旨と、DMG から入れ直す案内（M2）を 1 回だけ出す。どちらも失敗しても起動は止めない。
 */
async function settleMacBridge(bridge) {
  try {
    const recovered = await bridge.recover();
    if (recovered === 'failed') log('mac bridge: legacy app could not be restored');
    const failure = bridge.takeFailure();
    if (!failure) return;
    // 管理者権限の確認を断っただけなら、入れ直しの案内ではなく「もう一度」の案内にする（元の版のまま。もう一度「再起動して更新」を選べば、取り直して更新できる）
    if (failure.step === 'cancelled') {
      await dialog.showMessageBox(window && !window.isDestroyed() ? window : undefined, {
        type: 'info', title: 'Pleiad', message: t('update.bridgeCancelledTitle'), detail: t('update.bridgeCancelled'), buttons: [t('update.bridgeClose')], defaultId: 0,
      });
      return;
    }
    // 入れ替えの最後の確かめで「管理者が要る」と分かって止まった（何も試していない）なら、「戻した」ではなく DMG の案内にする。同じ版で案内済みなら出さない
    if (failure.step === 'admin') {
      if (bridge.markGuided(failure.version)) await showMacBridgeAdminGuidance({ version: failure.version, url: bridge.guidanceUrl() });
      return;
    }
    const url = bridge.guidanceUrl();
    const { response } = await dialog.showMessageBox(window && !window.isDestroyed() ? window : undefined, {
      type: 'warning', title: 'Pleiad', message: t('update.bridgeRestoredTitle'), detail: t('update.bridgeRestored', { url }),
      buttons: [t('update.bridgeOpenPage'), t('update.bridgeClose')], defaultId: 0, cancelId: 1,
    });
    if (response === 0 && /^https:\/\//.test(url)) await shell.openExternal(url);
  } catch (error) { log(`mac bridge: ${error?.message ?? error}`); }
}

async function installUpdate(action = 'install', requestId) {
  // 更新でも通常の shutdown で旧サーバーを終え、新しい main が通常起動する。
  // サーバーの shutdown は保持役の子を残し、DB のロックを解放してから終了する。
  const linkedServer = Boolean(linked);
  const oldPid = linkedServer ? (worker.pid ?? serverReady?.pid) : null;
  let stopped = false;
  try {
    if (linkedServer) {
      updateInProgress = true;
      await new Promise((resolve, reject) => {
        const fail = () => { clearTimeout(timer); worker.off('exit', exited); reject(new Error(t('lifecycle.stopFailed'))); };
        const timer = setTimeout(fail, 30_000);
        const exited = () => {
          clearTimeout(timer);
          if (worker.exitReason === 'closing') resolve();
          else fail();
        };
        worker.once('exit', exited);
        if (worker.postMessage({ type: 'shutdown' }) === false) fail();
      });
      stopped = true;
      const deadline = Date.now() + 30_000;
      while (oldPid && serverBoot().isAlive(oldPid)) {
        if (Date.now() >= deadline) throw new Error(t('lifecycle.stopFailed'));
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (action === 'restart') {
      app.relaunch({ args: [...relaunchArgs(process.argv), `--lifecycle-restart=${requestId}`] });
      quitting = true;
      app.quit();
      return;
    }
    // 橋の版（別の製品 id の版）はダウンロードと確かめを済ませてある。ここで切り離した入れ替えの手順を起こし、終わる（desktop/mac-bridge.cjs）
    if (updates?.bridged && macBridge) {
      // 再起動の通知の印（update-restart-notice）は書かない。新しい版は別の保存領域を使い、失敗して元の版が戻ったときに「更新した」と出さないため
      await macBridge.launchSwap();
      quitting = true; if (!linkedServer) worker.postMessage({ type: 'shutdown' });
      app.quit();
      return;
    }
    // The renderer has saved the drafts. The lease now
    // rejects new server commands until shutdown, eliminating the idle-check race.
    const updater = require('electron-updater').autoUpdater;
    const native = require('electron').autoUpdater;
    await new Promise((resolve, reject) => {
      const before = new Set(native.listeners('update-downloaded'));
      const cleanup = () => { clearTimeout(timer); updater.off('error', failed); native.off('before-quit-for-update', ready); };
      const failed = () => {
        cleanup();
        // MacUpdater registers an install callback while Squirrel stages the ZIP.
        // Remove that callback after failure so a late event cannot quit the app.
        for (const listener of native.listeners('update-downloaded')) if (!before.has(listener)) native.off('update-downloaded', listener);
        reject(new Error(t('update.applyFailed')));
      };
      const ready = () => {
        cleanup();
        // Windows の入れ替えの後に起動し直らなかったら、残る保持役が起こし直す（core/holder/relaunch.mjs）
        if (linkedServer && process.platform === 'win32') {
          try { require('../core/holder/relaunch-mark.cjs').armRelaunch({ dataDir: serverBoot().resolveDataDir(), exe: process.execPath, version: updates.state.target, installer: updater.installerPath }); }
          catch (error) { log(`relaunch mark could not be saved: ${error.message}`); }
        }
        try { fs.writeFileSync(path.join(app.getPath('userData'), 'update-restart-notice'), requestId || '1'); } catch (error) { log(`update restart notice could not be saved: ${error.message}`); }
        quitting = true; if (!linkedServer) worker.postMessage({ type: 'shutdown' }); resolve();
      };
      const timer = setTimeout(failed, 90_000);
      timer.unref?.();
      updater.once('error', failed); native.once('before-quit-for-update', ready);
      // Windows はインストーラーの進捗バーだけを出して適用し、終わったら起動し直す。
      // 入れ先とインストールの種類は前回を引き継ぎ、選択と完了の画面は出さない（build/installer.nsh）
      try { updater.quitAndInstall(false, true); } catch { failed(); }
    });
  } catch (e) {
    quitting = false; updateInProgress = false;
    if (linkedServer && !worker.connected && oldPid && serverBoot().isAlive(oldPid)) {
      if (await serverBoot().reattachServer({ link: worker, dataDir: serverBoot().resolveDataDir(), log }) && serverExitHandler) {
        worker.off('exit', serverExitHandler);
        worker.once('exit', serverExitHandler);
      }
    } else if (linkedServer && (stopped || !worker.connected) && serverRestarter) {
      const restarted = await serverRestarter.restart();
      if (restarted.ok) {
        serverReady = restarted.ready;
        if (serverExitHandler) worker.once('exit', serverExitHandler);
        await reloadWindow(restarted.ready, activePortFile);
      }
    }
    throw e;
  }
}

/**
 * 既定のブラウザーへ開く依頼（shell.openExternal・HTML のファイルの shell.openPath）の直前の下準備。
 * エージェント用に画面の外へ隠した Chrome の窓は作られた瞬間に一度アクティブになり、Chrome の「最後にアクティブな窓」が
 * そのまま隠した窓に残ると、開いた URL・ファイルは見えない窓に入って利用者には何も起きないように見える（実機で再現）。
 * 見える Chrome の窓を前面にして last-active を戻す（chromeOs.raiseVisibleBrowser。隠した窓が無い・既定が Chrome でない・
 * Windows 以外では何もしない）。前面にしたときは、Chrome が前面化を受け取って last-active を更新するまで一拍置く。
 * url を渡すと、見える Chrome の窓が無いときは chromeOs が新しい見える窓に開く。そのときは true を返す（呼び出し側は開き直さない）
 */
async function frontVisibleBrowser(scheme, url = null) {
  let raised = null;
  try { raised = chromeOs?.raiseVisibleBrowser?.({ scheme, url }); } catch {}
  if (raised?.opened) return true;
  if (raised?.ok) log(`external: raised the last used visible browser window (${raised.method})`);
  else if (raised?.reason === 'raise') log('external: could not raise a visible browser window');
  // 隠した窓があるのに前に出さなかったわけ（URL は残さない）。隠した窓が無い・Chrome の無い OS は毎回なので残さない
  else if (raised?.reason && raised.reason !== 'no-hidden' && raised.reason !== 'unsupported') log(`external: did not raise a browser window (${raised.reason})`);
  if (raised?.ok) await new Promise(resolve => setTimeout(resolve, 150));
  return false;
}

/**
 * 既定のブラウザーで開く全部の経路の出口（本体の窓の window.open・外のオリジンへの遷移・画面のリンク（pleiad:open-external）・リモートの窓・OAuth の同意）。
 * 失敗しても投げず、ログに残して false を返す
 */
async function external(url) {
  const href = externalUrl(url);
  if (!href) return false;
  if (await frontVisibleBrowser(new URL(href).protocol.slice(0, -1), href)) return true;
  return shell.openExternal(href).then(() => true, error => { log(`external failed: ${error?.message ?? error}`); return false; });
}

/**
 * 隠した Chrome の窓に外のアプリから渡った URL が入ったタブを、見える窓で開き直すための口（core の中継が chrome-os の openVisible で呼ぶ）。
 * 見える窓を前面にできたとき・見える窓を新しく開けたときだけ true。前面にできなければ false（shell.openExternal に落とさない。
 * 落とすと URL がまた隠した窓に入り、堂々巡りになる。core は false なら隠した窓のタブを残す）
 */
async function openUrlVisibly(url) {
  const href = externalUrl(url);
  if (!href) return false;
  let raised = null;
  try { raised = chromeOs?.raiseVisibleBrowser?.({ scheme: new URL(href).protocol.slice(0, -1), url: href }); } catch {}
  if (raised?.opened) return true;
  if (!raised?.ok) { log(`external: could not move a hidden-window url to a visible window (${raised?.reason ?? 'unknown'})`); return false; }
  await new Promise(resolve => setTimeout(resolve, 150));
  return shell.openExternal(href).then(() => true, error => { log(`external failed: ${error?.message ?? error}`); return false; });
}

// 窓の上端を脇のパネルと同じ面にする。OS の枠を消し、閉じる・最小化のボタンだけを重ねて残す。
// 高さは脇の見出し行（web/style.css の --bar-h）と揃える。色は画面が決めて pleiad:title-bar で送ってくる。
// 送られるまでの一瞬は OS の明暗に合わせた脇の色（web/tokens.css の --surface-0 / --ink）で待つ
const TITLE_BAR_HEIGHT = 40;
function titleBarColors() {
  return nativeTheme.shouldUseDarkColors ? { color: '#121318', symbolColor: '#dfe3f2' } : { color: '#eceef4', symbolColor: '#1c2247' };
}
let previewWindows;
function titleBar(height = TITLE_BAR_HEIGHT) {
  // macOS は信号の 3 つを見出し行の縦の中央へ。ボタンの色は OS が決めるので重ねる面は要らない
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: height / 2 - 6 } };
  return { titleBarStyle: 'hidden', titleBarOverlay: { ...titleBarColors(), height } };
}

/** OS の表示言語（例 ja-JP）。優先言語の先頭、取れなければ Electron のロケール */
function systemLanguage() {
  try { return app.getPreferredSystemLanguages()[0] || app.getLocale() || ''; } catch { return ''; }
}

/**
 * 配布版のパイプでつなぐサーバーを選ぶ。PLEIAD_HANDOVER=off は開発時の utilityProcess 接続を残す。
 * 開発（electron .）は既定が off で、on にするなら PLEIAD_RUNTIME_RESOURCES つき（desktop:pack の resources を指す確認用）。
 * 使えなければ null（今の utilityProcess。理由を log に残す）
 */
async function chooseLinkedServer(portFile, queuedResumeVersion) {
  const flag = String(process.env.PLEIAD_HANDOVER ?? '').trim().toLowerCase();
  if (flag !== 'on' && !(app.isPackaged && flag === '')) return null;
  if (!app.isPackaged && !process.env.PLEIAD_RUNTIME_RESOURCES) { log('PLEIAD_HANDOVER=on needs a packaged app (or PLEIAD_RUNTIME_RESOURCES): using the utility process'); return null; }
  try {
    return await serverBoot().chooseServer({ resourcesPath: runtimeResources(), execPath: process.execPath, appVersion: app.getVersion(), systemLocale: systemLanguage(), port: savedPort(portFile), cwd: app.getPath('home'),
      dataDir: serverBoot().resolveDataDir(), queuedResumeVersion, log });
  } catch (error) {
    log(`zero-downtime update is not used (${error.message}): using the utility process`);
    return null;
  }
}

/** 別のサーバー（切り替えの S2・起こし直したサーバー）の ready のポート・トークンで窓を読み直す。同じポートが取れなかったときは origin が変わる */
async function reloadWindow(next, portFile) {
  serverReady = next;
  origin = `http://127.0.0.1:${next.port}`;
  rememberPort(portFile, next.port);
  trust.update(window, { origin });
  if (next.locale) setLocale(next.locale);
  await window.loadURL(`${origin}/?token=${encodeURIComponent(next.token)}`);
  previewWindows?.reconnect();
}

const CRASH_RESTART_LEAVE_WAIT_MS = 2_000;
const CRASH_RESTART_SHUTDOWN_WAIT_MS = 30_000;
// 最初の loadURL が ERR_FAILED で終わったとき、render-process-gone を待つ上限（実測では reject の 10〜20ms 後に届く）
const BOOT_RENDERER_GONE_WAIT_MS = 1_000;

/** renderer 落ち（clean-exit を除く）が届いていれば、または timeoutMs までに届けば true。 */
function waitRendererGone(contents, already, timeoutMs) {
  if (already) return Promise.resolve(true);
  return new Promise(resolve => {
    const done = gone => { clearTimeout(timer); contents.off?.('render-process-gone', onGone); resolve(gone); };
    const onGone = (_event, details) => { if (details?.reason !== 'clean-exit') done(true); };
    const timer = setTimeout(() => done(false), timeoutMs);
    contents.on('render-process-gone', onGone);
  });
}

/** 再起動時に引き継がない 1 回限りの引数（--hidden・--remote-hosts・pleiad://…）を外す。 */
function relaunchArgs(argv) {
  return (Array.isArray(argv) ? argv.slice(1) : []).filter(arg => (
    arg !== '--hidden'
    && arg !== '--remote-hosts'
    && !String(arg).startsWith('--remote-hosts=')
    && !String(arg).startsWith('--lifecycle-restart=')
    && !/^pleiad:\/\//i.test(String(arg))
  ));
}

/** サーバーとの切断または終了をタイムアウト付きで待つ。 */
function waitWorkerExit(target, timeoutMs) {
  if (!target || typeof target.once !== 'function') return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const done = exited => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      target.removeListener?.('exit', onExit);
      resolve(exited);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();
    target.once('exit', onExit);
  });
}

/**
 * 連続クラッシュで利用者が「Pleiad を再起動する」を選んだときに終了処理の問い合わせ無しで起動し直す。
 * linked（名前付きパイプ接続）ではサーバーを落とさず main だけ離脱・再起動し、
 * utilityProcess 経路ではサーバーの停止完了を待ってから起動し直す。
 */
async function restartFromCrashLoop() {
  if (crashRestarting) return;
  crashRestarting = true;
  exitInProgress = true;
  const target = worker;
  if (linked && target && typeof target.leave === 'function') {
    keepAgentWindows = true;
    const waitExit = target.connected === true ? waitWorkerExit(target, CRASH_RESTART_LEAVE_WAIT_MS) : null;
    try { target.leave('restart'); } catch {}
    if (waitExit) await waitExit;
  } else if (target) {
    const waitExit = target.running ? waitWorkerExit(target, CRASH_RESTART_SHUTDOWN_WAIT_MS) : null;
    try { target.postMessage?.({ type: 'shutdown', stopHeld: true }); } catch {}
    const exited = waitExit ? await waitExit : true;
    if (!exited && target.running) try { target.kill?.(); } catch {}
  }
  // 離脱・終了待ちの完了後に初めて quitting を立て、待機中の [X] 閉鎖で relaunch 前にアプリ終了しないようにする。
  quitting = true;
  const execPath = typeof stableLauncher === 'function' ? stableLauncher() : process.execPath;
  app.relaunch({ execPath, args: relaunchArgs(process.argv) });
  app.quit();
}

/** 付け直したサーバーが古い版なら、保持役の子を残して通常停止・通常起動する（desktop/switch.cjs）。 */
function startServerSwitch(ready, portFile, onServerExit) {
  const { startSwitch, incompatibleDialog, pendingNotice } = require('./switch.cjs');
  const control = startSwitch({ linked, ready, resourcesPath: runtimeResources(), execPath: process.execPath, dataDir: serverBoot().resolveDataDir(), systemLocale: systemLanguage(),
    cwd: app.getPath('home'), request: workerRequest, log: line => log(`switch: ${line}`),
    // 断られた後のやり直しは、main の終了・クラッシュからの起こし直し・利用者の更新や再起動と重ならないときだけ
    canRetry: () => !(quitting || exitInProgress || crashRestarting || updateInProgress || lifecycle?.busy || serverSwitch?.replacing),
    ask: info => incompatibleDialog({ dialog, getWindow: () => window, t })(info),
    // 同じ包みにつなぎ直したので、once('exit') の見張りを付け直す
    rearm: () => { if (!worker.listeners('exit').includes(onServerExit)) worker.once('exit', onServerExit); },
    reload: next => reloadWindow(next, portFile),
    // 自動起動の --hidden は引き継がない（利用者が押した「再起動」で、窓が出ないままにならないように）
    restart: () => { quitting = true; app.relaunch({ args: relaunchArgs(process.argv) }); app.exit(0); },
    fallback: () => { void dialog.showMessageBox(window, { type: 'warning', title: 'Pleiad', message: t('switch.fallback') }).catch(() => {}); },
    failed: error => { quitting = true; return showFatalError('Pleiad', t('switch.failed', { detail: error?.message ?? '' })).catch(e => console.error(e)).finally(() => app.quit()); },
  });
  // 切り替えを待っている理由を設定の画面へ送る（「最新バージョンです」と出し続けないため）
  control.onState(snap => {
    const next = pendingNotice(snap);
    if (JSON.stringify(next) === JSON.stringify(switchNotice)) return;
    switchNotice = next;
    updates?.patch({ serverSwitch: next });
  });
  return control;
}

// 新しい製品 id の mac の版: 旧い鍵で暗号化された秘密を新しい鍵で書き直し、旧い id が残した物を片付ける（desktop/mac-migration.cjs）。
// 口（attachSecretBridge）・リモートの窓へは、書き直す前の暗号文にも答える包んだ safeStorage を渡す。ほかの環境は今までどおり safeStorage そのまま
let secretStorage = safeStorage;
async function settleMacSecrets() {
  if (!macIdentity) return;
  const support = path.join(app.getPath('appData'), 'Pleiad');
  try {
    const paths = require('../core/paths.cjs');
    const result = await macMigration.migrateSecretKeys({ userData: app.getPath('userData'), dataDir: paths.dataDir({ env: process.env, absolute: true }),
      supportDir: support, safeStorage, log: line => console.warn('[secret-migration]', line) });
    secretStorage = result.safeStorage;
    macMigrationStatus = result.status;
    macMigrationPartial = result.partial ?? null;
  } catch (error) { console.warn('[secret-migration]', error?.code ?? error?.message ?? 'failed'); }
}
// 案内の窓は文言（desktop/i18n.cjs）が整ってから出す。boot が initDesktopI18n の後に呼ぶ
let macMigrationStatus = null;
// 一部だけ移せたとき { remaining, of }。案内で「一部だけ」と伝える
let macMigrationPartial = null;
function followUpMacMigration() {
  if (macMigrationStatus === 'relogin' || macMigrationStatus === 'partial') void guideRelogin();
  // 'partial' は移せていない物が残る（legacy-app も残す）ので、旧い id の片付けは済ませない。'relogin' は再試行を終えた状態
  if (['already', 'nothing', 'rewritten', 'relogin'].includes(macMigrationStatus)) void settleMacCleanup();
}
async function guideRelogin() {
  const partial = macMigrationPartial;
  const counts = { remaining: partial?.remaining, total: partial?.of };
  const [message, detail] = !partial ? [t('macMigration.reloginTitle'), t('macMigration.reloginDetail')]
    : macMigrationStatus === 'partial' ? [t('macMigration.partialTitle'), t('macMigration.partialDetail', counts)]
      : [t('macMigration.partialTitle'), t('macMigration.partialReloginDetail', counts)];
  try { await dialog.showMessageBox({ type: 'info', title: 'Pleiad', message, detail, buttons: [t('macMigration.close')], defaultId: 0 }); } catch { /* 案内が出せなくても続ける */ }
}
async function settleMacCleanup() {
  try {
    const cleanup = await macMigration.cleanupOldIdentity({ userData: app.getPath('userData'), dataDir: settled, log: line => console.warn('[mac-cleanup]', line),
      currentUpdaterCache: macMigration.updaterCacheDirName({ feedFile: path.join(process.resourcesPath, 'app-update.yml'), appName: app.getName() }) });
    if (!macMigration.shouldGuideRegrant(cleanup)) return;
    const { response } = await dialog.showMessageBox({ type: 'info', title: 'Pleiad', message: t('macMigration.regrantTitle'), detail: t('macMigration.regrantDetail'),
      buttons: [t('macMigration.regrantOpen'), t('macMigration.regrantLater')], defaultId: 0, cancelId: 1, noLink: true });
    if (response === 0) await shell.openExternal(macMigration.PERMISSION_PANES[0]);
  } catch (error) { console.warn('[mac-cleanup]', error?.code ?? error?.message ?? 'failed'); }
}

async function boot() {
  const updateNoticeFile = path.join(app.getPath('userData'), 'update-restart-notice');
  try {
    const notice = fs.readFileSync(updateNoticeFile, 'utf8');
    fs.unlinkSync(updateNoticeFile);
    updateRestartNotice = Boolean(notice);
    // The legacy notification flag still reloads the renderer, but carries no receipt ID.
    updateRequest = notice === '1' ? undefined : notice;
  } catch { updateRestartNotice = false; }
  // 待たない（大きい保存領域を消すのに時間が掛かっても、起動を遅らせない）。失敗しても投げない
  void clearOldBrowserPartition({ userData: app.getPath('userData'), dataDir: settled, session, log: line => log(`browser partition: ${line}`) });
  // 新しい製品 id の mac の版は、サーバーが秘密のファイルを読む前に旧い鍵の暗号文を書き直す（上の settleMacSecrets）
  await settleMacSecrets();
  // キーチェーンの確認は、サーバーの起動の待ちを始める前に済ませる（desktop/secret-bridge.cjs の warmSecretStorage）
  warmSecretStorage(safeStorage, { log: message => console.warn('[secrets]', message) });
  // Dock・Finder から起こすと PATH が launchd の最小限なので、ログインシェルの環境を読み込む（desktop/shell-env.cjs）。
  // サーバーへ渡す env（下の forkUtility（desktop/process.cjs）・desktop/server-boot.cjs の serverEnv）を作る前に終える
  const shellEnv = applyLoginShellEnv({ log: message => console.warn('[shell-env]', message) }).catch(error => console.warn('[shell-env]', error?.message ?? error));
  // サーバーが起動するまでは、設定（prefs.json）と OS の言語で決める。起動後はサーバーが解決した言語に合わせる（desktop/i18n.cjs）。
  // main の中のリモートの端末側（core/remote/device.mjs）が引く core/i18n.mjs もここで同じ言語にそろえる
  await initDesktopI18n({ systemLanguage: systemLanguage() }).catch(() => setLocale(resolveLocale({ system: systemLanguage() })));
  await shellEnv;
  followUpMacMigration();
  // 開発版と配布版が同時に動いても互いのポートを奪い合わないよう、記録を分ける
  const portFile = path.join(app.getPath('userData'), app.isPackaged ? 'server-port.json' : 'server-port-dev.json');
  activePortFile = portFile;
  const agentBrowserBin = prepareAgentBrowserBin({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: path.join(__dirname, '..'), dataDir: app.getPath('userData') });
  const restartRequest = process.argv.find(arg => arg.startsWith('--lifecycle-restart='))?.split('=')[1];
  const requestId = restartRequest || updateRequest;
  const lifecycleDir = path.join(serverBoot().resolveDataDir(), 'desktop-lifecycle');
  const version = app.getVersion();
  const queuedResumeVersion = requestId && await claimQueuedResume({
    dir: lifecycleDir, requestId,
    action: restartRequest ? 'restart' : 'install', version, isAlive: serverBoot().isAlive,
  }) ? version : '';
  // PLEIAD_HANDOVER=on: サーバーを main の子でない形で起こす・走っているサーバーに付け直す（desktop/server-boot.cjs。名前付きパイプでつなぐ）。
  // 起こせない環境（Job が抜け道を許さない・実行場所を組めない）では null で、今の utilityProcess に落ちる
  linked = await chooseLinkedServer(portFile, queuedResumeVersion);
  // utilityProcess の経路でも、サーバーの標準出力・標準エラー（Chrome の接続の移り変わり `chrome: …` など）を userData\logs\server.log に残す。
  // パイプの経路（<実行場所>\logs\server.log）と同じに、サーバー自身が書く（core/server-log.mjs。token=… は伏せ、1MB で .old へ回す）。開発版は別の名前
  const utilityLogFile = process.env.PLEIAD_SERVER_LOG || path.join(app.getPath('userData'), 'logs', app.isPackaged ? 'server.log' : 'server-dev.log');
  const utilityHolderRoot = process.env.PLEIAD_RUNTIME_ROOT || path.join(app.getPath('userData'), 'holder');
  let startupError = '';
  // 起こし直し（desktop/server-restart.cjs）では、前のポートとトークンを引き継ぐ。更新の直後の送信待ちの再開は最初の 1 回だけ
  const forkServer = ({ port = savedPort(portFile), token = null } = {}) => forkUtility(path.join(__dirname, 'server.cjs'), [], {
    cwd: app.getPath('home'),
    // OS の言語はサーバーからは確実に取れない（utilityProcess の Intl は OS の表示言語と一致しないことがある）ので、ここで渡す。
    // 画面の言語を「OS に合わせる」ときに使う（core/i18n.mjs）
    env: legacyBootEnv({ ...process.env, PATH: `${agentBrowserBin}${path.delimiter}${process.env.PATH || ''}`, PLEIAD_BIND: '127.0.0.1', PLEIAD_PORT: String(port), ...(token ? { PLEIAD_TOKEN: token } : {}), PLEIAD_SYSTEM_LOCALE: systemLanguage(), PLEIAD_SERVER_LOG: utilityLogFile, PLEIAD_RUNTIME_ROOT: utilityHolderRoot, PLEIAD_QUEUED_RESUME_VERSION: token ? '' : queuedResumeVersion }),
    stdio: 'pipe', serviceName: 'Pleiad server',
  });
  worker = linked ? linked.link : require('./utility-server.cjs').createUtilityServer({ fork: forkServer, log,
    onStderr: text => { startupError = (startupError + text).replace(/token=\S+/g, 'token=[redacted]').slice(-2000); } });
  if (!linked) worker.start();
  messages = createWorkerMessages(worker);
  // A restored conversation can query its receipt before the first window has loaded.
  const lifecycleReady = Promise.withResolvers();
  messages.on('message', message => {
    if (message?.type !== 'desktop-lifecycle') return;
    void lifecycleReady.promise.then(async () => {
      await reconciliation;
      let reply;
      try { reply = { ok: true, result: await lifecycle.request(message.action, message.args, message.owner) }; }
      catch (error) { logRefusal(message.action, error, 'server request'); reply = { ok: false, error: message.action === 'prepare' && updates.state.phase === 'error'
        ? updates.state.error || t('update.fetchFailed') : error.code ? t('lifecycle.failed') : error.message }; }
      worker.postMessage({ type: message.type, id: message.id, ...reply });
    });
  });
  powerMonitor.on('resume', () => {
    worker?.postMessage({ type: 'wake' });
    remoteHosts?.resume();
  });
  powerMonitor.on('shutdown', () => { exitInProgress = true; });
  // 外部 MCP の秘密は safeStorage で暗号化する。safeStorage は main でしか使えないので、サーバーの依頼をここで受ける
  // MCP の OAuth の同意画面も、サーバー（utilityProcess）はブラウザを開けないので頼まれて開く
  attachSecretBridge(messages, { safeStorage: secretStorage, openExternal: url => void external(url) });
  // 「エクスプローラーで表示」「ブラウザーで開く」。範囲と接続元はサーバーが確かめ、実行は本体の shell（窓を前に出せる）
  attachFileBridge(messages, { shell, beforeBrowserOpen: () => frontVisibleBrowser('html') });
  // pleiad_control の設定（launchAtLogin）とリモートの窓からの変更を、OS の登録へ通す
  attachLoginItem(messages, { loginItem });
  // Esc の登録を外す・戻すのは、オーバーレイ（computerOverlay。下で作る）が持つ。Esc を拾ったら、オーバーレイが computerService.escape を呼ぶ
  // koffi（Win32）は 1 回だけ読み、コンピューターの操作と Chrome の OS の層で共有する。読めなかったら両方とも unsupported
  let win32 = null, win32Reason = 'native';
  try { win32 = loadWin32(); } catch (error) { win32Reason = error.reason ?? 'native'; if (win32Reason !== 'platform') console.warn('[computer]', `win32 unavailable: ${error.message}`); }
  if (win32) foregroundWindow = () => win32.foreground();
  const computerEscape = { suspend: () => computerOverlay?.suspendEscape() ?? (() => {}) };
  // macOS はヘルパー（Contents/Helpers/pleiad-computer-helper）の backend を渡す。見つからなければ unsupported（理由は native）
  let macBackend = null, computerReason = win32Reason;
  if (process.platform === 'darwin') {
    try {
      macBackend = loadMac({ screen, openExternal: url => shell.openExternal(url), escape: computerEscape, isPackaged: app.isPackaged, log: line => console.warn('[computer]', line) });
    } catch (error) { computerReason = error.reason ?? 'native'; console.warn('[computer]', `mac helper unavailable: ${error.message}`); }
  }
  computerService = attachComputerService(messages, { electron: { screen, nativeImage }, app, log: line => console.warn('[computer]', line), win32, backend: macBackend, reason: computerReason,
    escape: computerEscape });
  chromeOs = createChromeOs({ platform: process.platform, win32: win32 ? withPerMonitorDpi(win32) : null, mac: macBackend, reason: process.platform === 'darwin' ? computerReason : win32Reason, log: line => { console.warn('[chrome-os]', line); desktopLog?.warn('[chrome-os]', line); },
    pointToDip: point => screen.screenToDipPoint(point),
    // 記録の無い隠した窓（前の起動・更新で記録が落ちた窓）は、配布版だけ閉じて片付ける。開発版は数えて見張るだけ（ほかの Pleiad が同じ Chrome に作った窓を閉じない）。
    // PLEIAD_CHROME_ORPHANS=keep で配布版も閉じない
    cleanOrphans: app.isPackaged && process.env.PLEIAD_CHROME_ORPHANS !== 'keep',
    appHwnd: () => { const w = window; return w && !w.isDestroyed() ? Number(w.getNativeWindowHandle().readBigUInt64LE()) : 0; } });
  attachChromeOs(messages, { chromeOs, openVisible: openUrlVisibly, log: line => console.warn('[chrome-os]', line) });
  chromePill = attachChromePill(messages, { electron: { BrowserWindow, ipcMain, screen }, os: chromeOs, t, log: line => console.warn('[chrome-pill]', line) });
  // 画面の構成が変わったら（モニターの増減・解像度・DPI・スリープ復帰）、画面の外へ隠しているエージェントの Chrome の窓を置き直す
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, () => chromeOs.reconceal());
  powerMonitor.on('resume', () => chromeOs.reconceal());
  resident = attachResident({ app, worker: messages, icon: path.join(__dirname, 'icon.png'), getWindow: () => window, quit: () => closeSafely() });
  const serverLog = linked?.logFile ?? utilityLogFile;
  // サーバーが生きている間は待ち続け、60 秒を過ぎたら「まだ起動中」を知らせる（desktop/boot-wait.cjs。固定の 60 秒で落としていた）。
  // 起動の後の終了は onServerExit が扱う（起動の失敗のときだけ、記録の末尾を読む）
  bootWait = require('./boot-wait.cjs').waitForServerReady({ messages, worker,
    connect: linked ? signal => linked.connect({ signal }) : null,
    onConnected: result => log(`server ${result.attached ? 'attached' : 'started'} (pid ${result.pid})`),
    describeError: error => serverBoot().describeBootError(error, t),
    exitMessage: () => t('server.startFailed', { detail: startupError || serverBoot().readLogTail(serverLog) }),
    timeoutMessage: () => { const tail = serverBoot().readLogTail(serverLog); return `${t('server.startTimeout')}${tail ? `\n${tail}` : ''}`; },
    notice: ({ elapsedMs, signal }) => showSlowBootNotice({ elapsedMs, signal, logFile: serverLog }),
  });
  const { message: ready, elapsedMs: readyMs } = await bootWait.promise.finally(() => { bootWait = null; });
  log(`server ready after ${readyMs} ms`);
  if (ready.locale) setLocale(ready.locale);
  if (linked) worker.postMessage({ type: 'chrome-pill-snapshot' });
  // 画面で言語を変えたら、サーバーが解決し直した言語が届く（core/server.mjs の savePref）
  messages.on('message', message => { if (message?.type === 'locale' && message.locale) setLocale(message.locale); });
  serverReady = ready;
  messages.on('message', message => { if (message?.type === 'ready') serverReady = message; });
  messages.on('message', message => { if (message?.type === 'ready') worker.postMessage({ type: 'chrome-pill-snapshot' }); });
  origin = `http://127.0.0.1:${ready.port}`;
  rememberPort(portFile, ready.port);
  window = new BrowserWindow({ width: 1200, height: 850, minWidth: 640, minHeight: 480, title: 'Pleiad', icon: path.join(__dirname, 'icon.png'), show: false,
    ...titleBar(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // ショートカットに AUMID が無くても、タスクバーが「Pleiad」とアプリのアイコンで出るよう窓に直接持たせる
  if (process.platform === 'win32' && app.isPackaged && !PACKAGED_IDENTITY) {
    window.setAppDetails({ appId: APP_USER_MODEL_ID, appIconPath: process.execPath, appIconIndex: 0,
      relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: 'Pleiad' });
  }
  window.removeMenu();
  window.on('app-command', (event, command) => {
    const direction = command === 'browser-backward' ? 'back' : command === 'browser-forward' ? 'forward' : null;
    if (!direction) return;
    // 画面側の canBack/canForward（この起動で積んだ分だけ）を通す。webContents.navigationHistory だと読み直し前まで戻れる
    const script = `window.dispatchEvent(new CustomEvent('pleiad:frame-nav', { detail: ${JSON.stringify(direction)} }))`;
    void window.webContents.executeJavaScript(script).catch(() => {});
  });
  trust.register(window, { kind: 'local', origin });
  // 窓が OS の前面にあるかを画面へ知らせる（通知の「見ている」と在席の報告の基準。windowInFront と同じ）
  windowFrontWatch = watchWindowFront(window, { foreground: foregroundWindow });
  // 読み込み直した画面は別の版かもしれない。切り替えの表示を持つかは、その画面の hello で知る
  const onLoopPrompt = createLoopPrompter({ dialog, t });
  let dumpPruneTimer = null;
  const scheduleDumpPrune = () => {
    const dir = crashReporting?.crashDumpsDir;
    if (!dir) return;
    if (dumpPruneTimer) clearTimeout(dumpPruneTimer);
    dumpPruneTimer = setTimeout(() => {
      dumpPruneTimer = null;
      pruneCrashDumps(dir);
    }, 5000);
    dumpPruneTimer.unref?.();
  };
  const isWindowQuitting = () => quitting || exitInProgress || updateInProgress || updates?.state?.phase === 'installing';
  let bootLoadPending = true;
  let bootRecoveryReloaded = false;
  mainHealth = attachWindowHealth({
    win: window,
    label: 'main',
    logger: desktopLog,
    startedAt: processStartedAt,
    isQuitting: isWindowQuitting,
    reload: async () => {
      if (!serverReady) return;
      if (bootLoadPending) bootRecoveryReloaded = true;
      await reloadWindow(serverReady, portFile);
    },
    onLoopPrompt,
    onRestart: restartFromCrashLoop,
    onCrashDumped: scheduleDumpPrune,
  });
  // 通話の画面共有の口（desktop/call-share.cjs）。手元の窓だけに登録する。リモートの窓（ホストが配るコードが動く）には渡さない:
  // 渡すと、ホストの画面がこの PC の画面の一覧を読み、選ぶ画面を出さずに取り込める。リモートの窓はマイクだけ（remote-windows.cjs）
  require('./call-window.cjs').attachCallWindows({ ipcMain, BrowserWindow, screen, session, trust,
    file: path.join(app.getPath('userData'), 'call-window.json') });
  const callShare = createCallShare({ ipcMain, desktopCapturer });
  const pageTabs = { shows: hostId => previewWindows?.showsHost(hostId) ?? false, drop: hostId => previewWindows?.dropHost(hostId) };
  const remoteWindows = createRemoteWindows({ app, BrowserWindow, session, ipcMain, nativeImage, nativeTheme, Notification, trust, pageTabs,
    icon: path.join(__dirname, 'icon.png'), external, foreground: foregroundWindow,
    desktopLog, onLoopPrompt, onRestart: restartFromCrashLoop, isQuitting: isWindowQuitting, startedAt: processStartedAt, onCrashDumped: scheduleDumpPrune });
  remoteHosts = createRemoteHosts({ app, WebContentsView, session, ipcMain, safeStorage: secretStorage, trust, workerRequest, desktopLog, pageTabs, remoteWindows });
  remoteHosts.attach();
  remoteWindows.attach(remoteHosts);
  remoteHosts.attachWorker(messages);
  computerOverlay = attachComputerOverlay(messages, { onEscape: owner => computerService?.escape({ owner, notify: false }) });
  // プレビューの OS の窓（desktop/preview-windows.cjs）。window.open は親を止めるので使わず、主の窓からの window.open は外のブラウザーへ
  window.webContents.setWindowOpenHandler(details => { external(details.url); return { action: 'deny' }; });
  previewWindows = createPreviewWindows({ BrowserWindow, WebContentsView, screen, ipcMain, nativeTheme, trust, session,
    getMain: () => window, origin: () => origin, external, icon: path.join(__dirname, 'icon.png'), log,
    remoteOrigin: hostId => remoteWindows.windows.get(hostId)?.origin ?? null, partitionFor: remotePartitionFor,
    // つなぎ先の画面から開くタブの行き先（その窓の登録の値）。窓そのものと、そのホストの隔離のポート（DeviceProxy の isolatedPort）
    remoteWindow: hostId => remoteWindows.windows.get(hostId)?.win ?? null,
    remoteIsolatedPort: hostId => remoteWindows.windows.get(hostId)?.proxy?.isolatedPort ?? null,
    // 主の画面から開く、別ホストのページの行き先（リモートの窓が無くても、主の画面の接続の記録から決める。desktop/host-pages.cjs）
    hostPages: { ...remoteHosts.pages, release: remoteHosts.releasePages } });
  previewWindows.attach();
  window.once('closed', () => previewWindows?.closeAll());
  window.webContents.once('did-finish-load', () => previewWindows?.start());
  window.on('focus', () => previewWindows?.mainFocused());
  // Mac のピンの窓は主の窓の子にしないので、最小化・隠す（閉じても常駐する）ときは一緒に隠し、戻したら戻す（Windows・Linux は何もしない）
  for (const name of ['minimize', 'hide']) window.on(name, () => previewWindows?.mainHidden());
  for (const name of ['restore', 'show']) window.on(name, () => previewWindows?.mainShown());
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) { event.preventDefault(); external(url); }
  });
  // 権限は断るのが基本。navigator.clipboard.writeText も権限要求（clipboard-sanitized-write）を通るので、
  // これだけは Pleiad 自身の画面（埋め込みの枠ではなく本体）に限って通す。断るとコピーのボタンが効かない。
  // 通話モード（docs/specs/web.md）のマイクと、チャンネルの通話（web/call/）のマイク・カメラも同じ決まり:
  // 本体の画面（メインフレーム・同じ origin）の入力（media で audio・video だけ）に限って通す。
  // 画面の取り込み（media で種類が空）は、画面が直前に開けた数秒の間の 1 回だけ。口はセッションに 1 つ（desktop/display-media.cjs）で、
  // ノートテイカーの PC の音（desktop/system-audio.cjs）と通話の画面共有（desktop/call-share.cjs）が用途で分け合う
  const isOwnFrame = frame => { try { return Boolean(frame) && frame === window.webContents.mainFrame && new URL(frame.url).origin === origin; } catch { return false; } };
  const displayMedia = createDisplayMedia({ session: window.webContents.session, log });
  const systemAudio = attachSystemAudio({ ipcMain, desktopCapturer, contents: window.webContents, trusted, platform: process.platform, log, displayMedia, isOwn: isOwnFrame });
  callShare.register(window.webContents, { trusted, isOwn: isOwnFrame, displayMedia });
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    let own = false;
    try { own = details.isMainFrame && new URL(details.requestingUrl).origin === origin; } catch {}
    callback(own && (permission === 'clipboard-sanitized-write' || userMediaOnly(permission, details)
      || systemAudio.allowsPermission(permission, details) || callShare.allowsPermission(displayMedia, permission, details)));
  });
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (lifecycle?.stopping) { notifyLifecycleQuitPending(); return; }
    if (crashRestarting) { window.hide?.(); return; }
    if (resident?.keepOnClose()) { window.hide(); return; }
    closeSafely();
  });
  window.on('session-end', () => { quitting = true; worker.postMessage({ type: 'shutdown', stopHeld: true }); });
  // サーバーが落ちたときの起こし直し（desktop/server-restart.cjs）
  serverRestarter = linked ? require('./server-restart.cjs').createServerRestarter({ link: worker, getReady: () => serverReady, prepared: linked.prepared, root: linked.root,
    dataDir: serverBoot().resolveDataDir(), resourcesPath: runtimeResources(), execPath: process.execPath, systemLocale: systemLanguage(), cwd: app.getPath('home'), log: line => log(`restart: ${line}`) })
    : require('./server-restart.cjs').createUtilityRestarter({ server: worker, getReady: () => serverReady, dataDir: serverBoot().resolveDataDir(), stopping: () => quitting || exitInProgress, log: line => log(`restart: ${line}`) });
  const onServerExit = () => {
    // 切り替え（desktop/switch.cjs）が古いサーバーを終わらせている間は、終了の知らせを出さない
    if (quitting || exitInProgress || updateInProgress || serverSwitch?.replacing) return;
    void (async () => {
      let restartFailed = false;
      // 名前付きパイプの経路: 別の main が付け直した（bye 'replaced'）なら静かに終わる。つながりだけが切れたなら（サーバーは居る）付け直す。
      // サーバーが居なければ（落ちた）、同じ版を同じトークン・ポートで起こし直して窓を 1 回だけ読み直す。サーバー自身が終わるところ（bye 'closing'）は起こし直さない
      if (linked) {
        if (worker.exitReason === 'replaced') { quitting = true; app.quit(); return; }
        if (worker.exitReason !== 'closing' && await serverBoot().reattachServer({ link: worker, dataDir: serverBoot().resolveDataDir(), log })) { worker.once('exit', onServerExit); return; }
        if (worker.exitReason !== 'closing' && !quitting && !exitInProgress) {
        const restarted = await serverRestarter.restart();
          if (restarted.ok) {
            // 起こし直している間に終了が始まったなら、終了の shutdown は切れたつながりへ送られて届いていない。起こしたサーバーを終わらせる
            if (quitting || exitInProgress) { if (quitting && !updateInProgress) worker.postMessage({ type: 'shutdown', stopHeld: true }); return; }
            if (!worker.listeners('exit').includes(onServerExit)) worker.once('exit', onServerExit);
            await reloadWindow(restarted.ready, portFile).catch(e => log(`restart: reloading the window failed: ${e.message}`));
            return;
          }
          restartFailed = true;
        }
      } else if (worker.exitCode !== 0) {
        // utilityProcess の経路: 落ちたときだけ起こし直す（終了コード 0 はサーバーが自分で終えたもの）。橋は包みに付いたままなので付け直さない
        log(`the utility process stopped (code ${worker.exitCode ?? '?'})`);
        utilityRestarting = true;
        const restarted = await serverRestarter.restart().finally(() => { utilityRestarting = false; });
        if (restarted.ok) {
          worker.once('exit', onServerExit);
          if (quitting) { worker.postMessage({ type: 'shutdown', stopHeld: true }); return; }
          if (bootLoadPending) bootRecoveryReloaded = true;
          await reloadWindow(restarted.ready, portFile).catch(e => log(`restart: reloading the window failed: ${e.message}`));
          return;
        }
        if (restarted.reason === 'stopping') return;
        restartFailed = true;
      }
      if (quitting || exitInProgress) return;
      quitting = true;
      await showFatalError('Pleiad', restartFailed ? t('server.restartFailed') : t('server.exited')).catch(e => console.error(e)).finally(() => app.quit());
    })();
  };
  serverExitHandler = onServerExit;
  worker.once('exit', onServerExit);
  // 最初の読み込みの間に renderer が落ちても、起動の失敗にしない（復帰が読み直す）。Electron 44 の実測では、
  // ページの確定前に落ちると復帰の loadURL が最初の loadURL を ERR_ABORTED（-3）で中断し、確定後に落ちると
  // render-process-gone より先に ERR_FAILED（-2）で reject される。ほかの失敗（つながらない等）は今までどおり起動の失敗
  let bootRendererGone = false;
  const onBootRendererGone = (_event, details) => { if (details?.reason !== 'clean-exit') bootRendererGone = true; };
  window.webContents.on('render-process-gone', onBootRendererGone);
  try {
    await window.loadURL(`${origin}/?token=${encodeURIComponent(ready.token)}${updateRestartNotice ? '&reason=update-restart' : ''}`);
  } catch (error) {
    const aborted = error?.code === 'ERR_ABORTED' || error?.errno === -3;
    const failed = error?.code === 'ERR_FAILED' || error?.errno === -2;
    if (!(bootRecoveryReloaded && aborted) && !(failed && await waitRendererGone(window.webContents, bootRendererGone, BOOT_RENDERER_GONE_WAIT_MS))) throw error;
    desktopLog?.warn?.(`boot-load-interrupted window=main code=${error?.code ?? error?.errno} action=continue`);
  } finally {
    bootLoadPending = false;
    window.webContents.off?.('render-process-gone', onBootRendererGone);
  }
  // 自動起動（--hidden）は静かに上がる。トレイに残る構成（resident）なら窓は出さず、トレイから開く。トレイが無い構成ではタスクバーに最小化で置く
  // （窓もトレイも無いと入口が無くなる）。普通の起動は今までどおり前面に出す
  if (loginItem.launchedHidden(process.argv)) { if (!resident?.keepOnClose()) { window.showInactive(); window.minimize(); } }
  else window.show();
  // 登録が今の exe と違っていたら直す（登録が無い人には何も書かない）
  try { if (loginItem.reconcile()) log('login item: re-registered with the current executable'); } catch { /* 登録の読み書きの失敗で起動を止めない */ }
  // 初回起動の argv と、起動前に届いたリンクの pleiad://plus/enable|disable をサーバーへ渡す（ほかの pleiad://… は無視する）
  if (pendingPlusLink) { const a = pendingPlusLink; pendingPlusLink = null; worker.postMessage({ type: 'plus-entrance', action: a }); }
  const argvLink = plusLinkArgv(process.argv);
  if (argvLink) worker.postMessage({ type: 'plus-entrance', action: argvLink });
  const argvOpen = pendingOpenLink ?? openLinkArgv(process.argv);
  pendingOpenLink = null;
  if (argvOpen) dispatchOpenLink(argvOpen);
  callToasts.handle(process.argv);
  if (linked) serverSwitch = startServerSwitch(ready, portFile, onServerExit);
  const { autoUpdater } = require('electron-updater');
  // 記録は userData/logs/updater.log に残す。トークンと配信の署名付きの URL は伏せて書く（desktop/update-log.cjs）
  autoUpdater.logger = bootLogger = createUpdateLog(path.join(app.getPath('userData'), 'logs', 'updater.log'));
  for (const line of pendingServerLog.splice(0)) bootLogger.info?.(`[server] ${line}`);
  // Microsoft Store の版は Store が更新する。確認もダウンロードもしない（docs/microsoft-store.md）
  // 内部名を変える前の版の更新の置き場（%LOCALAPPDATA%\agent-host-updater）はもう使わないので消す（データには触れない）
  try { if (removeLegacyUpdaterCache({ packageName: pkg.name, dataDir: settled, userData: app.getPath('userData'), migrationAction: windowsIdentity?.action })) log('removed the legacy updater cache'); } catch { /* 片付けの失敗で起動を止めない */ }
  const updaterOn = updaterEnabled({ packaged: app.isPackaged, pkg, windowsStore: process.windowsStore, feed: fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')) });
  // 更新のインストーラーを desktop/update-trust.json の方針で確かめる（desktop/update-signature.cjs）。中身は latest.yml の sha512 と
  // 突き合わせ、無署名・指紋で固定した自己署名・認めた発行元の署名を受け入れる。Store 版・開発起動は今のまま
  if (updaterOn) try { installUpdateSignatureVerifier(autoUpdater); } catch (e) { bootLogger.warn?.(`update signature verifier: ${e.message}`); }
  // 別の製品 id の版への橋（pleiad-mac.yml が配られているときだけ働く。無ければ今までどおり。desktop/mac-bridge.cjs）
  if (updaterOn && process.platform === 'darwin') {
    try {
      macBridge = createMacBridge({ pkg, version: app.getVersion(), appPath: appPathOf(process.execPath),
        supportDir: path.join(app.getPath('appData'), 'Pleiad'), feedFile: path.join(process.resourcesPath, 'app-update.yml'), log: line => log(line),
        onAdminGuidance: info => { void showMacBridgeAdminGuidance(info); } });
      if (!macBridge.enabled) macBridge = null;
    } catch (e) { bootLogger.warn?.(`mac bridge: ${e.message}`); macBridge = null; }
  }
  if (macBridge) void settleMacBridge(macBridge);
  updates = new Updates({ updater: autoUpdater, version: app.getVersion(), file: path.join(app.getPath('userData'), 'updates.json'),
    store: isStoreBuild({ pkg, windowsStore: process.windowsStore }), bridge: macBridge,
    enabled: updaterOn, install: requestId => installUpdate('install', requestId),
    // 新しい製品 id の mac の版は pleiad-mac.yml を読む（旧い id の版は今までどおり latest-mac.yml。desktop/update-auth.cjs）
    prepareCheck: () => prepareUpdateCheck(autoUpdater, path.join(process.resourcesPath, 'app-update.yml'), undefined, { macNewId: isNewIdApp({ pkg, execPath: process.execPath }) }) });
  updates.on('state', state => { if (!window.isDestroyed()) window.webContents.send('pleiad:update-state', state); });
  try { await updates.init(); }
  catch (e) { updates.enabled = false; updates.patch({ enabled: false, phase: 'unavailable', error: e.message }); }
  if (switchNotice) updates.patch({ serverSwitch: switchNotice });
  lifecycle = createLifecycle({
    dir: lifecycleDir, updates,
    unsupported: () => updates.state.store ? t('lifecycle.store')
      : !app.isPackaged || !pkg.pleiadRelease ? t('lifecycle.distribution')
      : !linked ? t('lifecycle.independent')
      : null,
    flush: flushLifecycleDrafts,
    lock: async leaseId => {
      // 断ったときは、止めている会話（{ sessionId, title }）を更新の状態に載せて設定の画面へ送る（IPC のエラーは message しか運ばない）。
      // 通ったとき・ほかの理由で断ったときは、前の回の会話を消す
      let blockers = [];
      try {
        if (linked && serverReady?.appVersion !== app.getVersion()) {
          // 切り替えが断られて待っているだけなら、待ちを切り上げてやり直す（行き止まりにしない）。結果は画面の serverSwitch に出る
          const retrying = serverSwitch?.retry?.() === true;
          const versions = { desktop: app.getVersion(), server: serverReady?.appVersion || t('lifecycle.unknownVersion') };
          throw new Error(retrying ? t('lifecycle.serverVersionRetry', versions) : t('lifecycle.serverVersionPending', versions));
        }
        if (quitting || exitInProgress || crashRestarting || serverSwitch?.replacing) throw new Error(t('update.busy'));
        const result = await workerRequest('update-lock', { leaseId, preserveTurns: Boolean(linked), resumeQueued: Boolean(linked) }, { timeoutMs: 18000 });
        if (!result.ok) {
          blockers = Array.isArray(result.sessions) ? result.sessions : [];
          throw new Error(linked ? t('lifecycle.blocked', { reason: result.reason }) : t('update.blocked', { reason: result.reason }));
        }
      } finally {
        if (blockers.length || updates.state.blockers?.length) updates.patch({ blockers });
      }
    },
    unlock: leaseId => worker.postMessage({ type: 'update-unlock', leaseId }),
    stop: (action, id) => action === 'install' ? updates.command('install', id) : installUpdate('restart', id),
    boot: () => ({ main: `${process.pid}:${processStartedAt}`, server: { pid: serverReady?.pid, startedAt: serverReady?.startedAt },
      version: app.getVersion(), serverVersion: serverReady?.appVersion, switching: serverSwitch?.replacing,
      updateRequest, restartRequest }),
    log: error => log(`lifecycle receipt: ${error.code ?? error.message}`),
  });
  let reconciliation = lifecycle.reconcile().catch(error => log(`lifecycle receipt: ${error.code ?? error.message}`));
  const reconcile = () => {
    reconciliation = reconciliation.then(() => lifecycle.reconcile()).catch(error => log(`lifecycle receipt: ${error.code ?? error.message}`));
  };
  messages.on('message', message => { if (message?.type === 'ready') reconcile(); });
  setInterval(reconcile, 24 * 60 * 60 * 1000).unref?.();
  lifecycleReady.resolve();
  window.webContents.send('pleiad:update-state', updates.snapshot());
  // 先行版は 1 日に何度も出る。6 時間おきでは、開きっぱなしの Pleiad が半日近く新しい版に気付かなかった。
  // 30 分おきに確認し、ウィンドウへ戻ってきたときも（前回から 10 分あいていれば）確認する
  if (updates.enabled) {
    const auto = minGap => { if (!lifecycle.busy) void updates.auto(minGap); };
    setTimeout(auto, 15000).unref();
    setInterval(auto, 30 * 60 * 1000).unref();
    window.on('focus', () => auto(10 * 60 * 1000));
  }
}

/** 終了の確認に足す、動かなくなる予定の文（送信予定の件数と次の時刻）。無ければ null */
function scheduledText(scheduled) {
  const send = Number(scheduled?.send) || 0;
  if (!send) return null;
  const next = Number.isFinite(scheduled?.nextSendAt)
    ? t('quit.scheduledSendNext', { time: new Date(scheduled.nextSendAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }) }) : '';
  // 送信予定は終了している間は送られない
  return t('quit.scheduledSend', { count: send, next }) + t('quit.scheduledTail') + t('quit.scheduledLate');
}

function notifyLifecycleQuitPending() {
  notifyCompletion({ sessionId: 'settings:updates', completedAt: Date.now(), title: app.getName(), body: t('lifecycle.quitPending') });
}

/** 終了の確認の間に utilityProcess のサーバーが落ち、終了をやめたとき、見送った起こし直しをここで始める */
function resumeStoppedServer() {
  if (worker?.running === false && !utilityRestarting) serverExitHandler?.();
}

async function closeSafely() {
  if (updates?.state.phase === 'installing' || lifecycle?.stopping || crashRestarting) return;
  if (closing) return;
  closing = true;
  exitInProgress = true;
  try {
    // サーバーが落ちている（起こし直しを待っている）間は、確かめる作業が無い。答えを待たずに終える
    const work = worker.running === false ? { count: 0 } : await runningWork();
    const waiting = scheduledText(work.scheduled);
    if (work.count > 0) {
      // 「作業に戻る」か「中断して終了」（reason: quit。中断した会話は次の起動で残り、「再開」で続けられる）。
      // 送信予定があれば、終了している間は動かないことも添える
      const { response } = await dialog.showMessageBox(window, { type: 'info', title: t('quit.busyTitle'),
        message: waiting ? `${t('quit.busyMessage')}

${waiting}` : t('quit.busyMessage'),
        buttons: [t('quit.backToWork'), t('quit.abortAndQuit')], defaultId: 0, cancelId: 0, noLink: true });
      if (response !== 1) return;
      await abortAll('quit');
    } else if (waiting) {
      // 作業が無くても、送信予定があれば確かめる（終了している間は送られない）
      const { response } = await dialog.showMessageBox(window, { type: 'info', title: t('quit.scheduledTitle'), message: waiting,
        buttons: [t('quit.backToWork'), t('quit.quitAnyway')], defaultId: 0, cancelId: 0, noLink: true });
      if (response !== 1) return;
    }
    // アプリの終了: 保持役の子も止める（更新と違う）
    quitting = true; worker.postMessage({ type: 'shutdown', stopHeld: true }); app.quit();
  } catch (e) { await dialog.showMessageBox(window, { message: e.message, buttons: [t('common.back')] }); }
  finally { closing = false; if (!quitting) { exitInProgress = false; mainHealth?.checkDeferred?.(); resumeStoppedServer(); } }
}

ipcMain.handle('pleiad:choose-folder', async event => {
  trusted(event);
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
// 画面の初めの値（preload が 1 度だけ同期で聞く）。読めない・信頼できない送り元は前面として扱う（今までの判定と同じ）
ipcMain.on('pleiad:window-front-get', event => {
  try { trusted(event); event.returnValue = windowFrontWatch ? windowFrontWatch.get() : true; } catch { event.returnValue = true; }
});
ipcMain.handle('pleiad:notify-completion', (event, notice) => {
  trusted(event);
  return notifyCompletion(notice);
});
// 画面のリンクを既定のブラウザーで開く（web/link-open.mjs）。http・https だけを通す確かめは external の中。
// ページの本文の mailto: だけは、ブラウザーでなく既定のメールアプリへ渡す
ipcMain.handle('pleiad:open-external', (event, url) => {
  trusted(event);
  const mail = mailUrl(url);
  if (mail) return shell.openExternal(mail).then(() => true, error => { log(`external failed: ${error?.message ?? error}`); return false; });
  return external(url);
});
// 設定の「サインインしたら Pleiad を起動する」。ローカルの窓だけ。状態は毎回 OS から読む（desktop/login-item.cjs）
ipcMain.handle('pleiad:login-item', (event, action, value) => {
  trusted(event);
  if (action === 'set') return loginItem.set(value);
  return loginItem.info();
});
ipcMain.handle('pleiad:update', async (event, action, value) => {
  trusted(event);
  if (!updates) return { version: app.getVersion(), enabled: false, phase: 'unavailable', channel: defaultChannel(app.getVersion()) };
  // 前の回に更新を止めていた会話は、入れ直すときに消す（今回も止められたら lifecycle の lock が載せ直す）
  if (action === 'install' && updates.state.blockers?.length) updates.patch({ blockers: [] });
  if (action !== 'status' && lifecycle?.busy) {
    const error = new Error(lifecycle.stopping ? t('lifecycle.inProgress') : t('update.busy'));
    logRefusal(action, error, 'screen');
    throw error;
  }
  try {
    if (action === 'switch') {
      // サーバーの切り替えが断られて待っているとき、待ちを切り上げて今すぐやり直す（結果は state の serverSwitch で届く）
      if (serverSwitch?.retry?.() !== true) throw new Error(t('update.switchNotWaiting'));
      return updates.snapshot();
    }
    if (action === 'install') {
      // Keep the existing settings screen waiting on preflight so it can show the reason for refusal.
      if (!lifecycle) throw new Error(t('update.busy'));
      await lifecycle.request('install', { requestId: randomUUID(), targetVersion: value }, null, { screen: true });
      return updates.snapshot();
    }
    return await updates.command(action, value);
  }
  catch (e) {
    logRefusal(action, e, 'screen');
    throw new Error(['check', 'download'].includes(action) ? updates.snapshot().error || t('update.fetchFailed') : e.message);
  }
});
ipcMain.on('pleiad:update-drafts-flushed', (event, id, ok, error) => {
  try { trusted(event); } catch { return; }
  if (draftReply?.id === id) draftReply.finish(ok === true, typeof error === 'string' ? error.slice(0, 500) : null);
});
// 画面の配色（自動・明・暗）や帯の下の面（脇の開閉・プレビュー）が変わるたびに、重ねたボタンの地と記号の色を合わせ直す
ipcMain.on('pleiad:title-bar', (event, colors) => {
  try { trusted(event); } catch { return; }
  if (process.platform === 'darwin' || !window || window.isDestroyed()) return;
  const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  if (!hex(colors?.color) || !hex(colors?.symbolColor)) return;
  window.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor, height: TITLE_BAR_HEIGHT });
});
// 画面の外・透明・マウス素通しの窓は、Pleiad が終わると誰にも戻せない。終了の道（will-quit・will-quit を通らない app.exit）で閉じる（閉じられなければ見える形へ戻す）
// アプリ更新では閉じない。窓は新しい main が exportAgent の印から引き継ぐ。引き継げなかった窓は新しい main が CDP で閉じる
function closeAgentWindows() {
  chromePill?.close();
  if (updateInProgress || keepAgentWindows) { try { chromeOs?.stopGuard?.(); } catch { /* 見張りが無い層 */ } return; }
  try { chromeOs?.closeAllAgents?.(); } catch (error) { console.warn('[chrome-os]', `closeAllAgents failed: ${error.message}`); }
}
// 旧い版が動いていて終了する場合も、移行の判断だけは残す。
if (windowsIdentity) {
  const [current, old] = paths.defaultDataDirs();
  const data = !path.relative(old, settled) ? 'old' : !path.relative(current, settled) ? 'new' : 'custom';
  desktopLog = createDesktopLog(path.join(windowsIdentity.userData, 'logs', 'desktop.log'));
  desktopLog.info(`[identity] action=${windowsIdentity.action} code=${windowsIdentity.code ?? '-'} data=${data} explicit=${!!explicitData}`);
}
// 橋が残した旧い版を、新しい版が子として起こす入口。窓も単一起動の鎖も持たず、暗号文を復号して返すだけ（desktop/legacy-secrets.cjs）
// 頼まれなくても平文を返す口なので、親が新しい id で署名された実物で、自分が legacy-app の中の版のときだけ答える（checkLegacyCaller）
if (macIdentity?.quit || windowsIdentity?.action === 'old-alive') app.quit(); // 旧い版がまだ動いている。そちらに second-instance が届く
else if (isLegacySecretsMode(process.argv)) {
  runLegacySecrets({ app, safeStorage, guard: () => checkLegacyCaller({
    execPath: process.execPath, ppid: process.ppid, supportDir: path.join(app.getPath('appData'), 'Pleiad'), config: bridgeConfig(require('../package.json')),
  }) });
}
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  // 起きたので、更新の後の起こし直しの印を消す（この後に人が終えても起こし直さない）
  if (process.platform === 'win32') {
    try { require('../core/holder/relaunch-mark.cjs').clearRelaunch(serverBoot().resolveDataDir()); }
    catch (error) { desktopLog?.info(`relaunch mark could not be cleared: ${error.message}`); }
  }
  desktopLog ??= createDesktopLog(path.join(app.getPath('userData'), 'logs', 'desktop.log'));
  crashReporting = startCrashReporting({ app, crashReporter, logger: desktopLog });
  attachChildProcessCrashLogging({ app, logger: desktopLog, startedAt: processStartedAt });
  // 配布版だけプロトコルを OS に登録する。開発（electron .）は electron.exe を登録してしまい、インストール版の登録を奪うので呼ばない
  if (app.isPackaged) app.setAsDefaultProtocolClient('pleiad');
  app.on('will-quit', () => { closeAgentWindows(); previewWindows?.closeAll(); serverSwitch?.cancel(); computerOverlay?.close(); });
  // macOS の pleiad://… の受け口（Windows・Linux は argv）。Plus の入口とブラウザーからの復帰を扱う。
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (callToasts.handle([url])) return;
    if (isAppReturnLink(url) || handlePlusLink(url) || handleOpenLink(url)) frontMainWindow();
  });
  // 自動起動（--hidden）が、すでに動いている Pleiad に重なっただけなら、窓を前に出さない
  app.on('second-instance', (_event, argv) => {
    if (callToasts.handle(argv)) return;
    const open = openLinkArgv(argv);
    if (open) { dispatchOpenLink(open); frontMainWindow(); return; }
    const action = plusLinkArgv(argv);
    if (action) { worker?.postMessage({ type: 'plus-entrance', action }); frontMainWindow(); return; }
    if (launchedHidden(argv)) return;
    if (window) frontMainWindow();
    else bootWait?.nudge();
  });
  app.on('before-quit', event => {
    if (!quitting && (crashRestarting || lifecycle?.stopping)) {
      event.preventDefault();
      if (lifecycle?.stopping) notifyLifecycleQuitPending();
      return;
    }
    exitInProgress = true;
    if (!quitting && window) { event.preventDefault(); void closeSafely(); }
  });
  app.on('will-quit', () => { exitInProgress = true; });
  app.whenReady().then(boot).catch(e => {
    console.error(e.message);
    // updater.log は窓を作った後に出来るので、起動の失敗ではまだ無い。溜めたサーバーの起こし方の記録と失敗の理由を desktop.log に残す（後から原因を追えるように）
    for (const line of pendingServerLog.splice(0)) desktopLog?.info(`[server] ${line}`);
    desktopLog?.error(`[boot] failed${e.code ? ` (${e.code})` : ''}: ${e.message}`);
    if (quitting || exitInProgress) return;
    quitting = true;
    // パイプの経路のサーバーは main の子でなく、付け直した先は前の main が起こしたもの。止めずに切るだけにする（居続けるのは core/orphan-guard.mjs が終わらせる）
    if (worker?.leave) worker.leave('boot-failed'); else worker?.kill();
    // 利用者が「まだ起動中」の知らせで待つのをやめた: ダイアログは出さずに終わる（パイプのサーバーは起動を続け、次に開くと付け直す）
    if (e.code === 'cancelled') { app.quit(); return; }
    // やり直すなら、アプリを起こし直す（パイプのサーバーが起動を終えていれば付け直し、まだなら待ち直す）
    void showBootFailure(e.message).then(retry => { if (retry) app.relaunch(); }).catch(error => console.error(error)).finally(() => app.quit());
  });
}
