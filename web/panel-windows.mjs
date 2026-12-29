// 右パネルと、プレビューの窓（OS の窓）をつなぐ口。
// [窓で開く]・タブを外へ drag して窓にする・窓から「右パネルに入れる」で戻ってくる、の 3 つ。
// 窓の本体は Electron では main（desktop/preview-windows.cjs）、ブラウザー版では popup（web/preview-window.html）。
import { t } from './i18n.mjs';
import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { attachTabDrag } from './tab-drag.mjs';
import { pageRequestOf } from './page-request.mjs';
import { browserButton } from './tab-strip.mjs';
import { isHostId } from './host-ref.mjs';

export const PREVIEW_CHANNEL = 'pleiad.preview';
const POPUP_SIZE = { width: 880, height: 760 };

/**
 * クリックで開く道（会話のリンク・画像のクリック・提示のカードの縮み絵の「開く」・可視化を開く）が、OS の窓（PC 版のプレビューの窓）を使うか。
 * 決めるのはここだけ。呼び手（file-preview・conversation-panels）も、browser-unify の openWindow が見る createPanelWindows の desktop() も、これを見る。
 * 橋の previewWindows があり、電話の幅でないときだけ true。false なら呼び手は今までの右パネル・モーダルで開く。
 * つなぎ先の画面（リモート）でも、PC 版が窓の口を渡していれば窓で開く。そこから開いた窓のタブも、手元の窓と同じ条件でコメントの道具を使える
 * （view のページが、開いたつなぎ先の画面の中継を聞く。web/pages/bridge.mjs）。
 * 人が窓を選ぶ操作（右パネルの［窓で開く］・タブを帯の外へ drag）はここを見ない（createPanelWindows の available と blocked）。
 * @param {any} [host]
 */
export function previewWindowAvailable(host = globalThis) {
  return Boolean(desktopBridge(host)?.previewWindows) && !host.matchMedia?.('(max-width: 600px)')?.matches;
}

/**
 * 主の画面で今開いている会話と、コメントの束が見えている会話を、プレビューの窓（別のレンダラー）へ知らせる中継。
 * 窓のタブのページは、タブの会話の束が見えているときだけコメントの道具を使える（コメントはその束の scope へ入る）。
 * 窓は開いたときと分からなくなったときに session-wanted を送るので、それにも答える。
 * @param {object} o
 * @param {() => string | null} o.session  主の画面で今開いている会話
 * @param {(() => Record<string, string>) | null} [o.scopes]  束が見えている会話 → その束の scope（無ければメインの会話だけ）
 */
export function createPreviewSessionRelay({ session, scopes = null }) {
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PREVIEW_CHANNEL) : null;
  const announce = () => channel?.postMessage({ type: 'session', sessionId: session() ?? null, ...(scopes ? { scopes: { ...scopes() } } : {}) });
  const onMessage = event => { if (event.data?.type === 'session-wanted') announce(); };
  channel?.addEventListener('message', onMessage);
  announce();
  return {
    sessionChanged: announce,
    dispose() { channel?.removeEventListener('message', onMessage); channel?.close(); },
  };
}

const windowSessionWatches = new WeakMap();
const windowSessionHolds = new WeakMap();
const syncWindowSessionWatches = bridge => { for (const send of windowSessionWatches.get(bridge) ?? []) send(); };
function holdWindowSession(bridge, sessionId) {
  if (!bridge || typeof sessionId !== 'string' || !sessionId) return () => {};
  let holds = windowSessionHolds.get(bridge);
  if (!holds) windowSessionHolds.set(bridge, holds = new Map());
  holds.set(sessionId, (holds.get(sessionId) ?? 0) + 1);
  syncWindowSessionWatches(bridge);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const rest = (holds.get(sessionId) ?? 1) - 1;
    if (rest > 0) holds.set(sessionId, rest); else holds.delete(sessionId);
    if (!holds.size) windowSessionHolds.delete(bridge);
    syncWindowSessionWatches(bridge);
  };
}
const windowSessionIds = (bridge, ids) => {
  const merged = [...ids];
  for (const id of windowSessionHolds.get(bridge)?.keys() ?? []) if (!merged.includes(id)) merged.push(id);
  return merged;
};

/**
 * PC 版のプレビューの窓のタブの会話を、サーバーの windows の枠（watchSession の slot: 'windows'）へ宣言する。
 * 窓の中のページの頼み（pageOpen など）は主の画面の接続から届く。主の画面が別の会話へ移っても、窓のタブの会話は
 * この接続が見ている会話に数えてもらう（core/browser-unify-ws.mjs の関所。宣言しないと「この会話からは開けませんでした」）。
 * 一覧は main（desktop/preview-windows.cjs）が持ち、変わるたびに知らせる。つなぎ直した接続は枠を持たないので reconnected で送り直す。
 * 一覧の文字は手元のホストの会話、{ hostId, sessionId } は主の画面から開いた別ホストのページの会話。ホストごとに分けて、そのホストの接続へ宣言する
 * @param {object} o
 * @param {any} o.bridge  橋の previewWindows（sessions・onSessions の無い橋では何もしない）
 * @param {(sessionIds: string[], hostId: string | null) => Promise<unknown>} o.declare  ホストごとに一覧ごと宣言する（空で外す。hostId が null なら手元）
 */
export function createWindowSessionWatch({ bridge, declare }) {
  if (typeof bridge?.sessions !== 'function' || typeof bridge?.onSessions !== 'function') return { reconnected() {}, dispose() {} };
  const NONE = '[]';   // つないだばかりの接続の枠（空）
  let ids = [], hostRows = [], disposed = false;
  const sent = new Map([[null, NONE]]);   // ホスト（手元は null）-> 最後に宣言した一覧
  const sendTo = (hostId, list) => {
    const key = JSON.stringify(list);
    if (disposed || key === (sent.has(hostId) ? sent.get(hostId) : NONE)) return;
    sent.set(hostId, key);
    new Promise(resolve => resolve(declare([...list], hostId))).catch(() => { if (sent.get(hostId) === key) sent.set(hostId, null); });   // 届かなければ、次の知らせで送り直す
  };
  const send = () => {
    sendTo(null, windowSessionIds(bridge, ids));
    for (const hostId of new Set([...sent.keys(), ...hostRows.map(row => row.hostId)])) {
      if (hostId) sendTo(hostId, hostRows.filter(row => row.hostId === hostId).map(row => row.sessionId));
    }
  };
  let watches = windowSessionWatches.get(bridge);
  if (!watches) windowSessionWatches.set(bridge, watches = new Set());
  watches.add(send);
  const receive = list => {
    const rows = Array.isArray(list) ? list : [];
    ids = rows.filter(id => typeof id === 'string' && id);
    hostRows = rows.filter(row => isHostId(row?.hostId) && typeof row.sessionId === 'string' && row.sessionId);
    send();
  };
  const off = bridge.onSessions(receive);
  const load = () => Promise.resolve(bridge.sessions()).then(receive, () => {});
  void load();
  return {
    /** つなぎ直した接続（手元は null）は枠を持たないので送り直す */
    reconnected(hostId = null) { sent.set(hostId, NONE); void load(); },
    dispose() {
      disposed = true; off?.();
      const registered = windowSessionWatches.get(bridge);
      registered?.delete(send);
      if (registered && !registered.size) windowSessionWatches.delete(bridge);
    },
  };
}

/** 映像（AI のブラウザー）のタブか。端末内のページを Chrome で映しているタブも映像 */
const isVideo = tab => !tab?.local || tab.mode === 'chrome';

/**
 * 窓へ渡す形。端末内のページ（iframe で映せるもの）と、PC 版（chrome: true）では映像のタブ（kind: 'chrome'。会話の AI のブラウザーを窓で映す）。
 * ブラウザー版の popup はサーバーにつながっていないので、映像のタブは持ち出せない
 */
export function windowTab(tab, label, { chrome = false, sessionId = null, hostOf = () => null, originOf = () => globalThis.location?.origin } = {}) {
  if (!tab) return null;
  if (isVideo(tab)) {
    const target = tab.chromeId ?? tab.targetId, session = tab.sessionId ?? sessionId;
    if (!chrome || target == null || typeof session !== 'string' || !session) return null;
    const hostId = hostOf(session);
    if (hostId === undefined) return null;   // 会話のホストが分からない。手元の会話として扱わない
    return { kind: 'chrome', ...(hostId ? { hostId } : {}), url: String(tab.url ?? ''), title: label(tab) || '', sessionId: session, target: String(target) };
  }
  // Chrome のタブとつないだ端末内のページ（ページで表示中）は、閉じると Chrome のタブも閉じるので持ち出さない（前と同じ）
  if (tab.chromeId || typeof tab.url !== 'string' || !tab.url) return null;
  const hostId = hostOf(tab.sessionId ?? sessionId);
  if (hostId) {
    // 別ホストの会話のページ: ファイルのページは行き先を含まないパスだけを渡し、main がそのホストの接続の記録から行き先を付ける
    // （desktop/preview-windows-logic.cjs の hostTab）。隔離のページ（HTML・可視化）は、そのホストの応答の URL のまま渡して main が確かめる
    const url = new URL(tab.url);
    return { url: url.origin === originOf(tab.sessionId ?? sessionId) ? url.pathname + url.search + url.hash : tab.url, title: label(tab) || '', sessionId: tab.sessionId ?? null, hostId };
  }
  return { url: tab.url, title: label(tab) || '', sessionId: tab.sessionId ?? null };
}

/**
 * ブラウザー版の popup の URL（タブは query に JSON で入れる。窓は 1 操作 1 枚）。
 * ports は隔離のリスナーのポート。窓は、開いたのが同じ origin の画面（opener）のときだけ使う（web/preview-window.mjs）
 */
export function popupUrl(tabs, origin = location.origin, ports = []) {
  const url = new URL('/preview-window.html', origin);
  url.searchParams.set('tabs', JSON.stringify(tabs));
  if (ports.length) url.searchParams.set('ports', ports.join(','));
  return url.href;
}

/**
 * 窓の中のページの頼み（pleiad:page-request）を受ける。窓は検査して渡し、ここでも同じ pageRequestOf で検査して、右パネルの iframe と同じ処理へ入れる。
 * 返事（requestId があるもの）とメニュー（file-menu）は respond で窓へ返す。メニューは窓の中に出す（主の窓に出すとピンの窓の裏に隠れる）。
 * @param {(request: object, scope: object) => unknown} o.pageRequest  右パネルと同じ処理（browser-unify の onPageRequest）
 * @returns {(message: object, owner: unknown, respond: (m: object) => void) => Promise<void>}
 *   owner は窓の印（メニューの選択を、そのメニューを出した窓からだけ受けるため）
 */
export function createWindowPage({ pageRequest, notify = () => {} }) {
  const MENUS_MAX = 8;
  const menus = new Map();   // menuId -> { owner, items }
  let seq = 0;
  return async function windowPage(message, owner, respond) {
    if (!message || typeof message !== 'object') return;
    if (message.kind === 'menu-pick') {
      const entry = menus.get(message.menuId);
      menus.delete(message.menuId);
      const item = entry && entry.owner === owner && Number.isInteger(message.index) ? entry.items[message.index] : null;
      if (item && !item.sep) { try { await item.onClick?.(); } catch (error) { notify(error?.message || t('tabs:address.failed')); } }
      return;
    }
    if (message.kind !== 'request' || !pageRequest || typeof message.sessionId !== 'string') return;
    const request = pageRequestOf({ type: 'pleiad:page-request', request: message.request }, message.sessionId);
    if (!request) return;
    const menu = (x, y, items) => {
      const rows = Array.isArray(items) ? items : [];
      const menuId = `m${++seq}`;
      menus.set(menuId, { owner, items: rows });
      while (menus.size > MENUS_MAX) menus.delete(menus.keys().next().value);
      respond({ kind: 'menu', menuId, x, y, items: rows.map(row => row?.sep ? { sep: true } : { label: String(row?.label ?? '') }) });
    };
    const reply = (ok, value) => { if (request.requestId) respond({ kind: 'reply', tabId: message.tabId, requestId: request.requestId, ok,
      ...(ok ? { result: value ?? null } : { error: String(value?.message ?? value ?? 'unavailable').slice(0, 200) }) }); };
    try { reply(true, await pageRequest(request, { sessionId: message.sessionId, ...(message.hostId ? { hostId: message.hostId } : {}), targetId: message.tabId, menu,
      menuError: text => respond({ kind: 'menu-error', text }) })); }
    catch (error) { reply(false, error); }
  };
}

/**
 * @param {object} o
 * @param {HTMLElement} o.strip      タブを並べた帯（.bu-tabs）
 * @param {() => object[]} o.tabs     今の会話のタブ
 * @param {() => object | null} o.current
 * @param {(tab: object) => string} o.label
 * @param {(tab: object, item: object) => Promise<unknown>} o.release  窓へ移したタブをパネルから外す
 * @param {(url: string, title: string, sessionId: string | null, kind: string | null) => Promise<unknown>} o.receive
 *   窓から戻ってきた（kind: 'chrome' は AI のブラウザーのタブ）
 * @param {() => string | null} [o.session]  帯が映している会話（映像のタブの行は会話を持たない）
 * @param {(text: string) => void} o.notify
 * @param {() => boolean} [o.phone]
 * @param {(sessionId: string | null) => string | null | undefined} [o.hostOf]  会話が別ホストのものなら、そのホスト（自分のホストは null）
 * @param {(sessionId: string | null) => string | null} [o.originOf]  会話のページの origin（別ホストの会話はそのホストのもの。web/host-page-frame.mjs）
 * @param {() => number[]} [o.framePorts]  隔離のリスナーのポート（窓の iframe に入れてよい localhost のポート。主のポートのほかはこれだけ）
 */
export function createPanelWindows({ strip, tabs, current, label, release, receive, notify, session = () => null, pageRequest = null, phone = () => false, framePorts = () => [], hostOf = () => null, host = globalThis, originOf = () => host.location?.origin }) {
  const shell = desktopBridge(host);
  const remote = Boolean(remoteBridge(host));
  const bridge = shell?.previewWindows ?? null;
  // つなぎ先の画面（リモート）は、PC 版が窓の口（previewWindows）を渡しているときだけ窓へ出せる。渡さない古い PC 版では右パネルだけで使う
  const blocked = remote && !bridge;
  // 映像のタブは、この画面が映像を窓へ中継できる PC 版（橋に chromeSend がある）だけ窓へ出せる。
  // つなぎ先の画面も、PC 版が中継の口を渡していれば出せる（web/chrome-window-relay.mjs。映像はこの画面の接続から main を通って窓へ）
  const shape = tab => windowTab(tab, label, { chrome: Boolean(bridge?.chromeSend), sessionId: session(), hostOf, originOf });
  const channel = typeof BroadcastChannel === 'function' && !bridge ? new BroadcastChannel(PREVIEW_CHANNEL) : null;
  const popups = new Set();   // 開いたブラウザー版の popup（ページの頼みを受ける相手）

  const remoteText = t('tabs:address.openWindowRemote');
  const button = browserButton('openWindow', blocked ? remoteText : t('tabs:address.openWindow'), () => openCurrent());
  button.classList.add('bu-open-window');
  if (blocked) button.setAttribute('aria-disabled', 'true');   // 押せない理由を title に出す。押したときも案内を出す（何も起きない押下は作らない）

  /** ブラウザー版: popup を 1 枚開く。許可されていなければ右パネルのまま、案内を出す */
  function popup(list, at = null) {
    const features = ['popup', `width=${POPUP_SIZE.width}`, `height=${POPUP_SIZE.height}`];
    if (at) features.push(`left=${Math.round(at.x - 60)}`, `top=${Math.round(at.y - 20)}`);
    const win = host.open(popupUrl(list, host.location?.origin, framePorts()), '_blank', features.join(','));
    if (!win) { notify(t('tabs:address.popupBlocked')); return false; }
    popups.add(win);
    return true;
  }
  /** pinned: false は「ピンの無い窓」（タイムラインの縮み絵から開く 1 枚だけの使い回しの窓。PC 版だけ）。[窓で開く]・タブを外へ出す操作はピン付き */
  async function openTabs(source, at = null, { pinned = true } = {}) {
    if (blocked) { notify(remoteText); return false; }
    const shaped = source.map(shape);
    const list = shaped.filter(Boolean);
    if (!list.length) { notify(t('tabs:address.openWindowVideo')); return false; }   // ブラウザー版・中継の口の無い古い PC 版では映像のタブは窓に出せない
    let opened;
    if (bridge) opened = Boolean(await bridge.open({ tabs: list, pinned, ports: framePorts() }).catch(() => false));
    else opened = popup(list, at);
    if (!opened && bridge) notify(t('tabs:address.openWindowFailed'));
    // 窓はもう開いた。パネルからの後始末（release）が失敗しても「開けなかった」にしない（呼び手がモーダル・右パネルへ戻さない）
    if (opened) for (const [index, tab] of source.entries()) {
      try { if (shaped[index]) await release(tab, shaped[index]); } catch { /* 窓の側にタブはある */ }
    }
    return opened;
  }

  const windowPage = createWindowPage({ pageRequest, notify });
  // PC: main 経由。ブラウザー版: 開いた popup の postMessage（同じ origin で、こちらが開いた窓からだけ）
  const offPage = bridge?.onPageRequest?.(({ windowId, ...message }) => {
    void windowPage(message, windowId, reply => bridge.pageReply({ windowId, message: reply }));
  });
  const onPopupMessage = event => {
    if (bridge || event.origin !== host.location?.origin || event.data?.type !== 'pleiad:preview-page' || !popups.has(event.source)) return;
    const source = event.source;
    void windowPage(event.data.message, source, reply => { try { source.postMessage({ type: 'pleiad:preview-page-reply', message: reply }, host.location.origin); } catch { /* 閉じた窓 */ } });
  };
  if (!bridge) host.addEventListener?.('message', onPopupMessage);
  const openCurrent = () => { const tab = current(); return tab ? openTabs([tab]) : Promise.resolve(false); };

  // ---- 窓から戻ってくる（右パネルに入れる） ----
  const offReceive = bridge?.onReceive?.(({ url, title, sessionId, kind, hostId }) => {
    const releaseHold = kind === 'chrome' || hostId ? null : holdWindowSession(bridge, sessionId);
    let result;
    try { result = receive(url, title ?? '', sessionId ?? null, kind === 'chrome' ? 'chrome' : null, ...(hostId ? [hostId] : [])); }
    catch (error) { releaseHold?.(); throw error; }
    void Promise.resolve(result).finally(() => releaseHold?.());
  });
  channel?.addEventListener('message', event => {
    const data = event.data;
    if (data?.type === 'to-panel' && typeof data.url === 'string') void receive(data.url, data.title ?? '', data.sessionId ?? null);
  });
  const offHot = bridge?.onPanelHot?.(({ on }) => strip.classList.toggle('bu-drop-hot', Boolean(on)));
  // 窓のタブを落としたが、この右パネルでは受けなかった（落としても何も起きない、を作らない）。foreign: ほかの画面で開いたタブ
  const offNotice = bridge?.onNotice?.(notice => {
    if (notice?.reason === 'foreign') notify(t('tabs:address.dropForeign'));
  });

  // ---- タブの帯の位置を main に知らせる（ほかの窓から drag してきたタブの落とし先） ----
  let lastRect = '';
  const report = () => {
    if (!bridge) return;
    const box = strip.getBoundingClientRect();
    const rect = box.width > 0 && box.height > 0 && strip.isConnected ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    const key = JSON.stringify(rect);
    if (key === lastRect) return;
    lastRect = key; bridge.panelStrip(rect);
  };
  const observer = bridge && typeof ResizeObserver === 'function' ? new ResizeObserver(report) : null;
  observer?.observe(strip);
  if (bridge) { host.addEventListener('resize', report); host.addEventListener('scroll', report, true); }

  // ---- 帯から外へ drag ----
  const tabAt = event => {
    const el = event.target?.closest?.('.bu-tab');
    return el && !el.classList.contains('bu-ghost') ? el : null;
  };
  const sourceOf = el => tabs().find(tab => String(tab.targetId) === el.dataset.target) ?? null;
  const stripBox = () => strip.getBoundingClientRect();
  const insideStrip = point => { // screen 座標を、この窓の中の座標へ直して帯の中か見る
    const x = point.x - host.screenX, y = point.y - host.screenY, b = stripBox();
    return x >= b.left && x <= b.right && y >= b.top - 8 && y <= b.bottom + 8;
  };
  let busy = false;
  const detach = attachTabDrag({
    strip, tabAt,
    onStart(el) { el.classList.add('bu-dragging'); },
    onMove(el, point) {
      const tab = sourceOf(el), item = tab && shape(tab);
      if (bridge && item) bridge.panelDrag({ screen: point, tab: item, ports: framePorts() });
    },
    async onEnd(el, point) {
      el.classList.remove('bu-dragging');
      const tab = sourceOf(el), item = tab && shape(tab);
      if (!tab || !item || busy) {
        if (bridge) bridge.panelDrop({ screen: point, tab: item, cancel: true });
        if (tab && !item && !busy && !blocked && !insideStrip(point)) notify(t('tabs:address.openWindowVideo'));   // 映像のタブを外へ出そうとした
        return;
      }
      busy = true;
      try {
        if (bridge) {
          const result = await bridge.panelDrop({ screen: point, tab: item, ports: framePorts() }).catch(() => ({ accepted: false }));
          if (result?.accepted) await release(tab, item);
        } else if (!insideStrip(point)) {
          await openTabs([tab], point);
        }
      } finally { busy = false; }
    },
    onCancel(el) { el.classList.remove('bu-dragging'); if (bridge) bridge.panelDrop({ screen: { x: 0, y: 0 }, tab: null, cancel: true }); },
  });

  /** 窓を開けるか。電話の幅では出さない（OS の窓は無い・popup も使わない） */
  const available = () => !phone() && !blocked && (Boolean(bridge) || typeof host.open === 'function');
  return {
    button, openCurrent, available, report, openTabs,
    /**
     * クリックで開く道（unify.openWindow）が OS の窓（PC 版のプレビューの窓）を使えるか。決まりは previewWindowAvailable の 1 か所。
     * ブラウザー版の popup は、押した操作の外では開けないので含めない
     */
    desktop: () => !phone() && previewWindowAvailable(host),
    dispose() { detach(); offReceive?.(); offHot?.(); offNotice?.(); offPage?.(); host.removeEventListener?.('message', onPopupMessage); observer?.disconnect(); channel?.close(); },
  };
}
