// 長い本文の畳み（docs/design-system.md「長い発言の畳み」）。自分の発言の吹き出し・チャンネルとスレッドの発言・委譲の「依頼」が同じ部品を使う。
//
// 畳んだ間は、畳む側（rest）の頭だけを覗かせ、その字そのものを下へ薄くする（CSS の mask。.fold-fade は色を持たない押せる面）。
// シェブロンは本文の下の自分の行に置き（字は出さない）、開くと rest が伸び（240ms）、同じ行のまま上向きになる。閉じた側の高さは
// CSS（.fold-rest の max-height と --fold-peek）が持つので、ここで測るのは開閉の間だけ。畳んだ部分は既定で inert（選べる引用カードは inert: false）。
import { reducedMotion as reduced } from './motion.mjs';
let seq = 0;

const scrollerOf = (node) => {
  for (let n = node?.parentElement; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if (o === 'auto' || o === 'scroll') return n;
  }
  return null;
};

/** Attach the fold geometry to the existing text, before history restores its view state. */
export function mountFold(host, rest, { measure = false, inert = true } = {}) {
  host.classList.add('fold');
  rest.classList.add('fold-rest');
  rest.id ||= `fold-${++seq}`;
  rest.inert = inert;

  let button, opened = false, done = null, observer, frame;
  const listeners = new Set();

  // 畳む間、シェブロンの画面上の位置を保つ（下端から畳んで読んでいた場所が飛ばないように。ツールのまとまりと同じ）
  const hold = (ms) => {
    const anchor = button;
    const sc = scrollerOf(anchor);
    if (!sc || reduced()) return;
    const y0 = anchor.getBoundingClientRect().top, until = performance.now() + ms;
    const step = () => {
      if (!anchor.isConnected) return;
      const d = anchor.getBoundingClientRect().top - y0;
      if (Math.abs(d) >= 1) sc.scrollTop += d;
      if (performance.now() < until) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const settle = () => { done = null; if (opened) rest.style.maxHeight = 'none'; };
  const apply = (want, animate) => {
    if (want === opened) return;
    opened = want;
    if (frame != null) cancelAnimationFrame(frame);
    if (done) { rest.removeEventListener('transitionend', done); done = null; }
    const still = !animate || reduced();
    host.classList.toggle('expanded', opened);
    for (const listener of listeners) listener();
    if (opened) {
      rest.inert = false;
      if (still) { rest.style.maxHeight = 'none'; return; }
      rest.style.maxHeight = `${rest.scrollHeight}px`;
      done = (e) => { if (e.propertyName === 'max-height') { rest.removeEventListener('transitionend', done); settle(); } };
      rest.addEventListener('transitionend', done);
    } else {
      rest.inert = inert;
      if (still) { rest.style.maxHeight = ''; return; }
      rest.style.maxHeight = `${rest.scrollHeight}px`;
      void rest.offsetHeight;   // 今の高さから閉じた高さへ動かすための基準
      hold(300);
      rest.style.maxHeight = '';
    }
  };
  // inert にしない畳み（引用カード）では、隠れた中のリンクに Tab で来たとき、動かさず開いて見せる
  const reveal = () => { if (!opened) apply(true, false); };
  rest.addEventListener('focusin', reveal);

  const control = {
    open: (animate = true) => apply(true, animate),
    close: () => apply(false, true),
    toggle: () => apply(!opened, true),
    isOpen: () => opened,
    controls: rest.id,
    setButton: node => { button = node; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    destroy() {
      if (frame != null) cancelAnimationFrame(frame);
      listeners.clear();
      observer?.disconnect();
      rest.removeEventListener('focusin', reveal);
      if (done) rest.removeEventListener('transitionend', done);
      rest.style.maxHeight = '';
      rest.inert = false;
      host.classList.remove('fold', 'expanded', 'fold-fit');
      if (host.fold === control) delete host.fold;
    },
  };
  host.fold = control;

  if (measure && typeof ResizeObserver === 'function') {
    // 見えるようになってから測る（閉じたカードの中では高さが取れない）。畳まなくても収まるなら手がかりを出さない
    const fits = () => {
      if (opened || !rest.isConnected || !rest.clientHeight) return;
      const needed = rest.scrollHeight > rest.clientHeight + 1;
      host.classList.toggle('fold-fit', !needed);
      rest.inert = needed && inert;
    };
    observer = new ResizeObserver(fits);
    observer.observe(rest);
  }
  return control;
}

/** 畳まれた部分の中の要素を見せる（会話の中の検索・目次で一致したとき）。動かさずに開く */
export function revealFold(node) {
  const rest = node?.closest?.('.fold-rest');
  const host = rest?.closest('.fold');
  if (!host?.fold || host.fold.isOpen()) return false;
  host.fold.open(false);
  return true;
}
