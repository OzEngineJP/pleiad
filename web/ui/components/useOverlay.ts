import { createContext, useLayoutEffect, useRef, type RefObject } from 'react';
import { dismissPopup } from '../../dismiss-popup.mjs';

export type OverlayOpener = HTMLElement | null | (() => HTMLElement | null);
export const OverlayContainer = createContext<HTMLElement | null>(null);
const controls = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [aria-haspopup]';

export function useOverlay(ref: RefObject<HTMLElement | null>, onClose: () => void,
  opener?: OverlayOpener, initialFocus?: RefObject<HTMLElement | null>, dismissOutside = true, focusOnOpen = true,
  escape?: (event: KeyboardEvent) => unknown) {
  const latest = useRef({ onClose, opener, initialFocus, dismissOutside, focusOnOpen, escape });
  useLayoutEffect(() => { latest.current = { onClose, opener, initialFocus, dismissOutside, focusOnOpen, escape }; });
  useLayoutEffect(() => {
    const surface = ref.current!;
    const doc = surface.ownerDocument;
    const previous = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    // An opener gets focus back. Only a control (the ⋯ button) is also "inside" the overlay, so pressing it
    // again toggles it. A container that merely held focus (a post or a sidebar row after a right-click,
    // the whole list) gets focus back but not a free press: pressing it dismisses like any outside press.
    const live = (element: HTMLElement | null | undefined) => element?.isConnected ? element : null;
    const named = () => {
      const target = latest.current.opener;
      return live(typeof target === 'function' ? target() : target);
    };
    const control = () => {
      const target = named();
      return target?.matches(controls) ? target : null;
    };
    const restore = () => {
      const target = latest.current.opener;
      return typeof target === 'function' || target ? named() : live(previous);
    };
    const dispose = dismissPopup({
      doc, stacked: true, isOpen: () => surface.isConnected, surfaces: () => [surface],
      opener: restore, exempt: control, close: () => latest.current.onClose(),
      outside: () => latest.current.dismissOutside,
      escape: event => latest.current.escape?.(event),
    });
    if (latest.current.focusOnOpen) (latest.current.initialFocus?.current ?? surface).focus({ preventScroll: true });
    const returnFocus = () => {
      if (latest.current.focusOnOpen || surface.contains(doc.activeElement)) restore()?.focus({ preventScroll: true });
    };
    return () => {
      dispose();
      returnFocus();
    };
  }, [ref]);
}
