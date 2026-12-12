import { t } from '../../i18n.mjs';
import { pageName } from './model';
import type { PagesStore } from './pages-store';

export type Notice = (text: string, action?: { label: string; onClick: () => void }, options?: { ms?: number }) => void;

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
  if (open_) open(landing ? [landing] : []);
  notify?.(t('workspacePages.pages.deleted', { page: name }), store.client.readOnly ? undefined : {
    label: t('workspacePages.pages.restore'),
    onClick: () => {
      void store.restorePage(deletion).then(() => {
        if (open_ && (getPath()[0] ?? null) === landing) open([id]);
        notify?.(t('workspacePages.pages.restored', { page: name }));
      }, () => notify?.(t('workspacePages.pages.restoreFailed')));
    },
  });
}
