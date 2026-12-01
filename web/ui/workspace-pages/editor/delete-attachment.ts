import { t } from '../../../i18n.mjs';
import { isStorageLimit } from '../../../../core/plus/storage.mjs';
import type { Block } from '../model';
import type { PagesStore } from '../pages-store';
import type { Notice } from '../delete-page';

/** 「元に戻す」を出しておく時間（ページのごみ箱の「元に戻す」と同じ 6 秒） */
export const UNDO_MS = 6000;

/** 画像・ファイルのブロックが指す添付の id。添付を指さないブロックは undefined */
export function attachmentIdOf(block: Block | undefined): string | undefined {
  const id = block?.attrs?.attachmentId;
  return (block?.type === 'image' || block?.type === 'file') && typeof id === 'string' && id ? id : undefined;
}

/**
 * 画像・ファイルのブロックを本文から消し、その添付を Plus のごみ箱へ移す（確認は出さない）。消したあと、短い通知に「元に戻す」を出す。
 * 戻す = 先に添付をごみ箱から戻し（容量が足りなければ 413。ブロックは戻さず、ファイルはごみ箱に残る）、次にブロックを元の位置へ戻す
 * （添付だけ戻してもページには出ない。ごみ箱の添付を指すブロックは Plus が受けないので、この順）。
 * 消す・戻すのどちらのあとも使用量が変わるので、refreshUsage で帯を読み直す。
 */
export async function deleteAttachmentWithUndo({ store, pageId, blockId, notify, refreshUsage, manage }: {
  store: PagesStore; pageId: string; blockId: string; notify?: Notice;
  refreshUsage?: () => void;
  /** 容量が足りなくて戻せなかったときの通知に出す「ストレージを管理」。無ければ出さない */
  manage?: () => void;
}) {
  const doc = store.getState().docs[pageId];
  const index = doc?.blocks.findIndex(item => item.attrs?.blockId === blockId) ?? -1;
  const block = doc?.blocks[index];
  const attachmentId = attachmentIdOf(block);
  if (!doc || !block || !attachmentId) return;
  // 戻す位置の目印 = 消した時の次のブロック（それが無くなっていたら元の番号、最後だったなら末尾）
  const next = doc.blocks[index + 1]?.attrs?.blockId;
  const bringBack = () => store.edit(pageId, current => {
    if (current.blocks.some(item => item.attrs?.blockId === blockId)) return [];
    const found = next === undefined ? -1 : current.blocks.findIndex(item => item.attrs?.blockId === next);
    const at = found >= 0 ? found : next === undefined ? current.blocks.length : Math.min(index, current.blocks.length);
    return [{ type: 'insert', block, at }];
  });

  await store.edit(pageId, current => current.blocks.some(item => item.attrs?.blockId === blockId)
    ? [{ type: 'delete', blockId }] : []);
  let purged = 0;
  try {
    // 204 は本文なし（{}）。ごみ箱が容量を超えて古いファイルが完全に消えたときだけ { trashPurged: { files } } が来る
    const answer = await store.client.request('deleteAttachment', { id: attachmentId, pageId }) as { trashPurged?: { files?: unknown } } | null | undefined;
    const files = answer?.trashPurged?.files;
    if (typeof files === 'number' && Number.isSafeInteger(files) && files > 0) purged = files;
  } catch {
    // ごみ箱へ移せなかった: ブロックを元に戻し（添付は元のまま）、そう知らせる
    void bringBack();
    refreshUsage?.();
    notify?.(t('storage.attachment.deleteFailed'));
    return;
  }
  refreshUsage?.();
  notify?.(purged > 0 ? t('storage.attachment.trashedPurged', { files: purged }) : t('storage.attachment.trashed'), {
    label: t('storage.attachment.undo'),
    onClick: () => {
      void store.client.request('restoreAttachment', { ids: [attachmentId] }).then(() => {
        void bringBack();
        refreshUsage?.();
        notify?.(t('storage.attachment.restored'));
      }, (error: unknown) => {
        refreshUsage?.();
        if (isStorageLimit(error)) {
          // Plus の答えの文をそのまま出し、ファイルがごみ箱に残っていることを添える（7 日はごみ箱にある）
          const detail = (error as { detail?: unknown }).detail;
          notify?.(`${typeof detail === 'string' && detail ? detail : t('storage.attachment.full')} ${t('storage.attachment.kept')}`,
            manage ? { label: t('storage.banner.manage'), onClick: manage } : undefined, { ms: UNDO_MS });
        } else notify?.(t('storage.attachment.restoreFailed'));
      });
    },
  }, { ms: UNDO_MS });
}
