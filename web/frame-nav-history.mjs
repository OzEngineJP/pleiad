import { personStorage } from './person-storage.mjs';
// 戻る・進む・履歴の記録。場所の列はブラウザーのハッシュの履歴（pushState/popstate）を使い、
// 一覧に出す最近の場所だけこの端末の localStorage に覚える。
// 画面の部品（‹ › と履歴の一覧）は web/ui/frame/NavHistory.tsx が、この記録の状態から描く
import { panes } from './history-page.mjs';
import { remoteBridge } from './shell-bridge.mjs';
import { t } from './i18n.mjs';
import { frameHash, readFrameRoute } from './frame-routes.mjs';
import { isComposingKey, isMac } from './keyboard.mjs';

const STORE_KEY = 'pleiad-nav-history-v1';
const MAX_ENTRIES = 50;
const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;
/** 読み位置を覚える動く部分の名前。部分そのものは呼び出し側（scrollers）が渡す */
const SCROLL_PARTS = ['chat', 'feed', 'thread', 'page', 'settings', 'area'];

const routeKey = route => frameHash(route);
const stateWithIndex = (index, generation) => ({
  ...(history.state && typeof history.state === 'object' ? history.state : {}),
  pleiadNavIndex: index,
  pleiadNavGeneration: generation,
});

function readStored() {
  try {
    const rows = JSON.parse(personStorage().getItem(STORE_KEY) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row && typeof row.hash === 'string' && readFrameRoute(row.hash)).slice(0, MAX_ENTRIES);
  } catch { return []; }
}

function writeStored(rows) {
  try { personStorage().setItem(STORE_KEY, JSON.stringify(rows.slice(0, MAX_ENTRIES))); } catch { /* 保存できなくても動く */ }
}

const dayStart = time => { const d = new Date(time); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
function dayLabel(time, now, lang) {
  const diff = Math.round((dayStart(now) - dayStart(time)) / 86400000);
  if (diff <= 0) return t('app.nav.today');
  if (diff === 1) return t('app.nav.yesterday');
  return new Intl.DateTimeFormat(lang || undefined, { month: 'numeric', day: 'numeric' }).format(time);
}
function ageLabel(time, now) {
  const diff = Math.max(0, now - time);
  if (diff < 60000) return t('app.nav.now');
  if (diff < 3600000) return t('app.nav.minutes', { count: Math.floor(diff / 60000) });
  if (diff < 86400000) return t('app.nav.hours', { count: Math.floor(diff / 3600000) });
  return t('app.nav.days', { count: Math.floor(diff / 86400000) });
}

/** 直前の場所のスクロール位置。URL の場所ごとに、会話・チャンネル・スレッド・ページ・設定の動く部分を覚える */
function captureScrollPositions(parts) {
  const read = {};
  for (const name of SCROLL_PARTS) {
    const node = parts?.[name];
    if (node) read[name] = node.scrollTop;
  }
  const anchor = panes.get(parts?.chat)?.position();
  if (anchor) { read.anchor = anchor; delete read.chat; }
  return read;
}

function applyScrollPositions(parts, saved) {
  if (!saved) return;
  for (const name of SCROLL_PARTS) {
    const node = parts?.[name];
    if (node && typeof saved[name] === 'number') node.scrollTop = saved[name];
  }
}

/**
 * 画面枠の戻る・進む・履歴。
 * describeRoute(route) は { title, kind } を返す。kind は chat/channel/thread/page/settings/area。
 * desktop はデスクトップ版の窓か（上の帯に ‹ › と履歴を出す）、lang は日付の言語、
 * scrollers() は読み位置を覚える動く部分（{ chat, feed, thread, page, settings, area }）を返す。
 * 画面の部品は subscribe / getSnapshot で状態を読み、back・forward・openPop などで動かす。
 */
export function createFrameNavHistory({ plusBrowser, describeRoute, navigate, desktop: desktopShell = false, lang = () => undefined, scrollers = () => ({}) }) {
  const mobileShell = remoteBridge(globalThis.window)?.shell === 'mobile';
  const desktop = !plusBrowser && Boolean(desktopShell);
  // Plus のブラウザーではブラウザー自身の戻る操作に任せ、キー・マウスは奪わない。モバイル版の殻はホストの画面なので、Plus の契約が乗っても扱う
  const navigationInput = !plusBrowser || mobileShell;
  let entries = readStored();
  // 戻る・進むの列は起動ごとに空にする。読み直しで残ったブラウザーの履歴ではなく、この起動で積んだ場所だけを数える
  let index = 0;
  let max = 0;
  let popOpen = false;
  let popFocus = false;
  // 一覧を閉じたあと、フォーカスを戻す先の印（数が変わったら、その部品がフォーカスを取る）
  let focusList = 0;
  const listeners = new Set();
  let snapshot = null;
  const scrollMemory = new Map();
  let routePaintRevision = 0;
  const navGeneration = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const timeOf = () => Date.now();

  try { history.replaceState(stateWithIndex(0, navGeneration), '', location.href); } catch { /* file:// などでは触らない */ }

  const canBack = () => index > 0;
  const canForward = () => index < max;

  // i18n-dynamic: app.nav.kind.
  const kindTitle = kind => t(`app.nav.kind.${kind}`);

  /** 場所の題と種類。題がまだ読めない（描かれていない・前の場所の見出しが残っている）間は title が空 */
  function describe(route) {
    const got = describeRoute?.(route) ?? null;
    const kind = got?.kind ?? (route.area === 'settings' ? 'settings' : route.area === 'pages' ? 'page' : route.area === 'channels' ? 'channel' : 'chat');
    return { title: got?.title || '', kind };
  }

  function remember(route) {
    const hash = routeKey(route);
    const old = entries.find(row => row.hash === hash);
    const { title, kind } = describe(route);
    // 題が読めなければ、前に覚えた題を残す（無ければ種類の名前）。描き終わった後の読み直しで本当の題にする
    const entry = { hash, title: title || old?.title || kindTitle(kind), kind, at: timeOf() };
    entries = [entry, ...entries.filter(row => row.hash !== hash)].slice(0, MAX_ENTRIES);
    writeStored(entries);
  }

  /** 覚えた場所の題を今の画面から読み直す。読めないときは今の記録のまま。変えたら true */
  function refreshRemembered(route) {
    const hash = routeKey(route);
    const row = entries.find(item => item.hash === hash);
    if (!row) return false;
    const next = describe(route);
    if (!next.title || (row.title === next.title && row.kind === next.kind)) return false;
    row.title = next.title;
    row.kind = next.kind;
    writeStored(entries);
    return true;
  }

  /** 今の場所（URL の場所）の題を読み直す。一覧を開くとき */
  function refreshCurrent() {
    const route = readFrameRoute(location.hash);
    if (route) refreshRemembered(route);
  }

  function updateDocumentTitle(route) {
    const { title, kind } = describe(route);
    const shown = title || entries.find(row => row.hash === routeKey(route))?.title || kindTitle(kind);
    document.title = shown ? `${shown} · Pleiad` : 'Pleiad';
  }

  /** 一覧に出す行。日ごとにまとめ、今の場所に印を付ける */
  function groupsOf(currentHash) {
    const now = timeOf();
    const groups = [];
    for (const row of entries) {
      const label = dayLabel(row.at, now, lang());
      let group = groups.at(-1);
      if (!group || group.label !== label) groups.push(group = { label, rows: [] });
      const kindLabel = kindTitle(row.kind);
      group.rows.push({ hash: row.hash, title: row.title, kind: row.kind, kindLabel, age: ageLabel(row.at, now), current: row.hash === currentHash });
    }
    return groups;
  }

  function paint() {
    snapshot = Object.freeze({
      desktop, canBack: canBack(), canForward: canForward(),
      popOpen, popFocus, focusList,
      groups: popOpen ? groupsOf(location.hash) : [],
    });
    for (const listener of [...listeners]) listener();
  }

  function back() { if (canBack()) history.back(); }
  function forward() { if (canForward()) history.forward(); }

  function openPop(focus = false) {
    if (!desktop || popOpen) return;
    refreshCurrent();
    popOpen = true;
    popFocus = Boolean(focus);
    paint();
  }

  function closePop(returnFocus = false) {
    if (!popOpen) return;
    popOpen = false;
    popFocus = false;
    if (returnFocus) focusList += 1;
    paint();
  }

  function togglePop(focus = false) {
    if (popOpen) closePop(false);
    else openPop(focus);
  }

  function choose(hash) {
    const route = readFrameRoute(hash);
    if (!route) return;
    closePop(true);
    void navigate(route, { navHistory: true })?.catch?.(console.error);
  }

  function notePopstate() {
    const own = history.state?.pleiadNavGeneration === navGeneration && Number.isInteger(history.state?.pleiadNavIndex);
    if (own) {
      index = history.state.pleiadNavIndex;
      max = Math.max(max, index);
    } else {
      // 読み直し前の履歴には、この起動の印が無い。そこへブラウザーの戻るで入っても、この起動の列をつなげない
      index = 0;
      max = 0;
    }
    paint();
  }

  function writeHash(hash, replace = false) {
    if (location.hash === hash) return;
    try {
      if (replace) history.replaceState(stateWithIndex(index, navGeneration), '', hash);
      else {
        index += 1;
        max = index;
        history.pushState(stateWithIndex(index, navGeneration), '', hash);
      }
    } catch { /* history を触れない環境では画面だけ進める */ }
    paint();
  }

  function noteRoute(route) {
    const attempt = ++routePaintRevision;
    remember(route);
    updateDocumentTitle(route);
    paint();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (attempt !== routePaintRevision) return;
      refreshRemembered(route);
      updateDocumentTitle(route);
      paint();
    }));
  }

  /** 離れる場所の読み位置を覚え、その場所の題も読み直す（開いた直後には描かれていなかった題を、離れる前に拾う） */
  function captureScroll(route) {
    scrollMemory.set(routeKey(route), captureScrollPositions(scrollers()));
    if (refreshRemembered(route)) paint();
  }

  function restoreScroll(route) {
    const saved = scrollMemory.get(routeKey(route));
    if (!saved) return;
    requestAnimationFrame(() => requestAnimationFrame(() => applyScrollPositions(scrollers(), saved)));
  }

  const onKeydown = event => {
    if (event.defaultPrevented || isComposingKey(event)) return;
    const backKey = (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowLeft') ||
      (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key === '[') ||
      (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === '[');
    const fwdKey = (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowRight') ||
      (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key === ']') ||
      (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === ']');
    if (!backKey && !fwdKey) return;
    // macOS の Option+← は編集欄では語の移動。⌘[ は衝突しないが、字の入力中の Alt+← は奪わない
    const editable = event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]');
    if (editable && event.altKey && isMac()) return;
    if (backKey && canBack()) { event.preventDefault(); closePop(false); history.back(); }
    else if (fwdKey && canForward()) { event.preventDefault(); closePop(false); history.forward(); }
  };
  const onMouseup = event => {
    if (event.button === MOUSE_BACK && canBack()) { event.preventDefault(); history.back(); }
    else if (event.button === MOUSE_FORWARD && canForward()) { event.preventDefault(); history.forward(); }
  };
  const listenKeys = navigationInput;
  // Windows のデスクトップ版は、マウスの戻る・進むを窓（main の app-command）が受ける
  const listenMouse = navigationInput && !(desktop && /Windows/.test(navigator.userAgent));
  if (listenKeys) document.addEventListener('keydown', onKeydown);
  if (listenMouse) document.addEventListener('mouseup', onMouseup);

  paint();

  return {
    position: route => scrollMemory.get(routeKey(route))?.anchor,
    canBack, canForward, notePopstate, writeHash, noteRoute, captureScroll, restoreScroll,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => snapshot,
    back, forward, openPop, closePop, togglePop, choose,
    dispose: () => {
      listeners.clear();
      if (listenKeys) document.removeEventListener('keydown', onKeydown);
      if (listenMouse) document.removeEventListener('mouseup', onMouseup);
    },
  };
}
