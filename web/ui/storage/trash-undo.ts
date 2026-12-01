import { t } from '../../i18n.mjs';
import { isHumanMessage, isStorageLimit } from '../../../core/plus/storage.mjs';
import type { Notice } from '../workspace-pages/delete-page';
import type { WorkspaceClient } from '../workspace-pages/workspace-client';
import { refreshStorageUsage } from './usage-store';

/** ゴミ箱へ移したあとの知らせが出ている時間（6 秒） */
export const TRASH_NOTICE_MS = 6000;

/**
 * 添付を消す（Plus は 7 日のゴミ箱へ移す）。消えたあとに、「ゴミ箱に移しました」と「元に戻す」を 6 秒出す。
 * 「元に戻す」は Plus のゴミ箱から添付を戻す。容量がいっぱいで戻せなければ、Plus の文をそのまま出す。
 * onRestored: 戻せたあと（ページの添付を読み直すなど）。使用量はここで読み直す。
 */
export function noticeMovedToTrash({ client, attachmentId, notify, onRestored }: {
  client: WorkspaceClient; attachmentId: string; notify?: Notice; onRestored?: () => void;
}) {
  // 消した直後は使用量が減っているので、帯の表示も読み直す
  refreshStorageUsage(client);
  notify?.(t('storage.trash.moved'), {
    label: t('storage.trash.undo'),
    onClick: () => { void restoreAttachment({ client, attachmentId, notify, onRestored }); },
  }, { ms: TRASH_NOTICE_MS });
}

export async function restoreAttachment({ client, attachmentId, notify, onRestored }: {
  client: WorkspaceClient; attachmentId: string; notify?: Notice; onRestored?: () => void;
}) {
  try {
    await client.request('restoreStorage', { ids: [attachmentId] });
  } catch (error) {
    const failure = error as { code?: string; message?: string };
    // 413 workspace_storage_limit: Plus の文（人が読む文）をそのまま出す。文が無ければ Pleiad の文
    if (isStorageLimit(error) || failure?.code === 'QUOTA_EXCEEDED') {
      notify?.(isHumanMessage(failure?.message) ? failure.message! : t('storage.trash.restoreFull'));
    } else notify?.(t('storage.trash.restoreFailed'));
    return false;
  }
  refreshStorageUsage(client);
  onRestored?.();
  return true;
}
