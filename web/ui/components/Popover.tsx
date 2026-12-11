import { useContext, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { OverlayContainer, useOverlay, type OverlayOpener } from './useOverlay';
import './overlays.css';

export type OverlayAnchor = { x: number; y: number; alignRight?: boolean; beside?: HTMLElement };

export function OverlayPortal({ container, children }: { container?: HTMLElement | null; children: ReactNode }) {
  const inherited = useContext(OverlayContainer);
  return createPortal(children, container ?? inherited ?? document.body);
}

type Props = {
  ref?: RefObject<HTMLDivElement | null>;
  id?: string;
  label?: string;
  anchor: OverlayAnchor;
  onClose: () => void;
  opener?: OverlayOpener;
  container?: HTMLElement | null;
  within?: { bounds: HTMLElement; trigger: HTMLElement; trackFor?: number };
  initialFocus?: RefObject<HTMLElement | null>;
  dismissOutside?: boolean;
  focusOnOpen?: boolean;
  className?: string;
  role?: 'region' | 'menu' | 'dialog' | 'listbox';
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onPointerEnter?: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
  onFocus?: React.FocusEventHandler<HTMLDivElement>;
  children: ReactNode;
};

export function Popover({ ref: forwardedRef, id, label, anchor, onClose, opener, container, within, initialFocus,
  dismissOutside, focusOnOpen, className = 'pop', role = 'region', onKeyDown, onPointerEnter, onPointerLeave, onFocus, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(forwardedRef, () => ref.current!, []);
  useOverlay(ref, onClose, opener, initialFocus, dismissOutside, focusOnOpen);
  useLayoutEffect(() => {
    const panel = ref.current!;
    function position() {
      const view = panel.ownerDocument.documentElement;
      const { width, height } = panel.getBoundingClientRect();
      if (within) {
        const bounds = within.bounds.getBoundingClientRect();
        const trigger = within.trigger.isConnected && within.trigger.offsetWidth ? within.trigger.getBoundingClientRect() : bounds;
        panel.style.left = `${Math.max(6, Math.min(trigger.right - bounds.left - width, bounds.width - width - 6))}px`;
        panel.style.top = `${Math.max(6, Math.min(trigger.bottom - bounds.top + 4, bounds.height - height - 6))}px`;
        return;
      }
      let x = anchor.x - (anchor.alignRight ? width : 0);
      let y = anchor.y;
      if (anchor.beside) {
        const trigger = anchor.beside.getBoundingClientRect();
        x = trigger.right + 6;
        y = trigger.top;
        if (x + width > view.clientWidth - 8) {
          x = trigger.left - width - 6;
          if (x < 8) { x = trigger.left + 12; y = trigger.bottom + 2; }
        }
      }
      panel.style.left = `${Math.max(8, Math.min(x, view.clientWidth - width - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(y, view.clientHeight - height - 8))}px`;
    }
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(panel);
    window.addEventListener('resize', position);
    const end = performance.now() + (within?.trackFor ?? 0);
    let animation = 0;
    function follow() { position(); if (performance.now() < end) animation = requestAnimationFrame(follow); }
    if (within?.trackFor) animation = requestAnimationFrame(follow);
    return () => { observer?.disconnect(); window.removeEventListener('resize', position); if (animation) cancelAnimationFrame(animation); };
  }, [anchor.x, anchor.y, anchor.alignRight, anchor.beside, within]);
  return <OverlayPortal container={container}><div ref={ref} id={id} className={`${className} shared-popover`} tabIndex={-1}
    role={role} aria-label={label} onKeyDown={onKeyDown} onFocus={onFocus}
    onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>{children}</div></OverlayPortal>;
}
