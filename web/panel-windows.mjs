// 右パネルと、プレビューの窓（OS の窓）をつなぐ口。
// [窓で開く]・タブを外へ drag して窓にする・窓から「右パネルに入れる」で戻ってくる、の 3 つ。
// 窓の本体は Electron では main（desktop/preview-windows.cjs）、ブラウザー版では popup（web/preview-window.html）。
import { t } from './i18n.mjs';
import { desktopBridge } from './shell-bridge.mjs';
import { attachTabDrag } from './tab-drag.mjs';
import { browserButton } from './tab-strip.mjs';

export const PREVIEW_CHANNEL = 'pleiad.preview';
const POPUP_SIZE = { width: 880, height: 760 };

/** 窓へ渡す形。端末内のページ（iframe で映せるもの）だけ。映像のタブは窓に持ち出せない */
export function windowTab(tab, label) {
  if (!tab?.local || tab.chromeId || typeof tab.url !== 'string' || !tab.url) return null;
  return { url: tab.url, title: label(tab) || '', sessionId: tab.sessionId ?? null };
}

/** ブラウザー版の popup の URL（タブは query に JSON で入れる。窓は 1 操作 1 枚） */
export function popupUrl(tabs, origin = location.origin) {
  const url = new URL('/preview-window.html', origin);
  url.searchParams.set('tabs', JSON.stringify(tabs));
  return url.href;
}

/**
 * @param {object} o
 * @param {HTMLElement} o.strip       タブを並べた帯（.bu-tabs）
 * @param {() => object[]} o.tabs     今の会話のタブ
 * @param {() => object | null} o.current
 * @param {(tab: object) => string} o.label
 * @param {(tab: object) => Promise<unknown>} o.release  窓へ移したタブをパネルから外す
 * @param {(url: string, title: string, sessionId: string | null) => Promise<unknown>} o.receive  窓から戻ってきた
 * @param {(text: string) => void} o.notify
 * @param {() => boolean} [o.phone]
 */
export function createPanelWindows({ strip, tabs, current, label, release, receive, notify, phone = () => false, host = globalThis }) {
  const bridge = desktopBridge(host)?.previewWindows ?? null;
  const channel = typeof BroadcastChannel === 'function' && !bridge ? new BroadcastChannel(PREVIEW_CHANNEL) : null;

  const button = browserButton('openWindow', t('tabs:address.openWindow'), () => openCurrent());
  button.classList.add('bu-open-window');

  /** ブラウザー版: popup を 1 枚開く。許可されていなければ右パネルのまま、案内を出す */
  function popup(list, at = null) {
    const features = ['popup', `width=${POPUP_SIZE.width}`, `height=${POPUP_SIZE.height}`];
    if (at) features.push(`left=${Math.round(at.x - 60)}`, `top=${Math.round(at.y - 20)}`);
    const win = host.open(popupUrl(list), '_blank', features.join(','));
    if (!win) { notify(t('tabs:address.popupBlocked')); return false; }
    return true;
  }
  async function openTabs(source, at = null) {
    const list = source.map(tab => windowTab(tab, label)).filter(Boolean);
    if (!list.length) return false;
    let opened;
    if (bridge) opened = Boolean(await bridge.open({ tabs: list, pinned: true }).catch(() => false));
    else opened = popup(list, at);
    if (opened) for (const tab of source) await release(tab);
    return opened;
  }
  const openCurrent = () => { const tab = current(); return tab ? openTabs([tab]) : Promise.resolve(false); };

  // ---- 窓から戻ってくる（右パネルに入れる） ----
  const offReceive = bridge?.onReceive?.(({ url, title, sessionId }) => { void receive(url, title ?? '', sessionId ?? null); });
  channel?.addEventListener('message', event => {
    const data = event.data;
    if (data?.type === 'to-panel' && typeof data.url === 'string') void receive(data.url, data.title ?? '', data.sessionId ?? null);
  });
  const offHot = bridge?.onPanelHot?.(({ on }) => strip.classList.toggle('bu-drop-hot', Boolean(on)));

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
      const tab = sourceOf(el), item = tab && windowTab(tab, label);
      if (bridge && item) bridge.panelDrag({ screen: point, tab: item });
    },
    async onEnd(el, point) {
      el.classList.remove('bu-dragging');
      const tab = sourceOf(el), item = tab && windowTab(tab, label);
      if (!tab || !item || busy) { if (bridge) bridge.panelDrop({ screen: point, tab: item, cancel: true }); return; }
      busy = true;
      try {
        if (bridge) {
          const result = await bridge.panelDrop({ screen: point, tab: item }).catch(() => ({ accepted: false }));
          if (result?.accepted) await release(tab);
        } else if (!insideStrip(point)) {
          await openTabs([tab], point);
        }
      } finally { busy = false; }
    },
    onCancel(el) { el.classList.remove('bu-dragging'); if (bridge) bridge.panelDrop({ screen: { x: 0, y: 0 }, tab: null, cancel: true }); },
  });

  /** 窓を開けるか。電話の幅では出さない（OS の窓は無い・popup も使わない） */
  const available = () => !phone() && (Boolean(bridge) || typeof host.open === 'function');
  return {
    button, openCurrent, available, report,
    dispose() { detach(); offReceive?.(); offHot?.(); observer?.disconnect(); channel?.close(); },
  };
}
