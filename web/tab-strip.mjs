import { t } from './i18n.mjs';
import { createSpring, reducedMotion, setShown } from './motion.mjs';

import { browserIconPaths as paths, tabFavicon } from './browser-icon-paths.mjs';

/** 線の絵。strokeWidth を渡すと線の太さを替える（タブの ✕ は 16px に 1.9 = 1.27px。パネルの ✖ 18px × 1.7 と同じ太さ） */
export const browserIconPath = kind => paths[kind] ?? paths.file;

export function browserIcon(kind, strokeWidth = null) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth ?? (kind === 'more' || kind === 'dots' ? 4 : kind === 'panel' ? 1.6 : 1.7))); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svg.namespaceURI, 'path'); p.setAttribute('d', browserIconPath(kind)); svg.append(p); return svg;
}
export function browserButton(kind, label, run) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'bu-icon'; b.title = label; b.setAttribute('aria-label', label); b.append(browserIcon(kind)); b.onclick = run; return b;
}

export function tabIcon(tab) {
  let icon = browserIcon(tab.page?.kind ?? 'web');
  const favicon = tabFavicon(tab);
  if (favicon) { icon = document.createElement('img'); icon.src = favicon; icon.alt = ''; }
  icon.classList.add('bu-favicon'); icon.classList.toggle('bu-loading', tab.loading === true);
  return icon;
}

// タブの列と ∨ の一覧では新しいタブに印を付けない（すぐ右の ＋ と同じ形が並ぶため）。
// 字の頭をほかのタブ・行とそろえるため、印の場所は空けておく（docs/design-system.md「PC のタブとアドレスバー」）
function stripIcon(tab) {
  if (tab.page?.kind !== 'new') return tabIcon(tab);
  const slot = document.createElement('span'); slot.className = 'bu-favicon'; slot.setAttribute('aria-hidden', 'true');
  return slot;
}

// ---- タブの列の寸法（docs/design-system.md「PC のタブとアドレスバー」） ----
const TAB_MIN = 96;          // これより細くしない。入らなければ横に流す
const TAB_MIN_ON = 120;      // 選んだタブは ✕ の分を足した幅より細くしない
const NARROW_AT = 120;       // 1 枚あたりこれを切ったら、選んでいないタブの ✕ はホバーだけ（選んだタブは 120px を保つ）
const FADE = 24;             // 端のぼかしの幅。流すときはこの内側まで出す
const CLOSING_RIGHT = 60, CLOSING_BELOW = 40, TOUCH_HOLD = 2000;   // 続けて閉じる間、幅を止めておく範囲（Chrome の closing mode）

const clamp01 = x => Math.min(1, Math.max(0, x));
const rectOf = el => { try { return typeof el?.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null; } catch { return null; } };
const widthOf = el => rectOf(el)?.width ?? 0;
const styleOf = el => { try { return typeof getComputedStyle === 'function' && el ? getComputedStyle(el) : null; } catch { return null; } };
const px = value => parseFloat(value) || 0;
const parentOf = el => el?.parentElement ?? el?.parent ?? null;
const docOn = (type, fn, opts) => { if (typeof document.addEventListener === 'function') document.addEventListener(type, fn, opts); };
const docOff = (type, fn, opts) => { if (typeof document.removeEventListener === 'function') document.removeEventListener(type, fn, opts); };
let listSeq = 0;

/**
 * タブの列（ロービングの 1 つのフォーカス）。返す items を左から並べる: タブ・＋・空き・∨（入りきらないときだけ）・別ウィンドウ・✖（パネルを閉じる）。
 * 別ウィンドウのボタンは windowButton.kind() が 'popout'（別ウィンドウで開く）か 'dock'（元のウィンドウに戻す。✖ の代わり）のときだけ出す（paintWindow）。
 * ＋ は最後のタブのすぐ右、列が埋まったら右端で止まる。タブは 96px（選んだタブは 120px）まで縮み、それ以上は横に流す（端をぼかす）。
 * 開く・閉じる・幅の変化は web/motion.mjs の smooth のばね、一覧（∨）だけ snappy。update は差分で描く:
 * 消えたタブは縮んで消え、1 枚だけ増えたタブは 0 から伸びる。全部入れ替わったとき（会話の切り替え）は動かさずに描き直す
 */
export function createTabStrip({ presentation, onPick = () => {}, onClose = () => {}, onNew = () => {}, onMenu = () => {}, onPanelClose = null, shortcut = null, windowButton = null,
  label = tab => tab.title || tab.page?.path || tab.url || t('tabs:strip.new') }) {
  const root = document.createElement('div'); root.className = 'bu-tabs'; root.setAttribute('role', 'tablist'); root.setAttribute('aria-label', t('tabs:strip.label'));
  const add = browserButton('plus', t('tabs:strip.new'), () => onNew()); add.classList.add('bu-new');
  const gap = document.createElement('span'); gap.className = 'bu-tabrow-gap'; gap.setAttribute('aria-hidden', 'true');
  const list = browserButton('chevron', t('tabs:strip.all'), () => (listState ? closeList(true) : openList())); list.classList.add('bu-list');
  list.setAttribute('aria-haspopup', 'listbox'); list.setAttribute('aria-expanded', 'false'); list.hidden = true;
  const closeLabel = t('tabs:address.closePanel');
  const panelClose = browserButton('close', closeLabel, () => onPanelClose?.()); panelClose.classList.add('bu-panel-close');
  if (shortcut?.label) panelClose.title = `${closeLabel}（${shortcut.label}）`;
  if (shortcut?.aria) panelClose.setAttribute('aria-keyshortcuts', shortcut.aria);
  let windowKind, windowShown, closeShown;
  const windowSlot = browserButton('popout', '', () => { if (windowKind) windowButton?.run(windowKind); }); windowSlot.classList.add('bu-window');
  /** 別ウィンドウのボタンを今の状態にする。dock の間は ✖ を外す（別ウィンドウは窓ごと閉じる）。出し入れは替わったときだけ動かす */
  function paintWindow() {
    const kind = windowButton?.kind() ?? null;
    // 消えるときは絵を残したまま薄くする
    if (kind && kind !== windowSlot.dataset.fileControl) {
      windowSlot.firstElementChild?.firstElementChild?.setAttribute('d', browserIconPath(kind));   // browserIcon の svg > path
      const label = t(kind === 'dock' ? 'filePreview.dock' : 'filePreview.popout');
      windowSlot.title = label; windowSlot.setAttribute('aria-label', label);
      windowSlot.dataset.fileControl = kind;
    }
    windowKind = kind;
    windowSlot.classList.toggle('bu-window-end', kind === 'dock');
    const close = Boolean(onPanelClose) && kind !== 'dock';
    if (Boolean(kind) !== windowShown) { windowShown = Boolean(kind); void setShown(windowSlot, windowShown, { kind: 'fast' }); }
    if (close !== closeShown) { closeShown = close; void setShown(panelClose, close, { kind: 'fast' }); }
  }
  paintWindow();

  let tabs = [], selected = null;
  const items = new Map();   // targetId → 生きているタブ
  const ghosts = new Set();  // 閉じて縮んでいるタブ
  let nextKey = 0, changed = false, destroyed = false;
  let closing = false, closeRect = null, touchTimer = 0, follow = false, pointerType = 'mouse';
  let spacer = null, spacerTarget = 0, listState = null;
  const spacerSpring = createSpring(0, { onUpdate: w => { if (spacer) spacer.style.width = `${Math.max(0, w)}px`; } });
  const scrollSpring = createSpring(0, { onUpdate: x => { root.scrollLeft = x; edges(); } });

  const hasLayout = () => root.isConnected === true && typeof root.getBoundingClientRect === 'function' && root.clientWidth > 0;
  const liveEntries = () => [...items.values()].filter(entry => parentOf(entry.el) === root);
  const pickOf = id => items.get(id)?.pick ?? null;
  const focusPick = id => pickOf(id)?.focus?.({ preventScroll: true });

  // ---- 幅（ばねの値で書く。40px を切ったら余白も縮め、透明度は幅に結ぶ） ----
  function applyWidth(entry, w) {
    const el = entry.el; w = Math.max(0, w);
    el.style.flex = 'none'; el.style.width = `${w}px`; el.style.minWidth = '0px';
    const k = Math.min(1, w / 40);
    el.style.paddingLeft = `${12 * k}px`; el.style.paddingRight = `${6 * k}px`;
    let opacity = 1;
    if (entry.mode === 'grow') opacity = clamp01((w / (entry.nat || 240) - 0.1) / 0.5);
    else if (entry.mode === 'ghost') opacity = clamp01((w / (entry.w0 || 1) - 0.1) / 0.5);
    el.style.opacity = opacity < 1 ? String(opacity) : '';
    if (entry.mode === 'grow' && follow) root.scrollLeft = root.scrollWidth;
    edges();
  }
  function clearWidth(el) { for (const key of ['flex', 'width', 'minWidth', 'paddingLeft', 'paddingRight', 'opacity']) el.style[key] = ''; }
  const nowWidth = entry => (entry.spring?.moving ? entry.spring.value : widthOf(entry.el));
  function springOf(entry, from) {
    if (!entry.spring) { entry.spring = createSpring(from, { onUpdate: w => applyWidth(entry, w) }); applyWidth(entry, from); }
    else if (!entry.spring.moving) entry.spring.set(from);
    else applyWidth(entry, from);
    return entry.spring;
  }

  /** 本来の幅（閉じかけと空きを除いて CSS で並べた幅）を測り、今の幅からばねで向かう */
  function retarget() {
    if (!hasLayout()) { layout(); return; }
    const live = liveEntries(), aside = [...[...ghosts].map(entry => entry.el), spacer].filter(Boolean);
    const from = live.map(nowWidth), scrollLeft = root.scrollLeft;
    for (const node of aside) node.style.display = 'none';
    for (const entry of live) clearWidth(entry.el);
    layout();
    const natural = live.map(entry => widthOf(entry.el));
    for (const node of aside) node.style.display = '';
    live.forEach((entry, i) => {
      const moving = entry.spring?.moving;
      if (!moving && Math.abs(from[i] - natural[i]) < 0.5) { entry.mode = null; finishGrow(entry); return; }
      entry.nat = natural[i];
      springOf(entry, from[i]).to(natural[i], { onEnd: () => {
        if (!closing && parentOf(entry.el) === root) { clearWidth(entry.el); entry.mode = null; }
        finishGrow(entry);
      } });
    });
    root.scrollLeft = scrollLeft;
    edges();
  }
  function finishGrow(entry) { const done = entry.onGrown; entry.onGrown = null; done?.(); }

  // ---- 入るか・狭いか・∨ を出すか ----
  function layout() {
    const row = parentOf(root);
    if (!closing && row && hasLayout()) {
      const others = [...row.children].filter(node => node !== root && node !== list && !node.hidden);
      const rowStyle = styleOf(row), between = px(rowStyle?.columnGap) || 4;
      const outer = node => { const s = styleOf(node); return (node.offsetWidth || 0) + px(s?.marginLeft) + px(s?.marginRight); };
      const used = others.reduce((sum, node) => sum + (node === gap ? 8 : outer(node)), 0) + between * others.length + px(rowStyle?.paddingLeft) + px(rowStyle?.paddingRight);
      const room = row.clientWidth - used, n = tabs.length;
      // ∨ を除いた幅で量る（∨ は入りきらないときだけ出すので、∨ の幅を引くと出たり消えたりを繰り返す）
      const over = (n ? TAB_MIN_ON + (n - 1) * TAB_MIN : 0) > room;
      if (list.hidden === over) list.hidden = !over;
      if (!over && listState) closeList(false);
      root.classList.toggle('bu-narrow', n > 0 && (over || room / n < NARROW_AT));
    }
    edges();
  }
  function edges() {
    const max = root.scrollWidth - root.clientWidth, x = root.scrollLeft;
    root.classList.toggle('fade-s', x > 1);
    root.classList.toggle('fade-e', x < max - 1);
  }
  /** 端のぼかしの内側まで流す */
  function reveal(id, smooth) {
    const entry = items.get(id); if (!entry || !hasLayout()) return;
    const box = rectOf(root), rect = rectOf(entry.el); if (!box || !rect) return;
    let left = root.scrollLeft;
    if (rect.left < box.left + FADE) left += rect.left - box.left - FADE;
    else if (rect.right > box.right - FADE) left += rect.right - box.right + FADE;
    else return;
    scrollTabs(left, smooth);
  }
  /** 横スクロールも同じばね（ブラウザーの smooth は遠いほど長くなるので使わない） */
  function scrollTabs(left, smooth) {
    left = Math.max(0, Math.min(left, root.scrollWidth - root.clientWidth));
    if (!smooth || reducedMotion()) { scrollSpring.stop(); root.scrollLeft = left; edges(); return; }
    if (!scrollSpring.moving) scrollSpring.set(root.scrollLeft);
    scrollSpring.to(left);
  }
  function onWheel(event) {
    if (root.scrollWidth <= root.clientWidth + 1 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault(); scrollSpring.stop(); follow = false;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientWidth : 1;
    root.scrollLeft += event.deltaY * unit;
  }

  // ---- 続けて閉じる間は幅を止める（ポインターが列から出たら広げる。タッチは 2 秒） ----
  function enterClosing(type) {
    if (!hasLayout()) return;
    if (!closing) {
      closing = true; follow = false;
      for (const entry of liveEntries()) { const w = nowWidth(entry); entry.spring?.stop(); entry.mode = null; finishGrow(entry); applyWidth(entry, w); }
      closeRect = rectOf(root);
      docOn('pointermove', onPointerMove);
    }
    clearTimeout(touchTimer);
    if (type === 'touch') touchTimer = setTimeout(exitClosing, TOUCH_HOLD);
  }
  function exitClosing() {
    if (!closing) return;
    closing = false; clearTimeout(touchTimer); closeRect = null; docOff('pointermove', onPointerMove);
    retarget();
    // 広げた後は位置を保つ（今のタブへ引き戻さない。見ていた所が急に飛ぶため）
    if (spacer) { spacerTarget = 0; spacerSpring.to(0, { onEnd: dropSpacer }); }
  }
  function resetClosing() {
    if (!closing) return;
    closing = false; clearTimeout(touchTimer); closeRect = null; docOff('pointermove', onPointerMove);
    for (const entry of liveEntries()) clearWidth(entry.el);
  }
  function onPointerMove(event) {
    if (!closing || pointerType === 'touch' || !closeRect) return;
    const r = closeRect;
    if (event.clientX < r.left || event.clientX > r.right + CLOSING_RIGHT || event.clientY < r.top || event.clientY > r.bottom + CLOSING_BELOW) exitClosing();
  }
  /** 末尾の空き: 閉じるタブと同じばねで、同じ幅だけ伸ばす（和が一定なので列が揺れない） */
  function growSpacer(w) {
    if (!spacer) { spacer = document.createElement('div'); spacer.className = 'bu-spacer'; spacer.setAttribute('aria-hidden', 'true'); root.append(spacer); spacerSpring.set(0); spacerTarget = 0; }
    spacerTarget += w; spacerSpring.to(spacerTarget);
  }
  function dropSpacer() { spacerSpring.stop(); spacer?.remove(); spacer = null; spacerTarget = 0; }
  function dropGhosts() {
    if (ghosts.size) changed = true;
    for (const entry of ghosts) { entry.spring?.stop(); entry.el.remove(); }
    ghosts.clear();
  }

  function ghostify(entry) {
    const w = nowWidth(entry), overflowing = root.scrollWidth > root.clientWidth + 1;
    entry.el.classList.add('bu-ghost'); entry.el.classList.remove('on'); entry.el.inert = true;
    entry.mode = 'ghost'; entry.w0 = w || 1; entry.onGrown = null; ghosts.add(entry);
    springOf(entry, w);
    if (closing && overflowing) growSpacer(w);
    entry.spring.to(0, { onEnd: () => {
      ghosts.delete(entry); entry.el.remove(); changed = true;
      queueMicrotask(renderEntries);
    } });
  }

  // ---- 1 枚のタブ ----
  function makeEntry(id) {
    const el = document.createElement('div'); el.className = 'bu-tab'; el.dataset.target = id; el.setAttribute('role', 'presentation');
    const entry = { id, el, key: ++nextKey, pick: null, tab: null, sig: null, props: null, spring: null, mode: null, nat: 0, w0: 0, onGrown: null };
    el.oncontextmenu = event => onMenu(entry.tab, event);
    entry.actions = {
      pickRef: node => { entry.pick = node; },
      onPick: () => onPick(entry.tab),
      onKey: event => onPickKey(entry, event),
      onPointerDown: event => { pointerType = event.pointerType || 'mouse'; },
      // ポインターで閉じたときだけ、残りのタブの幅をその場で止める
      onClose: event => { if (event?.detail > 0) enterClosing(pointerType); onClose(entry.tab); },
    };
    return entry;
  }
  function paintEntry(entry, tab, index) {
    entry.tab = tab;
    const name = label(tab), running = Boolean(tab.agent && tab.agentRunning);
    const on = entry.id === selected;
    entry.el.classList.toggle('on', on);
    // 今のタブの題と ✕ だけが Tab の順に入る（ほかのタブへは矢印で移る。docs/design-system.md「PC のタブとアドレスバー」）
    const tabIndex = on || (selected == null && index === 0) ? 0 : -1;
    const closeName = t('tabs:strip.close', { title: name });
    const runningLabel = running ? `${name}, ${t('browser.chromeWindow.chipAgentRunning', { name: tab.agentName || t('browser.agentFallback') })}` : null;
    const sig = [name, tab.page?.kind ?? '', tab.favicon ?? '', tab.loading === true, closeName, runningLabel, on, tabIndex].join('\u0000');
    if (sig === entry.sig) return;
    entry.sig = sig; changed = true;
    entry.props = { tab, name, closeName, runningLabel, selected: on, tabIndex, ...entry.actions };
  }
  function renderEntries() {
    if (!changed || destroyed) return;
    changed = false;
    presentation.render([...items.values(), ...ghosts]);
  }

  function onPickKey(entry, event) {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    let at = tabs.findIndex(tab => String(tab.targetId) === entry.id);
    if (event.key === 'ArrowRight') at = (at + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') at = (at - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') at = 0;
    else if (event.key === 'End') at = tabs.length - 1;
    else if (event.key === 'Delete') { event.preventDefault(); onClose(entry.tab); return; }
    else return;
    event.preventDefault();
    const next = tabs[at]; if (!next) return;
    onPick(next); focusPick(String(next.targetId)); reveal(String(next.targetId), true);
  }
  // Ctrl+Tab・Ctrl+Shift+Tab・Ctrl+PageUp・Ctrl+PageDown でタブを移る（デスクトップのアプリだけ。ブラウザーではそのブラウザーのタブが移る）
  function onDocumentKey(event) {
    if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== 'Tab' && event.key !== 'PageDown' && event.key !== 'PageUp') return;
    if (!document.documentElement?.classList?.contains?.('desktop') || !root.isConnected || !tabs.length) return;
    const scope = root.closest?.('#filePreview') ?? parentOf(parentOf(root));
    const target = event.target;
    if (!scope?.contains?.(target) || target?.closest?.('.bu-alltabs')) return;
    event.preventDefault();
    const dir = event.key === 'PageUp' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1;
    const at = tabs.findIndex(tab => String(tab.targetId) === selected);
    const next = tabs[(at + dir + tabs.length) % tabs.length];
    onPick(next);
    if (root.contains(target)) focusPick(String(next.targetId));
  }

  // ---- 差分で描く ----
  function update(next = [], current = null) {
    paintWindow();
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedId = active && root.contains(active) ? active.closest?.('[data-target]')?.dataset?.target ?? null : null;
    const nextIds = next.map(tab => String(tab.targetId)), nextSet = new Set(nextIds);
    const prevIds = [...items.keys()];
    const animate = prevIds.some(id => nextSet.has(id)) && hasLayout();
    const added = nextIds.filter(id => !items.has(id));
    const before = selected;
    for (const id of prevIds) {
      if (nextSet.has(id)) continue;
      const entry = items.get(id); items.delete(id); changed = true;
      if (animate) ghostify(entry); else { entry.spring?.stop(); entry.el.remove(); }
    }
    if (!animate) { dropGhosts(); dropSpacer(); resetClosing(); scrollSpring.stop(); follow = false; }
    tabs = next; selected = current == null ? null : String(current);
    // 並びが替わったら（まれ）、動かさずに並べ直す
    const keep = nextIds.filter(id => items.has(id));
    const inDom = [...root.children].filter(node => !node.classList?.contains('bu-ghost') && node !== spacer).map(node => node.dataset?.target);
    if (keep.join('\n') !== inDom.join('\n')) { dropGhosts(); for (const id of keep) root.append(items.get(id).el); if (spacer) root.append(spacer); }
    const grow = animate && added.length === 1 ? added[0] : null;
    let prev = null;
    next.forEach((tab, index) => {
      const id = nextIds[index];
      let entry = items.get(id);
      if (!entry) {
        entry = makeEntry(id); items.set(id, entry);
        if (prev) prev.el.after(entry.el); else root.prepend(entry.el);
        if (id === grow) { entry.mode = 'grow'; springOf(entry, 0); }
      }
      paintEntry(entry, tab, index);
      prev = entry;
    });
    renderEntries();
    if (grow) {
      const entry = items.get(grow);
      scrollSpring.stop(); follow = true;
      entry.onGrown = () => { follow = false; reveal(selected, true); };
    }
    if (added.length && closing) exitClosing();   // 閉じている途中に開いたら、止めた幅を戻す
    else if (animate && !closing) retarget();
    else layout();
    if (grow) { const entry = items.get(grow); if (entry && !entry.spring?.moving) finishGrow(entry); }
    else if (!closing && (selected !== before || !animate)) reveal(selected, animate);
    else if (!closing && animate && prevIds.length > keep.length) reveal(selected, true);
    // フォーカスが閉じたタブにあったら、今のタブへ移す
    if (focusedId && !items.has(focusedId)) focusPick(selected);
    if (listState) fillList(false);
  }

  // ---- すべてのタブの一覧（∨）。出るときだけ snappy で少し弾む ----
  function openList() {
    if (list.hidden || listState) return;
    const row = parentOf(root), host = parentOf(row);
    if (!row || !host) return;
    const hostRect = rectOf(host), buttonRect = rectOf(list), rowRect = rectOf(row);
    const id = `bu-alltabs-${++listSeq}`;
    const pop = document.createElement('div'); pop.className = 'bu-alltabs';
    const input = document.createElement('input'); input.className = 'bu-alltabs-q'; input.type = 'text';
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', id);
    input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-label', t('tabs:strip.search')); input.placeholder = t('tabs:strip.search');
    const ul = document.createElement('ul'); ul.id = id; ul.setAttribute('role', 'listbox'); ul.setAttribute('aria-label', t('tabs:strip.all'));
    pop.append(input, ul);
    if (hostRect && buttonRect && rowRect) {
      const bottom = rectOf(root.closest?.('#filePreview'))?.bottom ?? globalThis.innerHeight ?? rowRect.bottom + 400;
      pop.style.top = `${rowRect.bottom - hostRect.top + 4}px`;
      pop.style.right = `${Math.max(8, hostRect.right - buttonRect.right)}px`;
      pop.style.maxHeight = `${Math.max(120, bottom - rowRect.bottom - 12)}px`;
    }
    host.append(pop);
    let spring = null;
    spring = createSpring(0, { preset: 'snappy', epsilon: 0.001, onUpdate: q => {
      pop.style.opacity = String(clamp01(q));
      pop.style.transform = q >= 1 && !spring?.moving ? '' : `translateY(${(q - 1) * 4}px)`;
    } });
    listState = { pop, input, ul, id, act: 0, rows: [], spring };
    list.setAttribute('aria-expanded', 'true');
    input.addEventListener('input', () => fillList(true));
    pop.addEventListener('keydown', onListKey);
    // 一覧の閉じ方は docs/design-system.md「PC のタブとアドレスバー」。
    // 行・余白・スクロールバーを押しても検索欄のフォーカスを保つ（押した瞬間にフォーカスが欄の外へ移ると閉じて click が届かない）。
    // 検索欄の中は既定のまま（カーソルを置く・字を選ぶ）。スクロールバーは既定を止めてもなぞれる
    pop.addEventListener('mousedown', event => { if (event.target !== input) event.preventDefault(); });
    // フォーカスが一覧の外のものへ移ったら閉じる（行き先の無い blur ＝窓の切り替えなどでは閉じない。外を押したときは onOutsidePointer）
    pop.addEventListener('focusout', event => { const next = event.relatedTarget; if (listState && next && !pop.contains(next) && next !== list) closeList(false); });
    pop.addEventListener('click', event => { const option = event.target?.closest?.('[role=option]'); if (option) pickFromList(option.dataset.target); });
    docOn('pointerdown', onOutsidePointer, true);
    fillList(false);
    input.focus?.({ preventScroll: true });
    pop.style.opacity = '0'; pop.style.transform = 'translateY(-4px)';
    spring.to(1);
  }
  function fillList(reset) {
    const state = listState; if (!state) return;
    const query = String(state.input.value ?? '').trim().toLowerCase();
    state.rows = tabs.filter(tab => !query || label(tab).toLowerCase().includes(query));
    state.act = reset ? 0 : Math.max(0, state.rows.findIndex(tab => String(tab.targetId) === selected));
    if (!state.rows.length) {
      const none = document.createElement('li'); none.className = 'none'; none.setAttribute('role', 'presentation'); none.textContent = t('tabs:strip.noMatch');
      state.ul.replaceChildren(none);
    } else state.ul.replaceChildren(...state.rows.map((tab, index) => {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.id = `${state.id}-${index}`; li.dataset.target = String(tab.targetId);
      li.setAttribute('aria-selected', 'false');
      if (String(tab.targetId) === selected) li.setAttribute('aria-current', 'true');
      const text = document.createElement('span'); text.className = 't'; text.textContent = label(tab);
      li.append(stripIcon(tab), text);
      return li;
    }));
    markActive();
  }
  function markActive() {
    const state = listState; if (!state) return;
    const options = [...state.ul.querySelectorAll('[role=option]')];
    options.forEach((li, i) => { const on = i === state.act; li.classList.toggle('act', on); li.setAttribute('aria-selected', String(on)); });
    const li = options[state.act];
    if (!li) { state.input.removeAttribute('aria-activedescendant'); return; }
    state.input.setAttribute('aria-activedescendant', li.id);
    if (li.offsetTop < state.ul.scrollTop) state.ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > state.ul.scrollTop + state.ul.clientHeight) state.ul.scrollTop = li.offsetTop + li.offsetHeight - state.ul.clientHeight;
  }
  function onListKey(event) {
    const state = listState; if (!state) return;
    const n = state.rows.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (n) { state.act = (state.act + (event.key === 'ArrowDown' ? 1 : -1) + n) % n; markActive(); } }
    else if (event.key === 'Enter') { event.preventDefault(); if (n) pickFromList(String(state.rows[state.act].targetId)); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeList(true); }
    else if (event.key === 'Tab') closeList(false);
  }
  function pickFromList(id) {
    const tab = tabs.find(row => String(row.targetId) === id);
    closeList(false);
    if (!tab) return;
    onPick(tab); focusPick(id); reveal(id, true);
  }
  function onOutsidePointer(event) {
    if (!listState || listState.pop.contains(event.target) || list.contains(event.target)) return;
    closeList(false);
  }
  function closeList(focusButton) {
    if (!listState) return;
    const { pop, spring } = listState; listState = null;
    spring.stop(); pop.remove(); docOff('pointerdown', onOutsidePointer, true);
    list.setAttribute('aria-expanded', 'false');
    if (focusButton) list.focus?.({ preventScroll: true });
  }

  root.addEventListener('wheel', onWheel, { passive: false });
  // 手で流し始めたら、ばねの流れを止める（docs/design-system.md「PC のタブとアドレスバー」）
  const handScroll = () => { scrollSpring.stop(); follow = false; };
  root.addEventListener('pointerdown', handScroll, { passive: true });
  root.addEventListener('touchstart', handScroll, { passive: true });
  root.addEventListener('scroll', edges, { passive: true });
  docOn('keydown', onDocumentKey);
  let observed = null;
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!closing) layout(); }) : null;
  observer?.observe(root);
  /** 列の幅が替わったら測り直す（列に付いた後で見張りを足す） */
  function relayout() {
    const row = parentOf(root);
    if (observer && row && observed !== row && typeof row.getBoundingClientRect === 'function') { observer.observe(row); observed = row; }
    if (!closing) layout();
  }
  return {
    root, add, list, panelClose, windowSlot,
    /** 列に並べる順（タブ・＋・空き・∨・別ウィンドウ・✖） */
    items: [root, add, gap, list, windowSlot, panelClose],
    update, paintWindow, relayout, reveal: (id, smooth = true) => reveal(id == null ? selected : String(id), smooth),
    /** 今のタブにフォーカスを置く（パネルを開いたとき） */
    focusCurrent: () => { const id = selected ?? (tabs[0] ? String(tabs[0].targetId) : null); if (id) focusPick(id); return Boolean(id && pickOf(id)); },
    closeList: () => closeList(false),
    destroy() {
      destroyed = true; presentation.dispose();
      observer?.disconnect(); closeList(false); docOff('keydown', onDocumentKey); resetClosing();
      scrollSpring.stop(); dropSpacer(); dropGhosts();
      for (const entry of items.values()) { entry.spring?.stop(); entry.onGrown = null; }
    },
  };
}
