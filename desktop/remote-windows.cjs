// デスクトップ版の端末の窓（docs/specs/remote-relay.md）。main プロセスで動く。
// ホスト一覧・ペアリング・埋め込みプロキシ管理は desktop/remote-hosts.cjs へ分離した。
// U-5-1 の 1 画面化は保ちつつ、分離が安定するまでの移行措置として、設定の「開く」から Plus・自前の中継・クラウドのホストを別窓で開く。
// Plus ブラウザーの浮遊窓・ジャンプリスト・Dock メニュー・--remote-hosts 引数は撤去したまま。
const path = require('node:path');
const os = require('node:os');
const { t } = require('./i18n.cjs');
const { createDesktopNotifications } = require('./notifications.cjs');
const { watchWindowFront } = require('./window-front.cjs');
const { originOf } = require('./window-trust.cjs');
const { attachWindowHealth, createLoopPrompter } = require('./renderer-recovery.cjs');
const { createHostPages } = require('./host-pages.cjs');
const { attachWindowDrafts } = require('./window-drafts.cjs');
const { createRemoteHosts, HOST_ID, displayName, relayLabel, formatCode, publicStatus, hostRow, isLoopbackHost } = require('./remote-hosts.cjs');

const TITLE_BAR_HEIGHT = 40;
const REMOTE_BAR = { light: { color: '#eceef4', symbolColor: '#1c2247' }, dark: { color: '#121318', symbolColor: '#dfe3f2' } };
const REMOTE_ARG = '--pleiad-remote=';

function partitionFor(hostId) {
  if (!HOST_ID.test(String(hostId))) throw new Error('invalid hostId');
  return `persist:remote-${hostId}`;
}

function validTitleBarColors(colors) {
  const hex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  return hex(colors?.color) && hex(colors?.symbolColor) ? { color: colors.color, symbolColor: colors.symbolColor } : null;
}

function encodeRemoteArg(info) {
  const { hostId, hostName, relay, device } = info;
  return REMOTE_ARG + encodeURIComponent(JSON.stringify({ hostId, hostName, relay, device, shell: 'desktop' }));
}

function decodeRemoteArg(argv) {
  const arg = (argv ?? []).find(a => typeof a === 'string' && a.startsWith(REMOTE_ARG));
  if (!arg) return null;
  try {
    const v = JSON.parse(decodeURIComponent(arg.slice(REMOTE_ARG.length)));
    return HOST_ID.test(v?.hostId) ? v : null;
  } catch { return null; }
}

/** リモートの窓で押したリンクの行き先（desktop/remote-windows.cjs・Android の LinkPolicy と同じ規則） */
function linkTarget(url, origin) {
  let u;
  try { u = new URL(url); } catch { return 'blocked'; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return 'blocked';
  if (u.origin === origin) return 'blocked';
  return isLoopbackHost(u.hostname) ? 'host-only' : 'external';
}

function drawOverlayBitmap(size = 32) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 32, c = size / 2, r = 15 * s;
  const ring = [0xf4, 0xf5, 0xff], ink = [0x3a, 0x49, 0x9e];
  const map = ([x, y]) => [(x - 12) * 1.1 * s + c, (y - 12) * 1.1 * s + c];
  const segs = [[[4, 8], [17, 8]], [[17, 8], [14, 5]], [[20, 16], [7, 16]], [[7, 16], [10, 19]]].map(([a, b]) => [map(a), map(b)]);
  const half = 1.3 * s;
  const dist = (px, py, [[ax, ay], [bx, by]]) => {
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const k = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
    return Math.hypot(px - ax - k * dx, py - ay - k * dy);
  };
  const clamp = v => Math.max(0, Math.min(1, v));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5;
    const disc = clamp(r + 0.5 - Math.hypot(px - c, py - c));
    if (!disc) continue;
    const line = clamp(half + 0.5 - Math.min(...segs.map(g => dist(px, py, g))));
    const rgb = ring.map((v, i) => v * (1 - line) + ink[i] * line);
    const o = (y * size + x) * 4;
    buf[o] = Math.round(rgb[2] * disc); buf[o + 1] = Math.round(rgb[1] * disc); buf[o + 2] = Math.round(rgb[0] * disc); buf[o + 3] = Math.round(255 * disc);
  }
  return buf;
}

function createRemoteWindows(deps) {
  const { BrowserWindow, session, ipcMain, nativeImage, nativeTheme, Notification, trust, icon, external,
    desktopLog = null, onLoopPrompt = null, onRestart = null, isQuitting = () => false, startedAt = Date.now(), onCrashDumped = null,
    foreground = null,
    // 主の画面から開いた、別ホストのページのタブ（desktop/preview-windows.cjs）。出ている間は接続を保つ
    pageTabs = { shows: () => false, drop: () => {} } } = deps;
  const loopPrompt = onLoopPrompt || (deps.dialog ? createLoopPrompter({ dialog: deps.dialog, t }) : null);
  const platform = deps.platform ?? process.platform;
  const windows = new Map(); // hostId -> { win, name, origin, notify, state, via }
  const opening = new Map(); // hostId -> Promise

  const hosts = createRemoteHosts({
    ...deps,
    hasHostHold: hostId => windows.has(hostId) || opening.has(hostId) || pageTabs.shows(hostId),
    onStatusChange: (s, pub) => {
      if (s.state === 'revoked' || s.state === 'removed') pages.drop(s.hostId);
      const entry = windows.get(s.hostId);
      if (entry && !entry.win.isDestroyed()) {
        const before = entry.state;
        entry.state = s.state;
        entry.win.webContents.send('pleiad:remote-status-changed', pub);
        if ((s.state === 'revoked' || s.state === 'removed') && before !== s.state) entry.win.webContents.reload();
      }
    },
    onRenameHost: (hostId, name) => {
      const w = windows.get(hostId);
      if (w && !w.win.isDestroyed()) {
        w.name = name;
        w.win.setTitle(t('remote.windowTitle', { host: name }));
      }
    },
    onBeforeRemoveHost: hostId => {
      pages.drop(hostId);
      windows.get(hostId)?.win.close();
    },
    onDisablePlus: () => {
      pages.dropVia('plus');
      for (const entry of windows.values()) {
        if (entry.via === 'plus') entry.win.close();
      }
    },
  });

  const pages = createHostPages({ session, partitionFor, device: hosts.device, opened: hosts.hasEmbeddedOwner, onStale: pageTabs.drop,
    windowOf: hostId => { const entry = windows.get(hostId); return entry ? { origin: entry.origin, contents: entry.win.webContents } : null; } });
  /** 主の画面から開いた、そのホストのページのタブが無くなった。ほかに使うものが無ければ接続も閉じる */
  function releasePages(hostId) { void hosts.closeIfUnheld(hostId); }

  function remoteBar() {
    if (platform === 'darwin') return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } };
    return { titleBarStyle: 'hidden', titleBarOverlay: { ...REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'], height: TITLE_BAR_HEIGHT } };
  }

  function setOverlay(win) {
    if (platform !== 'win32' || !nativeImage || win?.isDestroyed?.()) return;
    try { win.setOverlayIcon(nativeImage.createFromBitmap(drawOverlayBitmap(32), { width: 32, height: 32 }), t('remote.overlay')); } catch {}
  }

  function clearOverlay(win) {
    if (platform !== 'win32' || win?.isDestroyed?.()) return;
    try { win.setOverlayIcon(null, ''); } catch {}
  }

  function syncTaskbarOverlay({ closingWin = null } = {}) {
    if (platform !== 'win32') return;
    if (closingWin) clearOverlay(closingWin);
    const active = [];
    for (const entry of windows.values()) {
      if (!entry.closing && !entry.win.isDestroyed?.()) active.push(entry.win);
    }
    if (active.length > 0) {
      for (const win of active) setOverlay(win);
      return;
    }
    for (const win of hosts.localWindows()) clearOverlay(win);
  }

  function focus(win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

  /**
   * ホスト用のフォールバック窓を開く（移行措置。1 画面の分離が安定したら外す）。
   * 人が設定から開いたときなので、クラウドのホストなら起こして許可を済ませてから開く。
   */
  async function openHost(hostId, opts = {}) {
    const sessionId = typeof opts?.sessionId === 'string' && opts.sessionId && opts.sessionId.length <= 200 ? opts.sessionId : null;
    if (!HOST_ID.test(String(hostId))) throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' });
    const existing = windows.get(hostId);
    if (existing && !existing.win.isDestroyed()) {
      focus(existing.win);
      if (sessionId) existing.win.webContents.send('pleiad:remote-open-session', sessionId);
      return;
    }
    if (opening.has(hostId)) return opening.get(hostId);
    const run = createHostWindow(hostId, sessionId, { cloud: opts?.cloud === true }).finally(() => opening.delete(hostId));
    opening.set(hostId, run);
    return run;
  }

  async function createHostWindow(hostId, sessionId = null, { cloud = false } = {}) {
    const d = await hosts.device();
    // クラウドと分かるときだけ起こす。自前の中継や Plus の PC では Plus のクラウド状態を尋ねず、失敗や遅さで窓開きを邪魔しない
    const scope = (cloud || hosts.isCloudHost(hostId)) && await hosts.ensureCloudHost(hostId, { wake: true, cause: 'window' });
    const proxy = await d.open(hostId, scope?.tenantId ? scope : null);
    const via = proxy.link.via ?? 'own';
    const closeProxy = () => (hosts.hasEmbeddedOwner(hostId) || pageTabs.shows(hostId) ? Promise.resolve() : d.close(hostId).catch(() => {}));
    let rec;
    try { rec = (await d.list()).find(h => h.hostId === hostId && (h.via ?? 'own') === via); }
    catch (e) { await closeProxy(); throw e; }
    if (!rec && scope?.tenantId) rec = { hostId, hostName: scope.name, relayUrl: scope.relayUrl };
    if (!rec) { await closeProxy(); throw Object.assign(new Error(t('remote.hosts.unknown')), { code: 'unknown-host' }); }
    const name = displayName(rec);
    const origin = `http://127.0.0.1:${proxy.port}`;
    const ses = session.fromPartition(partitionFor(hostId));
    pages.limitPermissions(ses, hostId);
    const win = new BrowserWindow({
      width: 1200, height: 850, minWidth: 640, minHeight: 480, title: t('remote.windowTitle', { host: name }), icon, show: false,
      backgroundColor: REMOTE_BAR[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].color,
      ...remoteBar(),
      webPreferences: {
        preload: path.join(__dirname, 'remote-preload.cjs'), session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true,
        additionalArguments: [encodeRemoteArg({ hostId, hostName: name, relay: relayLabel(rec.relayUrl), device: os.hostname() })],
      },
    });
    win.removeMenu();
    trust.register(win, { kind: 'remote', origin, hostId });
    // proxy: この窓のプロキシ（隔離のポート isolatedPort を、プレビューの窓へ開ける行き先の検査に使う。desktop/preview-windows.cjs）
    const entry = { win, name, origin, proxy, state: proxy.status?.state, closing: false,
      notify: createDesktopNotifications({ Notification, getWindow: () => win, icon }), via,
      front: watchWindowFront(win, { foreground }) };
    windows.set(hostId, entry);
    attachWindowHealth({
      win,
      label: `remote:${hostId}`,
      logger: desktopLog,
      startedAt,
      isQuitting: () => Boolean(isQuitting?.() || entry.closing || !windows.has(hostId)),
      reload: async () => {
        const px = await (await hosts.device()).proxy(hostId);
        if (!px?.url || win.isDestroyed?.() || !windows.has(hostId)) return;
        entry.proxy = px;
        const nextOrigin = originOf(px.url);
        if (nextOrigin) {
          entry.origin = nextOrigin;
          trust.update(win, { origin: nextOrigin });
        }
        await win.loadURL(px.url);
      },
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
      setOverlay(win);
      win.show();
    });
    win.on('close', () => {
      entry.closing = true;
      syncTaskbarOverlay({ closingWin: win });
    });
    win.on('closed', () => {
      const wasClosing = entry.closing;
      windows.delete(hostId);
      if (!wasClosing) syncTaskbarOverlay();
      if (!hosts.hasEmbeddedOwner(hostId) && !pageTabs.shows(hostId)) d.close(hostId).catch(() => {});
      hosts.pushHosts();
    });
    hosts.pushHosts();
    const loadUrl = sessionId ? `${proxy.url}&open=${encodeURIComponent(sessionId)}` : proxy.url;
    try { await win.loadURL(loadUrl); } catch {}
    if (!win.isDestroyed() && !entry.closing) { setOverlay(win); focus(win); }
  }

  function openOutside(url) {
    try { void external(url); } catch {}
  }

  function attach() {
    // U-5-1 でホストごとの窓の入口を撤去した。以前の版が残したジャンプリストは一度空にする
    if (platform === 'win32') { try { deps.app?.setUserTasks?.([]); } catch {} }
    hosts.attach({ isWindowOpen: hostId => windows.has(hostId) });
    attachWindowDrafts(deps, hosts, partitionFor, id => windows.has(id) || opening.has(id));

    ipcMain.on('pleiad:remote-title-bar', (event, colors) => {
      const entry = trust.find(event, ['remote']);
      const valid = validTitleBarColors(colors);
      if (!entry || !valid || platform === 'darwin' || entry.window.isDestroyed()) return;
      entry.window.setTitleBarOverlay({ ...valid, height: TITLE_BAR_HEIGHT });
    });
    ipcMain.on('pleiad:remote-window-front-get', event => {
      try {
        const { hostId } = trust.check(event, ['remote']);
        event.returnValue = windows.get(hostId)?.front?.get() ?? true;
      } catch { event.returnValue = true; }
    });
    ipcMain.handle('pleiad:remote-notify-completion', (event, notice) => {
      const { hostId } = trust.check(event, ['remote']);
      const w = windows.get(hostId);
      if (!w || !notice || typeof notice.body !== 'string') return false;
      return w.notify({ ...notice, body: t('remote.notifyBody', { host: w.name, body: notice.body }) });
    });
    ipcMain.handle('pleiad:remote-status', async event => {
      const { hostId } = trust.check(event, ['remote']);
      const px = await (await hosts.device()).proxy(hostId);
      return publicStatus(px?.status, hosts.connectedAt.get(hostId) ?? null);
    });
    ipcMain.handle('pleiad:remote-retry', async event => {
      const { hostId } = trust.check(event, ['remote']);
      await hosts.retryHost(hostId);
    });
    ipcMain.on('pleiad:remote-close', event => { trust.find(event, ['remote'])?.window.close(); });

    ipcMain.handle('pleiad:hosts-open', async (event, hostId, opts) => {
      trust.check(event, ['local']);
      try { await openHost(hostId, opts); return { ok: true }; } catch (e) { return hosts.fail(e); }
    });
  }

  return {
    attach,
    resume() {
      for (const win of hosts.localWindows()) win.webContents.send('pleiad:host-connection-resume');
    },
    attachWorker: worker => hosts.attachWorker(worker),
    openHost,
    listHosts: opts => hosts.listHosts({ ...opts, isWindowOpen: hostId => windows.has(hostId) }),
    windows, pages, releasePages,
  };
}

module.exports = {
  createRemoteWindows, createRemoteHosts, partitionFor, displayName, relayLabel, formatCode, validTitleBarColors,
  encodeRemoteArg, decodeRemoteArg, publicStatus, hostRow, drawOverlayBitmap, linkTarget, isLoopbackHost, REMOTE_BAR,
};
