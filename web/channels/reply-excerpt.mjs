import { ATTACHMENT_LINE } from '../timeline.mjs';
import { beforeCut } from '../before-cut.mjs';

/**
 * 返事のない失敗か（bot のターンの投稿が failed で終わり、本文が無い）。返事の場所には本文でなく「✕ 失敗 · 理由」を出す。
 * 理由（Post.failure）を持たない昔の投稿は、本文の失敗文をそのまま出す
 */
export const isTurnFailure = (post) => post.state === 'failed' && Boolean(post.turn) && !post.failedWithBody && typeof post.failure === 'string' && !post.deletedAt;

/** 返事の文章があるか（書き出す前の待ちの印「…」だけではない） */
export const hasText = (post) => { const s = String(post.text ?? '').trim(); return s !== '' && s !== '…'; };

/** 返信元の一行。添付の印は表示用の本文から外す */
export function replyExcerpt(post) {
  const text = String(post.text ?? '').split(/\r?\n/).filter((line) => !ATTACHMENT_LINE.test(line.trim())).join(' ').replace(/\s+/g, ' ').trim();
  return cutExcerpt(post, text);
}

/** 投稿の本文の最初の行。返信の通知・流れの要約に出す書き出し。添付の印は表示用の本文から外す。max は残す字数 */
export function firstLineExcerpt(post, max = 72) {
  const text = String(post.text ?? '').split(/\r?\n/).map((line) => line.trim()).find((line) => line && !ATTACHMENT_LINE.test(line)) ?? '';
  return cutExcerpt(post, text, max);
}

function cutExcerpt(post, text, max = 72) {
  const image = !text && Boolean(post.attachments?.length) && post.attachments.every((file) => file.kind === 'image');
  const whole = text || (image ? '' : post.attachments?.[0]?.name ?? '');
  let chars = [...whole];
  if (chars.length > max) chars = [...beforeCut(whole)];
  return { text: chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join(''), image };
}
