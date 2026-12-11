// 戻る・進む・履歴。場所の列はブラウザーのハッシュの履歴（pushState/popstate）を使い、
// 一覧に出す最近の場所だけこの端末の localStorage に覚える。
import { t } from './i18n.mjs';
import { frameHash, readFrameRoute } from './frame-routes.mjs';
import { isComposingKey, isMac } from './keyboard.mjs';
import { setShown } from './motion.mjs';

const STORE_KEY = 'pleiad-nav-history-v1';
const MAX_ENTRIES = 50;
const LONG_PRESS_MS = 450;
const MOUSE_BACK = 3;
const MOUSE_FORWARD = 4;

const svg = (path) => `<svg class="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const ICONS = {
  back: svg('m14 5-7 7 7 7'),
  forward: svg('m10 5 7 7-7 7'),
  history: svg('M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2'),
  tick: svg('m5 12.5 4.5 4.5L19 7'),
  chat: svg('M4 5h16v11H8l-4 3z'),
  channel: '<span aria-hidden="true" class="fnh-hash">#</span>',
  thread: svg('M20 12a8 8 0 0 1-11.6 7.1L4 20l.9-4.4A8 8 0 1 1 20 12z'),
  page: svg('M7 3h6l6 6v12H7zM13 3v6h6'),
  settings: svg('m9.5 3-.5 2a8 8 0 0 0-1.5.9l-2-.6-2.5 4.4 1.5 1.4a8 8 0 0 0 0 1.8L3 14.3l2.5 4.4 2-.6A8 8 0 0 0 9 19l.5 2h5l.5-2a8 8 0 0 0 1.5-.9l2 .6 2.5-4.4-1.5-1.4a8 8 0 0 0 0-1.8L21 9.7l-2.5-4.4-2 .6A8 8 0 0 0 15 5l-.5-2z'),
};

const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const routeKey = route => frameHash(route);
const stateWithIndex = (index, generation) => ({
  ...(history.state && typeof history.state === 'object' ? history.state : {}),
  pleiadNavIndex: index,
  pleiadNavGeneration: generation,
});

function readStored() {
  try {
    const rows = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row && typeof row.hash === 'string' && readFrameRoute(row.hash)).slice(0, MAX_ENTRIES);
  } catch { return []; }
}

function writeStored(rows) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(rows.slice(0, MAX_ENTRIES))); } catch { /* 保存できなくても動く */ }
}

const dayStart = time => { const d = new Date(time); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
function dayLabel(time, now) {
  const diff = Math.round((dayStart(now) - dayStart(time)) / 86400000);
  if (diff <= 0) return t('app.nav.today');
  if (diff === 1) return t('app.nav.yesterday');
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, { month: 'numeric', day: 'numeric' }).format(time);
}
function ageLabel(time, now) {
  const diff = Math.max(0, now - time);
  if (diff < 60000) return t('app.nav.now');
  if (diff < 3600000) return t('app.nav.minutes', { count: Math.floor(diff / 60000) });
  if (diff < 86400000) return t('app.nav.hours', { count: Math.floor(diff / 3600000) });
  return t('app.nav.days', { count: Math.floor(diff / 86400000) });
}

/** 直前の場所のスクロール位置。URL の場所ごとに、会話・チャンネル・スレッド・ページ・設定の動く部分を覚える */
function captureScrollPositions() {
  const read = {};
  const put = (name, node) => { if (node) read[name] = node.scrollTop; };
  put('chat', document.getElementById('log'));
  put('feed', document.querySelector('#chFeed .ch-log'));
  put('thread', document.querySelector('#chThread .th-log'));
  put('page', document.querySelector('#appAreaView .wp-scroll'));
  put('settings', document.querySelector('.settings-view .settings-content'));
  put('area', document.getElementById('appAreaBodies'));
  return read;
}

function applyScrollPositions(saved) {
  if (!saved) return;
  const write = (name, node) => { if (node && typeof saved[name] === 'number') node.scrollTop = saved[name]; };
  write('chat', document.getElementById('log'));
  write('feed', document.querySelector('#chFeed .ch-log'));
  write('thread', document.querySelector('#chThread .th-log'));
  write('page', document.querySelector('#appAreaView .wp-scroll'));
  write('settings', document.querySelector('.settings-view .settings-content'));
  write('area', document.getElementById('appAreaBodies'));
}

function paintShown(node, on) {
  if (!node || node.hidden === !on) return;
  void setShown(node, on);
}

/**
 * 画面枠の戻る・進む・履歴。
 * describeRoute(route) は { title, kind } を返す。kind は chat/channel/thread/page/settings/area。
 */
export function createFrameNavHistory({ plusBrowser, describeRoute, navigate }) {
  const mobileShell = globalThis.window?.plyRemote?.shell === 'mobile';
  const desktop = !plusBrowser && document.documentElement.classList.contains('desktop');
  // Plus のブラウザーには画面内のボタンを出さない。モバイル版の殻はホストの画面なので、Plus の契約が乗っても ‹ を出す
  const buttonsVisible = !plusBrowser || mobileShell;
  let entries = readStored();
  // 戻る・進むの列は起動ごとに空にする。読み直しで残ったブラウザーの履歴ではなく、この起動で積んだ場所だけを数える
  let index = 0;
  let max = 0;
  let popOpen = false;
  let sheetOpen = false;
  let suppressClick = false;
  let longPress = 0;
  const scrollMemory = new Map();
  let routePaintRevision = 0;
  const navGeneration = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const timeOf = () => Date.now();

  try { history.replaceState(stateWithIndex(0, navGeneration), '', location.href); } catch { /* file:// などでは触らない */ }

  const host = document.createElement('div');
  host.id = 'frameNavHistory';
  host.innerHTML = desktop ? `<div class="fnh-bar" role="group" aria-label="${esc(t('app.nav.group'))}">
    <button type="button" class="btn btn-icon fnh-btn fnh-back" aria-label="${esc(t('app.nav.back'))}" aria-keyshortcuts="Alt+ArrowLeft" title="${esc(t('app.nav.backTitle'))}">${ICONS.back}</button>
    <button type="button" class="btn btn-icon fnh-btn fnh-fwd" aria-label="${esc(t('app.nav.forward'))}" aria-keyshortcuts="Alt+ArrowRight" title="${esc(t('app.nav.forwardTitle'))}">${ICONS.forward}</button>
    <button type="button" class="btn btn-icon fnh-btn fnh-list" aria-label="${esc(t('app.nav.history'))}" aria-haspopup="menu" aria-expanded="false" title="${esc(t('app.nav.history'))}">${ICONS.history}</button>
  </div><div class="pop fnh-pop" hidden role="menu" aria-label="${esc(t('app.nav.history'))}"></div>` : '';
  if (desktop) document.body.append(host);

  const mobileButton = document.createElement('button');
  mobileButton.type = 'button';
  mobileButton.className = 'btn btn-icon fnh-mobile-back';
  mobileButton.setAttribute('aria-label', t('app.nav.back'));
  mobileButton.title = t('app.nav.back');
  mobileButton.innerHTML = ICONS.back;
  paintShown(mobileButton, false);
  if (buttonsVisible) document.body.append(mobileButton);

  const veil = document.createElement('div');
  veil.className = 'fnh-veil';
  paintShown(veil, false);
  const sheet = document.createElement('div');
  sheet.className = 'fnh-sheet';
  paintShown(sheet, false);
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', t('app.nav.history'));
  if (buttonsVisible) document.body.append(veil, sheet);

  const backButton = host.querySelector('.fnh-back');
  const fwdButton = host.querySelector('.fnh-fwd');
  const listButton = host.querySelector('.fnh-list');
  const pop = host.querySelector('.fnh-pop');

  const canBack = () => index > 0;
  const canForward = () => index < max;

  function describe(route) {
    const got = describeRoute?.(route) ?? null;
    const kind = got?.kind ?? (route.area === 'settings' ? 'settings' : route.area === 'pages' ? 'page' : route.area === 'channels' ? 'channel' : 'chat');
    const title = got?.title || t(`app.nav.kind.${kind}`);
    return { title, kind };
  }

  function entryFor(route) {
    const hash = routeKey(route);
    const old = entries.find(row => row.hash === hash);
    const description = describe(route);
    return { hash, title: description.title, kind: description.kind, at: timeOf(), oldAt: old?.at };
  }

  function remember(route) {
    const entry = entryFor(route);
    entries = [{ hash: entry.hash, title: entry.title, kind: entry.kind, at: entry.at }, ...entries.filter(row => row.hash !== entry.hash)].slice(0, MAX_ENTRIES);
    writeStored(entries);
  }

  function refreshRemembered(route) {
    const hash = routeKey(route);
    const row = entries.find(item => item.hash === hash);
    if (!row) return;
    const next = describe(route);
    if (row.title === next.title && row.kind === next.kind) return;
    row.title = next.title;
    row.kind = next.kind;
    writeStored(entries);
  }

  function updateDocumentTitle(route) {
    const { title } = describe(route);
    document.title = title ? `${title} · Pleiad` : 'Pleiad';
  }

  // 狭い画面の ‹ は、見えている ≡ の直後（同じ頭の行）に置く。浮かせて重ねると、≡ の右の題に被る。
  // ≡ が見つからない画面だけ、body の直下で左上に浮かせる
  const narrow = globalThis.matchMedia?.('(max-width:700px)');
  function visibleOpener() {
    const openers = [...document.querySelectorAll('.side-opener')]
      .filter(node => !node.closest('#sidebar') && node.getClientRects().length > 0);
    if (openers.length < 2) return openers[0] ?? null;
    const hit = openers.find(node => {
      const rect = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    return hit ?? openers.at(-1);
  }
  function placeMobileButton() {
    if (!buttonsVisible) return;
    const opener = narrow?.matches ? visibleOpener() : null;
    if (opener) { if (mobileButton.previousElementSibling !== opener) opener.after(mobileButton); }
    else if (mobileButton.parentElement !== document.body) document.body.append(mobileButton);
  }
  let placeFrame = 0;
  // 頭の行が描き直されて ‹ が外れたとき、浮かせた仮の位置にいるときは、次の描画で置き直す
  const placeWatch = buttonsVisible && typeof MutationObserver === 'function' ? new MutationObserver(() => {
    if (placeFrame || mobileButton.hidden || !narrow?.matches || (mobileButton.isConnected && mobileButton.parentElement !== document.body)) return;
    placeFrame = requestAnimationFrame(() => { placeFrame = 0; if (!mobileButton.hidden) placeMobileButton(); });
  }) : null;
  placeWatch?.observe(document.body, { childList: true, subtree: true });
  narrow?.addEventListener?.('change', () => paint());

  function paint() {
    if (backButton) backButton.setAttribute('aria-disabled', String(!canBack()));
    if (fwdButton) fwdButton.setAttribute('aria-disabled', String(!canForward()));
    const mobileShown = canBack() && !sheetOpen;
    if (mobileShown) placeMobileButton();
    paintShown(mobileButton, mobileShown);
    if (popOpen) paintPop();
    if (sheetOpen) paintSheet();
  }

  function itemsHtml(currentHash) {
    const now = timeOf();
    const groups = [];
    for (const row of entries) {
      const label = dayLabel(row.at, now);
      let group = groups.at(-1);
      if (!group || group.label !== label) groups.push(group = { label, rows: [] });
      group.rows.push(row);
    }
    return groups.map(group => `<div class="fnh-group" role="group" aria-label="${esc(group.label)}"><div class="fnh-day" aria-hidden="true">${esc(group.label)}</div>${group.rows.map(row => {
      const icon = ICONS[row.kind] ?? ICONS.chat;
      const current = row.hash === currentHash;
      // i18n-dynamic: app.nav.kind.
      const kindLabel = t(`app.nav.kind.${row.kind}`);
      return `<button type="button" class="fnh-item" role="menuitem" tabindex="-1" data-hash="${esc(row.hash)}"${current ? ' aria-current="page"' : ''}><span class="fnh-kind">${icon}</span><span class="fnh-text"><span class="fnh-title">${esc(row.title)}</span><span class="fnh-sub">${esc(kindLabel)} · ${esc(ageLabel(row.at, now))}</span></span><span class="fnh-tick">${ICONS.tick}</span></button>`;
    }).join('')}</div>`).join('');
  }

  function listItems(container) { return [...container.querySelectorAll('.fnh-item')]; }

  function paintPop() {
    if (!pop) return;
    pop.innerHTML = `<div class="fnh-listbox">${itemsHtml(location.hash)}</div>`;
    const width = Math.min(320, innerWidth - 16);
    pop.style.width = `${width}px`;
    pop.style.left = `${Math.max(8, (listButton?.getBoundingClientRect().left ?? 8) - 8)}px`;
    pop.style.top = '38px';
  }

  function paintSheet() {
    sheet.innerHTML = `<div class="sheet-grab" aria-hidden="true"></div><div class="fnh-listbox" role="menu" aria-label="${esc(t('app.nav.history'))}">${itemsHtml(location.hash)}</div>`;
  }

  function openPop(focus = false) {
    if (!pop || popOpen) return;
    popOpen = true;
    paintShown(pop, true);
    listButton?.setAttribute('aria-expanded', 'true');
    paintPop();
    if (focus) (listItems(pop)[1] ?? listItems(pop)[0])?.focus();
  }

  function closePop(returnFocus = false) {
    if (!popOpen) return;
    popOpen = false;
    if (pop) { paintShown(pop, false); pop.innerHTML = ''; }
    listButton?.setAttribute('aria-expanded', 'false');
    if (returnFocus) listButton?.focus();
  }

  function openSheet() {
    if (sheetOpen) return;
    sheetOpen = true;
    paintShown(mobileButton, false);
    paintShown(veil, true);
    paintShown(sheet, true);
    paintSheet();
    (listItems(sheet)[1] ?? listItems(sheet)[0])?.focus({ preventScroll: true });
  }

  function closeSheet(returnFocus = false) {
    if (!sheetOpen) return;
    sheetOpen = false;
    paintShown(veil, false);
    paintShown(sheet, false);
    sheet.innerHTML = '';
    paint();
    if (returnFocus && !mobileButton.hidden) mobileButton.focus({ preventScroll: true });
  }

  function choose(hash) {
    const route = readFrameRoute(hash);
    if (!route) return;
    closePop(true);
    closeSheet();
    void navigate(route, { navHistory: true })?.catch?.(console.error);
  }

  function itemKey(event) {
    const item = event.target.closest?.('.fnh-item');
    if (!item) return false;
    const container = item.closest('.fnh-pop,.fnh-sheet');
    const items = listItems(container);
    const at = items.indexOf(item);
    const move = next => { event.preventDefault(); items[(next + items.length) % items.length]?.focus(); };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'Escape') { event.preventDefault(); closePop(true); closeSheet(true); }
    else if (event.key === 'Tab' && popOpen) { event.preventDefault(); closePop(true); }
    else return false;
    return true;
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

  function captureScroll(route) {
    scrollMemory.set(routeKey(route), captureScrollPositions());
  }

  function restoreScroll(route) {
    const saved = scrollMemory.get(routeKey(route));
    if (!saved) return;
    requestAnimationFrame(() => requestAnimationFrame(() => applyScrollPositions(saved)));
  }

  host.addEventListener('click', event => {
    const item = event.target.closest('.fnh-item');
    if (item) { event.preventDefault(); choose(item.dataset.hash); return; }
    const button = event.target.closest('.fnh-btn');
    if (!button) return;
    event.preventDefault();
    if (button.classList.contains('fnh-back')) { if (canBack()) history.back(); }
    else if (button.classList.contains('fnh-fwd')) { if (canForward()) history.forward(); }
    else if (button.classList.contains('fnh-list')) popOpen ? closePop(false) : openPop(event.detail === 0);
  });
  host.addEventListener('keydown', event => {
    if (itemKey(event)) return;
    if (event.target === listButton && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      openPop(true);
    }
  });
  sheet.addEventListener('click', event => {
    const item = event.target.closest('.fnh-item');
    if (item) { event.preventDefault(); choose(item.dataset.hash); }
  });
  sheet.addEventListener('keydown', itemKey);
  veil.addEventListener('click', () => closeSheet(true));
  document.addEventListener('pointerdown', event => {
    if (popOpen && !host.contains(event.target)) closePop(false);
  });
  if (buttonsVisible) document.addEventListener('keydown', event => {
    if (event.defaultPrevented || isComposingKey(event)) return;
    const backKey = (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowLeft') ||
      (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === '[');
    const fwdKey = (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowRight') ||
      (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === ']');
    if (!backKey && !fwdKey) return;
    // macOS の Option+← は編集欄では語の移動。⌘[ は衝突しないが、字の入力中の Alt+← は殘さない
    const editable = event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]');
    if (editable && event.altKey && isMac()) return;
    if (backKey && canBack()) { event.preventDefault(); closePop(false); history.back(); }
    else if (fwdKey && canForward()) { event.preventDefault(); closePop(false); history.forward(); }
  });
  if (buttonsVisible && !(desktop && /Windows/.test(navigator.userAgent))) document.addEventListener('mouseup', event => {
    if (event.button === MOUSE_BACK && canBack()) { event.preventDefault(); history.back(); }
    else if (event.button === MOUSE_FORWARD && canForward()) { event.preventDefault(); history.forward(); }
  });

  mobileButton.addEventListener('click', () => { if (!suppressClick && canBack()) history.back(); suppressClick = false; });
  mobileButton.addEventListener('pointerdown', () => {
    clearTimeout(longPress);
    longPress = setTimeout(() => { suppressClick = true; openSheet(); }, LONG_PRESS_MS);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) mobileButton.addEventListener(type, () => clearTimeout(longPress));
  mobileButton.addEventListener('contextmenu', event => { event.preventDefault(); clearTimeout(longPress); suppressClick = true; openSheet(); });

  paint();

  return {
    canBack, canForward, notePopstate, writeHash, noteRoute, captureScroll, restoreScroll,
    closeOverlays: () => { closePop(false); closeSheet(false); },
    sheetOpen: () => sheetOpen,
    dispose: () => { placeWatch?.disconnect(); cancelAnimationFrame(placeFrame); host.remove(); mobileButton.remove(); veil.remove(); sheet.remove(); },
  };
}
