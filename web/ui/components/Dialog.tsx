import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { OverlayContainer, useOverlay, type OverlayOpener } from './useOverlay';
import { dismissPopup } from '../../dismiss-popup.mjs';
import { closeDialog, openDialog, reducedMotion } from '../../motion.mjs';
import { t } from '../../i18n.mjs';
import { Button } from './Button';
import './overlays.css';

type Props = {
  id?: string;
  label: string;
  labelledBy?: string;
  onClose?: () => void;
  opener?: OverlayOpener;
  onKeyDown?: ComponentProps<'dialog'>['onKeyDown'];
  initialFocus?: RefObject<HTMLElement | null>;
  dismissOutside?: boolean;
  /** Asked first when Esc is pressed; returning false keeps the dialog open (something inside took the key back instead). */
  escape?: (event: KeyboardEvent) => unknown;
  className?: string;
  children: ReactNode;
};

export function Dialog({ id, label, labelledBy, onClose, opener, initialFocus, onKeyDown, dismissOutside = true, escape, className = '', children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const [container, setContainer] = useState<HTMLDialogElement | null>(null);
  const closing = useRef(false);
  const alive = useRef(true);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const active = node.ownerDocument.activeElement;
    previous.current = active instanceof HTMLElement ? active : null;
    void openDialog(node);
    setContainer(node);
    return () => { void closeDialog(node); };
  }, []);
  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!onClose && !node.open) { void openDialog(node); initialFocus?.current?.focus(); }
  });
  useLayoutEffect(() => () => { alive.current = false; }, []);
  const dismiss = () => {
    if (!onClose || closing.current) return;
    const node = dialog.current;
    if (!node || reducedMotion() || typeof node.animate !== 'function' || !node.isConnected) { onClose(); return; }
    closing.current = true;
    void closeDialog(node).then(() => { closing.current = false; if (alive.current && !node.open) onClose(); });
  };
  useOverlay(surface, dismiss, opener ?? (() => previous.current), initialFocus, dismissOutside && Boolean(onClose), true, escape);
  return createPortal(<dialog ref={dialog} id={id} aria-label={label} aria-labelledby={labelledBy} className={`shared-dialog ${className}`}
    onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div ref={surface} className="shared-dialog-content" tabIndex={-1}>
      <OverlayContainer.Provider value={container}>{children}</OverlayContainer.Provider>
    </div>
  </dialog>, document.body);
}

/** The × at a dialog's top right: named 「閉じる」 with the Esc hint as its tooltip. */
export function DialogClose({ onClose }: { onClose: () => void }) {
  return <Button className="btn btn-icon dialog-close" aria-label={t('dialog.close')} title={t('dialog.closeEsc')} onClick={onClose}>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
  </Button>;
}

/** A non-modal panel that its owner shows, places and closes itself (no native dialog, no outside dismissal). */
export function DialogPanel(props: Omit<ComponentProps<'div'>, 'role'>) {
  return <div {...props} role="dialog" />;
}

/** Opens a mounted native dialog whose descendants remain available to injected panels. */
export function openMountedDialog(dialog: HTMLDialogElement) {
  if (dialog.open) { void openDialog(dialog); return; }
  const doc = dialog.ownerDocument;
  const opener = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  void openDialog(dialog);
  const dispose = dismissPopup({
    doc, stacked: true, captureEscape: false, isOpen: () => dialog.open,
    surfaces: () => [...dialog.children], opener,
    close: () => { void closeDialog(dialog).then(() => opener?.focus({ preventScroll: true })); },
  });
  dialog.addEventListener('close', dispose, { once: true });
}
