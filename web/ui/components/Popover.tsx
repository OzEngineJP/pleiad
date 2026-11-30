import { useContext, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { OverlayContainer, useOverlay, type OverlayOpener } from './useOverlay';
import './overlays.css';

export type OverlayAnchor = { x: number; y: number; alignRight?: boolean };
type Props = {
  label?: string;
  anchor: OverlayAnchor;
  onClose: () => void;
  opener?: OverlayOpener;
  container?: HTMLElement | null;
  initialFocus?: RefObject<HTMLElement | null>;
  dismissOutside?: boolean;
  className?: string;
  role?: 'region' | 'menu' | 'dialog';
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  children: ReactNode;
};

export function Popover({ label, anchor, onClose, opener, container, initialFocus,
  dismissOutside, className = 'pop', role = 'region', onKeyDown, children }: Props) {
  const inherited = useContext(OverlayContainer);
  const ref = useRef<HTMLDivElement>(null);
  useOverlay(ref, onClose, opener, initialFocus, dismissOutside);
  useLayoutEffect(() => {
    const panel = ref.current!;
    function position() {
      const view = panel.ownerDocument.documentElement;
      const { width, height } = panel.getBoundingClientRect();
      const x = anchor.x - (anchor.alignRight ? width : 0);
      panel.style.left = `${Math.max(8, Math.min(x, view.clientWidth - width - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(anchor.y, view.clientHeight - height - 8))}px`;
    }
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(panel);
    window.addEventListener('resize', position);
    return () => { observer?.disconnect(); window.removeEventListener('resize', position); };
  }, [anchor.x, anchor.y, anchor.alignRight]);
  return createPortal(<div ref={ref} className={`${className} shared-popover`} tabIndex={-1}
    role={role} aria-label={label} onKeyDown={onKeyDown}>{children}</div>, container ?? inherited ?? document.body);
}
