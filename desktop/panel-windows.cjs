// 右パネルの別ウィンドウ（docs/specs/web.md「右パネルの別ウィンドウ」・docs/specs/desktop.md）。main プロセスで動く。
//   - 画面（web/panel-window-main.mjs）が pleiad:panel-window-open で組の名前（pairId）を渡し、ここが窓を作る。URL は主プロセスが組む
//     （画面から URL を受け取らない）。口を使えるのはローカルの本体の窓だけ（信頼の種類 local）
//   - 窓の信頼の種類は panel。ローカルの窓の口（フォルダーの選択・更新・帯の色・通知）は通らず、リンクを既定のブラウザーで開く口だけ通る
//   - 窓の中身とメインの画面は BroadcastChannel で話す（同じ保存領域・同じオリジンの窓どうし）。ここは窓の出し入れだけを受け持つ
//   - 窓が消えたら pleiad:panel-window-closed でメインの画面へ知らせる（窓が最後に送る closed の控え）
//   - メインの窓に付いて動く: 隠す・出す（トレイに残る構成）、読み直し（サーバーのポート・トークンが替わったら同じ組で読み直す）、終了で閉じる
const PAIR = /^[A-Za-z0-9_-]{8,64}$/;
// web の別ウィンドウ（web/panel-window-main.mjs の WEB_WINDOW）と同じ大きさ
const SIZE = { width: 720, height: 860 };
const MIN_SIZE = { width: 360, height: 420 };
// 組は切り出すたびに作り、メインの画面は 1 つずつしか持たない。読み直しで前の組の窓が残っても、この数で止める
const MAX_WINDOWS = 4;
const OPEN = 'pleiad:panel-window-open';
const FOCUS = 'pleiad:panel-window-focus';
const CLOSED = 'pleiad:panel-window-closed';

// ---------------------------------------------------------------- 純粋な部品（tests/unit/desktop-panel-windows.mjs）

/** 組の名前として使えるか（web/panel-window-link.mjs の isPairId と同じ形） */
const isPairId = value => typeof value === 'string' && PAIR.test(value);

/** 別ウィンドウの URL（web/panel-window-link.mjs の panelWindowUrl と同じ形） */
function panelWindowUrl(origin, pairId, token) {
  const url = new URL('/', origin);
  url.searchParams.set('panelWindow', pairId);
  if (token) url.searchParams.set('token', token);
  return url.href;
}

/**
 * 別ウィンドウの置き場所。メインの窓の右 → 左に並べ、入らなければメインの窓の右端に重ねる。いずれも作業領域（workArea）の中に収める
 * @param {{ x: number, y: number, width: number, height: number }} parent メインの窓
 * @param {{ x: number, y: number, width: number, height: number }} area メインの窓がいちばん重なる画面の作業領域（screen.getDisplayMatching）
 */
function placeBeside(parent, area, size = SIZE) {
  const width = Math.max(Math.min(size.width, area.width), Math.min(MIN_SIZE.width, area.width));
  const height = Math.max(Math.min(size.height, parent.height, area.height), Math.min(MIN_SIZE.height, area.height));
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  let x;
  if (parent.x + parent.width + width <= right) x = parent.x + parent.width;
  else if (parent.x - width >= area.x) x = parent.x - width;
  else x = parent.x + parent.width - width;
  x = Math.min(Math.max(x, area.x), right - width);
  const y = Math.min(Math.max(parent.y, area.y), bottom - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

// ---------------------------------------------------------------- 窓

/**
 * @param {{ BrowserWindow: any, ipcMain: any, screen: any, trust: ReturnType<import('./window-trust.cjs')['createWindowTrust']>,
 *   getMainWindow: () => any, target: () => { origin: string, token: string | null }, preload: string, icon?: string,
 *   external: (url: string) => unknown, log?: (line: string) => void }} deps
 */
function createPanelWindows({ BrowserWindow, ipcMain, screen, trust, getMainWindow, target, preload, icon, external, log = () => {} }) {
  const windows = new Map();   // pairId -> { win, origin, token, hidden }
  let following = null;

  const alive = win => Boolean(win) && !win.isDestroyed();
  function focus(win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

  /** 送り元がメインの窓（ローカルの本体）か。別ウィンドウ・リモートの窓からは通さない */
  function fromMain(event) {
    trust.check(event, ['local']);
    const main = getMainWindow();
    if (!alive(main) || event.sender !== main.webContents) throw new Error('Invalid sender');
    return main;
  }

  function bounds(main) {
    const parent = main.getBounds();
    return placeBeside(parent, screen.getDisplayMatching(parent).workArea);
  }

  function open(pairId) {
    const main = getMainWindow();
    if (!alive(main)) return false;
    const existing = windows.get(pairId);
    if (existing && alive(existing.win)) { focus(existing.win); return true; }
    if (windows.size >= MAX_WINDOWS) return false;
    const { origin, token } = target();
    const win = new BrowserWindow({
      ...bounds(main), minWidth: MIN_SIZE.width, minHeight: MIN_SIZE.height, title: 'Pleiad', icon, show: false,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.removeMenu();
    trust.register(win, { kind: 'panel', origin, pairId });
    const entry = { win, origin, token, hidden: false };
    windows.set(pairId, entry);
    // 新しい窓は開かせず、既定のブラウザーで。窓の中の移動は同じオリジンだけ（メインの窓と同じ）
    win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (event, url) => {
      let same = false;
      try { same = new URL(url).origin === entry.origin; } catch { /* 読めない URL は外へ */ }
      if (!same) { event.preventDefault(); external(url); }
    });
    win.webContents.on('render-process-gone', (_event, details) => log(`panel-window renderer gone pair=${pairId} reason=${details?.reason}`));
    win.once('ready-to-show', () => { if (alive(win) && !entry.hidden) focus(win); });
    win.on('closed', () => {
      if (windows.get(pairId)?.win === win) windows.delete(pairId);
      const current = getMainWindow();
      if (alive(current)) current.webContents.send(CLOSED, pairId);
    });
    win.loadURL(panelWindowUrl(origin, pairId, token)).catch(error => log(`panel-window load failed pair=${pairId}: ${error.message}`));
    return true;
  }

  /** メインの窓に付いて隠れる・出る（トレイに残る構成でメインを閉じたとき・トレイから開いたとき） */
  function follow(main) {
    if (following === main) return;
    following = main;
    main.on('hide', () => {
      for (const entry of windows.values()) if (alive(entry.win) && entry.win.isVisible()) { entry.hidden = true; entry.win.hide(); }
    });
    main.on('show', () => {
      for (const entry of windows.values()) if (alive(entry.win) && entry.hidden) { entry.hidden = false; entry.win.showInactive(); }
    });
    main.once('closed', () => { if (following === main) following = null; closeAll(); });
  }

  /** サーバーのポート・トークンが替わった（desktop/main.cjs の reloadWindow）。同じ組のまま新しい先で読み直す */
  function retarget({ origin, token }) {
    for (const [pairId, entry] of windows) {
      if (!alive(entry.win) || (entry.origin === origin && entry.token === token)) continue;
      entry.origin = origin;
      entry.token = token;
      trust.update(entry.win, { origin });
      entry.win.loadURL(panelWindowUrl(origin, pairId, token)).catch(error => log(`panel-window reload failed pair=${pairId}: ${error.message}`));
    }
  }

  function closeAll() {
    for (const entry of [...windows.values()]) if (alive(entry.win)) entry.win.close();
  }

  function attach() {
    ipcMain.handle(OPEN, (event, pairId) => {
      const main = fromMain(event);
      if (!isPairId(pairId)) throw new Error('invalid pairId');
      follow(main);
      return open(pairId);
    });
    ipcMain.handle(FOCUS, (event, pairId) => {
      fromMain(event);
      const entry = isPairId(pairId) ? windows.get(pairId) : null;
      if (!entry || !alive(entry.win)) return false;
      focus(entry.win);
      return true;
    });
  }

  return { attach, open, retarget, closeAll, get size() { return windows.size; } };
}

module.exports = { createPanelWindows, isPairId, panelWindowUrl, placeBeside, MAX_WINDOWS, SIZE, MIN_SIZE };
