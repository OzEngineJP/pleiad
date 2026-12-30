// プレビューの OS の窓の画面。タブの帯と、タブごとの iframe を持つ。
// Electron: 窓の管理は main（desktop/preview-windows.cjs）が持ち、ここは橋（window.previewWindow）越しに言われたとおり描く。
// ブラウザー版: 操作 1 回に付き 1 枚の popup。タブは URL の ?tabs= で受け、窓どうしのまとめ・ピンは無い。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { setShown } from '../../motion.mjs';
import { browserIconPaths } from '../../browser-icon-paths.mjs';
import { attachTabDrag } from '../../tab-drag.mjs';
import { captureFrameState, restoreFrameState } from '../../preview-tab-state.mjs';
import { sanitizeTab } from '../../preview-tab-rule.mjs';
import { pageRequestOf, pageLinkOf, framePoint } from '../../page-request.mjs';
import { commentScopeFor, readScopes } from '../../preview-comment-scope.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { MenuAction, MenuSurface } from '../components/PlainMenu';
import { Tab, TabList } from '../components/Tabs';
import { ChromeTab, type ChromeMenuItem, type ChromeMessage } from './ChromeTab';

const MAX_POPUP_TABS = 20;
const PAGE_MESSAGE = 'pleiad:preview-page';
const MENU_ITEMS_MAX = 24, MENU_LABEL_MAX = 200;
const RENDER_SETTLE_MS = 40;

type PreviewTab = { id: string; kind?: string; url: string; title?: string; sessionId?: string | null; target?: string | null };
type Bridge = Record<string, (...args: any[]) => any>;
type PageMenu = { menuId: unknown; x: number; y: number; items: { sep?: boolean; label?: unknown }[] };
type LocalMenu = { x: number; y: number; items: ChromeMenuItem[] };
type MenuState = { kind: 'more' } | { kind: 'page'; page: PageMenu } | { kind: 'local'; local: LocalMenu } | null;
/** iframe で描くタブ（view は main の WebContentsView、chrome は主の画面が中継する映像） */
const inFrame = (tab: PreviewTab) => tab.kind !== 'view' && tab.kind !== 'chrome';

const bridge = (globalThis as { previewWindow?: Bridge }).previewWindow ?? null;
const desktop = Boolean(bridge);
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('pleiad.preview') : null;

const ICON = {
  pin: 'M12 17v5M9 3h6l-1 6 3.5 3.5H6.5L10 9z', more: browserIconPaths.more, close: browserIconPaths.close,
  panel: browserIconPaths.panel,
};
function Icon({ name }: { name: keyof typeof ICON }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[name]} /></svg>;
}

/** 窓の中の画面（同じ origin の読み取り専用ページ）へ、窓の状態を知らせる。共通のプレビュー（Preview）を窓用の並び（where="modal" と win）で描かせるため。
 *  max は PC 版だけ（OS の窓を最大化できる）。ブラウザー版の popup は null で、最大化の操作は出ない */
function postWindow(frame: HTMLIFrameElement, window: { max: boolean | null }) {
  try {
    const origin = new URL(frame.src).origin;
    if (origin === location.origin) frame.contentWindow?.postMessage({ type: 'pleiad:preview-window', window }, origin);
  } catch { /* 読み込み前 */ }
}
/** 窓の中の画面が窓へ頼めること（allowlist）。タブの閉じる・右パネルへ・最大化の切り替えだけ */
const WINDOW_ACTIONS = new Set(['toPanel', 'max', 'close']);

function readTheme() { try { return localStorage.getItem('pleiad-theme') ?? 'auto'; } catch { return 'auto'; } }
type Env = { theme: string; comments: boolean; commentScope?: string };
function postEnv(frame: HTMLIFrameElement, env: Env) {
  try { frame.contentWindow?.postMessage({ type: 'pleiad:env', env }, new URL(frame.src).origin); } catch { /* 読み込み前 */ }
}
/** ページの <title> からタブの題。Pleiad のページは「名前 · Pleiad」なので、右パネルのタブ（web/browser-unify.mjs の tabLabel）と同じく名前だけにする。
 *  読み込み直後の「Pleiad」（web/pages/index.html の初めの題。名前はページの JS が後から入れる）は題にしない */
const PAGE_TITLE_SUFFIX = ' · Pleiad';
function pageTitle(raw: unknown) {
  const text = String(raw ?? '').trim();
  if (!text || text === 'Pleiad') return '';
  return text.endsWith(PAGE_TITLE_SUFFIX) ? text.slice(0, -PAGE_TITLE_SUFFIX.length).trim() : text;
}
const label = (tab: PreviewTab) => tab.title || (() => {
  try { return new URL(tab.url).pathname.split('/').filter(Boolean).pop() || new URL(tab.url).host; } catch { return tab.url; }
})();

/** 開いた画面（opener）が同じ origin か。違う origin の opener の location は読めず例外になる */
function sameOriginOpener() {
  try { return Boolean(window.opener) && window.opener.location.origin === location.origin; } catch { return false; }
}

/** ブラウザー版: 行き先は PC 版と同じ決まり（開いた画面と同じ origin と、その隔離の origin だけ）。ほかの URL は黙って捨てる。
 *  隔離のリスナーのポートは、同じ origin の画面が開いた窓のときだけ受ける（外から作った URL で手元のほかのポートを入れさせない） */
function popupTabs(): PreviewTab[] {
  if (desktop) return [];
  try {
    const query = new URLSearchParams(location.search);
    const raw = query.get('tabs');
    const list = raw ? JSON.parse(raw) : [];
    const ports = sameOriginOpener() ? (query.get('ports') ?? '').split(',').map(Number).filter(Number.isInteger).slice(0, 4) : [];
    const tabs: PreviewTab[] = [];
    for (const item of (Array.isArray(list) ? list : []).slice(0, MAX_POPUP_TABS)) {
      const tab = sanitizeTab({ ...item, kind: 'frame', id: undefined }, { origin: location.origin, ports });
      if (tab) tabs.push({ ...tab, id: crypto.randomUUID() });
    }
    return tabs;
  } catch { return []; /* 読めなければ空の窓 */ }
}

/** メニューの面。外を押すと閉じる。page は窓の外へはみ出す分を内側へ寄せる */
function MenuView({ style, clamp, onClose, children }: { style: React.CSSProperties; clamp?: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || !clamp) return;
    const room = menu.getBoundingClientRect();
    if (room.right > innerWidth - 8) menu.style.left = `${Math.max(8, Math.round(innerWidth - 8 - room.width))}px`;
    if (room.bottom > innerHeight - 8) menu.style.top = `${Math.max(8, Math.round(innerHeight - 8 - room.height))}px`;
  }, [clamp]);
  useEffect(() => {
    const off = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    addEventListener('pointerdown', off, true);
    return () => removeEventListener('pointerdown', off, true);
  }, [onClose]);
  return <MenuSurface ref={ref} className="pw-menu" style={style}>{children}</MenuSurface>;
}

export function PreviewWindow({ host }: { host: HTMLElement }) {
  const initial = useRef<PreviewTab[] | null>(null);
  initial.current ??= popupTabs();
  const [tabs, setTabs] = useState<PreviewTab[]>(initial.current);
  const [activeId, setActiveId] = useState<string | null>(initial.current.at(-1)?.id ?? null);
  const [pinned, setPinned] = useState(false);
  const maxRef = useRef<boolean | null>(desktop ? false : null);
  const [hot, setHot] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [markLeft, setMarkLeft] = useState<number | null>(null);
  const [menuError, setMenuError] = useState('');
  const [menu, setMenu] = useState<MenuState>(null);
  const [moreRect, setMoreRect] = useState<DOMRect | null>(null);

  const live = useRef({ tabs: initial.current, activeId: initial.current.at(-1)?.id ?? null });
  /** 主の画面で今開いている会話（pleiad.preview で届く）。タブの会話が同じときだけコメントの道具を使える */
  const mainSession = useRef<string | null>(null);
  /** 主の画面でコメントの束が見えている会話 → その束の scope（スレッド・子の会話も。届かない古い主の画面ではメインの会話だけ） */
  const commentScopes = useRef<Record<string, string> | null>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const loaded = useRef(new Set<string>());
  const pendingState = useRef(new Map<string, unknown>());
  const hotIndex = useRef<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const markRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const reportQueued = useRef(false);
  const chromeListeners = useRef(new Map<string, (message: ChromeMessage) => void>());
  /** タブごとの、枠の中のページの <title> の見張り（ページの JS が後から題を入れるので、読み込みの後も追う） */
  const titleWatchers = useRef(new Map<string, MutationObserver>());

  // ---- AI のブラウザーのタブ（kind: 'chrome'）。頼みと知らせは橋 → main → 主の画面（web/chrome-window-relay.mjs） ----
  const chromePost = (message: { tabId: string; method: string; args?: Record<string, unknown>; reqId?: string }) => bridge?.chrome?.(message);
  const chromeSubscribe = (id: string) => (listener: (message: ChromeMessage) => void) => {
    chromeListeners.current.set(id, listener);
    return () => { if (chromeListeners.current.get(id) === listener) chromeListeners.current.delete(id); };
  };
  function chromeInfo(id: string, { url, title }: { url: string; title: string }) {
    const tab = live.current.tabs.find(x => x.id === id);
    if (!tab || (tab.url === url && (tab.title ?? '') === title)) return;
    commit(live.current.tabs.map(x => x.id === id ? { ...x, url, title } : x), live.current.activeId);
    if (desktop) bridge!.tabInfo({ id, title, url });
  }
  const showLocalMenu = (x: number, y: number, items: ChromeMenuItem[]) => {
    const rows = items.slice(0, MENU_ITEMS_MAX);
    if (rows.some(row => !row.sep)) setMenu({ kind: 'local', local: { x, y, items: rows } });
  };

  /** 表を更新する。sync は main からの指図のように、すぐ描いてほしいとき */
  function commit(nextTabs: PreviewTab[], nextActive: string | null, sync = false) {
    live.current = { tabs: nextTabs, activeId: nextActive };
    const apply = () => { setTabs(nextTabs); setActiveId(nextActive); };
    if (sync) flushSync(apply); else apply();
  }

  // ---- 明暗（本体が localStorage に書く。別の窓の変更は storage で届く）----
  function paintBar() {
    if (!desktop) return;
    requestAnimationFrame(() => {
      const hex = (css: string) => {
        const m = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(css);
        return m ? '#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('') : null;
      };
      const color = hex(getComputedStyle(stripRef.current!).backgroundColor), symbolColor = hex(getComputedStyle(host).color);
      if (color && symbolColor) bridge!.titleBar({ color, symbolColor });
    });
  }
  /** タブの会話のコメントの束の scope。束が見えていなければ null（コメントの道具を出さない。web/preview-comment-scope.mjs） */
  const scopeOf = (tab: PreviewTab | undefined) => commentScopeFor(tab?.sessionId, mainSession.current, commentScopes.current);
  const envOf = (tab: PreviewTab | undefined, theme: string): Env => {
    const scope = scopeOf(tab);
    return { theme, comments: Boolean(scope), ...(scope ? { commentScope: scope } : {}) };
  };
  function postEnvAll(theme: string) {
    for (const [id, frame] of frames.current) postEnv(frame, envOf(live.current.tabs.find(x => x.id === id), theme));
  }
  function applyTheme(mode: string) {
    const root = host.closest<HTMLElement>(':root');
    if (root) { if (mode === 'light' || mode === 'dark') root.dataset.theme = mode; else delete root.dataset.theme; }
    paintBar();
    postEnvAll(mode);
  }
  /** 主の画面の会話・束の見えている会話が替わった: タブごとにコメントの道具を出したり消したりする */
  function applyMainSession(sessionId: string | null, scopes: Record<string, string> | null) {
    if (sessionId === mainSession.current && JSON.stringify(scopes) === JSON.stringify(commentScopes.current)) return;
    mainSession.current = sessionId;
    commentScopes.current = scopes;
    postEnvAll(readTheme());
  }

  // ---- 移ってきたタブの状態（スクロール・拡大・動画の位置）は、読み込みが終わり、枠が見えるようになってから戻す（隠れた枠は配置されず、スクロールが効かない）----
  function settleState(id: string, left = 40) {
    const frame = frames.current.get(id), state = pendingState.current.get(id);
    if (!frame || !state || !loaded.current.has(id)) return;
    if (getComputedStyle(frame).display !== 'none') { pendingState.current.delete(id); restoreFrameState(frame.contentWindow, state); return; }
    if (left > 0) requestAnimationFrame(() => settleState(id, left - 1));
  }
  // 描き終えの知らせ。隠れた窓（先に作って隠した窓）では rAF が止まるので、短い待ちとの早い方で知らせる
  function renderedSoon() {
    let sent = false;
    const send = () => { if (!sent) { sent = true; bridge!.rendered(); } };
    requestAnimationFrame(() => requestAnimationFrame(send));
    setTimeout(send, RENDER_SETTLE_MS);
  }

  // ---- 帯と窓の面の位置を main へ（drop 先の判定と、WebContentsView の置き場に使う）----
  function report() {
    if (!desktop || reportQueued.current) return;
    reportQueued.current = true;
    requestAnimationFrame(() => {
      reportQueued.current = false;
      const strip = stripRef.current, tabsEl = tabsRef.current, pane = paneRef.current;
      if (!strip || !tabsEl || !pane) return;
      const r = strip.getBoundingClientRect();
      const controls = (navigator as Navigator & { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
      const overlay = controls?.visible ? controls.getTitlebarAreaRect() : null;
      const width = overlay ? Math.min(r.width, overlay.x + overlay.width) : r.width;
      bridge!.strip({
        rect: { x: r.x, y: r.y, width, height: r.height },
        tabs: [...tabsEl.children].map(el => { const b = el.getBoundingClientRect(); return { id: (el as HTMLElement).dataset.id, rect: { x: b.x, y: b.y, width: b.width, height: b.height } }; }),
      });
      const p = pane.getBoundingClientRect();
      bridge!.pane({ x: p.x, y: p.y, width: p.width, height: p.height });
    });
  }

  // ---- タブの操作 ----
  function activate(id: string, { notify = true } = {}) {
    if (!live.current.tabs.some(x => x.id === id)) return;
    commit(live.current.tabs, id, true);
    if (notify && desktop) bridge!.active(id);
  }
  function addTab(tab: PreviewTab, { state = null, index = null, activate: show = true }: { state?: unknown; index?: number | null; activate?: boolean } = {}) {
    const { tabs: current, activeId: currentActive } = live.current;
    if (current.some(x => x.id === tab.id)) return;
    const at = index == null ? current.length : Math.max(0, Math.min(index, current.length));
    const next = [...current.slice(0, at), tab, ...current.slice(at)];
    if (inFrame(tab)) { if (state) pendingState.current.set(tab.id, state); } else if (desktop) renderedSoon();
    const active = show || !currentActive ? tab.id : currentActive;
    commit(next, active, true);
    if (show && desktop) bridge!.active(active);
  }
  function removeLocal(id: string) {
    const { tabs: current, activeId: currentActive } = live.current;
    const i = current.findIndex(x => x.id === id);
    if (i < 0) return;
    const next = current.filter(x => x.id !== id);
    loaded.current.delete(id); pendingState.current.delete(id); unwatchTitle(id);
    commit(next, currentActive === id ? next[Math.min(i, next.length - 1)]?.id ?? null : currentActive, true);
  }
  function closeTab(id: string) {
    removeLocal(id);
    if (desktop) bridge!.tabClosed(id);
    else if (!live.current.tabs.length) window.close();
  }
  function reorderLocal(id: string, index: number) {
    const current = [...live.current.tabs];
    const from = current.findIndex(x => x.id === id);
    if (from < 0) return;
    const [tab] = current.splice(from, 1);
    current.splice(Math.min(index > from ? index - 1 : index, current.length), 0, tab);
    commit(current, live.current.activeId, true);
  }
  function toPanel(id: string | null) {
    const tab = live.current.tabs.find(x => x.id === id);
    if (!tab) return;
    if (desktop) bridge!.toPanel(id);
    else { channel?.postMessage({ type: 'to-panel', url: tab.url, title: tab.title, sessionId: tab.sessionId ?? null }); closeTab(tab.id); }
  }
  /**
   * ページの中のリンクで、そのタブを別のページへ移す（右パネルと同じく今のタブで開く）。
   * 新しい URL は移すと決めたときに main へ知らせる（読み込みの途中で［右パネルに入れる］を押しても新しいページを渡す。隔離の origin は読み込み後に URL を読めない）。題は読み込みが終わってから（onFrameLoad）
   */
  function followLink(id: string, url: string) {
    const tab = live.current.tabs.find(x => x.id === id);
    if (!tab || tab.url === url) return;
    loaded.current.delete(id); pendingState.current.delete(id); unwatchTitle(id);
    commit(live.current.tabs.map(x => x.id === id ? { ...x, url } : x), live.current.activeId);
    if (desktop) bridge!.tabInfo({ id, url });
  }
  /** タブの題を替える。同じ題なら何もしない（main への tabInfo を重ねて送らない） */
  function setTitle(id: string, title: string) {
    const tab = live.current.tabs.find(x => x.id === id);
    if (!title || !tab || (tab.title ?? '') === title) return;
    commit(live.current.tabs.map(x => x.id === id ? { ...x, title } : x), live.current.activeId);
    if (desktop) bridge!.tabInfo({ id, title });
  }
  function unwatchTitle(id: string) {
    titleWatchers.current.get(id)?.disconnect();
    titleWatchers.current.delete(id);
  }
  /** 枠の中のページ（同じ origin）の題を今読み、その後の変化も追う。隔離の origin は読めないので、前の題のまま */
  function watchTitle(id: string, frame: HTMLIFrameElement) {
    unwatchTitle(id);
    let doc: Document | null = null;
    try { doc = frame.contentDocument; } catch { /* 隔離の origin は読めない */ }
    if (!doc?.documentElement) return;
    const read = () => setTitle(id, pageTitle(doc!.title));
    read();
    const View = doc.defaultView?.MutationObserver ?? MutationObserver;
    const observer = new View(read);
    // <title> の差し替え・中の文字の書き換えの両方を拾う（document.title = は <title> の子の文字を替える）
    observer.observe(doc.head ?? doc.documentElement, { subtree: true, childList: true, characterData: true });
    titleWatchers.current.set(id, observer);
  }
  function onFrameLoad(tab: PreviewTab, frame: HTMLIFrameElement) {
    if (loaded.current.has(tab.id)) { unwatchTitle(tab.id); return; }   // 最初の読み込みだけ（中での移動では、状態も題も読み直さない。前のページの見張りは外す）
    loaded.current.add(tab.id);
    settleState(tab.id);
    watchTitle(tab.id, frame);
    postEnv(frame, envOf(tab, readTheme()));
    postWindow(frame, { max: maxRef.current });
    if (desktop) renderedSoon();
  }

  // ---- 描いた後: 出ている枠・帯の位置 ----
  useLayoutEffect(() => {
    for (const [id, frame] of frames.current) setShown(frame, id === activeId, { kind: 'fast' });
    if (activeId) settleState(activeId);
    report();
    requestAnimationFrame(report);
  }, [tabs, activeId]);
  useLayoutEffect(() => {
    if (markRef.current) setShown(markRef.current, markLeft != null, { kind: 'fast' });
  }, [markLeft]);

  // ---- ページからの頼み（pleiad:page-request）。受け手は主の画面。窓は検査して渡し、返事とメニューを受けて描く ----
  // PC: 橋 → main プロセス → 主の画面。ブラウザー版: window.opener への postMessage（同じ origin だけ）
  function relay(message: unknown) {
    if (desktop) { bridge!.page(message); return; }
    try { window.opener?.postMessage({ type: PAGE_MESSAGE, message }, location.origin); } catch { /* 開いた画面が無ければ届かない */ }
  }
  function onPageMessage(message: any) {
    if (message?.kind === 'menu-error') { setMenuError(String(message.text ?? '').slice(0, MENU_LABEL_MAX)); return; }
    if (message?.kind === 'menu') {
      setMenuError('');
      const { menuId, x, y, items } = message;
      const rows = (Array.isArray(items) ? items : []).slice(0, MENU_ITEMS_MAX);
      if (!rows.length || !Number.isFinite(x) || !Number.isFinite(y)) { setMenu(null); return; }
      setMenu({ kind: 'page', page: { menuId, x, y, items: rows } });
      return;
    }
    if (message?.kind !== 'reply' || typeof message.requestId !== 'string') return;
    frames.current.get(message.tabId)?.contentWindow?.postMessage({ type: 'pleiad:page-result', requestId: message.requestId, ok: message.ok === true,
      ...(message.ok === true ? { result: message.result ?? null } : { error: String(message.error ?? 'unavailable').slice(0, 200) }) }, location.origin);
  }

  // view のタブ（別ホストのページを開いたもの）は main の WebContentsView で、この画面の上に重なる。メニューを出している間は main に隠してもらう
  const menuOpen = menu != null;
  useEffect(() => { if (desktop) bridge!.overlay?.(menuOpen); }, [menuOpen]);
  // 隠す直前の view の絵（main の capturePage）を、view と同じ位置に敷く。view が隠れても中身が白くならない。敷き終えたら main に知らせる
  const [backdrop, setBackdrop] = useState<{ seq: number; tabId: string; url: string } | null>(null);
  const backdropUrl = useRef<string | null>(null);
  useEffect(() => {
    if (!desktop) return;
    bridge!.onBackdrop?.((message: { seq: number; tabId: string; png: Uint8Array } | null) => {
      const next = message && message.png instanceof Uint8Array && message.png.length
        ? { seq: message.seq, tabId: message.tabId, url: URL.createObjectURL(new Blob([message.png as BlobPart], { type: 'image/png' })) } : null;
      if (backdropUrl.current) URL.revokeObjectURL(backdropUrl.current);
      backdropUrl.current = next?.url ?? null;
      setBackdrop(next);
    });
    return () => { if (backdropUrl.current) { URL.revokeObjectURL(backdropUrl.current); backdropUrl.current = null; } };
  }, []);
  const backdropPainted = (seq: number) => requestAnimationFrame(() => requestAnimationFrame(() => bridge!.backdropReady?.(seq)));

  // ---- 一度だけつなぐもの ----
  useEffect(() => {
    host.closest(':root')?.classList.toggle('desktop', desktop);
    // Mac の窓は左上に OS の信号の 3 つが重なる（主の窓の :root.mac と同じ印）
    host.closest(':root')?.classList.toggle('mac', desktop && (bridge as { platform?: unknown }).platform === 'darwin');
    document.title = t('tabs:address.windowTitle');
    applyTheme(readTheme());
    const onStorage = (e: StorageEvent) => { if (e.key === 'pleiad-theme') applyTheme(readTheme()); };
    const onChannel = (e: MessageEvent) => {
      if (e.data?.type === 'env' && e.data.env?.theme) applyTheme(e.data.env.theme);
      else if (e.data?.type === 'session') applyMainSession(typeof e.data.sessionId === 'string' ? e.data.sessionId : null, readScopes(e.data.scopes));
    };
    const dark = matchMedia('(prefers-color-scheme: dark)');
    // 自動配色は各ページが追随する。設定を再送すると操作中のページが読み直される。
    const onScheme = () => { if (readTheme() === 'auto') paintBar(); };
    window.addEventListener('storage', onStorage);
    channel?.addEventListener('message', onChannel);
    channel?.postMessage({ type: 'session-wanted' });
    dark.addEventListener('change', onScheme);

    const observer = new ResizeObserver(report);
    observer.observe(stripRef.current!); observer.observe(paneRef.current!);
    window.addEventListener('resize', report);

    const front = () => { host.classList.toggle('front', document.hasFocus()); paintBar(); };
    addEventListener('focus', front); addEventListener('blur', front); front();

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== location.origin) return;
      if (!desktop && event.source === window.opener) { if (event.data?.type === PAGE_MESSAGE + '-reply') onPageMessage(event.data.message); return; }
      const found = [...frames.current].find(([, frame]) => frame.contentWindow === event.source);
      const tab = found && live.current.tabs.find(x => x.id === found[0]);
      // 窓の中の画面からの、窓への頼み。hello は画面のリスナーができた合図（読み込みの load より遅いので、状態を送り直す）
      const type = event.data?.type;
      if (found && tab && type === 'pleiad:env-wanted') {
        postEnv(found[1], envOf(tab, readTheme()));
        // 主の画面の会話が分からない・このタブの会話の束が分からない（スレッド・子の会話から開いた直後）ときは、主の画面に聞き直す
        if (mainSession.current == null || (tab.sessionId && !scopeOf(tab))) channel?.postMessage({ type: 'session-wanted' });
        return;
      }
      if (found && tab && type === 'pleiad:preview-window-hello') { postWindow(found[1], { max: maxRef.current }); return; }
      if (found && tab && type === 'pleiad:preview-window-action') {
        const action = event.data.action;
        if (!WINDOW_ACTIONS.has(action)) return;
        if (action === 'toPanel') toPanel(tab.id);
        else if (action === 'close') closeTab(tab.id);
        else if (action === 'max' && desktop) bridge!.maximize?.();
        return;
      }
      if (!found || !tab?.sessionId) return;   // 会話の分からないタブの頼みは受けない
      // ページの中のリンク（最近のファイル・フォルダーの一覧・git など）。ページは親に任せて自分では移らないので、窓がタブを移す
      if (type === 'pleiad:page-open') {
        const href = pageLinkOf(event.data, tab.sessionId, location.origin);
        if (href) followLink(tab.id, href);
        return;
      }
      const request = pageRequestOf(event.data, tab.sessionId);
      if (request) relay({ kind: 'request', tabId: tab.id, sessionId: tab.sessionId, request: framePoint(request, found[1].getBoundingClientRect()) });
    };
    window.addEventListener('message', onMessage);

    // タブの drag（窓どうし・右パネル。ブラウザー版は並べ替えだけ）
    const strip = stripRef.current!;
    const showMark = (index: number | null) => {
      hotIndex.current = index;
      const els = [...tabsRef.current!.children] as HTMLElement[];
      if (index == null || !els.length) { setMarkLeft(null); return; }
      const sb = strip.getBoundingClientRect();
      const x = index >= els.length ? els.at(-1)!.getBoundingClientRect().right : els[index].getBoundingClientRect().left;
      setMarkLeft(Math.round(x - sb.left));
    };
    const detach = attachTabDrag({
      strip,
      tabAt: (e: PointerEvent) => (e.target as Element).closest?.<HTMLElement>('.pw-tab') ?? null,
      onStart: (tab: HTMLElement, screen: unknown) => { setDragging(tab.dataset.id ?? null); if (desktop) bridge!.drag({ phase: 'start', tabId: tab.dataset.id, screen }); },
      onMove: (tab: HTMLElement, screen: unknown, e: PointerEvent) => {
        const sb = strip.getBoundingClientRect();
        const inside = e.clientY >= sb.top - 12 && e.clientY <= sb.bottom + 12 && e.clientX >= sb.left && e.clientX <= sb.right;
        if (inside) {
          const els = ([...tabsRef.current!.children] as HTMLElement[]).filter(el => el !== tab);
          const at = els.findIndex(el => { const b = el.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
          const slot = at < 0 ? live.current.tabs.length : live.current.tabs.findIndex(x => x.id === els[at].dataset.id);
          showMark(slot);
        } else showMark(null);
        if (desktop) bridge!.drag({ phase: 'move', tabId: tab.dataset.id, screen });
      },
      onEnd: (tab: HTMLElement, screen: unknown) => {
        setDragging(null);
        const id = tab.dataset.id!;
        if (desktop) bridge!.drag({ phase: 'end', tabId: id, screen });
        else if (hotIndex.current != null) reorderLocal(id, hotIndex.current);
        showMark(null);
      },
      onCancel: (tab: HTMLElement) => { setDragging(null); showMark(null); if (desktop) bridge!.drag({ phase: 'cancel', tabId: tab.dataset.id, screen: { x: 0, y: 0 } }); },
    });

    // main からの指図
    if (desktop) {
      bridge!.onAddTab(({ tab, state, index, activate: show }: { tab: PreviewTab; state: unknown; index: number | null; activate: boolean }) => addTab(tab, { state, index, activate: show }));
      bridge!.onRemoveTab((id: string) => removeLocal(id));
      bridge!.onActivate((id: string) => activate(id, { notify: false }));
      bridge!.onReorder(({ id, index }: { id: string; index: number }) => reorderLocal(id, index));
      bridge!.onTabTitle?.(({ id, title }: { id: string; title: unknown }) => {
        if (typeof id === 'string' && typeof title === 'string') setTitle(id, pageTitle(title).slice(0, 200));
      });
      bridge!.onPage(onPageMessage);
      bridge!.onPinned((value: unknown) => setPinned(value === true));
      bridge!.onMaximized?.((value: unknown) => {
        maxRef.current = value === true;
        for (const frame of frames.current.values()) postWindow(frame, { max: maxRef.current });
      });
      bridge!.onChrome?.(({ tabId, message }: { tabId: string; message: ChromeMessage }) => chromeListeners.current.get(tabId)?.(message));
      bridge!.onHot(({ on, index }: { on: boolean; index: number | null }) => {
        setHot(Boolean(on));
        showMark(on ? index ?? null : null);
      });
      bridge!.onCapture(({ reqId, ids }: { reqId: string; ids: string[] }) => {
        const states: Record<string, unknown> = {};
        for (const id of ids) { const s = captureFrameState(frames.current.get(id)?.contentWindow); if (s) states[id] = s; }
        bridge!.captured({ reqId, states });
      });
      bridge!.ready();
    }
    return () => {
      window.removeEventListener('storage', onStorage);
      channel?.removeEventListener('message', onChannel);
      dark.removeEventListener('change', onScheme);
      observer.disconnect();
      window.removeEventListener('resize', report);
      removeEventListener('focus', front); removeEventListener('blur', front);
      window.removeEventListener('message', onMessage);
      detach();
      for (const observer of titleWatchers.current.values()) observer.disconnect();
      titleWatchers.current.clear();
    };
  }, []);

  const current = tabs.find(x => x.id === activeId);
  const moreLabel = t('tabs:address.more');
  const pinLabel = pinned ? t('tabs:address.unpinWindow') : t('tabs:address.pinWindow');
  return <>
    <div className="pw-edge" />
    {menuError && <div className="pw-menu-error" role="alert">
      {menuError}
      <Button className="pw-btn" aria-label={t('files.toastClose')} onClick={() => setMenuError('')}><Icon name="close" /></Button>
    </div>}
    {!desktop && <header className="pw-head">
      <span className="pw-title">{t('tabs:address.windowTitle')}</span>
      <Input readOnly aria-label={t('tabs:address.windowAddress')} value={current?.url ?? ''} />
    </header>}
    <div className={hot ? 'pw-strip hot' : 'pw-strip'} ref={stripRef}>
      <TabList className="pw-tabs" ref={tabsRef}>
        {tabs.map(tab => <Tab key={tab.id} className={dragging === tab.id ? 'pw-tab dragging' : 'pw-tab'} data-id={tab.id}
          aria-selected={tab.id === activeId} title={tab.title || tab.url} onClick={() => activate(tab.id)}>
          <span className="pw-label">{label(tab)}</span>
          <Button className="pw-x" data-no-drag="" title={t('tabs:address.closeTab')} aria-label={t('tabs:address.closeTab')}
            onClick={event => { event.stopPropagation(); closeTab(tab.id); }}><Icon name="close" /></Button>
        </Tab>)}
      </TabList>
      <div className="pw-tools">
        {desktop && <Button className="pw-btn" title={pinLabel} aria-label={pinLabel} aria-pressed={pinned}
          onClick={() => { const next = !pinned; setPinned(next); bridge!.pin(next); }}><Icon name="pin" /></Button>}
        <Button className="pw-btn" ref={moreRef} title={moreLabel} aria-label={moreLabel}
          onClick={() => { setMoreRect(moreRef.current!.getBoundingClientRect()); setMenu({ kind: 'more' }); }}><Icon name="more" /></Button>
      </div>
      <div className="pw-mark" ref={markRef} hidden style={{ left: markLeft ?? undefined }} />
    </div>
    <main className="pw-pane" ref={paneRef}>
      {desktop && tabs.filter(tab => tab.kind === 'chrome').map(tab => <ChromeTab key={tab.id} tab={tab} active={tab.id === activeId}
        post={chromePost} subscribe={chromeSubscribe(tab.id)} onInfo={info => chromeInfo(tab.id, info)} showMenu={showLocalMenu} />)}
      {tabs.filter(inFrame).map(tab => <iframe key={tab.id} src={tab.url} title={label(tab)} referrerPolicy="no-referrer" hidden
        ref={node => { if (node) frames.current.set(tab.id, node); else frames.current.delete(tab.id); }}
        onLoad={event => onFrameLoad(tab, event.currentTarget)} />)}
      {!tabs.length && <div className="pw-empty" />}
      {backdrop && backdrop.tabId === activeId && <img className="pw-backdrop" src={backdrop.url} alt="" draggable={false}
        onLoad={() => backdropPainted(backdrop.seq)} onError={() => bridge!.backdropReady?.(backdrop.seq)} />}
    </main>
    {menu?.kind === 'more' && moreRect && <MenuView onClose={() => setMenu(null)}
      style={{ top: Math.round(moreRect.bottom + 4), right: Math.max(8, Math.round(innerWidth - moreRect.right)) }}>
      <MenuAction autoFocus onClick={() => { setMenu(null); toPanel(live.current.activeId); }}><Icon name="panel" />{t('tabs:address.intoPanel')}</MenuAction>
      {desktop && <MenuAction onClick={() => { setMenu(null); bridge!.close(); }}><Icon name="close" />{t('tabs:address.closeWindow')}</MenuAction>}
    </MenuView>}
    {menu?.kind === 'page' && <MenuView clamp onClose={() => setMenu(null)}
      style={{ left: Math.max(8, Math.round(menu.page.x)), top: Math.max(8, Math.round(menu.page.y)) }}>
      {menu.page.items.map((row, index) => (row as { sep?: boolean })?.sep
        ? <hr key={index} className="pw-sep" />
        : <MenuAction key={index} autoFocus={menu.page.items.findIndex(r => !(r as { sep?: boolean })?.sep) === index}
            onClick={event => {
              if (!event.isTrusted || !navigator.userActivation.isActive) return;
              setMenu(null);
              relay({ kind: 'menu-pick', menuId: menu.page.menuId, index });
            }}>
            {String((row as { label?: unknown })?.label ?? '').slice(0, MENU_LABEL_MAX)}</MenuAction>)}
    </MenuView>}
    {menu?.kind === 'local' && <MenuView clamp onClose={() => setMenu(null)}
      style={{ left: Math.max(8, Math.round(menu.local.x)), top: Math.max(8, Math.round(menu.local.y)) }}>
      {menu.local.items.map((row, index) => row.sep
        ? <hr key={index} className="pw-sep" />
        : <MenuAction key={index} disabled={row.disabled} autoFocus={menu.local.items.findIndex(r => !r.sep && !r.disabled) === index}
            onClick={() => { setMenu(null); row.onClick?.(); }}>
            <span className="pw-menu-label">{String(row.label ?? '').slice(0, MENU_LABEL_MAX)}</span>
            {row.hint && <span className="pw-menu-hint">{row.hint}</span>}</MenuAction>)}
    </MenuView>}
  </>;
}
