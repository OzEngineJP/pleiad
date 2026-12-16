// プレビューの OS の窓の画面。タブの帯と、タブごとの iframe を持つ。
// Electron: 窓の管理は main（desktop/preview-windows.cjs）が持ち、ここは橋（window.previewWindow）越しに言われたとおり描く。
// ブラウザー版: 操作 1 回に付き 1 枚の popup。タブは URL の ?tabs= で受け、窓どうしのまとめ・ピンは無い。
import { t } from './i18n.mjs';
import { setShown, hide } from './motion.mjs';
import { browserIconPaths } from './browser-icon-paths.mjs';
import { attachTabDrag } from './tab-drag.mjs';
import { captureFrameState, restoreFrameState } from './preview-tab-state.mjs';
import { sanitizeTab } from './preview-tab-rule.mjs';
import { pageRequestOf, framePoint } from './page-request.mjs';

const MAX_POPUP_TABS = 20;

const bridge = globalThis.previewWindow ?? null;
const desktop = Boolean(bridge);
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad.preview') : null;
const $ = id => document.getElementById(id);
const strip = $('strip'), tabsEl = $('tabs'), toolsEl = $('tools'), pane = $('pane'), head = $('head');

const tabs = [];            // { id, kind, url, title, sessionId }
const frames = new Map();   // id -> iframe
let activeId = null;
let pinned = false;
let hotIndex = null;

document.documentElement.classList.toggle('desktop', desktop);
document.title = t('tabs:address.windowTitle');

const ICON = {
  pin: 'M12 17v5M9 3h6l-1 6 3.5 3.5H6.5L10 9z', more: browserIconPaths.more, close: browserIconPaths.close,
  panel: browserIconPaths.panel,
};
function svg(name) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 24 24'); el.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICON[name]); el.append(path);
  return el;
}
function button(className, label, icon) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = className; b.title = label; b.setAttribute('aria-label', label);
  b.append(svg(icon));
  return b;
}

// ---- 明暗（本体が localStorage に書く。別の窓の変更は storage で届く）----
function readTheme() { try { return localStorage.getItem('pleiad-theme') ?? 'auto'; } catch { return 'auto'; } }
function applyTheme(mode) {
  if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
  else delete document.documentElement.dataset.theme;
  paintBar();
  for (const frame of frames.values()) postEnv(frame, { theme: mode });
}
/** OS の最小化・最大化・閉じるを重ねる面の色を、今の帯の色に合わせる（Windows。mac は信号なので要らない） */
function paintBar() {
  if (!desktop) return;
  requestAnimationFrame(() => {
    const hex = css => {
      const m = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(css);
      return m ? '#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('') : null;
    };
    const color = hex(getComputedStyle(strip).backgroundColor), symbolColor = hex(getComputedStyle(document.body).color);
    if (color && symbolColor) bridge.titleBar({ color, symbolColor });
  });
}
function postEnv(frame, env) {
  try { frame.contentWindow?.postMessage({ type: 'pleiad:env', env }, new URL(frame.src).origin); } catch { /* 読み込み前 */ }
}
window.addEventListener('storage', e => { if (e.key === 'pleiad-theme') applyTheme(readTheme()); });
channel?.addEventListener('message', e => { if (e.data?.type === 'env' && e.data.env?.theme) applyTheme(e.data.env.theme); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (readTheme() === 'auto') applyTheme('auto'); });

// ---- タブ ----
const label = tab => tab.title || (() => { try { return new URL(tab.url).pathname.split('/').filter(Boolean).pop() || new URL(tab.url).host; } catch { return tab.url; } })();
const tabEl = id => tabsEl.querySelector(`[data-id="${CSS.escape(id)}"]`);

function paintTabs() {
  tabsEl.replaceChildren(...tabs.map(tab => {
    const el = document.createElement('div');
    el.className = 'pw-tab'; el.dataset.id = tab.id; el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', String(tab.id === activeId));
    el.title = tab.title || tab.url;
    const text = document.createElement('span'); text.className = 'pw-label'; text.textContent = label(tab);
    const x = button('pw-x', t('tabs:address.closeTab'), 'close'); x.dataset.noDrag = '';
    x.addEventListener('click', e => { e.stopPropagation(); closeTab(tab.id); });
    el.append(text, x);
    el.addEventListener('click', () => activate(tab.id));
    return el;
  }));
  pane.querySelector('.pw-empty')?.remove();
  if (!tabs.length) { const empty = document.createElement('div'); empty.className = 'pw-empty'; pane.append(empty); }
  const current = tabs.find(x => x.id === activeId);
  if (head.querySelector('input')) head.querySelector('input').value = current?.url ?? '';
  report();
}

// 移ってきたタブの状態（スクロール・拡大・動画の位置）は、読み込みが終わり、枠が見えるようになってから戻す（隠れた枠は配置されず、スクロールが効かない）
const loaded = new Set(), pendingState = new Map();
function settleState(id, left = 40) {
  const frame = frames.get(id), state = pendingState.get(id);
  if (!frame || !state || !loaded.has(id)) return;
  if (getComputedStyle(frame).display !== 'none') { pendingState.delete(id); restoreFrameState(frame.contentWindow, state); return; }
  if (left > 0) requestAnimationFrame(() => settleState(id, left - 1));
}

// 描き終えの知らせ。隠れた窓（先に作って隠した窓）では rAF が止まるので、短い待ちとの早い方で知らせる
const RENDER_SETTLE_MS = 40;
function renderedSoon() {
  let sent = false;
  const send = () => { if (!sent) { sent = true; bridge.rendered(); } };
  requestAnimationFrame(() => requestAnimationFrame(send));
  setTimeout(send, RENDER_SETTLE_MS);
}

function activate(id, { notify = true } = {}) {
  if (!tabs.some(x => x.id === id)) return;
  activeId = id;
  for (const [fid, frame] of frames) setShown(frame, fid === id, { kind: 'fast' });
  settleState(id);
  for (const el of tabsEl.children) el.setAttribute('aria-selected', String(el.dataset.id === id));
  if (head.querySelector('input')) head.querySelector('input').value = tabs.find(x => x.id === id)?.url ?? '';
  if (notify && desktop) bridge.active(id);
  requestAnimationFrame(report);
}

function addTab(tab, { state = null, index = null, activate: show = true } = {}) {
  if (tabs.some(x => x.id === tab.id)) return;
  const at = index == null ? tabs.length : Math.max(0, Math.min(index, tabs.length));
  tabs.splice(at, 0, tab);
  if (tab.kind !== 'view') {
    const frame = document.createElement('iframe');
    frame.setAttribute('referrerpolicy', 'no-referrer'); frame.title = label(tab); hide(frame);
    frame.addEventListener('load', () => {
      loaded.add(tab.id);
      if (state) pendingState.set(tab.id, state);
      settleState(tab.id);
      try {
        const title = frame.contentDocument?.title;
        if (title) { tab.title = title; paintTabs(); if (desktop) bridge.tabInfo({ id: tab.id, title, url: frame.contentWindow.location.href }); }
      } catch { /* 隔離の origin は読めない */ }
      postEnv(frame, { theme: readTheme() });
      if (desktop) renderedSoon();
    }, { once: true });
    frames.set(tab.id, frame);
    frame.src = tab.url;   // 先に src を入れる（入れずに足すと、空の文書の load が先に届いて、状態を戻す・描き終えを知らせるのが早すぎる）
    pane.append(frame);
  } else if (desktop) renderedSoon();
  if (show || !activeId) activeId = tab.id;
  paintTabs();
  activate(activeId, { notify: show });
}

function removeLocal(id) {
  const i = tabs.findIndex(x => x.id === id);
  if (i < 0) return;
  tabs.splice(i, 1);
  frames.get(id)?.remove(); frames.delete(id); loaded.delete(id); pendingState.delete(id);
  if (activeId === id) activeId = tabs[Math.min(i, tabs.length - 1)]?.id ?? null;
  paintTabs();
  if (activeId) activate(activeId, { notify: false });
}
function closeTab(id) {
  removeLocal(id);
  if (desktop) bridge.tabClosed(id);
  else if (!tabs.length) window.close();
}
function reorderLocal(id, index) {
  const from = tabs.findIndex(x => x.id === id);
  if (from < 0) return;
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.min(index > from ? index - 1 : index, tabs.length), 0, tab);
  paintTabs();
}

// ---- 帯と窓の面の位置を main へ（drop 先の判定と、WebContentsView の置き場に使う）----
let reportQueued = false;
function report() {
  if (!desktop || reportQueued) return;
  reportQueued = true;
  requestAnimationFrame(() => {
    reportQueued = false;
    const r = strip.getBoundingClientRect();
    const overlay = navigator.windowControlsOverlay?.visible ? navigator.windowControlsOverlay.getTitlebarAreaRect() : null;
    const width = overlay ? Math.min(r.width, overlay.x + overlay.width) : r.width;
    bridge.strip({
      rect: { x: r.x, y: r.y, width, height: r.height },
      tabs: [...tabsEl.children].map(el => { const b = el.getBoundingClientRect(); return { id: el.dataset.id, rect: { x: b.x, y: b.y, width: b.width, height: b.height } }; }),
    });
    const p = pane.getBoundingClientRect();
    bridge.pane({ x: p.x, y: p.y, width: p.width, height: p.height });
  });
}
new ResizeObserver(report).observe(strip);
new ResizeObserver(report).observe(pane);
window.addEventListener('resize', report);

// ---- 帯の右の道具: ピン・⋮ ----
let pinButton = null;
function paintPinned() {
  if (!pinButton) return;
  pinButton.setAttribute('aria-pressed', String(pinned));
  const text = pinned ? t('tabs:address.unpinWindow') : t('tabs:address.pinWindow');
  pinButton.title = text; pinButton.setAttribute('aria-label', text);
}
function openMenu() {
  document.querySelector('.pw-menu')?.remove();
  const menu = document.createElement('div'); menu.className = 'pw-menu'; menu.setAttribute('role', 'menu');
  const item = (text, icon, run) => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.append(svg(icon), document.createTextNode(text));
    b.addEventListener('click', () => { menu.remove(); run(); });
    return b;
  };
  menu.append(item(t('tabs:address.intoPanel'), 'panel', () => toPanel(activeId)));
  if (desktop) menu.append(item(t('tabs:address.closeWindow'), 'close', () => bridge.close()));
  const b = moreButton.getBoundingClientRect();
  menu.style.top = `${Math.round(b.bottom + 4)}px`;
  menu.style.right = `${Math.max(8, Math.round(innerWidth - b.right))}px`;
  document.body.append(menu);
  const off = e => { if (!menu.contains(e.target)) { menu.remove(); removeEventListener('pointerdown', off, true); } };
  addEventListener('pointerdown', off, true);
  menu.querySelector('button')?.focus();
}
function toPanel(id) {
  const tab = tabs.find(x => x.id === id);
  if (!tab) return;
  if (desktop) bridge.toPanel(id);
  else { channel?.postMessage({ type: 'to-panel', url: tab.url, title: tab.title, sessionId: tab.sessionId ?? null }); closeTab(id); }
}
const moreButton = button('pw-btn', t('tabs:address.more'), 'more');
moreButton.addEventListener('click', openMenu);
if (desktop) {
  pinButton = button('pw-btn', t('tabs:address.pinWindow'), 'pin');
  pinButton.setAttribute('aria-pressed', 'false');
  pinButton.addEventListener('click', () => { pinned = !pinned; paintPinned(); bridge.pin(pinned); });
  toolsEl.append(pinButton);
}
toolsEl.append(moreButton);

// ---- ブラウザー版の見出し（Pleiad — プレビュー と、読むだけのアドレス）----
if (!desktop) {
  setShown(head, true);
  const title = document.createElement('span'); title.className = 'pw-title'; title.textContent = t('tabs:address.windowTitle');
  const address = document.createElement('input'); address.readOnly = true; address.setAttribute('aria-label', t('tabs:address.windowAddress'));
  head.append(title, address);
}

// ---- タブの drag（窓どうし・右パネル。ブラウザー版は並べ替えだけ）----
const mark = document.createElement('div'); mark.className = 'pw-mark'; hide(mark); strip.append(mark);
function showMark(index) {
  hotIndex = index;
  const els = [...tabsEl.children];
  if (index == null || !els.length) { setShown(mark, false, { kind: 'fast' }); return; }
  const sb = strip.getBoundingClientRect();
  const x = index >= els.length ? els.at(-1).getBoundingClientRect().right : els[index].getBoundingClientRect().left;
  mark.style.left = `${Math.round(x - sb.left)}px`; setShown(mark, true, { kind: 'fast' });
}
attachTabDrag({
  strip,
  tabAt: e => e.target.closest?.('.pw-tab') ?? null,
  onStart: (tab, screen) => { tab.classList.add('dragging'); if (desktop) bridge.drag({ phase: 'start', tabId: tab.dataset.id, screen }); },
  onMove: (tab, screen, e) => {
    const sb = strip.getBoundingClientRect();
    const inside = e.clientY >= sb.top - 12 && e.clientY <= sb.bottom + 12 && e.clientX >= sb.left && e.clientX <= sb.right;
    if (inside) {
      const els = [...tabsEl.children].filter(el => el !== tab);
      const at = els.findIndex(el => { const b = el.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
      const slot = at < 0 ? tabs.length : tabs.findIndex(x => x.id === els[at].dataset.id);
      showMark(slot);
    } else showMark(null);
    if (desktop) bridge.drag({ phase: 'move', tabId: tab.dataset.id, screen });
  },
  onEnd: (tab, screen) => {
    tab.classList.remove('dragging');
    const id = tab.dataset.id;
    if (desktop) bridge.drag({ phase: 'end', tabId: id, screen });
    else if (hotIndex != null) reorderLocal(id, hotIndex);
    showMark(null);
  },
  onCancel: tab => { tab.classList.remove('dragging'); showMark(null); if (desktop) bridge.drag({ phase: 'cancel', tabId: tab.dataset.id, screen: { x: 0, y: 0 } }); },
});

// ---- ページからの頼み（pleiad:page-request）。受け手は主の画面。窓は検査して渡し、返事とメニューを受けて描く ----
// PC: 橋 → main プロセス → 主の画面。ブラウザー版: window.opener への postMessage（同じ origin だけ）
const PAGE_MESSAGE = 'pleiad:preview-page';
const MENU_ITEMS_MAX = 24, MENU_LABEL_MAX = 200;
/** 開いた画面（opener）が同じ origin か。違う origin の opener の location は読めず例外になる */
function sameOriginOpener() {
  try { return Boolean(window.opener) && window.opener.location.origin === location.origin; } catch { return false; }
}
function relay(message) {
  if (desktop) { bridge.page(message); return; }
  try { window.opener?.postMessage({ type: PAGE_MESSAGE, message }, location.origin); } catch { /* 開いた画面が無ければ届かない */ }
}
function showPageMenu({ menuId, x, y, items }) {
  document.querySelector('.pw-menu')?.remove();
  const rows = (Array.isArray(items) ? items : []).slice(0, MENU_ITEMS_MAX);
  if (!rows.length || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const menu = document.createElement('div'); menu.className = 'pw-menu'; menu.setAttribute('role', 'menu');
  rows.forEach((row, index) => {
    if (row?.sep) { const hr = document.createElement('hr'); hr.className = 'pw-sep'; menu.append(hr); return; }
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.textContent = String(row?.label ?? '').slice(0, MENU_LABEL_MAX);
    b.addEventListener('click', () => { menu.remove(); relay({ kind: 'menu-pick', menuId, index }); });
    menu.append(b);
  });
  menu.style.left = `${Math.max(8, Math.round(x))}px`; menu.style.top = `${Math.max(8, Math.round(y))}px`;
  document.body.append(menu);
  const room = menu.getBoundingClientRect();   // はみ出す分は内側へ寄せる
  if (room.right > innerWidth - 8) menu.style.left = `${Math.max(8, Math.round(innerWidth - 8 - room.width))}px`;
  if (room.bottom > innerHeight - 8) menu.style.top = `${Math.max(8, Math.round(innerHeight - 8 - room.height))}px`;
  const off = e => { if (!menu.contains(e.target)) { menu.remove(); removeEventListener('pointerdown', off, true); } };
  addEventListener('pointerdown', off, true);
  menu.querySelector('button')?.focus();
}
function onPageMessage(message) {
  if (message?.kind === 'menu') { showPageMenu(message); return; }
  if (message?.kind !== 'reply' || typeof message.requestId !== 'string') return;
  const frame = frames.get(message.tabId);
  frame?.contentWindow?.postMessage({ type: 'pleiad:page-result', requestId: message.requestId, ok: message.ok === true,
    ...(message.ok === true ? { result: message.result ?? null } : { error: String(message.error ?? 'unavailable').slice(0, 200) }) }, location.origin);
}
window.addEventListener('message', event => {
  if (event.origin !== location.origin) return;
  if (!desktop && event.source === window.opener) { if (event.data?.type === PAGE_MESSAGE + '-reply') onPageMessage(event.data.message); return; }
  const found = [...frames].find(([, frame]) => frame.contentWindow === event.source);
  const tab = found && tabs.find(x => x.id === found[0]);
  if (!tab?.sessionId) return;   // 会話の分からないタブの頼みは受けない
  const request = pageRequestOf(event.data, tab.sessionId);
  if (request) relay({ kind: 'request', tabId: tab.id, sessionId: tab.sessionId, request: framePoint(request, found[1].getBoundingClientRect()) });
});

// ---- 前に出ている窓の縁 ----
const front = () => { document.body.classList.toggle('front', document.hasFocus()); paintBar(); };
addEventListener('focus', front); addEventListener('blur', front); front();

// ---- main からの指図 ----
if (desktop) {
  bridge.onAddTab(({ tab, state, index, activate: show }) => addTab(tab, { state, index, activate: show }));
  bridge.onRemoveTab(id => removeLocal(id));
  bridge.onActivate(id => activate(id, { notify: false }));
  bridge.onReorder(({ id, index }) => reorderLocal(id, index));
  bridge.onPage(onPageMessage);
  bridge.onPinned(value => { pinned = value === true; paintPinned(); });
  bridge.onHot(({ on, index }) => {
    strip.classList.toggle('hot', Boolean(on));
    showMark(on ? index ?? null : null);
  });
  bridge.onCapture(({ reqId, ids }) => {
    const states = {};
    for (const id of ids) { const s = captureFrameState(frames.get(id)?.contentWindow); if (s) states[id] = s; }
    bridge.captured({ reqId, states });
  });
} else {
  try {
    const query = new URLSearchParams(location.search);
    const raw = query.get('tabs');
    const list = raw ? JSON.parse(raw) : [];
    // 行き先は PC 版と同じ決まり（開いた画面と同じ origin と、その隔離の origin だけ）。ほかの URL は黙って捨てる。
    // 隔離のリスナーのポートは、同じ origin の画面が開いた窓のときだけ受ける（外から作った URL で手元のほかのポートを入れさせない）
    const ports = sameOriginOpener() ? (query.get('ports') ?? '').split(',').map(Number).filter(Number.isInteger).slice(0, 4) : [];
    for (const raw of (Array.isArray(list) ? list : []).slice(0, MAX_POPUP_TABS)) {
      const tab = sanitizeTab({ ...raw, kind: 'frame', id: undefined }, { origin: location.origin, allowView: false, ports });
      if (tab) addTab({ ...tab, id: crypto.randomUUID() });
    }
  } catch { /* 読めなければ空の窓 */ }
}
applyTheme(readTheme());
paintTabs();
if (desktop) bridge.ready();
