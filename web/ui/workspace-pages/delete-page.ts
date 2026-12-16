import { t } from '../../i18n.mjs';
import { pageName } from './model';
import type { PagesStore } from './pages-store';

export type Notice = (text: string, action?: { label: string; onClick: () => void }, options?: { ms?: number }) => void;

const rowDeletions = new WeakMap<PagesStore, Parameters<PagesStore['restorePage']>[0]>();

export const hasRowDeletion = (store: PagesStore) => rowDeletions.has(store);

/** Restores the last row deleted in this pages store. Ctrl+Z uses it after the short notice has disappeared. */
export async function undoRowDeletion(store: PagesStore, notify?: Notice) {
  const deletion = rowDeletions.get(store);
  if (!deletion) return false;
  rowDeletions.delete(store);
  try {
    await store.restorePage(deletion);
    notify?.(t('workspacePages.pages.restored', { page: pageName(deletion) }));
    return true;
  } catch {
    notify?.(t('workspacePages.pages.restoreFailed'));
    return false;
  }
}

/**
 * Deletes a page (and what is under it) with no question asked, then offers "元に戻す" in the short notice.
 * If the page that is open goes away, the screen moves to its parent, else the next page in the list, else the empty state;
 * undoing brings that page back on screen only if the person has not gone somewhere else since.
 */
export async function deleteWithUndo({ store, id, getPath, open, notify }: {
  store: PagesStore; id: string; getPath: () => readonly string[]; open: (path: string[]) => void; notify?: Notice;
}) {
  let deletion;
  try { deletion = await store.deletePage(id); }
  catch { notify?.(t('workspacePages.pages.deleteFailed')); return; }
  const name = pageName(deletion);
  if (deletion.kind === 'row') rowDeletions.set(store, deletion);
  const open_ = deletion.pageIds.includes(getPath()[0] ?? '');
  const landing = deletion.parentId ?? deletion.next;
  if (open_) open(landing ? [landing] : []);
  notify?.(t('workspacePages.pages.deleted', { page: name }), store.client.readOnly ? undefined : {
    label: t('workspacePages.pages.restore'),
    onClick: () => {
      rowDeletions.delete(store);
      void store.restorePage(deletion).then(() => {
        if (open_ && (getPath()[0] ?? null) === landing) open([id]);
        notify?.(t('workspacePages.pages.restored', { page: name }));
      }, () => notify?.(t('workspacePages.pages.restoreFailed')));
    },
  });
}
