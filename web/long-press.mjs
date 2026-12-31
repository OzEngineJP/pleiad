// 長押しで右クリックのメニューを開く（docs/specs/remote-relay.md）。
// iOS の WebView は長押しで contextmenu を出さない。Android（Chromium）は出すので、先に届いた方だけを通す。
// ドラッグできないものは、指を置いたまま delay だけ動かなければ置いた位置で contextmenu を起こす。受け手（行・見出し・ファイル）が
// preventDefault したときだけ「長押しで開いた」とみなし、指を離したあとの click と、あとから来る OS の contextmenu を捨てる。
// ドラッグできる行では、delay の後も指を置いている間は合図だけを出し、動かさずに離したときに contextmenu を起こす。動かした・
// 動きを伴う dragstart・pointercancel ならドラッグ（やスクロール）の意図なのでメニューは出さない。Android は長押しで指を置いたままでも
// dragstart を出す（その時点ではドラッグか、離してメニューかがまだ決まらない）ので、動きが確かめられるまで待つ。
// 押している間に OS の contextmenu が来たときは、その場で開かないよう止めて、離したときの同じ判定へ回す。
// 受け手の無い場所（本文の文字など）では何もしない（文字の選択は OS のまま）。「…」のボタンは対象にしない。
//
// スクロールの指と分ける（iOS の UILongPressGestureRecognizer・Android の ViewConfiguration に合わせる）:
//  - 指と中身の位置が slop より離れたら長押しをやめる。指が動いた（pointermove・touchmove）、ブラウザーがスクロールを始めた
//    （pointercancel）、中身の方がスクロールで動いた（scroll）のどれでも同じ。2 本目の指（拡大）でもやめる
//  - 押している間の見た目は、指が slop の半分の円の中に hintDelay とどまったら合図（PRESS_HINT）を送ってから出す。円を出たら
//    そこを新しい中心にして測り直す（ゆっくり動かすスクロールの指でも、slop を越える前に見た目を出さない）。スクロールの指は
//    それより早く動き出すので見た目は一度も出ない。合図を出した押下が終わる（離した・やめた・開いた）と PRESS_HINT_END を送る
//  - はじいたスクロールの惰性が続いている間に置いた指は、スクロールを止める指として扱い、長押しにしない
//  - 既定の動き（スクロール・拡大）は止めない。touch の受け口は passive で、preventDefault しない

/** 押している間の見た目を出す合図（押した要素から泡立つ）。受け手は web/message-actions.mjs の setupMessageMenu */
export const PRESS_HINT = 'longpress-hint';
/** 合図を出した押下が終わった（離した・動かした・スクロールした・開いた） */
export const PRESS_HINT_END = 'longpress-hint-end';

// .text-sheet-body は「テキストを選択」のシートの本文。長押しは OS が字を選ぶ
const SKIP = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .more-btn, .text-sheet-body';
const DRAGGABLE = '[draggable="true"]';

/**
 * @param {object} [o]
 * @param {Document} [o.doc]
 * @param {number} [o.delay]     長押しとみなす時間（ms）。iOS の minimumPressDuration・Android の長押しと同じ 500ms
 * @param {number} [o.slop]      動いてもよい距離（px）。越えたらスクロールとみなしてやめる。iOS の allowableMovement と同じ 10
 * @param {number} [o.hintDelay] 押している間の見た目を出すまでの時間（ms）。指が slop の半分の円の中にこれだけとどまったら出す
 * @param {number} [o.settle]    最後の scroll からこれより短い間に置いた指は、惰性のスクロールを止める指とみなす（ms）
 */
export function setupLongPress({ doc = globalThis.document, delay = 500, slop = 10, hintDelay = 150, settle = 100 } = {}) {
  if (!doc?.addEventListener) return null;
  let timer = null, hintTimer = null, start = null, opened = false, nativeSeen = false, reset = null, ready = null;
  // 受け手の有無に関わらず、今の指（touch）と、前の指がスクロールに使われたか（panned）、最後に中身が動いた時刻
  let touch = null, panned = false, lastScroll = -Infinity;
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  const cancel = () => { clearTimeout(timer); timer = null; };
  const clearReady = () => { ready?.classList?.remove?.('lp-ready'); ready = null; };
  const draggableOf = (node) => node?.closest?.(DRAGGABLE) ?? null;
  const signal = (target, type) => {
    try { target.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true })); } catch { /* CustomEvent の無い環境では見た目だけ出さない */ }
  };
  const endHint = (press) => {
    clearTimeout(hintTimer);
    hintTimer = null;
    if (!press?.hinted) return;
    press.hinted = false;
    signal(press.target, PRESS_HINT_END);
  };
  const openMenu = (press) => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: press.x, clientY: press.y, button: 2, buttons: 2 });
    press.target.dispatchEvent(ev);
    opened = ev.defaultPrevented;
  };
  const samePointer = (e) => start?.pointerId == null || e.pointerId == null || e.pointerId === start.pointerId;
  const hint = () => {
    hintTimer = null;
    if (!start || start.moved || !start.target.isConnected) return;
    start.hinted = true;
    signal(start.target, PRESS_HINT);
  };
  const arm = () => {
    timer = null;
    if (!start || !start.target.isConnected) return;
    if (!start.draggable) {
      if (!nativeSeen) openMenu(start);
      endHint(start);
      return;
    }
    start.armed = true;
    ready = start.draggable;
    ready.classList?.add?.('lp-ready');
    try { globalThis.navigator?.vibrate?.(15); } catch { /* 震わせられない環境では合図だけ */ }
  };
  // 指と中身の位置がずれた（指が動いた・スクロールした・2 本目の指）。長押しも見た目もやめる
  const moveAway = () => {
    panned = true;
    if (!start) return;
    start.moved = true;
    clearReady();
    cancel();
    endHint(start);
  };
  // 長押しの範囲（slop）の中で指が流れている。見た目の円（slop の半分）を出たら、そこから hintDelay を測り直す
  const drift = (p) => {
    if (!start || start.moved || start.hinted || !hintTimer) return;
    const x = p.clientX ?? start.ax, y = p.clientY ?? start.ay;
    if (Math.hypot(x - start.ax, y - start.ay) <= slop / 2) return;
    start.ax = x;
    start.ay = y;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(hint, hintDelay);
  };
  // 押した要素の祖先のスクロールの位置（中身の方が動いたかを scroll で測る）
  const scrollsOf = (node) => {
    const map = new Map();
    for (let n = node; n && map.size < 64; n = n.parentElement) map.set(n, [n.scrollLeft ?? 0, n.scrollTop ?? 0]);
    return map;
  };

  doc.addEventListener('pointerdown', (e) => {
    cancel();
    clearTimeout(reset);
    clearReady();
    endHint(start);
    opened = false;
    nativeSeen = false;
    start = null;
    if (e.pointerType !== 'touch') return;
    if (e.isPrimary === false) { moveAway(); return; }   // 2 本目の指（拡大）。上で前の押下は終えてある
    // はじいたスクロールの惰性が続いている所へ置いた指は、止めるための指（Android の RecyclerView と同じ）
    const settling = panned && now() - lastScroll < settle;
    panned = false;
    touch = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    if (settling) return;
    const target = e.target;
    if (!target?.closest || target.closest(SKIP)) return;
    start = { x: e.clientX, y: e.clientY, ax: e.clientX, ay: e.clientY, target, draggable: draggableOf(target), pointerId: e.pointerId, armed: false, moved: false, hinted: false, scrolls: scrollsOf(target) };
    timer = setTimeout(arm, delay);
    hintTimer = setTimeout(hint, hintDelay);
  }, true);

  const farFrom = (from, p) => from && Math.hypot((p.clientX ?? from.x) - from.x, (p.clientY ?? from.y) - from.y) > slop;
  const movedBy = (e) => farFrom(start, e);

  doc.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' && touch && (e.pointerId == null || e.pointerId === touch.pointerId) && farFrom(touch, e)) panned = true;
    if (!start || !samePointer(e)) return;
    if (movedBy(e)) moveAway();
    else drift(e);
  }, true);
  // pointercancel の後も touchmove は届く（スクロールの間も）。pointermove を間引く環境の備えにもなる
  doc.addEventListener('touchmove', (e) => {
    const list = e.touches;
    if (!list?.length) return;
    if (list.length > 1) { moveAway(); return; }
    if (farFrom(touch, list[0])) panned = true;
    if (start && movedBy(list[0])) moveAway();
    else drift(list[0]);
  }, { capture: true, passive: true });
  // scroll は泡立たないので捕獲で受ける。押した要素の祖先が slop より動いたら、指が動いたのと同じ
  doc.addEventListener('scroll', (e) => {
    lastScroll = now();
    if (!start?.scrolls) return;
    const node = e.target === doc ? (doc.scrollingElement ?? doc.documentElement) : e.target;
    const at = start.scrolls.get(node);
    if (at && Math.hypot((node.scrollLeft ?? 0) - at[0], (node.scrollTop ?? 0) - at[1]) > slop) moveAway();
  }, { capture: true, passive: true });

  // 指を離した・スクロールが始まった（pointercancel）。開いたあとの click を捨て終えたら印を外す
  const up = (cancelled = false) => {
    cancel();
    const press = start;
    start = null;
    clearReady();
    endHint(press);
    if (!cancelled && press?.draggable && press.armed && !press.moved && press.target.isConnected) openMenu(press);
    if (opened) { clearTimeout(reset); reset = setTimeout(() => { opened = false; }, 600); }
  };
  doc.addEventListener('pointerup', (e) => { if (samePointer(e)) up(false); }, true);
  doc.addEventListener('pointercancel', (e) => {
    // ブラウザーが指を取った（スクロール・拡大）。惰性の見張りのため、受け手の無い指でも覚える
    if (e.pointerType === 'touch' || e.pointerType == null) panned = true;
    if (samePointer(e)) up(true);
  }, true);

  doc.addEventListener('dragstart', (e) => {
    if (!start?.draggable || draggableOf(e.target) !== start.draggable) return;
    // Android は長押しの時点で、まだ動いていなくても dragstart を出す。動きが分かるまでは終えず、動いていたらそこで終える。
    if (!start.moved && !movedBy(e)) return;
    start.moved = true;
    cancel();
    clearReady();
    endHint(start);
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
    if (timer) { nativeSeen = true; cancel(); endHint(start); }   // OS が先に出した（Android）。こちらは起こさない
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
