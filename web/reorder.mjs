// 一覧の行の並べ替え（取っ手を引く・押すとメニュー・↑↓ Home End）。設定 › 委譲の候補と、設定 › コンテキストの「Pleiad の指示」が同じ部品を使う
// （docs/design-system.md「設定 › 委譲」の「候補の並べ替え」、「コンテキスト」の「Pleiad の指示の行」）。
import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { reducedMotion, switchTiming } from './motion.mjs';

/** 順序を変えた配列。移動できない・順序が同じなら null。元の配列には触れない。 */
export function moveItem(list, item, to) {
  const from = list.indexOf(item);
  if (from < 0 || !Number.isInteger(to) || to < 0 || to >= list.length || from === to) return null;
  const next = [...list];
  next.splice(from, 1); next.splice(to, 0, item);
  return next;
}

/** 行を、dy だけずれた所から今の位置へ 240ms で移す。動きを減らす設定・動かない行では何もしない。 */
export function slideFrom(node, dy) {
  if (!dy || typeof node.animate !== 'function' || reducedMotion()) return null;
  return node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], switchTiming('dur'));
}

/**
 * 並べ替えの取っ手を作る。
 *   root: 取っ手を置く一覧を含む要素。rowSelector: 動かせる行（一覧の直下）。idOf(row): 行の id。
 *   face(row): 引いている間に浮かせる部分（既定は行そのもの。行が開いた中身を抱えるときは見出しの行だけを返す）。
 *   current(group): 今の順序（id の配列）。move(group, id, to, by): 順序を変える（引いて落としたときだけ by は 'drag'）。
 *   settled(focusKey): ドラッグが終わった。
 * 一覧の、rowSelector に合わない子（動かせない行・追加のボタン）は、動かせる行の後ろに並んでいること。
 */
export function createReorder({ root, rowSelector, idOf, face = row => row, current, move, settled, showMenu, announce }) {
  let drag = null, suppressClick = false, suppressTimer;
  root.addEventListener('pointerdown', () => { suppressClick = false; clearTimeout(suppressTimer); }, true);
  root.addEventListener('click', e => {
    if (suppressClick && e.detail > 0) { suppressClick = false; e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  function handle(group, id, name) {
    const b = el('button', 'rt-grip');
    b.type = 'button'; b.dataset.fk = `order|${group}|${id}`;
    b.disabled = current(group).length < 2;
    b.setAttribute('aria-label', t('common.reorder.label', { name }));
    b.setAttribute('aria-haspopup', 'menu');
    b.title = t('common.reorder.help');
    b.setAttribute('aria-description', b.title);
    b.innerHTML = '<svg viewBox="0 0 8 14" aria-hidden="true">' + [2, 7, 12].map(y => `<circle cx="2" cy="${y}" r="1.3"/><circle cx="6" cy="${y}" r="1.3"/>`).join('') + '</svg>';
    b.onclick = () => {
      const list = current(group), i = list.indexOf(id), r = b.getBoundingClientRect();
      showMenu(r.left, r.bottom + 4, [
        { label: t('common.reorder.first'), disabled: i <= 0, onClick: () => move(group, id, 0) },
        { label: t('common.reorder.up'), disabled: i <= 0, onClick: () => move(group, id, current(group).indexOf(id) - 1) },
        { label: t('common.reorder.down'), disabled: i < 0 || i === list.length - 1, onClick: () => move(group, id, current(group).indexOf(id) + 1) },
        { label: t('common.reorder.last'), disabled: i < 0 || i === list.length - 1, onClick: () => move(group, id, current(group).length - 1) },
      ], name);
    };
    b.onkeydown = e => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      const list = current(group), i = list.indexOf(id);
      move(group, id, e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : i + (e.key === 'ArrowUp' ? -1 : 1));
    };
    b.onpointerdown = e => begin(b, group, id, name, e);
    return b;
  }

  /** 取っ手 b（行の中のボタン）を押したところから引き始める。handle() のほか、React が描く取っ手の onPointerDown からも呼ぶ（e は PointerEvent）。 */
  function begin(b, group, id, name, e) {
    if (drag || b.disabled || e.button !== 0 || !e.isPrimary) return;
    const row = b.closest(rowSelector), list = row?.parentElement;
    if (!row || !list) return;
    b.focus({ preventScroll: true });
    drag = { group, id, name, row, list, button: b, pointer: e.pointerId, original: [...current(group)],
      x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, rect: face(row).getBoundingClientRect(), active: false, animations: [] };
    document.addEventListener('pointermove', pointerMove, { passive: false, capture: true });
    document.addEventListener('pointerup', pointerUp, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    b.setPointerCapture(e.pointerId);
    drag.raf = requestAnimationFrame(tick);
  }

  function pointerMove(e) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const d = drag; d.lastX = e.clientX; d.lastY = e.clientY;
    if (!d.active && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
    e.preventDefault();
    if (!d.active) {
      d.active = true;
      const source = face(d.row), style = getComputedStyle(source);
      d.ghost = source.cloneNode(true);
      for (const prop of ['gridTemplateColumns', 'gridTemplateAreas', 'gap', 'padding']) d.ghost.style[prop] = style[prop];
      d.ghost.classList.add('rt-order-ghost'); d.ghost.setAttribute('aria-hidden', 'true'); d.ghost.inert = true;
      d.ghost.querySelectorAll('.pop').forEach(p => p.remove());
      d.ghost.style.width = `${d.rect.width}px`; d.ghost.style.left = `${d.rect.left}px`;
      d.gap = el(d.row.localName, 'rt-order-gap'); d.gap.style.height = `${d.rect.height}px`; d.gap.setAttribute('aria-hidden', 'true');
      d.row.before(d.gap); d.row.classList.add('rt-order-source');
      document.body.append(d.ghost);
    }
    position();
  }
  function stopAnimations(d) { for (const a of d.animations) a.cancel(); d.animations = []; }
  function visibleBounds(list) {
    const bounds = list.getBoundingClientRect();
    const visible = { left: Math.max(0, bounds.left), right: Math.min(innerWidth, bounds.right), top: Math.max(0, bounds.top), bottom: Math.min(innerHeight, bounds.bottom) };
    for (let parent = list.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent), r = parent.getBoundingClientRect();
      if (/auto|scroll|hidden|clip/.test(style.overflowX)) { visible.left = Math.max(visible.left, r.left); visible.right = Math.min(visible.right, r.right); }
      if (/auto|scroll|hidden|clip/.test(style.overflowY)) { visible.top = Math.max(visible.top, r.top); visible.bottom = Math.min(visible.bottom, r.bottom); }
    }
    return visible;
  }
  function position() {
    const d = drag;
    if (!d?.active) return;
    const bounds = visibleBounds(d.list);
    d.valid = d.lastX >= bounds.left && d.lastX <= bounds.right && d.lastY >= bounds.top && d.lastY <= bounds.bottom;
    d.ghost.style.top = `${d.lastY - (d.y - d.rect.top)}px`;
    d.ghost.style.opacity = d.valid ? '1' : '.45';
    if (!d.valid) return;
    const others = [...d.list.children].filter(e => e !== d.row && e !== d.gap);
    const rows = others.filter(e => e.matches(rowSelector));
    const top = d.list.getBoundingClientRect().top;
    // 動かせる行のどれよりも下なら、動かせない子（あれば）の手前に入れる
    const target = rows.find(e => d.lastY < top + e.offsetTop + e.offsetHeight / 2) ?? others.find(e => !e.matches(rowSelector)) ?? null;
    let next = d.gap.nextElementSibling;
    if (next === d.row) next = next.nextElementSibling;
    if (next === target) return;
    const before = new Map(rows.map(e => [e, e.getBoundingClientRect().top]));
    stopAnimations(d);
    d.list.insertBefore(d.gap, target);
    for (const row of rows) {
      const animation = slideFrom(row, before.get(row) - row.getBoundingClientRect().top);
      if (animation) d.animations.push(animation);
    }
  }
  function tick() {
    const d = drag;
    if (!d) return;
    if (!d.row.isConnected || !d.list.getClientRects().length) { finish(false); return; }
    if (d.active) {
      let scroller = d.list.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      scroller ??= document.scrollingElement;
      const r = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
      const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom), edge = Math.min(56, (bottom - top) / 5);
      const bounds = d.list.getBoundingClientRect();
      if (d.lastX >= bounds.left && d.lastX <= bounds.right) {
        const delta = d.lastY < top + edge ? -10 : d.lastY > bottom - edge ? 10 : 0;
        if (delta) { scroller.scrollTop += delta; position(); }
      }
    }
    d.raf = requestAnimationFrame(tick);
  }
  function key(e) {
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
  }
  function pointerUp(e) {
    if (drag?.pointer !== e.pointerId) return;
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    position(); finish(true);
  }
  function cancel(e) { if (!e || e.type !== 'pointercancel' || e.pointerId === drag?.pointer) finish(false); }
  function finish(commit) {
    const d = drag;
    if (!d) return;
    drag = null;
    cancelAnimationFrame(d.raf); stopAnimations(d);
    document.removeEventListener('pointermove', pointerMove, true);
    document.removeEventListener('pointerup', pointerUp, true);
    document.removeEventListener('pointercancel', cancel, true);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', cancel); window.removeEventListener('resize', cancel);
    if (d.button.hasPointerCapture(d.pointer)) d.button.releasePointerCapture(d.pointer);
    let to = -1;
    if (d.active) {
      const ids = [...d.list.children].filter(e => e !== d.row && (e === d.gap || e.matches(rowSelector))).map(e => e === d.gap ? d.id : idOf(e));
      if (commit && d.valid && JSON.stringify(current(d.group)) === JSON.stringify(d.original)) to = ids.indexOf(d.id);
      d.gap.remove(); d.ghost.remove(); d.row.classList.remove('rt-order-source');
      suppressClick = true;
      clearTimeout(suppressTimer);
      suppressTimer = setTimeout(() => { suppressClick = false; }, 300);
      if (to >= 0) move(d.group, d.id, to, 'drag');
      else announce(t('common.reorder.cancelled'));
    }
    settled(d.active ? d.button.dataset.fk : '');
  }
  return { handle, begin, get busy() { return Boolean(drag); }, cancel: () => finish(false) };
}
