// WSL ホストの窓（docs/specs/desktop.md）。main で動く。
// desktop/wsl.cjs が起こした WSL 内のサーバーの画面（127.0.0.1 の転送で届く）を、ホストごとの窓で開く。
// リモートの窓（desktop/remote-windows.cjs）と同じ作り方だが、中継も端末の鍵も要らない:
// 窓は直接 WSL のサーバーの origin へ読み込む。窓の寿命・権限・外部のリンクの行き先の決まりはリモートの窓と同じ。
const path = require('node:path');
const crypto = require('node:crypto');
const { t } = require('./i18n.cjs');
const { createDesktopNotifications } = require('./notifications.cjs');
const { watchWindowFront } = require('./window-front.cjs');
const { originOf } = require('./window-trust.cjs');
const { attachWindowHealth, createLoopPrompter } = require('./renderer-recovery.cjs');
const { linkTarget, validTitleBarColors, REMOTE_BAR } = require('./remote-windows.cjs');

const TITLE_BAR_HEIGHT = 40;
const WSL_ARG = '--pleiad-wsl=';

/** ディストロごとのセッション（Cookie・保存の分離）。名前はそのまま.partition の名前に使えない字もあり得るので、ハッシュで置く */
function partitionForWsl(distro) {
  return `persist:wsl-${crypto.createHash('sha256').update(String(distro)).digest('hex').slice(0, 16)}`;
}

function encodeWslArg({ distro, hostName }) {
  return WSL_ARG + encodeURIComponent(JSON.stringify({ distro: String(distro), hostName: String(hostName ?? '') }));
}

function decodeWslArg(argv) {
  const arg = (argv ?? []).find(a => typeof a === 'string' && a.startsWith(WSL_ARG));
  if (!arg) return null;
  try {
    const v = JSON.parse(decodeURIComponent(arg.slice(WSL_ARG.length)));
    return v && typeof v.distro === 'string' && v.distro ? v : null;
  } catch { return null; }
}

/**
 * WSL ホストの窓の口。deps は desktop/wsl.cjs の createWslHosts の戻り値（hosts）のほか、
 * remote-windows.cjs と同じ形（BrowserWindow・session・ipcMain・trust・icon・external・foreground・desktopLog・onLoopPrompt・onRestart・isQuitting・startedAt・onCrashDumped）。
 * platform が win32 以外のときは窓は開けない（設定の WSL の区画も出さない）。
 */
function createWslWindows(deps) {
  const { BrowserWindow, session, ipcMain, nativeTheme, Notification, trust, hosts, icon, external,
    desktopLog = null, onLoopPrompt = null, onRestart = null, isQuitting = () => false, startedAt = Date.now(), onCrashDumped = null,
    foreground = null, dialog = null } = deps;
  const platform = deps.platform ?? process.platform;
  const loopPrompt = onLoopPrompt || (dialog ? createLoopPrompter({ dialog, t }) : null);
  const windows = new Map(); // distro -> { win, name, origin, closing, notify, front }
  const opening = new Map(); // distro -> Promise

  function wslBar() {
    if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } };
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'], height: TITLE_BAR_HEIGHT } };
  }

  function focus(win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

  /** 窓を開く（サーバーが止まっていれば起こし直す）。すでに開いていれば前に出す */
  async function open(distro) {
    const name = String(distro ?? '');
    if (!name) throw Object.assign(new Error(t('wsl.unknownDistro')), { code: 'unknown-distro' });
    if (opening.has(name)) return opening.get(name);
    const existing = windows.get(name);
    if (existing && !existing.win.isDestroyed()) {
      focus(existing.win);
      if (!existing.loadFailed) return { ok: true };
      // 前の読み込みが失敗した窓は、前に出すだけでなく、サーバーを確かめ直して読み込み直す
      const again = reconnect(existing).then(() => ({ ok: true })).finally(() => opening.delete(name));
      opening.set(name, again);
      return again;
    }
    const run = createWindow(name).finally(() => opening.delete(name));
    opening.set(name, run);
    return run;
  }

  /** 読み込む。ほかの移動に取って代わられた（ERR_ABORTED）ものは失敗としない。失敗は entry.loadFailed に残して投げる */
  async function load(entry, url) {
    try {
      await entry.win.loadURL(url);
      entry.loadFailed = false;
    } catch (e) {
      if (e?.code === 'ERR_ABORTED') return;
      entry.loadFailed = true;
      throw Object.assign(new Error(String(e?.message ?? e)), { code: 'load-failed' });
    }
  }

  /** サーバーを確かめ（止まっていれば hosts.start が起こし直す）、読み込み直す。ポートが変われば信任も差し替える */
  async function reconnect(entry) {
    const next = await hosts.start(entry.name);
    const nextOrigin = originOf(next.url);
    if (nextOrigin && nextOrigin !== entry.origin) {
      entry.origin = nextOrigin;
      trust.update(entry.win, { origin: nextOrigin });
    }
    if (!entry.win.isDestroyed?.() && windows.has(entry.name)) await load(entry, next.url);
  }

  async function createWindow(distro) {
    const started = await hosts.start(distro);
    const origin = originOf(started.url);
    if (!origin) throw Object.assign(new Error('the WSL server URL is invalid'), { code: 'url-invalid' });
    const ses = session.fromPartition(partitionForWsl(distro));
    // 権限は断るのが基本。コピーのボタン（clipboard-sanitized-write）と通話のマイク（media で audio だけ）に限り、
    // このホストの画面の本体にだけ通す（desktop/remote-windows.cjs と同じ決まり）
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      let own = false;
      try { own = details.isMainFrame && contents === windows.get(distro)?.win.webContents && originOf(details.requestingUrl) === windows.get(distro)?.origin; } catch {}
      const audioOnly = permission === 'media' && Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every(type => type === 'audio');
      callback(own && (permission === 'clipboard-sanitized-write' || audioOnly));
    });
    const win = new BrowserWindow({
      width: 1200, height: 850, minWidth: 640, minHeight: 480, title: t('wsl.windowTitle', { distro }), icon, show: false,
      backgroundColor: REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].color,
      ...wslBar(),
      webPreferences: {
        preload: path.join(__dirname, 'wsl-preload.cjs'), session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true,
        additionalArguments: [encodeWslArg({ distro, hostName: started.hostName ?? distro })],
      },
    });
    win.removeMenu();
    trust.register(win, { kind: 'wsl', origin, distro });
    const entry = { win, name: distro, origin, closing: false, loadFailed: false,
      notify: createDesktopNotifications({ Notification, getWindow: () => win, icon }),
      front: watchWindowFront(win, { foreground }) };
    windows.set(distro, entry);
    attachWindowHealth({
      win,
      label: `wsl:${distro}`,
      logger: desktopLog,
      startedAt,
      isQuitting: () => Boolean(isQuitting?.() || entry.closing || !windows.has(distro)),
      reload: () => reconnect(entry),
      onLoopPrompt: loopPrompt,
      onRestart,
      onCrashDumped,
    });
    win.on('page-title-updated', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (linkTarget(url, entry.origin) === 'external') openOutside(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (originOf(url) === entry.origin) return;
      event.preventDefault();
      if (linkTarget(url, entry.origin) === 'external') openOutside(url);
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || entry.closing) return;
      win.show();
    });
    win.on('close', () => { entry.closing = true; });
    win.on('closed', () => { windows.delete(distro); });
    // 初めの読み込みが失敗したら、窓は残したまま失敗を返す（設定の区画に理由を出す。もう一度「開く」で読み込み直す）
    const failed = await load(entry, started.url).then(() => null, e => e);
    if (!win.isDestroyed() && !entry.closing) focus(win);
    if (failed) { desktopLog?.warn?.(`wsl window ${distro}: the first load failed: ${failed.message}`); throw failed; }
    return { ok: true };
  }

  function openOutside(url) {
    try { void external(url); } catch {}
  }

  const fail = e => ({ ok: false, code: e?.code ?? 'error', message: String(e?.message ?? e) });

  function attach() {
    ipcMain.on('pleiad:wsl-title-bar', (event, colors) => {
      const entry = trust.find(event, ['wsl']);
      const valid = validTitleBarColors(colors);
      if (!entry || !valid || platform === 'darwin' || entry.window.isDestroyed()) return;
      entry.window.setTitleBarOverlay({ ...valid, height: TITLE_BAR_HEIGHT });
    });
    ipcMain.on('pleiad:wsl-window-front-get', event => {
      try {
        const { distro } = trust.check(event, ['wsl']);
        event.returnValue = windows.get(distro)?.front?.get() ?? true;
      } catch { event.returnValue = true; }
    });
    ipcMain.handle('pleiad:wsl-notify-completion', (event, notice) => {
      const { distro } = trust.check(event, ['wsl']);
      const w = windows.get(distro);
      if (!w || !notice || typeof notice.body !== 'string') return false;
      return w.notify({ ...notice, body: t('wsl.notifyBody', { distro: w.name, body: notice.body }) });
    });
    ipcMain.on('pleiad:wsl-close', event => { trust.find(event, ['wsl'])?.window.close(); });
    ipcMain.handle('pleiad:wsl-retry', async event => {
      const { distro } = trust.check(event, ['wsl']);
      const entry = windows.get(distro);
      if (!entry || entry.win.isDestroyed?.()) return { ok: false, code: 'closed' };
      await reconnect(entry);
      return { ok: true };
    });

    // 設定 › リモート の WSL の区画（本体の窓から呼ぶ）
    ipcMain.handle('pleiad:wsl-list', async event => {
      trust.check(event, ['local']);
      try {
        const distros = await hosts.listDistros();
        return { ok: true, distros: distros.map(d => ({ ...d, windowOpen: windows.has(d.name) })) };
      } catch (e) { return { ...fail(e), code: e?.code === 'wsl-timeout' || e?.code === 'wsl-failed' || e?.code === 'ENOENT' ? 'wsl-unavailable' : (e?.code ?? 'error') }; }
    });
    ipcMain.handle('pleiad:wsl-open', async (event, distro) => {
      trust.check(event, ['local']);
      try { return await open(String(distro ?? '')); } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:wsl-stop', async (event, distro) => {
      trust.check(event, ['local']);
      try { windows.get(String(distro ?? ''))?.win.close(); return await hosts.stop(String(distro ?? '')); } catch (e) { return fail(e); }
    });
    ipcMain.handle('pleiad:wsl-remove', async (event, distro) => {
      trust.check(event, ['local']);
      try { windows.get(String(distro ?? ''))?.win.close(); return await hosts.remove(String(distro ?? '')); } catch (e) { return fail(e); }
    });
  }

  return { attach, open, windows, fail };
}

/**
 * main の入口（Windows だけ呼ぶ）。配布版は resources\app の manifest から WSL ホストを作って口を付ける。
 * 開発版（manifest の無い木）と manifest が読めないときは、一覧の口だけを付けて「使えない」を返す（区画を出さない）。
 */
function attachWslHosts(deps) {
  const { app, ipcMain, safeStorage, desktopLog = null, log = () => {} } = deps;
  const unavailable = () => { ipcMain.handle('pleiad:wsl-list', () => ({ ok: false, code: 'wsl-unavailable' })); };
  if (!app.isPackaged) { unavailable(); return Promise.resolve(null); }
  const { createWslHosts, createWslRunner } = require('./wsl.cjs');
  const { readManifest } = require('./runtime-manifest.cjs');
  const { safeStorageCipher } = require('./secret-bridge.cjs');
  const appRoot = path.join(process.resourcesPath, 'app');
  return readManifest(appRoot).then(manifest => {
    const { run, spawnDetached } = createWslRunner();
    const hosts = createWslHosts({
      run, spawnDetached, appRoot, manifest, stateDir: app.getPath('userData'),
      cipher: safeStorageCipher({ safeStorage, platform: process.platform }),
      log: line => desktopLog?.info(line),
    });
    const windows = createWslWindows({ ...deps, hosts });
    windows.attach();
    return windows;
  }, () => { log('wsl hosts: resources/app manifest is unavailable; WSL hosts stay hidden'); unavailable(); return null; });
}

module.exports = { createWslWindows, attachWslHosts, partitionForWsl, encodeWslArg, decodeWslArg };
