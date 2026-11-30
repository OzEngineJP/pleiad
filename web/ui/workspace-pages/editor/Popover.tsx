import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Popover({ anchor, children, className = '', close, above = false, role, label, id }: {
  anchor: DOMRect | HTMLElement; children: ReactNode; className?: string; close: () => void;
  above?: boolean; role?: 'dialog' | 'listbox' | 'toolbar'; label?: string; id?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const onClose = useRef(close);
  useLayoutEffect(() => { onClose.current = close; }, [close]);
  useLayoutEffect(() => {
    const element = panel.current!;
    function position() {
      const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
      const gap = 4;
      const width = element.offsetWidth;
      const roomAbove = rect.top - gap;
      const roomBelow = window.innerHeight - rect.bottom - gap;
      const height = element.offsetHeight;
      const useAbove = (above || height > roomBelow) && roomAbove > (above ? height : roomBelow);
      const top = useAbove ? rect.top - height - gap : rect.bottom + gap;
      element.style.left = Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap)) + 'px';
      element.style.top = Math.max(gap, Math.min(top, window.innerHeight - height - gap)) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !element.contains(event.target)
        && !(anchor instanceof HTMLElement && anchor.contains(event.target))) onClose.current();
    }
    document.addEventListener('pointerdown', outside);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [anchor, above]);

  return createPortal(<div ref={panel} className={`wp-floating wp-popover ${className}`} role={role} aria-label={label} id={id}
    tabIndex={role === 'dialog' ? -1 : undefined}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose.current(); } }}>{children}</div>, document.body);
}
