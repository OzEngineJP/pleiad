import { createContext, useLayoutEffect, useRef, type RefObject } from 'react';
import { dismissPopup } from '../../dismiss-popup.mjs';

export type OverlayOpener = HTMLElement | null | (() => HTMLElement | null);
export const OverlayContainer = createContext<HTMLElement | null>(null);

export function useOverlay(ref: RefObject<HTMLElement | null>, onClose: () => void,
  opener?: OverlayOpener, initialFocus?: RefObject<HTMLElement | null>, dismissOutside = true) {
  const latest = useRef({ onClose, opener, initialFocus, dismissOutside });
  useLayoutEffect(() => { latest.current = { onClose, opener, initialFocus, dismissOutside }; });
  useLayoutEffect(() => {
    const surface = ref.current!;
    const doc = surface.ownerDocument;
    const previous = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    const restore = () => {
      const target = latest.current.opener;
      const element = typeof target === 'function' ? target() : target ?? previous;
      return element?.isConnected ? element : null;
    };
    const dispose = dismissPopup({
      doc, stacked: true, isOpen: () => surface.isConnected, surfaces: () => [surface],
      opener: restore, close: () => latest.current.onClose(),
      outside: () => latest.current.dismissOutside,
    });
    (latest.current.initialFocus?.current ?? surface).focus({ preventScroll: true });
    return () => {
      dispose();
      restore()?.focus({ preventScroll: true });
    };
  }, [ref]);
}
