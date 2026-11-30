import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { OverlayContainer, useOverlay, type OverlayOpener } from './useOverlay';
import './overlays.css';

type Props = {
  label: string;
  onClose: () => void;
  opener?: OverlayOpener;
  initialFocus?: RefObject<HTMLElement | null>;
  dismissOutside?: boolean;
  className?: string;
  children: ReactNode;
};

export function Dialog({ label, onClose, opener, initialFocus, dismissOutside = true, className = '', children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const [container, setContainer] = useState<HTMLDialogElement | null>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const active = node.ownerDocument.activeElement;
    previous.current = active instanceof HTMLElement ? active : null;
    node.showModal();
    setContainer(node);
    return () => node.close();
  }, []);
  useOverlay(surface, onClose, opener ?? (() => previous.current), initialFocus, dismissOutside);
  return createPortal(<dialog ref={dialog} aria-label={label} className={`shared-dialog ${className}`}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div ref={surface} className="shared-dialog-content" tabIndex={-1}>
      <OverlayContainer.Provider value={container}>{children}</OverlayContainer.Provider>
    </div>
  </dialog>, document.body);
}
