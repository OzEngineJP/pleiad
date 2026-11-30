import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Dialog } from '../components/Dialog';

export function openRoutineDialog(label: string, onClose: () => void) {
  const root = createRoot(document.createDocumentFragment());
  let content: HTMLDivElement | null = null;
  flushSync(() => root.render(<Dialog label={label} className="routine-sheet" dismissOutside={false} onClose={onClose}>
    <div ref={node => { content = node; }} className="routine-dialog-form" />
  </Dialog>));
  const formSlot = content!;
  const dialog = formSlot.closest('dialog')!;
  dialog.id = 'routineSheet';
  return { dialog, formSlot, close: () => root.unmount() };
}
