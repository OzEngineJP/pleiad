// 長押しで右クリックのメニューを開く（docs/specs/remote-relay.md）。
// iOS の WebView は長押しで contextmenu を出さない。Android（Chromium）は出すので、先に届いた方だけを通す。
// ドラッグできないものは、指を置いたまま delay だけ動かなければ置いた位置で contextmenu を起こす。受け手（行・見出し・ファイル）が
// preventDefault したときだけ「長押しで開いた」とみなし、指を離したあとの click と、あとから来る OS の contextmenu を捨てる。
// ドラッグできる行では、delay の後も指を置いている間は合図だけを出し、動かさずに離したときに contextmenu を起こす。動かした・
// 動きを伴う dragstart・pointercancel ならドラッグ（やスクロール）の意図なのでメニューは出さない。Android は長押しで指を置いたままでも
// dragstart を出す（その時点ではドラッグか、離してメニューかがまだ決まらない）ので、動きが確かめられるまで待つ。
// 押している間に OS の contextmenu が来たときは、その場で開かないよう止めて、離したときの同じ判定へ回す。
// 受け手の無い場所（本文の文字など）では何もしない（文字の選択は OS のまま）。「…」のボタンは対象にしない。

const SKIP = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .more-btn';
const DRAGGABLE = '[draggable="true"]';

/**
 * @param {object} [o]
 * @param {Document} [o.doc]
 * @param {number} [o.delay] 長押しとみなす時間（ms）
 * @param {number} [o.slop]  動いてもよい距離（px）。越えたらスクロールとみなしてやめる
 */
export function setupLongPress({ doc = globalThis.document, delay = 500, slop = 10 } = {}) {
  if (!doc?.addEventListener) return null;
  let timer = null, start = null, opened = false, nativeSeen = false, reset = null, ready = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const clearReady = () => { ready?.classList?.remove?.('lp-ready'); ready = null; };
  const draggableOf = (node) => node?.closest?.(DRAGGABLE) ?? null;
  const openMenu = (press) => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: press.x, clientY: press.y, button: 2, buttons: 2 });
    press.target.dispatchEvent(ev);
    opened = ev.defaultPrevented;
  };
  const samePointer = (e) => start?.pointerId == null || e.pointerId == null || e.pointerId === start.pointerId;
  const arm = () => {
    timer = null;
    if (!start || !start.target.isConnected) return;
    if (!start.draggable) {
      if (!nativeSeen) openMenu(start);
      return;
    }
    start.armed = true;
    ready = start.draggable;
    ready.classList?.add?.('lp-ready');
    try { globalThis.navigator?.vibrate?.(15); } catch { /* 震わせられない環境では合図だけ */ }
  };

  doc.addEventListener('pointerdown', (e) => {
    cancel();
    clearTimeout(reset);
    clearReady();
    opened = false;
    nativeSeen = false;
    start = null;
    if (e.pointerType !== 'touch' || e.isPrimary === false) return;
    const target = e.target;
    if (!target?.closest || target.closest(SKIP)) return;
    start = { x: e.clientX, y: e.clientY, target, draggable: draggableOf(target), pointerId: e.pointerId, armed: false, moved: false };
    timer = setTimeout(arm, delay);
  }, true);

  const movedBy = (e) => start && Math.hypot((e.clientX ?? start.x) - start.x, (e.clientY ?? start.y) - start.y) > slop;

  doc.addEventListener('pointermove', (e) => {
    if (!start || !samePointer(e) || !movedBy(e)) return;
    start.moved = true;
    clearReady();
    cancel();
  }, true);
  // 指を離した・スクロールが始まった（pointercancel）。開いたあとの click を捨て終えたら印を外す
  const up = (cancelled = false) => {
    cancel();
    const press = start;
    start = null;
    clearReady();
    if (!cancelled && press?.draggable && press.armed && !press.moved && press.target.isConnected) openMenu(press);
    if (opened) { clearTimeout(reset); reset = setTimeout(() => { opened = false; }, 600); }
  };
  doc.addEventListener('pointerup', (e) => { if (samePointer(e)) up(false); }, true);
  doc.addEventListener('pointercancel', (e) => { if (samePointer(e)) up(true); }, true);

  doc.addEventListener('dragstart', (e) => {
    if (!start?.draggable || draggableOf(e.target) !== start.draggable) return;
    // Android は長押しの時点で、まだ動いていなくても dragstart を出す。動きが分かるまでは終えず、動いていたらそこで終える。
    if (!start.moved && !movedBy(e)) return;
    start.moved = true;
    cancel();
    clearReady();
  }, true);

  doc.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted) return;             // 自分で起こしたもの
    if (opened) { e.preventDefault(); e.stopImmediatePropagation(); return; }   // もう開いた。OS の分は捨てる
    if (start?.draggable && draggableOf(e.target) === start.draggable) {
      // Android・Windows のタッチでは、押している間に OS の contextmenu が来る。ドラッグできる行ではここで開かず、離したときに決める。
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (timer) { nativeSeen = true; cancel(); }   // OS が先に出した（Android）。こちらは起こさない
  }, true);
  // OS の長押しで受け手がメニューを開いたときも、指を離したあとの click（開いたメニューの上に落ちる）を捨てる
  doc.addEventListener('contextmenu', (e) => {
    if (e.isTrusted && nativeSeen && e.defaultPrevented) opened = true;
  });

  doc.addEventListener('click', (e) => {
    if (!opened) return;
    opened = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  return { cancel };
}
