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
 * 画像・ファイルのブロックを、押した 1 つだけ本文から外す（確認は出さない）。外したあと、短い通知に「元に戻す」を出す。
 * ファイルは参照を数える: 複製したブロック（同じページ）も、別のページのブロックも、データベースのファイルの列も、同じ添付を指す。
 * どれかが残っていれば Plus はファイルに触れず（trashed: false）、最後の 1 つを外したときだけ 7 日のごみ箱に移す（trashed: true）。
 * 数えるのは Plus（保存された本文から数える）。開いている共同編集の複製は、Plus へ送りきってから頼む（pages-store の viewClient）。
 * - ファイルが残るとき: 外したブロックだけを戻す（「元に戻す」はブロックを元の位置へ戻すだけ）。
 * - ごみ箱に移ったとき: 戻す = 先に添付をごみ箱から戻し（容量が足りなければ 413。ブロックは戻さず、ファイルはごみ箱に残る）、
 *   次にブロックを元の位置へ戻す（添付だけ戻してもページには出ない。ごみ箱の添付を指すブロックは Plus が受けないので、この順）。
 * - Plus がファイルを知らない（404。もうごみ箱にある・読めない）: ブロックは外したままにする。戻せないので「元に戻す」は出さない。
 * ごみ箱へ移す・戻すのあとは使用量が変わるので、refreshUsage で帯を読み直す。
 */
export async function deleteAttachmentWithUndo({ store, pageId, blockId, notify, refreshUsage, manage }: {
  store: PagesStore; pageId: string; blockId: string; notify?: Notice;
  refreshUsage?: () => void;
  /** 容量が足りなくて戻せなかったときの通知に出す「ストレージを管理」。無ければ出さない */
  manage?: () => void;
}) {
  const doc = store.getState().docs[pageId];
  const block = doc?.blocks.find(item => item.attrs?.blockId === blockId);
  const attachmentId = attachmentIdOf(block);
  if (!doc || !block || !attachmentId) return;
  // 戻す位置 = 外した時に後ろに続いていたブロックのうち、今あるものの手前。どれも無ければ末尾
  const order = doc.blocks.map(item => item.attrs?.blockId);
  const at = doc.blocks.indexOf(block);
  const bringBack = () => store.edit(pageId, current => {
    const ids = current.blocks.map(item => item.attrs?.blockId);
    if (ids.includes(blockId)) return [];
    const later = order.slice(at + 1).find(candidate => candidate !== undefined && ids.includes(candidate));
    return [{ type: 'insert' as const, block, at: later === undefined ? ids.length : ids.indexOf(later) }];
  });

  await store.edit(pageId, current => current.blocks.some(item => item.attrs?.blockId === blockId)
    ? [{ type: 'delete' as const, blockId }] : []);
  let trashed: boolean | undefined;
  let purged = 0;
  try {
    // { trashed }。ごみ箱が容量を超えて古いファイルが完全に消えたときだけ { trashPurged: { files } } も来る
    const answer = await store.client.request('deleteAttachment', { id: attachmentId, pageId }) as
      { trashed?: unknown; trashPurged?: { files?: unknown } } | null | undefined;
    trashed = answer?.trashed !== false;
    const files = answer?.trashPurged?.files;
    if (typeof files === 'number' && Number.isSafeInteger(files) && files > 0) purged = files;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'NOT_FOUND') {
      // Plus がそのファイルを知らない（もうごみ箱にある・読めない）: 外したいのはブロックなので、外したままにする
      notify?.(t('storage.attachment.blockRemoved'));
      return;
    }
    // Plus に伝えられなかった: ブロックを元に戻し（添付は元のまま）、そう知らせる
    void bringBack();
    refreshUsage?.();
    notify?.(t('storage.attachment.deleteFailed'));
    return;
  }
  if (!trashed) {
    // ほかのブロックがまだ使っている: ファイルはそのまま（容量も変わらない）。戻すのはブロックだけ
    notify?.(t('storage.attachment.blockRemovedKept'), {
      label: t('storage.attachment.undo'),
      onClick: () => { void bringBack().then(() => notify?.(t('storage.attachment.blockRestored'))); },
    }, { ms: UNDO_MS });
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
