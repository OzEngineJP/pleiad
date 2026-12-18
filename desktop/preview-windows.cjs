'use strict';
// プレビューの OS の窓（docs/specs/desktop.md）。main プロセスで動く。
// 1 枚の窓に複数のタブ。窓どうし・窓と右パネルの間でタブを移し、窓ごと別の窓の帯へ重ねるとタブをまとめる。
// 窓は BrowserWindow（window.open は親を止めるので使わない）。隠した窓を常に 1 枚先に作っておき（prewarm）、開くときに使う。
// 半分への寄せ・最大化・スナップは OS に任せる（窓の option に resizable/maximizable/thickFrame を書かない。desktop/preview-windows-logic.cjs）。
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { originOf } = require('./window-trust.cjs');
const { placeBeside } = require('./panel-window.cjs');
const L = require('./preview-windows-logic.cjs');

const PAGE = '/preview-window.html';
const CAPTURE_TIMEOUT_MS = 700;
const SHOW_FALLBACK_MS = 1500;
const MAX_TABS = 40;

function createPreviewWindows(deps) {
  const { BrowserWindow, WebContentsView, screen, ipcMain, nativeTheme, trust, session, getMain, origin, external, icon,
    platform = process.platform, log = () => {}, remoteOrigin = () => null, partitionFor = () => null,
    setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout,
    setInterval: every = setInterval, clearInterval: stopEvery = clearInterval, now = Date.now } = deps;
  const entries = new Map();   // id -> entry
  const order = [];            // 前に出した順（先頭が最近）。窓の id と、主の窓を表す 'main'
  let spare = null, spareTimer = null, panelStrip = null, drag = null, closing = false;
  const requests = new Map();  // reqId -> resolve（窓の画面から状態を取る）

  const dark = () => Boolean(nativeTheme?.shouldUseDarkColors);
  const main = () => { const w = getMain(); return w && !w.isDestroyed() ? w : null; };
  const alive = entry => entry && !entry.win.isDestroyed();
  const pageUrl = () => origin() + PAGE;
  const bump = id => { const i = order.indexOf(id); if (i >= 0) order.splice(i, 1); order.unshift(id); };
  const send = (entry, channel, payload) => { if (alive(entry) && !entry.win.webContents.isDestroyed()) entry.win.webContents.send(channel, payload); };
  const visible = entry => alive(entry) && entry.shown && !entry.win.isMinimized();

  // ---- 画面の座標 ----
  function screenRect(entry, rect) {
    const b = entry.win.getContentBounds();
    return { x: b.x + rect.x, y: b.y + rect.y, width: rect.width, height: rect.height };
  }
  function panelRect() {
    const w = main();
    if (!w || !panelStrip || !w.isVisible() || w.isMinimized()) return null;
    const b = w.getContentBounds();
    const z = w.webContents.getZoomFactor?.() ?? 1;
    return { x: b.x + panelStrip.x * z, y: b.y + panelStrip.y * z, width: panelStrip.width * z, height: panelStrip.height * z };
  }
  /** drop 先の表。前に出ている順。ピンの窓は主の窓の前に出るので先 */
  function targets({ skip = null } = {}) {
    const list = [];
    const ids = [...order];
    const pinned = ids.filter(id => entries.get(id)?.pinned), rest = ids.filter(id => !pinned.includes(id));
    for (const id of [...pinned, ...rest]) {
      if (id === 'main') { list.push({ id: 'panel', kind: 'panel', rect: panelRect() }); continue; }
      const entry = entries.get(id);
      if (!visible(entry) || entry === skip || !entry.strip) continue;
      list.push({ id, kind: 'window', rect: screenRect(entry, entry.strip.rect), entry });
    }
    if (!list.some(t => t.kind === 'panel')) list.push({ id: 'panel', kind: 'panel', rect: panelRect() });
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
    const entry = { id, win, pinned: false, tabs: [], strip: null, pane: null, active: null, shown: false, tracker: L.createMoveTracker({ platform }),
      views: new Map(), hot: null, poll: null, quietPoll: null, mergeHot: null, showTimer: null };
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
      // AI のブラウザーのタブは会話に 1 つ。窓を閉じたら右パネルへ戻す（閉じると見られなくなるので。アプリを終えるときは戻さない）
      if (!closing) for (const tab of entry.tabs) if (tab.kind === 'chrome') returnChrome(tab);
      for (const v of entry.views.values()) { try { v.webContents.close(); } catch { /* すでに無い */ } }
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

  /** ピン = 主の窓の親にする。Windows は owned window になり、主の窓の前だけに出て他のアプリの前には出ない。ピン無しは親なし（主の窓を押せば後ろへ回る）。
   *  Mac は親にしない（子の窓は別の画面へ動かすと消える。L.pinsAsChild）。主の窓の前に保つのは mainFocused */
  function setPinned(entry, pinned) {
    if (!alive(entry)) return;
    const child = L.pinsAsChild(platform);
    if (pinned) {
      const w = main();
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
  /** 隠して先に作った窓を取る。無ければ今作る。取ったら次の 1 枚を裏で作る */
  function claim({ bounds, pinned }) {
    let entry = spare && alive(spare) ? spare : null;
    spare = null;
    if (entry) {
      entry.spare = false;
      if (bounds) entry.win.setBounds(bounds);
      else entry.win.setBounds(placeBeside(main()?.getBounds() ?? entry.win.getBounds(), screen.getDisplayMatching(main()?.getBounds() ?? entry.win.getBounds()).workArea, L.DEFAULT_SIZE));
    } else entry = create({ bounds });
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
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const base = originOf(tab.url);
    view.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url) && originOf(url) !== base) { try { external(url); } catch { /* 無視 */ } } return { action: 'deny' }; });
    view.webContents.on('will-navigate', (event, url) => { if (originOf(url) !== base) event.preventDefault(); });
    entry.views.set(tab.id, view);
    entry.win.contentView.addChildView(view);
    view.webContents.loadURL(tab.url).catch(() => {});
    return view;
  }
  function layoutViews(entry) {
    if (!alive(entry)) return;
    for (const [id, view] of entry.views) {
      const on = entry.active === id && entry.pane;
      view.setVisible(Boolean(on));
      if (on) view.setBounds({ x: Math.round(entry.pane.x), y: Math.round(entry.pane.y), width: Math.round(entry.pane.width), height: Math.round(entry.pane.height) });
    }
  }

  // ---- AI のブラウザーのタブ（kind: 'chrome'）。映像は主の画面が中継する（右パネルとの行き来は移動。同じ会話の映像は 1 か所だけ） ----
  function chromeTabOf(sessionId) {
    for (const entry of entries.values()) {
      const tab = alive(entry) ? entry.tabs.find(t => t.kind === 'chrome' && t.sessionId === sessionId) : null;
      if (tab) return { entry, tab };
    }
    return null;
  }
  /** 窓から外れた AI のブラウザーのタブを、右パネルへ戻す（主の窓は前に出さない） */
  function returnChrome(tab) {
    main()?.webContents.send('pleiad:preview-receive', { url: tab.url, title: tab.title, sessionId: tab.sessionId, kind: 'chrome' });
  }
  /** 同じ会話の AI のブラウザーのタブが別の窓にもうあれば、それを前に出す（2 つ目は作らない）。出したら true */
  function showExistingChrome(tab) {
    if (tab.kind !== 'chrome') return false;
    const found = chromeTabOf(tab.sessionId);
    if (!found) return false;
    found.entry.active = found.tab.id;
    send(found.entry, 'pleiad:preview-activate', found.tab.id);
    layoutViews(found.entry);
    reveal(found.entry);
    if (found.entry.win.isMinimized()) found.entry.win.restore();
    found.entry.win.focus();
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
  function removeTab(entry, id, { notify = true } = {}) {
    const i = entry.tabs.findIndex(t => t.id === id);
    if (i < 0) return null;
    const [tab] = entry.tabs.splice(i, 1);
    const view = entry.views.get(id) ?? null;
    if (view) { entry.views.delete(id); try { entry.win.contentView.removeChildView(view); } catch { /* 外れている */ } }
    if (entry.active === id) entry.active = entry.tabs[Math.min(i, entry.tabs.length - 1)]?.id ?? null;
    if (notify && entry.ready) send(entry, 'pleiad:preview-remove-tab', id);
    layoutViews(entry);
    sessionsChanged();
    return { tab, view };
  }

  // ---- 窓のタブの会話。主の画面がサーバーの windows の枠（watchSession の slot: 'windows'）に宣言する ----
  // 窓の中のページの頼み（pageOpen など）は主の画面の接続から届く。主の画面が別の会話へ移っても、窓のタブの会話は開けるようにする
  let sessionsSent = '[]', sessionsQueued = false;
  function tabSessions() {
    const ids = new Set();
    for (const entry of entries.values()) {
      if (!alive(entry)) continue;
      for (const tab of entry.tabs) if (typeof tab.sessionId === 'string' && tab.sessionId) ids.add(tab.sessionId);
    }
    return [...ids].sort();
  }
  /** タブの出し入れ・窓を閉じた後に、一覧が変わっていれば主の画面へ知らせる。窓から窓へ移す途中の出し入れは 1 回にまとめる */
  function sessionsChanged() {
    if (sessionsQueued) return;
    sessionsQueued = true;
    queueMicrotask(() => {
      sessionsQueued = false;
      const list = tabSessions(), key = JSON.stringify(list);
      if (key === sessionsSent) return;
      sessionsSent = key;
      main()?.webContents.send('pleiad:preview-sessions', list);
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
      const taken = removeTab(src, id);
      if (!taken) continue;
      addTab(dst, taken.tab, { state: states[id] ?? null, index: at, view: taken.view });
      if (at !== null) at++;
    }
    reveal(dst);
    if (!src.tabs.length) src.win.close();
    return true;
  }
  async function toPanel(src, id) {
    const w = main();
    if (!w || !alive(src)) return false;
    const [tab] = [src.tabs.find(t => t.id === id)].filter(Boolean);
    if (!tab) return false;
    removeTab(src, id);
    if (!src.tabs.length) src.win.close();
    else if (tab.kind === 'view') { /* 付け替えずに閉じる（リモートの画面は右パネルでは映せない） */ }
    w.webContents.send('pleiad:preview-receive', { url: tab.url, title: tab.title, sessionId: tab.sessionId ?? null, kind: tab.kind });
    if (w.isMinimized()) w.restore();
    w.show(); w.focus();
    return true;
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
    const taken = removeTab(src, id);
    if (!taken) return;
    const win = claim({ bounds, pinned: true });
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
    if (before?.id === 'panel' && next?.id !== 'panel') main()?.webContents.send('pleiad:preview-panel-hot', { on: false });
    if (next?.id === 'panel') main()?.webContents.send('pleiad:preview-panel-hot', { on: true });
  }
  const targetFor = point => {
    const hit = L.hitTest(point, targets());
    return hit ? { id: hit.id, kind: hit.kind, entry: hit.entry ?? null, index: indexIn(hit, point) } : null;
  };
  async function finishDrag(point) {
    const d = drag; drag = null;
    if (!d) return { accepted: false };
    setHot(null);
    const hit = targetFor(point);
    if (d.from === 'panel') {
      if (hit?.kind === 'panel') return { accepted: false };
      const tab = L.sanitizeTab(d.tab, { origin: originOf(origin()), ports: framePorts });
      if (!tab) return { accepted: false };
      if (showExistingChrome(tab)) return { accepted: true };
      if (hit?.kind === 'window') { addTab(hit.entry, tab, { index: hit.index }); reveal(hit.entry); return { accepted: true }; }
      const area = screen.getDisplayNearestPoint(point).workArea;
      const entry = claim({ bounds: L.spawnBounds(point, L.DEFAULT_SIZE, area), pinned: true });
      addTab(entry, tab);
      return { accepted: true };
    }
    const src = d.src;
    if (!alive(src)) return { accepted: false };
    if (hit?.kind === 'window' && hit.entry === src) { send(src, 'pleiad:preview-reorder', { id: d.tabId, index: hit.index }); reorder(src, d.tabId, hit.index); }
    else if (hit?.kind === 'window') await moveTabs(src, [d.tabId], hit.entry, hit.index);
    else if (hit?.kind === 'panel') await toPanel(src, d.tabId);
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
  /** 主の画面から。ピン無しは 1 枚だけ（時系列のサムネイルから開く窓）。窓で開く・タブを落として作る窓はピン付き */
  function open({ tabs, pinned = false, bounds = null }) {
    const all = (Array.isArray(tabs) ? tabs : []).map(t => L.sanitizeTab(t, { origin: originOf(origin()), ports: framePorts })).filter(Boolean);
    // リモートの画面（view）は、その接続の窓が開いていて、行き先がそのリレーの origin のときだけ。権限の断りはその窓の接続が入れてある（remote-windows.cjs）
    const viewOk = t => Boolean(t.hostId) && t.partition === partitionFor(t.hostId) && Boolean(remoteOrigin(t.hostId)) && originOf(t.url) === remoteOrigin(t.hostId);
    if (!all.length || all.some(t => t.kind === 'view' && !viewOk(t))) return null;
    // 別の窓にもうある AI のブラウザーのタブは、そちらを前に出す（同じ会話の映像は 1 か所だけ）
    const list = [];
    for (const tab of all) if (!showExistingChrome(tab)) list.push(tab);
    if (!list.length) return [...entries.values()].find(e => e.tabs.some(t => t.kind === 'chrome' && all.some(a => a.sessionId === t.sessionId)))?.id ?? null;
    let entry = !pinned ? [...entries.values()].find(e => !e.pinned && e.shown && alive(e)) : null;
    if (!entry) entry = claim({ bounds, pinned });
    for (const tab of list) {
      // 同じ URL の同じ種類のタブがあればそれを前に出す（AI のブラウザーのタブは会話ごとに別。同じ URL でも増やす）
      const same = tab.kind === 'chrome' ? null : entry.tabs.find(t => t.url === tab.url && t.kind === tab.kind);
      if (same) { entry.active = same.id; send(entry, 'pleiad:preview-activate', same.id); continue; }
      addTab(entry, tab);
    }
    if (entry.shown) { if (entry.win.isMinimized()) entry.win.restore(); entry.win.focus(); }
    return entry.id;
  }

  function attach() {
    const win = event => trust.find(event, ['preview']);
    const local = event => trust.find(event, ['local']);
    const entryOf = event => { const t = win(event); return t ? entries.get(t.windowId) : null; };
    ipcMain.handle('pleiad:preview-open', (event, request) => {
      if (!local(event)) throw new Error('Invalid sender');
      notePorts(request?.ports);
      return open({ tabs: request?.tabs, pinned: request?.pinned === true });
    });
    ipcMain.on('pleiad:preview-panel-strip', (event, rect) => {
      if (!local(event)) return;
      const ok = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
      panelStrip = ok ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    });
    // 右パネルのタブを外へ drag する
    ipcMain.on('pleiad:preview-panel-drag', (event, request) => {
      if (!local(event) || !request?.screen) return;
      notePorts(request.ports);
      if (!drag) drag = { from: 'panel', tab: request.tab, hot: null };
      if (drag.from === 'panel') setHot(targetFor(request.screen));
    });
    ipcMain.handle('pleiad:preview-panel-drop', (event, request) => {
      if (!local(event) || !request?.screen) return { accepted: false };
      notePorts(request.ports);
      if (!drag) drag = { from: 'panel', tab: request.tab, hot: null };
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
    ipcMain.on('pleiad:preview-page', (event, message) => {
      const entry = entryOf(event);
      const relayed = entry && L.pageMessage(message, entry);
      if (relayed) main()?.webContents.send('pleiad:preview-page-request', { windowId: entry.id, ...relayed });
    });
    ipcMain.on('pleiad:preview-page-reply', (event, reply) => {
      if (!local(event)) return;
      const entry = entries.get(reply?.windowId);
      const message = entry && L.pageReply(reply.message, entry);
      if (message) send(entry, 'pleiad:preview-page-reply', message);
    });
    // AI のブラウザーのタブ。窓 → 主の画面（映し始める・届いた印・入力・行き先・引き継ぐ・AI に戻す）。会話の印は main の記録
    ipcMain.on('pleiad:preview-chrome', (event, message) => {
      const entry = entryOf(event);
      const relayed = entry && L.chromeRequest(message, entry);
      if (relayed) main()?.webContents.send('pleiad:preview-chrome-request', { windowId: entry.id, ...relayed });
    });
    // 主の画面 → 窓（映像の 1 枚・状態・札・返事）。その会話のタブを持つ窓へだけ
    ipcMain.on('pleiad:preview-chrome-send', (event, request) => {
      if (!local(event)) return;
      const found = typeof request?.sessionId === 'string' ? chromeTabOf(request.sessionId) : null;
      const message = found && L.chromeMessage(request.message);
      if (message) send(found.entry, 'pleiad:preview-chrome', { tabId: found.tab.id, message });
    });
    // 右パネルがその会話の映像を開き直した: 窓のタブを外す（移動なので、右パネルへの知らせは送らない）
    ipcMain.on('pleiad:preview-chrome-drop', (event, request) => {
      if (!local(event)) return;
      const found = typeof request?.sessionId === 'string' ? chromeTabOf(request.sessionId) : null;
      if (!found) return;
      removeTab(found.entry, found.tab.id);
      if (!found.entry.tabs.length) found.entry.win.close();
    });
    // 主の画面が読み直した: 窓の AI のブラウザーのタブに映し直してもらう（中継の記録は主の画面にしか無い）
    ipcMain.on('pleiad:preview-chrome-sync', event => {
      if (!local(event)) return;
      for (const entry of entries.values()) for (const tab of entry.tabs) if (tab.kind === 'chrome') send(entry, 'pleiad:preview-chrome', { tabId: tab.id, message: { type: 'restart' } });
    });
    // 主の画面が読み直した: 窓に残っている AI のブラウザーのタブの会話を返す（新しい中継が先に持っておく）
    ipcMain.handle('pleiad:preview-chrome-held', event => {
      if (!local(event)) return [];
      const ids = [];
      for (const entry of entries.values()) {
        if (!alive(entry)) continue;
        for (const tab of entry.tabs) if (tab.kind === 'chrome' && typeof tab.sessionId === 'string' && tab.sessionId && !ids.includes(tab.sessionId)) ids.push(tab.sessionId);
      }
      return ids;
    });
    // 主の画面が立ち上がった・つなぎ直した: 窓のタブの会話の一覧を返す（変わったときは pleiad:preview-sessions で知らせる）
    ipcMain.handle('pleiad:preview-sessions', event => local(event) ? tabSessions() : []);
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
      if (phase === 'move') setHot(targetFor(request.screen));
      else if (phase === 'cancel') { setHot(null); drag = null; }
      else if (phase === 'end') void finishDrag(request.screen).catch(error => log('preview drop: ' + error?.message));
    });
  }

  function start() { ensureSpare(); }
  function mainFocused() {
    // Mac はピンの窓を主の窓の子にしない（setPinned）。主の窓が前に来たら、ピンの窓をその上へ戻す（前に出した順を保つ。フォーカスは主のまま）
    if (!L.pinsAsChild(platform)) {
      for (const id of [...order].reverse()) {
        const entry = entries.get(id);
        if (entry?.pinned && visible(entry)) entry.win.moveTop?.();
      }
    }
    bump('main');
  }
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

  return { attach, start, mainFocused, reconnect, closeAll, open, entries, _internals: { targets, finishDrag, moveTabs, setPinned, claim, removeTab, addTab, reveal, create } };
}

module.exports = { createPreviewWindows, PAGE };
