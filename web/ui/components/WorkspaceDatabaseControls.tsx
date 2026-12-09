import {
  useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../i18n.mjs';
import { Select } from './Input';
import { dismissPopup } from '../../dismiss-popup.mjs';
import { OverlayContainer } from './useOverlay';
import { closeDialog, openDialog } from '../../motion.mjs';

export function DatabaseButton({ type = 'button', ...props }: ComponentPropsWithRef<'button'>) {
  return <button type={type} {...props} />;
}
export function DatabaseInput(props: ComponentPropsWithRef<'input'>) {
  return <input {...props} />;
}
// 共通の Select（開いた一覧を .clist と同じ面にする）をそのまま使う。
export function DatabaseSelect(props: ComponentPropsWithRef<'select'>) {
  return <Select {...props} />;
}
export function DatabaseTextarea(props: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...props} />;
}

/**
 * The panel of a database editor. It takes part in the shared overlay stack (dismissPopup), and the shared overlays
 * opened inside it (an option's "…" menu) are placed inside it: so the front one alone answers Escape and outside
 * presses, a press in that menu stays inside this panel, and the menu shows above the panel.
 */
export function DatabasePopover({ anchor, label, modal = false, onClose, children }: {
  anchor: HTMLElement;
  label: string;
  modal?: boolean;
  onClose: (restoreFocus: boolean) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!modal || !node) return;
    void openDialog(node);
    return () => { void closeDialog(node); };
  }, [modal]);
  useLayoutEffect(() => setContainer(modal ? dialog.current : panel.current), [modal]);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    function place() {
      if (!node || !anchor.isConnected) return;
      const rect = anchor.getBoundingClientRect();
      const margin = 8;
      const gap = 4;
      const { innerWidth, innerHeight } = window;
      const left = Math.max(margin, Math.min(rect.left, innerWidth - node.offsetWidth - margin));
      const below = rect.bottom + gap;
      const above = rect.top - gap - node.offsetHeight;
      const top = below + node.offsetHeight <= innerHeight - margin || above < margin ? below : above;
      node.style.left = `${left}px`;
      node.style.top = `${Math.max(margin, Math.min(top, innerHeight - node.offsetHeight - margin))}px`;
    }
    place();
    if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
    const size = new ResizeObserver(place);
    size.observe(node);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    // A press outside closes without moving focus; Escape closes and gives focus back (the caller decides where)
    const dispose = dismissPopup({
      doc: document, stacked: true, isOpen: () => node.isConnected, surfaces: () => [node], opener: null, exempt: anchor,
      close: () => close.current(false), escape: () => { close.current(true); return false; },
    });
    return () => {
      size.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      dispose();
    };
  }, [anchor]);

  const content = <OverlayContainer.Provider value={container}>{children}</OverlayContainer.Provider>;
  return createPortal(modal ? <dialog className="workspace-db workspace-db-popover workspace-db-modal" aria-label={label}
    ref={dialog} onCancel={event => { event.preventDefault(); onClose(true); }}>
    <header><h2>{label}</h2><DatabaseButton aria-label={t('workspacePages.actions.closeNamed', { name: label })} onClick={() => onClose(true)}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </DatabaseButton></header>
    {content}
  </dialog> : <div className="workspace-db workspace-db-popover" role="dialog"
    aria-label={label} tabIndex={-1} ref={panel}>{content}</div>, document.body);
}
