import { t } from '../../i18n.mjs';
import { pageName } from './model';
import type { PagesStore } from './pages-store';

export type Notice = (text: string, action?: { label: string; onClick: () => void }, options?: { ms?: number }) => void;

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
  if (open_ && !stays) open(landing ? [landing] : []);
  if (stays) return;
  const children = deletion.pageIds.length - 1;
  const text = children > 0 ? t('workspacePages.pages.deletedWithChildren', { page: name, count: children })
    : t('workspacePages.pages.deleted', { page: name });
  notify?.(text, store.client.readOnly ? undefined : {
    label: t('workspacePages.pages.restore'),
    onClick: () => {
      void store.restorePage(deletion).then(() => {
        if (open_ && (getPath()[0] ?? null) === landing) open([id]);
        notify?.(t('workspacePages.pages.restored', { page: name }));
      }, () => notify?.(t('workspacePages.pages.restoreFailed')));
    },
  });
}
