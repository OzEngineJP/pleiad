// タブの掴み方（ポインター方式）。窓の帯と右パネルの帯で同じ動きにする。
// HTML の drag and drop は使わない（ほかのアプリへ中身が渡るため）。ポインターを捕まえて、画面の座標を橋へ送る。
// どこへ落ちたかは main が決める（desktop/preview-windows.cjs）。ここは掴む・動かす・離す・取り消すの 4 つを伝えるだけ。

const THRESHOLD = 6;

/**
 * @param {object} o
 * @param {HTMLElement} o.strip  タブを並べた帯
 * @param {(event: PointerEvent) => HTMLElement | null} o.tabAt  押した所のタブ要素（無ければ null）
 * @param {(tab: HTMLElement, screen: {x:number,y:number}) => void} o.onStart
 * @param {(tab: HTMLElement, screen: {x:number,y:number}, event: PointerEvent) => void} o.onMove
 * @param {(tab: HTMLElement, screen: {x:number,y:number}) => void} o.onEnd
 * @param {(tab: HTMLElement) => void} o.onCancel
 * @returns {() => void} 外す
 */
export function attachTabDrag({ strip, tabAt, onStart, onMove, onEnd, onCancel }) {
  let down = null;
  const screen = e => ({ x: e.screenX, y: e.screenY });
  const finish = (e, cancelled) => {
    if (!down) return;
    const { tab, started, id } = down;
    down = null;
    try { strip.releasePointerCapture(id); } catch { /* 外れている */ }
    if (!started) return;
    if (cancelled) onCancel(tab); else onEnd(tab, screen(e));
  };
  const pointerdown = e => {
    if (e.button !== 0 || down) return;
    const tab = tabAt(e);
    if (!tab || e.target.closest?.('[data-no-drag]')) return;
    down = { tab, x: e.clientX, y: e.clientY, started: false, id: e.pointerId };
  };
  const pointermove = e => {
    if (!down || e.pointerId !== down.id) return;
    if (!down.started) {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < THRESHOLD) return;
      down.started = true;
      try { strip.setPointerCapture(e.pointerId); } catch { /* 取れなくても座標は届く */ }
      onStart(down.tab, screen(e));
    }
    onMove(down.tab, screen(e), e);
  };
  const pointerup = e => { if (down && e.pointerId === down.id) finish(e, false); };
  const pointercancel = e => { if (down && e.pointerId === down.id) finish(e, true); };
  const key = e => { if (e.key === 'Escape' && down?.started) finish(e, true); };
  strip.addEventListener('pointerdown', pointerdown);
  strip.addEventListener('pointermove', pointermove);
  strip.addEventListener('pointerup', pointerup);
  strip.addEventListener('pointercancel', pointercancel);
  window.addEventListener('keydown', key);
  return () => {
    strip.removeEventListener('pointerdown', pointerdown);
    strip.removeEventListener('pointermove', pointermove);
    strip.removeEventListener('pointerup', pointerup);
    strip.removeEventListener('pointercancel', pointercancel);
    window.removeEventListener('keydown', key);
  };
}
