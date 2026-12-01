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
 * 複製したブロックは同じ添付を指す。添付だけをごみ箱へ移すと、残ったブロックが「表示できないファイル」の行になるので、
 * 同じページで同じ添付を指すブロックは、添付といっしょに全部外す（通知にその数を添える。「元に戻す」で全部が元の位置へ戻る）。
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
  const block = doc?.blocks.find(item => item.attrs?.blockId === blockId);
  const attachmentId = attachmentIdOf(block);
  if (!doc || !block || !attachmentId) return;
  // 消すブロック = 押したブロックと、同じ添付を指す、このページのほかのブロック（上から）。戻す位置は、消す前の並びで覚える
  const order = doc.blocks.map(item => item.attrs?.blockId);
  const removed = doc.blocks.flatMap((item, at) => {
    const id = item.attrs?.blockId;
    return typeof id === 'string' && attachmentIdOf(item) === attachmentId ? [{ block: item, id, at }] : [];
  });
  // 戻す位置 = 消した時に後ろに続いていたブロックのうち、今あるもの（先に戻したものを含む）の手前。どれも無ければ末尾
  const bringBack = () => store.edit(pageId, current => {
    const ids = current.blocks.map(item => item.attrs?.blockId);
    return removed.flatMap(({ block: item, id, at }) => {
      if (ids.includes(id)) return [];
      const later = order.slice(at + 1).find(candidate => candidate !== undefined && ids.includes(candidate));
      const place = later === undefined ? ids.length : ids.indexOf(later);
      ids.splice(place, 0, id);
      return [{ type: 'insert' as const, block: item, at: place }];
    });
  });

  await store.edit(pageId, current => removed
    .filter(({ id }) => current.blocks.some(item => item.attrs?.blockId === id))
    .map(({ id }) => ({ type: 'delete' as const, blockId: id })));
  const others = removed.length - 1;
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
  const trashed = purged > 0 ? t('storage.attachment.trashedPurged', { files: purged }) : t('storage.attachment.trashed');
  notify?.(others > 0 ? `${trashed} ${t('storage.attachment.alsoRemoved', { count: others })}` : trashed, {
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
