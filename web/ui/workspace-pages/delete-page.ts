import { t } from '../../i18n.mjs';
import { pageName } from './model';
import type { PagesStore } from './pages-store';

export type Notice = (text: string, action?: { label: string; onClick: () => void }, options?: { ms?: number }) => void;

/** The last row deleted in a store, and the screen (the first page of the route) it was deleted on. */
const rowDeletions = new WeakMap<PagesStore, { deletion: Parameters<PagesStore['restorePage']>[0]; screen: string | null }>();

export const hasRowDeletion = (store: PagesStore, screen: string | null) => rowDeletions.get(store)?.screen === screen;

/** Going to another screen forgets the row: Ctrl+Z there is not about a row deleted somewhere else. */
export function forgetRowDeletion(store: PagesStore, screen: string | null) {
  if (rowDeletions.has(store) && rowDeletions.get(store)?.screen !== screen) rowDeletions.delete(store);
}

/** Restores the last row deleted in this pages store, on the screen it was deleted on. Ctrl+Z uses it after the short notice has disappeared. */
export async function undoRowDeletion(store: PagesStore, screen: string | null, notify?: Notice) {
  const deletion = rowDeletions.get(store)?.screen === screen ? rowDeletions.get(store)?.deletion : undefined;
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
  const open_ = deletion.pageIds.includes(getPath()[0] ?? '');
  const landing = deletion.parentId ?? deletion.next;
  // The screen after this delete: the one being looked at, or where the open row's page goes to
  if (deletion.kind === 'row') rowDeletions.set(store, { deletion, screen: open_ ? landing ?? null : getPath()[0] ?? null });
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
