import { t } from '../../i18n.mjs';
import { pageName } from './model';
import type { Deletion, PagesStore } from './pages-store';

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

export function purgeConfirmation(entry: Pick<Deletion, 'title' | 'kind' | 'pageIds'>) {
  return t('workspacePages.trash.confirmPurge', { page: pageName(entry), count: entry.pageIds.length });
}

/**
 * What to tell when "完全に削除" fails. Plus refuses (409, message page_has_children) a page that still has pages under it which
 * were put in the trash first; every other failure keeps the general sentence.
 */
export function purgeFailureText(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === 'CONFLICT' && /\bpage_has_children\b/.test(String(message ?? ''))
    ? t('workspacePages.pages.purgeHasChildren') : t('workspacePages.actions.failed');
}

/**
 * Deletes a page (and what is under it) with no question asked. A page that is not open gets the short "元に戻す" notice;
 * the open page stays on screen behind its trash banner instead (the banner carries undo and permanent delete).
 * A database row still closes back to its database, as before.
 */
export async function deleteWithUndo({ store, id, getPath, open, notify }: {
  store: PagesStore; id: string; getPath: () => readonly string[]; open: (path: string[]) => void; notify?: Notice;
}) {
  const openId = getPath()[0] ?? '';
  let deletion;
  try { deletion = await store.deletePage(id, { keepOpen: openId || undefined }); }
  catch { notify?.(t('workspacePages.pages.deleteFailed')); return; }
  const name = pageName(deletion);
  const open_ = deletion.pageIds.includes(openId);
  const stays = open_ && deletion.kind !== 'row';
  const landing = deletion.parentId ?? deletion.next;
  // The screen after this delete: the one being looked at, or where the open row's page goes to
  if (deletion.kind === 'row') rowDeletions.set(store, { deletion, screen: open_ ? landing ?? null : getPath()[0] ?? null });
  if (open_ && !stays) open(landing ? [landing] : []);
  if (stays) return;
  const children = deletion.pageIds.length - 1;
  const text = children > 0 ? t('workspacePages.pages.deletedWithChildren', { page: name, count: children })
    : t('workspacePages.pages.deleted', { page: name });
  notify?.(text, store.client.readOnly ? undefined : {
    label: t('workspacePages.pages.restore'),
    onClick: () => {
      if (store.client.readOnly) return;
      rowDeletions.delete(store);
      void store.restorePage(deletion).then(() => {
        if (open_ && (getPath()[0] ?? null) === landing) open([id]);
        notify?.(t('workspacePages.pages.restored', { page: name }));
      }, () => notify?.(t('workspacePages.pages.restoreFailed')));
    },
  });
}
