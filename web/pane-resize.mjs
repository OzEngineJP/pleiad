/** 左右の欄の境目を、ポインターを離すまでつかむ。 */
export function bindPaneResize(handle, start) {
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const drag = start(event);
    if (!drag) return;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = drag.move;
    handle.onpointerup = handle.onpointercancel = () => {
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
      drag.end?.();
    };
  });
}
