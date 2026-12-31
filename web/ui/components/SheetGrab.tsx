import type { PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react';

const SHEET_CLOSE_PX = 70;

/** The handle at the top of a sheet (.menu-sheet). Pull it down to close the sheet; a short pull snaps back. */
export function SheetGrab({ ref, onClose, children }: { ref?: Ref<HTMLDivElement>; onClose: () => void; children?: ReactNode }) {
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const panel = event.currentTarget.closest<HTMLElement>('.menu-sheet');
    if (!panel || event.button !== 0) return;
    const grab = event.currentTarget;
    const startY = event.clientY;
    let dy = 0;
    grab.setPointerCapture?.(event.pointerId);
    panel.classList.add('dragging');
    const move = (e: PointerEvent) => { dy = Math.max(0, e.clientY - startY); panel.style.transform = `translateY(${dy}px)`; };
    const end = () => {
      grab.removeEventListener('pointermove', move);
      grab.removeEventListener('pointerup', end);
      grab.removeEventListener('pointercancel', end);
      panel.classList.remove('dragging');
      if (dy > SHEET_CLOSE_PX) { onClose(); return; }
      panel.style.transform = '';
    };
    grab.addEventListener('pointermove', move);
    grab.addEventListener('pointerup', end);
    grab.addEventListener('pointercancel', end);
  }
  return <div ref={ref} className="sheet-grab-zone" onPointerDown={drag}>
    <div className="sheet-grab" aria-hidden="true" />
    {children}
  </div>;
}
