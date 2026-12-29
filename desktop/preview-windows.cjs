'use strict';
// プレビューの OS の窓（docs/specs/desktop.md）。main プロセスで動く。
// 1 枚の窓に複数のタブ。窓どうし・窓と右パネルの間でタブを移し、窓ごと別の窓の帯へ重ねるとタブをまとめる。
// 窓は BrowserWindow（window.open は親を止めるので使わない）。隠した窓を常に 1 枚先に作っておき（prewarm）、開くときに使う。
// 半分への寄せ・最大化・スナップは OS に任せる（窓の option に resizable/maximizable/thickFrame を書かない。desktop/preview-windows-logic.cjs）。
// 窓を開ける画面（持ち主）は、手元の主の画面（'main'）と、つなぎ先の画面（リモートの窓。'host:<hostId>'）。
// つなぎ先の画面のタブは、そのホストの partition の WebContentsView で読み、ページの頼み・右パネルへ戻すのは、そのタブを開いたつなぎ先の画面へ。
// つなぎ先の画面はそのホストが配るものなので、開ける行き先は main が持つその窓の登録の値で決める（preview-windows-logic.cjs の remoteTab）。
// AI のブラウザーのタブ（kind: 'chrome'）の映像と入力は、そのタブを開いた画面とだけやり取りする（持ち主と会話の印の組で探す。ほかの画面のタブには触れない）。
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { originOf } = require('./window-trust.cjs');
const { placeBeside } = require('./panel-window.cjs');
const L = require('./preview-windows-logic.cjs');

const PAGE = '/preview-window.html';
const CAPTURE_TIMEOUT_MS = 700;
const SHOW_FALLBACK_MS = 1500;
const MAX_TABS = 40;
const MAIN = 'main';
// view のページの頼みの上限（1 つの view から 10 秒にこれだけ）
const VIEW_REQUESTS_MAX = 30, VIEW_REQUESTS_WINDOW_MS = 10_000;
const MENUS_MAX = 8;

function createPreviewWindows(deps) {
  const { BrowserWindow, WebContentsView, screen, ipcMain, nativeTheme, trust, session, getMain, origin, external, icon,
    platform = process.platform, log = () => {}, remoteOrigin = () => null, partitionFor = () => null,
    remoteIsolatedPort = () => null, remoteWindow = () => null,
    hostPages = { prepare: async () => null, context: () => null, release: () => {} },
    setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout,
    setInterval: every = setInterval, clearInterval: stopEvery = clearInterval, now = Date.now } = deps;
  const entries = new Map();   // id -> entry
  const order = [];            // 前に出した順（先頭が最近）。窓の id と、画面の持ち主（'main'・'host:<hostId>'）
  let spare = null, spareTimer = null, drag = null, closing = false;
  const strips = new Map();    // 持ち主 -> 右パネルのタブの帯（画面の中の座標）
  const requests = new Map();  // reqId -> resolve（窓の画面から状態を取る）

  const dark = () => Boolean(nativeTheme?.shouldUseDarkColors);
  const main = () => { const w = getMain(); return w && !w.isDestroyed() ? w : null; };
  const alive = entry => entry && !entry.win.isDestroyed();
  const pageUrl = () => origin() + PAGE;
  const bump = id => { const i = order.indexOf(id); if (i >= 0) order.splice(i, 1); order.unshift(id); };
  const send = (entry, channel, payload) => { if (alive(entry) && !entry.win.webContents.isDestroyed()) entry.win.webContents.send(channel, payload); };
  // hiddenWith: Mac で持ち主の窓と一緒に隠したピンの窓（ownerHidden）。隠れている間は drop 先にも、上へ戻す対象にもしない
  const visible = entry => alive(entry) && entry.shown && !entry.hiddenWith && !entry.win.isMinimized();

  // ---- 画面の持ち主（タブを開いた画面）。'main' は手元の主の画面、'host:<hostId>' はそのホストのつなぎ先の画面 ----
  const hostKey = hostId => 'host:' + hostId;
  const hostOfKey = key => (typeof key === 'string' && key.startsWith('host:') ? key.slice(5) : null);
  const isOwnerKey = key => key === MAIN || Boolean(hostOfKey(key));
  const ownerOfTab = tab => tab?.owner ?? MAIN;
  /** 持ち主の窓（閉じていれば null）。つなぎ先は main が持つそのホストの窓の登録 */
  function ownerWindow(key) {
    if (key === MAIN) return main();
    const hostId = hostOfKey(key);
    const w = hostId ? remoteWindow(hostId) : null;
    return w && !w.isDestroyed() ? w : null;
  }
  function sendOwner(key, channel, payload) {
    const contents = ownerWindow(key)?.webContents;
    if (contents && !contents.isDestroyed?.()) contents.send(channel, payload);
  }
  /**
   * IPC の送り元の持ち主。手元の主の画面か、登録済みのリモートの窓の本体フレーム（window-trust が送り元と origin を確かめる）だけ。
   * hostId は画面の言い分でなく、その窓の登録の値。登録の窓と今のそのホストの窓・origin が合わなければ断る
   */
  function ownerOf(event) {
    if (trust.find(event, ['local'])) return MAIN;
    const t = trust.find(event, ['remote']);
    if (!t || typeof t.hostId !== 'string' || !t.hostId) return null;
    const w = remoteWindow(t.hostId), o = remoteOrigin(t.hostId);
    if (!w || w !== t.window || w.isDestroyed() || !o || originOf(o) !== t.origin) return null;
    watchHost(t.hostId, w);
    return hostKey(t.hostId);
  }
  /** つなぎ先の画面のタブの行き先を決める値（main が持つもの）。hostId・origin・隔離のポート・partition */
  function remoteContext(key) {
    const hostId = hostOfKey(key);
    const o = hostId ? originOf(remoteOrigin(hostId) ?? '') : null;
    return o ? { hostId, origin: o, isolatedPort: remoteIsolatedPort(hostId), partition: partitionFor(hostId) } : null;
  }
  /** 主の画面が開く、別ホストのページのタブか（画面が付けるホストの印。AI のブラウザーのタブは映像なので含めない） */
  const isHostPage = raw => Boolean(raw && typeof raw === 'object' && raw.hostId != null && raw.kind !== 'view' && raw.kind !== 'chrome');
  /** 主の画面が開くタブのホストの行き先を用意する（hostId -> 行き先。つながっていないホストは入らない） */
  async function hostContexts(tabs) {
    const contexts = new Map();
    for (const raw of (Array.isArray(tabs) ? tabs : []).slice(0, MAX_TABS)) {
      if (!isHostPage(raw) || typeof raw.hostId !== 'string' || contexts.has(raw.hostId)) continue;
      const ctx = await hostPages.prepare(raw.hostId).catch(error => { log('preview host: ' + (error?.code ?? error?.name)); return null; });
      if (ctx) contexts.set(raw.hostId, ctx);
    }
    return contexts;
  }
  /**
   * 持ち主の画面から来たタブを検査して整える。主の画面は今までの決まり、つなぎ先は remoteTab（持ち主の印を main が付ける）。
   * 主の画面が開く別ホストのページは、main が用意した行き先（contexts）に合うものだけ
   */
  function tabFrom(raw, key, contexts = null) {
    if (key === MAIN && isHostPage(raw)) return L.hostTab(raw, contexts?.get(raw.hostId));
    if (key === MAIN) return L.sanitizeTab(raw, { origin: originOf(origin()), ports: framePorts });
    const ctx = remoteContext(key);
    const tab = ctx && L.remoteTab(raw, ctx);
    return tab ? { ...tab, owner: key } : null;
  }
  // つなぎ先の窓: 前に出したら drop 先の順を前へ、閉じるならそのホストのタブを窓から外す（プロキシが閉じて読めなくなる）
  const watched = new WeakSet();
  function watchHost(hostId, w) {
    if (watched.has(w)) return;
    watched.add(w);
    const key = hostKey(hostId);
    if (w.isFocused?.()) bump(key); else if (!order.includes(key)) order.push(key);
    w.on('focus', () => ownerFocused(key));
    for (const name of ['minimize', 'hide']) w.on(name, () => ownerHidden(key));
    for (const name of ['restore', 'show']) w.on(name, () => ownerShown(key));
    w.once('close', () => forgetHost(key));
  }
  function forgetHost(key) {
    strips.delete(key);
    const i = order.indexOf(key); if (i >= 0) order.splice(i, 1);
    if (drag && (drag.owner === key)) { setHot(null); drag = null; }
    for (const entry of [...entries.values()]) {
      if (!alive(entry)) continue;
      if (entry.parent === key) { entry.parent = MAIN; if (entry.pinned) setPinned(entry, true); }
      entry.menuAsks?.delete(key);
      for (const tab of entry.tabs.filter(t => ownerOfTab(t) === key)) removeTab(entry, tab.id);
      if (!entry.tabs.length && !entry.spare) entry.win.close();
      // 閉じた窓と一緒に隠していた、残るピンの窓は主の窓のピンになる。主の窓に合わせて出す（主の窓も隠れていれば、主の窓が戻るときに出す）
      else if (entry.hiddenWith === key) entry.hiddenWith = MAIN;
    }
    ownerShown(MAIN);
  }

  // ---- 画面の座標 ----
  function screenRect(entry, rect) {
    const b = entry.win.getContentBounds();
    return { x: b.x + rect.x, y: b.y + rect.y, width: rect.width, height: rect.height };
  }
  function panelRect(key = MAIN) {
    const w = ownerWindow(key), strip = strips.get(key);
    if (!w || !strip || !w.isVisible() || w.isMinimized()) return null;
    const b = w.getContentBounds();
    const z = w.webContents.getZoomFactor?.() ?? 1;
    return { x: b.x + strip.x * z, y: b.y + strip.y * z, width: strip.width * z, height: strip.height * z };
  }
  const panelTarget = key => ({ id: key === MAIN ? 'panel' : 'panel:' + hostOfKey(key), kind: 'panel', owner: key, rect: panelRect(key) });
  /** drop 先の表。前に出ている順。ピンの窓は持ち主の窓の前に出るので先 */
  function targets({ skip = null } = {}) {
    const list = [];
    const ids = [...order];
    const pinned = ids.filter(id => entries.get(id)?.pinned), rest = ids.filter(id => !pinned.includes(id));
    for (const id of [...pinned, ...rest]) {
      if (isOwnerKey(id)) { list.push(panelTarget(id)); continue; }
      const entry = entries.get(id);
      if (!visible(entry) || entry === skip || !entry.strip) continue;
      list.push({ id, kind: 'window', rect: screenRect(entry, entry.strip.rect), entry });
    }
    for (const key of [MAIN, ...strips.keys()]) if (!list.some(t => t.kind === 'panel' && t.owner === key)) list.push(panelTarget(key));
    return list;
  }
  const indexIn = (target, point) => {
    if (target.kind !== 'window') return null;
    const base = screenRect(target.entry, { x: 0, y: 0, width: 0, height: 0 });
    return L.insertIndex(point.x, (target.entry.strip.tabs ?? []).map(t => ({ x: base.x + t.rect.x, width: t.rect.width })));
  };

  // ---- 窓 ----
  function create({ bounds, pinned = false } = {}) {
    const id = randomUUID();
    const area = screen.getDisplayMatching(main()?.getBounds() ?? { x: 0, y: 0, width: 1, height: 1 }).workArea;
    const start = bounds ?? placeBeside(main()?.getBounds() ?? area, area, L.DEFAULT_SIZE);
    const win = new BrowserWindow(L.windowOptions({
      platform, dark: dark(), bounds: start, icon,
      preload: path.join(__dirname, 'preview-window-preload.cjs'),
      additionalArguments: ['--pleiad-preview-window=' + id],
    }));
    win.removeMenu?.();
    // parent: ピンのとき親にする持ち主の窓。menus: 窓に出したつなぎ先のメニュー（窓の印 -> 持ち主と元の印）。
    // menuAsks: 持ち主ごとの、まだメニューの返っていない file-menu の頼みの数。overlay: 窓の画面がメニューを出している（view を隠す）
    const entry = { id, win, pinned: false, parent: MAIN, tabs: [], strip: null, pane: null, active: null, shown: false, tracker: L.createMoveTracker({ platform }),
      views: new Map(), hot: null, poll: null, quietPoll: null, mergeHot: null, showTimer: null, menus: new Map(), menuAsks: new Map(), overlay: false };
    entries.set(id, entry);
    trust.register(win, { kind: 'preview', origin: origin(), windowId: id });
    const contents = win.webContents;
    contents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) { try { external(url); } catch { /* 外で開けなくても窓は保つ */ } } return { action: 'deny' }; });
    contents.on('will-navigate', (event, url) => { if (url !== pageUrl()) event.preventDefault(); });
    win.on('focus', () => bump(id));
    win.on('will-move', () => onMove(entry, 'will'));
    win.on('moved', () => onMove(entry, 'moved'));
    win.on('resize', () => layoutViews(entry));
    // 最大化は OS の枠（キャプション）でも、中の画面の「最大化」でも変わる。どちらでも中へ知らせる
    win.on('maximize', () => send(entry, 'pleiad:preview-maximized', true));
    win.on('unmaximize', () => send(entry, 'pleiad:preview-maximized', false));
    win.on('closed', () => {
      stopMerge(entry);
      cancel(entry.showTimer);
      // AI のブラウザーのタブは会話に 1 つ。窓を閉じたら、開いた画面の右パネルへ戻す（閉じると見られなくなるので。アプリを終えるときは戻さない）
      // ファイル・HTML・可視化のタブは、窓を閉じたら右パネルへ戻さない（戻すのは ⋮「右パネルに入れる」と drag だけ）
      if (!closing) for (const tab of entry.tabs) if (tab.kind === 'chrome') returnChrome(tab);
      for (const v of entry.views.values()) closeView(v);
      entries.delete(id);
      const i = order.indexOf(id); if (i >= 0) order.splice(i, 1);
      if (spare === entry) spare = null;
      if (drag?.src === entry) drag = null;
      sessionsChanged();
    });
    if (pinned) setPinned(entry, true);
    bump(id);
    contents.loadURL(pageUrl()).catch(error => log('preview window load failed: ' + error?.message));
    return entry;
  }

  /**
   * ピン = 持ち主の窓（主の窓か、開いたつなぎ先の窓）の親にする。Windows は owned window になり、その窓の前だけに出て他のアプリの前には出ない。
   * ピン無しは親なし（持ち主の窓を押せば後ろへ回る）。
   * Mac は親にしない（子の窓は別の画面へ動かすと消える。L.pinsAsChild）。持ち主の窓の前に保つのは ownerFocused（持ち主の窓の focus）
   */
  function setPinned(entry, pinned) {
    if (!alive(entry)) return;
    const child = L.pinsAsChild(platform);
    if (pinned) {
      const w = ownerWindow(entry.parent) ?? main();
      if (child) try { entry.win.setParentWindow(w); } catch (error) { log('preview setParentWindow: ' + error?.message); }
    } else {
      // ピン無しの窓は 1 枚だけ。今ピン無しの別の窓はピンにする
      for (const other of entries.values()) if (other !== entry && !other.pinned && other.shown) setPinned(other, true);
      if (child) try { entry.win.setParentWindow(null); } catch (error) { log('preview setParentWindow: ' + error?.message); }
    }
    entry.pinned = pinned;
    send(entry, 'pleiad:preview-pinned', pinned);
  }

  function ensureSpare() {
    if (closing || spare || !main()) return;
    spare = create();
    spare.spare = true;
  }
  function scheduleSpare() {
    cancel(spareTimer);
    spareTimer = later(() => { spareTimer = null; try { ensureSpare(); } catch (error) { log('preview spare: ' + error?.message); } }, L.SPARE_DELAY_MS);
  }
  /** 隠して先に作った窓を取る。無ければ今作る。取ったら次の 1 枚を裏で作る。owner は開いた画面（窓はその窓の横に出し、ピンはその窓を親にする） */
  function claim({ bounds, pinned, owner = MAIN }) {
    let entry = spare && alive(spare) ? spare : null;
    spare = null;
    const anchor = (ownerWindow(owner) ?? main())?.getBounds();
    if (entry) {
      entry.spare = false;
      if (bounds) entry.win.setBounds(bounds);
      else entry.win.setBounds(placeBeside(anchor ?? entry.win.getBounds(), screen.getDisplayMatching(anchor ?? entry.win.getBounds()).workArea, L.DEFAULT_SIZE));
    } else entry = create({ bounds: bounds ?? (anchor && owner !== MAIN ? placeBeside(anchor, screen.getDisplayMatching(anchor).workArea, L.DEFAULT_SIZE) : null) });
    entry.parent = owner;
    setPinned(entry, pinned);
    scheduleSpare();
    return entry;
  }
  function showWhenPainted(entry) {
    if (entry.shown) return;
    cancel(entry.showTimer);
    entry.showTimer = later(() => reveal(entry), SHOW_FALLBACK_MS);
  }
  function reveal(entry) {
    if (!alive(entry) || entry.shown) return;
    cancel(entry.showTimer);
    entry.shown = true;
    entry.win.show();
    entry.win.focus();
    bump(entry.id);
  }

  // ---- タブ ----
  function viewTab(entry, tab) {
    const ses = session.fromPartition(tab.partition);
    // preload はファイルのページの頼みの口（pleiadPage）だけ。送り元の検査と行き先は main（'pleiad:preview-view-page'）
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preview-view-preload.cjs') } });
    const base = originOf(tab.url);
    view.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url) && originOf(url) !== base) { try { external(url); } catch { /* 無視 */ } } return { action: 'deny' }; });
    view.webContents.on('will-navigate', (event, url) => { if (originOf(url) !== base) event.preventDefault(); });
    // サーバーの転送（302 など）でも行き先の外へは出さない（つなぎ先のホストが手元の origin へ転送しても読まない）
    view.webContents.on('will-redirect', (event, url) => { if (originOf(event?.url ?? url) !== base) event.preventDefault(); });
    entry.views.set(tab.id, view);
    entry.win.contentView.addChildView(view);
    view.webContents.loadURL(tab.url).catch(() => {});
    return view;
  }
  /** view の webContents（描画のプロセス）を閉じる。窓から外すだけでは残る */
  function closeView(view) {
    try { if (!view.webContents.isDestroyed?.()) view.webContents.close(); } catch { /* すでに無い */ }
  }
  function layoutViews(entry) {
    if (!alive(entry)) return;
    for (const [id, view] of entry.views) {
      // view は窓の画面の上に重なる。窓の画面がメニュー（⋮・ファイルのメニュー）を出している間は隠す（隠さないとメニューが view の裏になる）
      const on = entry.active === id && entry.pane && !entry.overlay;
      view.setVisible(Boolean(on));
      if (on) view.setBounds({ x: Math.round(entry.pane.x), y: Math.round(entry.pane.y), width: Math.round(entry.pane.width), height: Math.round(entry.pane.height) });
    }
  }

  /** タブの印から、そのタブが今いる窓を探す（タブの印は窓どうしで移しても変わらない）。pick で種類・持ち主も絞る */
  function tabWithId(id, pick = () => true) {
    for (const entry of entries.values()) {
      const tab = alive(entry) ? entry.tabs.find(t => t.id === id && pick(t)) : null;
      if (tab) return { entry, tab };
    }
    return null;
  }

  // ---- AI のブラウザーのタブ（kind: 'chrome'）。映像はタブを開いた画面が中継する（右パネルとの行き来は移動。同じ画面の同じ会話の映像は 1 か所だけ） ----
  // 会話の印は画面ごとのもの（つなぎ先のホストの会話と手元の会話は別）なので、いつも持ち主と組で探す
  const isChromeOf = (t, owner, { sessionId, hostId }) => t.kind === 'chrome' && (t.hostId ?? null) === (hostId ?? null) && ownerOfTab(t) === owner && t.sessionId === sessionId;
  function chromeTabOf(owner, ref) {
    for (const entry of entries.values()) {
      const tab = alive(entry) ? entry.tabs.find(t => isChromeOf(t, owner, ref)) : null;
      if (tab) return { entry, tab };
    }
    return null;
  }
  /** 窓から外れた AI のブラウザーのタブを、開いた画面の右パネルへ戻す（その画面の窓は前に出さない） */
  function returnChrome(tab) {
    sendOwner(ownerOfTab(tab), 'pleiad:preview-receive', chromeReceive(tab));
  }
  const chromeReceive = tab => ({ url: tab.url, title: tab.title, sessionId: tab.sessionId, kind: 'chrome', ...(tab.hostId ? { hostId: tab.hostId } : {}) });
  /** 同じ画面の同じ会話の AI のブラウザーのタブが別の窓にもうあれば、それを前に出す（2 つ目は作らない）。出したら true */
  function showExistingChrome(tab) {
    if (tab.kind !== 'chrome') return false;
    const found = chromeTabOf(ownerOfTab(tab), tab);
    if (!found) return false;
    found.entry.active = found.tab.id;
    send(found.entry, 'pleiad:preview-activate', found.tab.id);
    layoutViews(found.entry);
    reveal(found.entry);
    bringForward(found.entry);
    return true;
  }

  /** タブを窓へ入れる。state は移す前の窓から取った、スクロール・動画の位置などの印 */
  function addTab(entry, tab, { state = null, index = null, activate = true, view = null } = {}) {
    if (entry.tabs.length >= MAX_TABS) return false;
    const full = { ...tab, id: tab.id ?? randomUUID() };
    entry.tabs.splice(index ?? entry.tabs.length, 0, full);
    if (full.kind === 'view') {
      if (view) { entry.views.set(full.id, view); entry.win.contentView.addChildView(view); }
      else viewTab(entry, full);
    }
    if (activate) entry.active = full.id;
    if (entry.ready) send(entry, 'pleiad:preview-add-tab', { tab: full, state, index, activate });
    layoutViews(entry);
    showWhenPainted(entry);
    sessionsChanged();
    return true;
  }
  /**
   * タブを窓から外す。view のタブは、外した view の webContents も閉じる（閉じないと描画のプロセスがタブごとに残る）。
   * keep: true は窓どうしで移すとき（moveTabs・spawnFrom）だけ。view を閉じずに返し、呼び手が別の窓へ付け替える
   */
  function removeTab(entry, id, { notify = true, keep = false } = {}) {
    const i = entry.tabs.findIndex(t => t.id === id);
    if (i < 0) return null;
    const [tab] = entry.tabs.splice(i, 1);
    let view = entry.views.get(id) ?? null;
    if (view) {
      entry.views.delete(id);
      try { entry.win.contentView.removeChildView(view); } catch { /* 外れている */ }
      if (!keep) { closeView(view); view = null; }
    }
    if (entry.active === id) entry.active = entry.tabs[Math.min(i, entry.tabs.length - 1)]?.id ?? null;
    if (notify && entry.ready) send(entry, 'pleiad:preview-remove-tab', id);
    layoutViews(entry);
    sessionsChanged();
    return { tab, view };
  }

  // ---- 窓のタブの会話。タブを開いた画面ごとに、サーバーの windows の枠（watchSession の slot: 'windows'）へ宣言してもらう ----
  // 窓の中のページの頼み（pageOpen など）は、そのタブを開いた画面の接続から届く。その画面が別の会話へ移っても、窓のタブの会話は開けるようにする。
  // 一覧は持ち主ごとに分ける。主の画面や別のつなぎ先の画面が開いたタブの会話は、ほかの画面へ渡さない
  const sessionsSent = new Map();   // 持ち主 -> 最後に知らせた一覧の JSON
  let sessionsQueued = false;
  function tabSessions(owner = MAIN) {
    const ids = new Set(), hostRows = new Map();
    for (const entry of entries.values()) {
      if (!alive(entry)) continue;
      for (const tab of entry.tabs) {
        if (ownerOfTab(tab) !== owner || typeof tab.sessionId !== 'string' || !tab.sessionId) continue;
        // 主の画面が開いた別ホストのページ: 会話の印だけでは手元の会話と見分けられないので、ホストを付けて知らせる
        if (tab.hostPage || (tab.kind === 'chrome' && tab.hostId)) hostRows.set(tab.hostId + ' ' + tab.sessionId, { hostId: tab.hostId, sessionId: tab.sessionId });
        else ids.add(tab.sessionId);
      }
    }
    return [...[...ids].sort(), ...[...hostRows.keys()].sort().map(key => hostRows.get(key))];
  }
  /** 主の画面から開いた、別ホストのページのタブ */
  const isHostTab = (tab, hostId) => tab.hostPage === true && tab.hostId === hostId;
  const showsHost = hostId => [...entries.values()].some(entry => alive(entry) && entry.tabs.some(tab => isHostTab(tab, hostId)));
  /** そのホストの行き先が使えなくなった（登録解除・取り消しなど）。主の画面から開いたタブを閉じる */
  function dropHost(hostId) {
    for (const entry of [...entries.values()]) {
      if (!alive(entry)) continue;
      const gone = entry.tabs.filter(tab => isHostTab(tab, hostId));
      for (const tab of gone) removeTab(entry, tab.id);
      if (gone.length && !entry.tabs.length && !entry.spare) entry.win.close();
    }
  }
  const hostsShown = new Set();   // 主の画面から開いたタブが出ているホスト
  /** タブの出し入れ・窓を閉じた後に、一覧が変わっていれば持ち主の画面へ知らせる。窓から窓へ移す途中の出し入れは 1 回にまとめる */
  function sessionsChanged() {
    if (sessionsQueued) return;
    sessionsQueued = true;
    queueMicrotask(() => {
      sessionsQueued = false;
      const owners = new Set([...sessionsSent.keys(), MAIN]);
      for (const entry of entries.values()) {
        if (!alive(entry)) continue;
        for (const tab of entry.tabs) owners.add(ownerOfTab(tab));
      }
      for (const owner of owners) {
        if (!isOwnerKey(owner)) continue;
        const list = tabSessions(owner), key = JSON.stringify(list);
        if (sessionsSent.get(owner) === key || (!sessionsSent.has(owner) && key === '[]')) continue;
        sessionsSent.set(owner, key);
        sendOwner(owner, 'pleiad:preview-sessions', list);
      }
      for (const entry of entries.values()) if (alive(entry)) for (const tab of entry.tabs) if (tab.hostPage) hostsShown.add(tab.hostId);
      for (const hostId of [...hostsShown]) if (!showsHost(hostId)) { hostsShown.delete(hostId); hostPages.release(hostId); }
    });
  }
  /** 画面（iframe）から、読み直しても戻したい状態を取る。応えなければ空 */
  function capture(entry, ids) {
    if (!alive(entry) || !ids.length) return Promise.resolve({});
    return new Promise(resolve => {
      const reqId = randomUUID();
      const timer = later(() => { requests.delete(reqId); resolve({}); }, CAPTURE_TIMEOUT_MS);
      requests.set(reqId, states => { cancel(timer); requests.delete(reqId); resolve(states ?? {}); });
      send(entry, 'pleiad:preview-capture', { reqId, ids });
    });
  }
  /** タブを別の窓へ移す。移す元が空になれば元の窓を閉じる */
  async function moveTabs(src, ids, dst, index = null) {
    if (!alive(src) || !alive(dst) || src === dst) return false;
    const states = await capture(src, ids.filter(id => src.tabs.find(t => t.id === id)?.kind !== 'view'));
    let at = index;
    for (const id of ids) {
      const taken = removeTab(src, id, { keep: true });
      if (!taken) continue;
      const state = states[id] ?? null;
      // 移す先がいっぱい（MAX_TABS）なら元の窓へ戻す（外した view を浮かせたままにしない）
      if (!addTab(dst, taken.tab, { state, index: at, view: taken.view })) { addTab(src, taken.tab, { state, view: taken.view, activate: false }); continue; }
      if (at !== null) at++;
    }
    reveal(dst);
    if (!src.tabs.length) src.win.close();
    return true;
  }
  /**
   * 右パネルへ戻す知らせ。つなぎ先の画面のタブは、view で今見ている所（同じ行き先の中で動いていれば）を、ふつうのページとして戻す
   * （その画面は自分の origin・隔離の URL を右パネルの iframe で開き直す）
   */
  function receiveOf(entry, tab) {
    if (tab.kind === 'chrome') return chromeReceive(tab);
    if (ownerOfTab(tab) === MAIN && !tab.hostPage) return { url: tab.url, title: tab.title, sessionId: tab.sessionId ?? null, kind: tab.kind };
    let url = tab.url;
    try {
      const now = entry.views.get(tab.id)?.webContents.getURL?.();
      if (typeof now === 'string' && now && originOf(now) === originOf(tab.url)) url = now;
    } catch { /* 閉じた view */ }
    return { url, title: tab.title, sessionId: L.pageSessionOf(url) ?? tab.panelSession ?? null, kind: null,
      ...(tab.hostPage ? { hostId: tab.hostId } : {}) };
  }
  /** 窓の ⋮「右パネルに入れる」: タブを開いた画面（主の画面か、つなぎ先の画面）の右パネルへ戻し、その窓を前に出す */
  async function toPanel(src, id) {
    if (!alive(src)) return false;
    const tab = src.tabs.find(t => t.id === id);
    const w = tab ? ownerWindow(ownerOfTab(tab)) : null;
    if (!tab || !w) return false;
    const message = receiveOf(src, tab);
    removeTab(src, id);
    if (!src.tabs.length) src.win.close();
    w.webContents.send('pleiad:preview-receive', message);
    if (w.isMinimized()) w.restore();
    w.show(); w.focus();
    return true;
  }
  /** 持ち主の画面へ、drop を受けなかった理由を出させる（落としても何も起きない、を作らない）。reason: 'foreign'（ほかの画面で開いたタブ） */
  const notice = (key, reason) => sendOwner(key, 'pleiad:preview-panel-notice', { reason });
  /**
   * 窓のタブを右パネルへ落とした。そのタブを開いた画面の右パネルだけが受ける（主の画面も、つなぎ先の画面も、⋮「右パネルに入れる」と同じ toPanel）。
   * ほかの画面で開いたタブは受けず、落とした先の画面に理由を出す
   */
  async function dropToPanel(src, id, panelOwner) {
    const tab = src.tabs.find(t => t.id === id);
    if (!tab) return;
    if (ownerOfTab(tab) !== panelOwner) { notice(panelOwner, 'foreign'); return; }
    await toPanel(src, id);
  }
  /** drag 中に光らせる先。右パネルは、そこへ落として受けるとき（タブを開いた画面の右パネル）だけ光らせる */
  function hotFor(d, hit) {
    if (hit?.kind !== 'panel') return hit;
    const tabOwner = d.from === 'panel' ? d.owner : ownerOfTab(d.src?.tabs.find(t => t.id === d.tabId));
    return hit.owner === tabOwner ? hit : null;
  }
  /** 空き地へ落とした: 新しいピン付きの窓をその位置に作って、タブを移す */
  async function spawnFrom(src, id, point) {
    const area = screen.getDisplayNearestPoint(point).workArea;
    const bounds = L.spawnBounds(point, L.DEFAULT_SIZE, area);
    if (src.tabs.length === 1) {
      // 1 枚だけのタブは窓ごと動かす（Chrome と同じ）。ピンを付ける
      src.win.setBounds(bounds);
      setPinned(src, true);
      return;
    }
    const states = await capture(src, src.tabs.find(t => t.id === id)?.kind === 'view' ? [] : [id]);
    const taken = removeTab(src, id, { keep: true });
    if (!taken) return;
    const win = claim({ bounds, pinned: true, owner: ownerWindow(src.parent) ? src.parent : MAIN });
    addTab(win, taken.tab, { state: states[id] ?? null, view: taken.view });
  }

  // ---- タブの drag（ポインター方式。画面の座標を IPC で受け、drop 先をここで決める） ----
  function setHot(next) {
    const same = (a, b) => (a?.id ?? null) === (b?.id ?? null) && (a?.index ?? null) === (b?.index ?? null);
    if (same(drag?.hot, next)) return;
    const before = drag?.hot;
    if (drag) drag.hot = next;
    if (before?.entry) send(before.entry, 'pleiad:preview-hot', { on: false });
    if (next?.entry) send(next.entry, 'pleiad:preview-hot', { on: true, index: next.index });
    if (before?.kind === 'panel' && before.id !== next?.id) sendOwner(before.owner, 'pleiad:preview-panel-hot', { on: false });
    if (next?.kind === 'panel') sendOwner(next.owner, 'pleiad:preview-panel-hot', { on: true });
  }
  const targetFor = point => {
    const hit = L.hitTest(point, targets());
    return hit ? { id: hit.id, kind: hit.kind, owner: hit.owner ?? null, entry: hit.entry ?? null, index: indexIn(hit, point) } : null;
  };
  async function finishDrag(point) {
    const d = drag; drag = null;
    if (!d) return { accepted: false };
    setHot(null);
    const hit = targetFor(point);
    if (d.from === 'panel') {
      const owner = d.owner ?? MAIN;
      if (hit?.kind === 'panel') { if (hit.owner !== owner) notice(owner, 'foreign'); return { accepted: false }; }
      const tab = tabFrom(d.tab, owner);
      if (!tab || !viewOk(tab, owner)) return { accepted: false };
      if (showExistingChrome(tab)) return { accepted: true };
      if (hit?.kind === 'window') { addTab(hit.entry, tab, { index: hit.index }); reveal(hit.entry); return { accepted: true }; }
      const area = screen.getDisplayNearestPoint(point).workArea;
      const entry = claim({ bounds: L.spawnBounds(point, L.DEFAULT_SIZE, area), pinned: true, owner });
      addTab(entry, tab);
      return { accepted: true };
    }
    const src = d.src;
    if (!alive(src)) return { accepted: false };
    if (hit?.kind === 'window' && hit.entry === src) { send(src, 'pleiad:preview-reorder', { id: d.tabId, index: hit.index }); reorder(src, d.tabId, hit.index); }
    else if (hit?.kind === 'window') await moveTabs(src, [d.tabId], hit.entry, hit.index);
    else if (hit?.kind === 'panel') await dropToPanel(src, d.tabId, hit.owner ?? MAIN);
    else await spawnFrom(src, d.tabId, point);
    return { accepted: true };
  }
  function reorder(entry, id, index) {
    const from = entry.tabs.findIndex(t => t.id === id);
    if (from < 0) return;
    const [tab] = entry.tabs.splice(from, 1);
    entry.tabs.splice(Math.min(index > from ? index - 1 : index, entry.tabs.length), 0, tab);
  }

  // ---- 窓ごと動かして別の窓の帯へ重ねる（Chrome と同じ） ----
  function onMove(entry, kind) {
    if (!entry.shown || entry.spare) return;
    const t = now();
    const result = kind === 'will' ? entry.tracker.willMove(t) : entry.tracker.moved(t);
    if (result === 'start') startMerge(entry);
    else if (result === 'release') releaseMerge(entry);
  }
  function startMerge(entry) {
    entry.win.setOpacity?.(0.55);
    stopEvery(entry.poll);
    entry.poll = every(() => {
      if (!alive(entry)) return stopMerge(entry);
      const release = entry.tracker.tick(now());
      const hit = L.hitTest(screen.getCursorScreenPoint(), targets({ skip: entry }).filter(x => x.kind === 'window'));
      const next = hit ? { id: hit.id, entry: hit.entry, index: null } : null;
      if ((entry.mergeHot?.id ?? null) !== (next?.id ?? null)) {
        if (entry.mergeHot) send(entry.mergeHot.entry, 'pleiad:preview-hot', { on: false });
        if (next) send(next.entry, 'pleiad:preview-hot', { on: true, index: null });
        entry.mergeHot = next;
      }
      if (release === 'release') releaseMerge(entry);
    }, L.MERGE_POLL_MS);
  }
  function stopMerge(entry) {
    stopEvery(entry.poll); entry.poll = null;
    if (entry.mergeHot) { send(entry.mergeHot.entry, 'pleiad:preview-hot', { on: false }); entry.mergeHot = null; }
    if (alive(entry)) entry.win.setOpacity?.(1);
  }
  function releaseMerge(entry) {
    const target = entry.mergeHot?.entry;
    stopMerge(entry);
    entry.tracker.cancel();
    if (target && alive(target)) void moveTabs(entry, entry.tabs.map(t => t.id), target, null).catch(error => log('preview merge: ' + error?.message));
  }

  // 隔離の origin のポート（主の画面が caps から知らせる。窓の iframe に入れてよい localhost のポートはこれと主のものだけ）
  let framePorts = [];
  const notePorts = ports => { if (Array.isArray(ports)) framePorts = ports.filter(p => Number.isInteger(p) && p > 0 && p <= 65535).slice(0, 4); };

  // ---- 開く ----
  /**
   * 主の画面・つなぎ先の画面（owner）から。ピン無しは 1 枚だけ（時系列のサムネイルから開く窓）。窓で開く・タブを落として作る窓はピン付き。
   * つなぎ先の画面のタブは 1 つでも通らなければ全部断る（remoteTab）
   */
  /**
   * 主の画面が組んだリモートの画面（view）は、その接続の窓が開いていて、行き先がそのリレーの origin のときだけ（権限の断りはその窓の接続が入れてある。
   * remote-windows.cjs）。主の画面が開く別ホストのページ（L.hostTab）は、行き先を main が決めたのでここでは見ない
   */
  function viewOk(t, owner) {
    if (owner !== MAIN || t.kind !== 'view' || t.hostPage) return true;
    return Boolean(t.hostId) && t.partition === partitionFor(t.hostId) && Boolean(remoteOrigin(t.hostId)) && originOf(t.url) === remoteOrigin(t.hostId);
  }
  function open({ tabs, pinned = false, bounds = null }, owner = MAIN, contexts = null) {
    const raw = (Array.isArray(tabs) ? tabs : []).slice(0, MAX_TABS);
    let all;
    if (owner === MAIN) {
      all = raw.map(t => tabFrom(t, MAIN, contexts));
      if (raw.some((t, i) => isHostPage(t) && !all[i])) return null;
      all = all.filter(Boolean);
      if (all.some(t => !viewOk(t, MAIN))) return null;
    } else {
      all = raw.map(t => tabFrom(t, owner));
      if (all.some(t => !t)) return null;
    }
    if (!all.length) return null;
    // 別の窓にもうある AI のブラウザーのタブ（同じ画面の同じ会話）は、そちらを前に出す（同じ会話の映像は 1 か所だけ）
    const list = [];
    for (const tab of all) if (!showExistingChrome(tab)) list.push(tab);
    if (!list.length) return [...entries.values()].find(e => e.tabs.some(t => all.some(a => a.kind === 'chrome' && isChromeOf(t, ownerOfTab(a), a))))?.id ?? null;
    let entry = !pinned ? [...entries.values()].find(e => !e.pinned && e.shown && alive(e)) : null;
    if (!entry) entry = claim({ bounds, pinned, owner });
    for (const tab of list) {
      // 同じ URL の同じ種類のタブがあればそれを前に出す（AI のブラウザーのタブは会話ごとに別。同じ URL でも増やす）
      const same = tab.kind === 'chrome' ? null : entry.tabs.find(t => t.url === tab.url && t.kind === tab.kind && ownerOfTab(t) === ownerOfTab(tab));
      if (same) { entry.active = same.id; send(entry, 'pleiad:preview-activate', same.id); continue; }
      addTab(entry, tab);
    }
    if (entry.shown) bringForward(entry);
    return entry.id;
  }

  function attach() {
    const win = event => trust.find(event, ['preview']);
    const entryOf = event => { const t = win(event); return t ? entries.get(t.windowId) : null; };
    // 右パネルの口は、手元の主の画面と、登録済みのつなぎ先の画面（ownerOf）から。隔離のポートの知らせは主の画面からだけ受ける
    ipcMain.handle('pleiad:preview-open', (event, request) => {
      const owner = ownerOf(event);
      if (!owner) throw new Error('Invalid sender');
      if (owner === MAIN) notePorts(request?.ports);
      const input = { tabs: request?.tabs, pinned: request?.pinned === true };
      if (owner !== MAIN || !Array.isArray(input.tabs) || !input.tabs.some(isHostPage)) return open(input, owner);
      return hostContexts(input.tabs).then(contexts => (closing ? null : open(input, MAIN, contexts)));
    });
    ipcMain.on('pleiad:preview-panel-strip', (event, rect) => {
      const owner = ownerOf(event);
      if (!owner) return;
      const ok = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
      if (ok) strips.set(owner, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }); else strips.delete(owner);
    });
    // 右パネルのタブを外へ drag する。drag は 1 つの画面から 1 つだけ（ほかの画面の drag には混ぜない）
    ipcMain.on('pleiad:preview-panel-drag', (event, request) => {
      const owner = ownerOf(event);
      if (!owner || !request?.screen) return;
      if (owner === MAIN) notePorts(request.ports);
      if (!drag) drag = { from: 'panel', owner, tab: request.tab, hot: null };
      if (drag.from === 'panel' && drag.owner === owner) setHot(hotFor(drag, targetFor(request.screen)));
    });
    ipcMain.handle('pleiad:preview-panel-drop', (event, request) => {
      const owner = ownerOf(event);
      if (!owner || !request?.screen) return { accepted: false };
      if (owner === MAIN) notePorts(request.ports);
      if (drag?.from === 'panel' && drag.owner !== owner) return { accepted: false };
      if (!drag) drag = { from: 'panel', owner, tab: request.tab, hot: null };
      if (request.cancel) { setHot(null); drag = null; return { accepted: false }; }
      return finishDrag(request.screen);
    });
    // 窓の画面から
    // 窓の画面が立ち上がった（読み直しでも来る）: 先に届かなかった分の状態を送り直す
    ipcMain.on('pleiad:preview-ready', event => {
      const entry = entryOf(event);
      if (!entry) return;
      entry.ready = true;
      send(entry, 'pleiad:preview-pinned', entry.pinned);
      send(entry, 'pleiad:preview-maximized', entry.win.isMaximized?.() === true);
      for (const tab of entry.tabs) send(entry, 'pleiad:preview-add-tab', { tab, state: null, index: null, activate: tab.id === entry.active });
    });
    // 先に作った窓は、中身が描けても出さない（開くときに使う）
    ipcMain.on('pleiad:preview-rendered', event => { const entry = entryOf(event); if (entry && !entry.spare && entry.tabs.length) reveal(entry); });
    ipcMain.on('pleiad:preview-strip', (event, strip) => {
      const entry = entryOf(event);
      const r = strip?.rect;
      if (!entry || !r || ![r.x, r.y, r.width, r.height].every(Number.isFinite)) return;
      entry.strip = { rect: r, tabs: (Array.isArray(strip.tabs) ? strip.tabs : []).filter(t => t?.rect && Number.isFinite(t.rect.x)).slice(0, MAX_TABS) };
    });
    ipcMain.on('pleiad:preview-pane', (event, rect) => {
      const entry = entryOf(event);
      if (!entry || !rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
      entry.pane = rect;
      layoutViews(entry);
    });
    ipcMain.on('pleiad:preview-active', (event, id) => {
      const entry = entryOf(event);
      if (!entry || !entry.tabs.some(t => t.id === id)) return;
      entry.active = id; layoutViews(entry);
    });
    ipcMain.on('pleiad:preview-tab-info', (event, info) => {
      const entry = entryOf(event);
      const tab = entry?.tabs.find(t => t.id === info?.id);
      if (!tab) return;
      if (typeof info.title === 'string') tab.title = info.title.slice(0, 200);
      if (typeof info.url === 'string' && /^https?:\/\//i.test(info.url) && tab.kind === 'frame') tab.url = info.url;
    });
    ipcMain.on('pleiad:preview-tab-closed', (event, id) => {
      const entry = entryOf(event);
      if (!entry) return;
      const taken = removeTab(entry, id, { notify: false });
      if (taken?.tab.kind === 'chrome') returnChrome(taken.tab);   // ✕ は窓から外すだけ。会話の Chrome は閉じず右パネルへ戻す
      if (!entry.tabs.length && !entry.spare) entry.win.close();
    });
    ipcMain.on('pleiad:preview-pin', (event, pinned) => { const entry = entryOf(event); if (entry) setPinned(entry, pinned === true); });
    ipcMain.on('pleiad:preview-to-panel', (event, id) => { const entry = entryOf(event); if (entry) void toPanel(entry, id); });
    ipcMain.on('pleiad:preview-close', event => { entryOf(event)?.win.close(); });
    // 中の画面（共通のプレビューの最大化・ヘッダーの二度押し）から。OS の最大化と同じ状態を反転する
    ipcMain.on('pleiad:preview-maximize', event => {
      const entry = entryOf(event);
      if (!entry || !alive(entry)) return;
      if (entry.win.isMaximized?.()) entry.win.unmaximize?.(); else entry.win.maximize?.();
    });
    ipcMain.on('pleiad:preview-captured', (event, reply) => {
      if (!win(event)) return;
      requests.get(reply?.reqId)?.(reply?.states);
    });
    // 窓の中のページの頼み。窓 → 主の画面（検査はそこで、右パネルと同じ pageRequestOf）。返事・メニューは主の画面 → 窓
    // メニューの選択は、そのメニューを出した画面へ（つなぎ先のメニューは main が付けた印で見分ける。ほかは主の画面）
    ipcMain.on('pleiad:preview-page', (event, message) => {
      const entry = entryOf(event);
      const relayed = entry && L.pageMessage(message, entry);
      if (!relayed) return;
      const remoteMenu = relayed.kind === 'menu-pick' ? entry.menus.get(relayed.menuId) : null;
      if (remoteMenu) {
        entry.menus.delete(relayed.menuId);
        sendOwner(remoteMenu.owner, 'pleiad:preview-page-request', { windowId: entry.id, kind: 'menu-pick', menuId: remoteMenu.menuId, index: relayed.index });
        return;
      }
      main()?.webContents.send('pleiad:preview-page-request', { windowId: entry.id, ...relayed });
    });
    // 返事・メニュー: その頼みを受けた画面（タブの持ち主）からだけ。view のタブへの返事は、その view のページへ
    ipcMain.on('pleiad:preview-page-reply', (event, reply) => {
      const owner = ownerOf(event);
      let entry = owner ? entries.get(reply?.windowId) : null;
      // view のタブへの返事: 頼みの後にタブを別の窓へ移していたら、そのタブが今いる窓で探す（view は読み直さずに付け替えるので、ページは返事を待ったまま）。
      // iframe のタブは移すと読み直すので、元の窓のほかへは送らない
      const tabId = reply?.message?.kind === 'reply' ? reply.message.tabId : null;
      if (owner && typeof tabId === 'string' && !entry?.tabs.some(t => t.id === tabId)) {
        const found = tabWithId(tabId, t => t.kind === 'view' && ownerOfTab(t) === owner);
        if (found) entry = found.entry;
      }
      if (!entry) return;
      const message = L.pageReply(reply.message, entry);
      if (!message) return;
      if (message.kind === 'reply') {
        const tab = entry.tabs.find(t => t.id === message.tabId);
        if (!tab || ownerOfTab(tab) !== owner) return;
        if (tab.kind !== 'view') { send(entry, 'pleiad:preview-page-reply', message); return; }
        const contents = entry.views.get(tab.id)?.webContents;
        if (contents && !contents.isDestroyed?.()) contents.send('pleiad:preview-view-result', L.viewResult(message));
        return;
      }
      if (owner === MAIN) { send(entry, 'pleiad:preview-page-reply', message); return; }
      // つなぎ先のメニューは、その画面へ送った file-menu の頼みの数だけ。窓の中の印は main が付け直す（主の画面のメニューの印と混ざらない）
      const asks = entry.menuAsks.get(owner) ?? 0;
      if (asks <= 0) return;
      entry.menuAsks.set(owner, asks - 1);
      const menuId = 'r' + randomUUID();
      entry.menus.set(menuId, { owner, menuId: message.menuId });
      while (entry.menus.size > MENUS_MAX) entry.menus.delete(entry.menus.keys().next().value);
      send(entry, 'pleiad:preview-page-reply', { ...message, menuId });
    });
    // 窓の view（つなぎ先のファイルのページ）の頼み。送り元はその窓の view の本体フレームで、今のページがそのホストのプロキシの origin のときだけ。
    // そのタブを開いた画面へ渡す（ほかの画面へは渡さない）。会話はページの URL から main が取る
    const viewCounts = new WeakMap();
    const viewOf = contents => {
      for (const entry of entries.values()) {
        if (!alive(entry)) continue;
        for (const [id, view] of entry.views) if (view.webContents === contents) return { entry, tab: entry.tabs.find(t => t.id === id) };
      }
      return null;
    };
    const viewRateOk = contents => {
      const t = now(), c = viewCounts.get(contents);
      if (!c || t - c.since >= VIEW_REQUESTS_WINDOW_MS) { viewCounts.set(contents, { since: t, count: 1 }); return true; }
      return ++c.count <= VIEW_REQUESTS_MAX;
    };
    ipcMain.on('pleiad:preview-view-page', (event, raw) => {
      const found = event?.sender ? viewOf(event.sender) : null;
      const tab = found?.tab, owner = ownerOfTab(tab);
      if (!tab || tab.kind !== 'view' || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
      // 主の画面が開いたタブは、そのホストの接続の記録と合うときだけ。どのホストの頼みかを main が付け、主の画面がそのホストの会話として扱う
      const ctx = owner === MAIN ? (tab.hostPage ? hostPages.context(tab.hostId) : null) : remoteContext(owner), url = event.senderFrame.url;
      if (!ctx || originOf(url) !== ctx.origin || !viewRateOk(event.sender)) return;
      const relayed = L.viewPageRequest(raw, { tabId: tab.id, url, pane: found.entry.pane });
      const target = relayed && ownerWindow(owner);
      if (!target) return;
      if (relayed.request.type === 'file-menu') found.entry.menuAsks.set(owner, Math.min(MENUS_MAX, (found.entry.menuAsks.get(owner) ?? 0) + 1));
      sendOwner(owner, 'pleiad:preview-page-request', { windowId: found.entry.id, ...relayed, ...(owner === MAIN ? { hostId: tab.hostId } : {}) });
    });
    // 主の画面から開いた別ホストのページと、主の画面の間のコメント類の写し合い（desktop/preview-view-preload.cjs・web/host-page-frame.mjs）。
    // 同じホストの view どうしは自分たちの BroadcastChannel で届くので、ホストごとに 1 つの view だけを通す（2 つ通すと知らせが回り続ける）
    const carriers = new Map();   // hostId -> 通している view の webContents
    const carries = (contents, hostId) => {
      const tab = contents && !contents.isDestroyed?.() ? viewOf(contents)?.tab : null, ctx = tab?.hostPage && tab.hostId === hostId ? hostPages.context(hostId) : null;
      return Boolean(ctx) && originOf(contents.getURL()) === ctx.origin;
    };
    const carrierOf = hostId => {
      const now = carriers.get(hostId);
      if (carries(now, hostId)) return now;
      for (const entry of entries.values()) if (alive(entry)) for (const view of entry.views.values()) if (carries(view.webContents, hostId)) { carriers.set(hostId, view.webContents); return view.webContents; }
      carriers.delete(hostId);
      return null;
    };
    ipcMain.on('pleiad:preview-view-channel', (event, message) => {
      const tab = event?.sender ? viewOf(event.sender)?.tab : null;
      if (!tab?.hostPage || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || carrierOf(tab.hostId) !== event.sender) return;
      if (typeof message?.channel === 'string') sendOwner(MAIN, 'pleiad:preview-host-channel', { hostId: tab.hostId, channel: message.channel, data: message.data });
    });
    ipcMain.on('pleiad:preview-host-channel', (event, message) => {
      if (ownerOf(event) !== MAIN) return;
      if (message?.hostId === undefined) {   // 主の画面が読み込まれた。開いたままの窓があるホストを知らせる
        for (const hostId of new Set([...entries.values()].flatMap(entry => entry.tabs.filter(tab => tab.hostPage).map(tab => tab.hostId)))) {
          if (carrierOf(hostId)) sendOwner(MAIN, 'pleiad:preview-host-channel', { hostId, channel: 'pleiad.preview', data: { type: 'session-wanted' } });
        }
        return;
      }
      carrierOf(message.hostId)?.send('pleiad:preview-view-channel', { channel: message.channel, data: message.data });
    });
    // 窓の画面がメニューを出した・閉じた（view を隠す・戻す）
    ipcMain.on('pleiad:preview-overlay', (event, on) => {
      const entry = entryOf(event);
      if (!entry) return;
      entry.overlay = on === true;
      layoutViews(entry);
    });
    // AI のブラウザーのタブ。窓 → そのタブを開いた画面（映し始める・届いた印・入力・行き先・引き継ぐ・AI に戻す）。
    // 行き先の画面と会話の印は、窓の言い分でなく main が持つそのタブの記録（持ち主・sessionId）
    ipcMain.on('pleiad:preview-chrome', (event, message) => {
      const entry = entryOf(event);
      const relayed = entry && L.chromeRequest(message, entry);
      const tab = relayed ? entry.tabs.find(t => t.id === relayed.tabId) : null;
      if (tab) sendOwner(ownerOfTab(tab), 'pleiad:preview-chrome-request', { windowId: entry.id, ...relayed });
    });
    // 以下の 4 つは、主の画面か登録済みのつなぎ先の画面（ownerOf）から。触れるのは、その画面が開いた AI のブラウザーのタブだけ
    // 画面 → 窓（映像の 1 枚・状態・札・返事）。その画面のその会話のタブを持つ窓へだけ
    ipcMain.on('pleiad:preview-chrome-send', (event, request) => {
      const owner = ownerOf(event);
      const found = owner && typeof request?.sessionId === 'string' ? chromeTabOf(owner, request) : null;
      const message = found && L.chromeMessage(request.message);
      if (message) send(found.entry, 'pleiad:preview-chrome', { tabId: found.tab.id, message });
    });
    // 右パネルがその会話の映像を開き直した: 窓のタブを外す（移動なので、右パネルへの知らせは送らない）
    ipcMain.on('pleiad:preview-chrome-drop', (event, request) => {
      const owner = ownerOf(event);
      const found = owner && typeof request?.sessionId === 'string' ? chromeTabOf(owner, request) : null;
      if (!found) return;
      removeTab(found.entry, found.tab.id);
      if (!found.entry.tabs.length) found.entry.win.close();
    });
    // 画面が読み直した: その画面が開いた窓の AI のブラウザーのタブに映し直してもらう（中継の記録はその画面にしか無い）
    ipcMain.on('pleiad:preview-chrome-sync', event => {
      const owner = ownerOf(event);
      if (!owner) return;
      for (const entry of entries.values()) for (const tab of entry.tabs) if (tab.kind === 'chrome' && ownerOfTab(tab) === owner) send(entry, 'pleiad:preview-chrome', { tabId: tab.id, message: { type: 'restart' } });
    });
    // 画面が読み直した: その画面が開いて窓に残っている AI のブラウザーのタブの会話を返す（新しい中継が先に持っておく）
    ipcMain.handle('pleiad:preview-chrome-held', event => {
      const owner = ownerOf(event);
      if (!owner) return [];
      const ids = [];
      for (const entry of entries.values()) {
        if (!alive(entry)) continue;
        for (const tab of entry.tabs) if (tab.kind === 'chrome' && ownerOfTab(tab) === owner && typeof tab.sessionId === 'string' && tab.sessionId) {
          ids.push(tab.hostId ? { hostId: tab.hostId, sessionId: tab.sessionId } : tab.sessionId);
        }
      }
      return ids;
    });
    // 画面が立ち上がった・つなぎ直した: その画面が開いた窓のタブの会話の一覧を返す（変わったときは pleiad:preview-sessions で知らせる）。
    // 主の画面・ほかのつなぎ先の画面が開いたタブの会話は返さない
    ipcMain.handle('pleiad:preview-sessions', event => {
      const owner = ownerOf(event);
      return owner ? tabSessions(owner) : [];
    });
    ipcMain.on('pleiad:preview-title-bar', (event, colors) => {
      const entry = entryOf(event);
      const hex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
      if (!entry || platform === 'darwin' || !hex(colors?.color) || !hex(colors?.symbolColor)) return;
      entry.win.setTitleBarOverlay?.({ color: colors.color, symbolColor: colors.symbolColor, height: L.STRIP_HEIGHT });
    });
    ipcMain.on('pleiad:preview-drag', (event, request) => {
      const entry = entryOf(event);
      if (!entry || !request?.screen || ![request.screen.x, request.screen.y].every(Number.isFinite)) return;
      const phase = request.phase;
      if (phase === 'start') { drag = { from: 'window', src: entry, tabId: request.tabId, hot: null }; return; }
      if (!drag || drag.src !== entry || drag.tabId !== request.tabId) return;
      if (phase === 'move') setHot(hotFor(drag, targetFor(request.screen)));
      else if (phase === 'cancel') { setHot(null); drag = null; }
      else if (phase === 'end') void finishDrag(request.screen).catch(error => log('preview drop: ' + error?.message));
    });
  }

  function start() { ensureSpare(); }
  /** 出ている窓を前に出す。持ち主の窓と一緒に隠していた窓も、ここで開くなら出す（持ち主の窓が戻るのを待たない） */
  function bringForward(entry) {
    if (entry.hiddenWith) { entry.hiddenWith = null; entry.win.show(); }
    if (entry.win.isMinimized()) entry.win.restore();
    entry.win.focus();
  }
  /**
   * 持ち主の窓（主の窓か、つなぎ先の窓）が前に来た。drop 先の順（order）でその窓を前へ出す。
   * Mac はピンの窓を持ち主の窓の子にしない（setPinned）ので、その窓を親にするはずのピンの窓をその上へ戻す
   * （前に出した順を保つ。フォーカスは持ち主の窓のまま）。戻した窓は order でも同じ順で持ち主の窓の前に置く
   * （drop 先の判定と窓ごとの結合が、見た目で手前の窓を選ぶように）。Windows は OS が親子で前に出す
   */
  function ownerFocused(key) {
    const raised = [];
    if (!L.pinsAsChild(platform)) for (const id of [...order].reverse()) {
      const entry = entries.get(id);
      if (entry?.pinned && entry.parent === key && visible(entry)) { entry.win.moveTop?.(); raised.push(id); }
    }
    bump(key);
    for (const id of raised) bump(id); // 最後に戻した窓が先頭（見た目と同じ）
  }
  function mainFocused() { ownerFocused(MAIN); }
  /**
   * 持ち主の窓を最小化した・隠した（Mac だけ）。Mac はピンの窓を子にしない（setPinned）ので、OS は一緒に隠さない。
   * その窓のピンの窓のうち出ているものを隠し、hiddenWith に印を付ける（戻すのは印のある窓だけ）。Windows・Linux は OS が親子で隠す
   */
  function ownerHidden(key) {
    if (L.pinsAsChild(platform)) return;
    for (const entry of entries.values()) {
      if (!entry.pinned || entry.parent !== key || entry.spare || !visible(entry) || !entry.win.isVisible()) continue;
      entry.hiddenWith = key;
      entry.win.hide();
    }
  }
  /**
   * 持ち主の窓が戻った（restore・show）。持ち主の窓がまだ隠れていれば待つ。一緒に隠した窓のうち、今も出す窓（閉じていない・ピンのまま・
   * 同じ持ち主・タブがある）だけを、フォーカスを取らずに奥から出し、ownerFocused で持ち主の窓の前と drop 先の順を合わせる
   */
  function ownerShown(key) {
    if (L.pinsAsChild(platform)) return;
    const w = ownerWindow(key);
    if (!w || !w.isVisible() || w.isMinimized()) return;
    const back = [...entries.values()].filter(entry => entry.hiddenWith === key);
    if (!back.length) return;
    const rank = entry => { const i = order.indexOf(entry.id); return i < 0 ? order.length : i; };
    back.sort((a, b) => rank(b) - rank(a));   // 奥から出す（最後に出した窓がいちばん前）
    for (const entry of back) {
      entry.hiddenWith = null;
      if (!alive(entry) || !entry.shown || entry.spare || !entry.pinned || entry.parent !== key || !entry.tabs.length) continue;
      entry.win.showInactive();
    }
    ownerFocused(key);
  }
  function mainHidden() { ownerHidden(MAIN); }
  function mainShown() { ownerShown(MAIN); }
  function reconnect() {
    for (const entry of entries.values()) {
      if (!alive(entry)) continue;
      entry.ready = false;
      trust.update(entry.win, { origin: origin() });
      entry.win.webContents.loadURL(pageUrl()).catch(() => entry.win.close());
    }
  }
  function closeAll() {
    closing = true;
    cancel(spareTimer);
    for (const entry of [...entries.values()]) { if (alive(entry)) entry.win.destroy(); }
  }

  return { attach, start, mainFocused, mainHidden, mainShown, reconnect, closeAll, open, showsHost, dropHost, entries, _internals: { targets, finishDrag, moveTabs, setPinned, claim, removeTab, addTab, reveal, create } };
}

module.exports = { createPreviewWindows, PAGE };
