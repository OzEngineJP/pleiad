/** 左右の欄の境目を、ポインターを離すまでつかむ。 */
export function bindPaneResize(handle, start) {
  const clearDrag = () => { handle.onpointermove = handle.onpointerup = handle.onpointercancel = null; };
  const pointerdown = event => {
    if (event.button !== 0) return;
    const drag = start(event);
    if (!drag) return;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = drag.move;
    handle.onpointerup = handle.onpointercancel = () => {
      clearDrag();
      drag.end?.();
    };
  };
  handle.addEventListener('pointerdown', pointerdown);
  return () => {
    handle.removeEventListener('pointerdown', pointerdown);
    clearDrag();
  };
}
