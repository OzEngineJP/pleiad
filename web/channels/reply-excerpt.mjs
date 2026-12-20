import { ATTACHMENT_LINE } from '../timeline.mjs';

/** 返信元の一行。添付の印は表示用の本文から外す */
export function replyExcerpt(post) {
  const text = String(post.text ?? '').split(/\r?\n/).filter((line) => !ATTACHMENT_LINE.test(line.trim())).join(' ').replace(/\s+/g, ' ').trim();
  return cutExcerpt(post, text);
}

/** 投稿の本文の最初の行。返信の通知に出す書き出し。添付の印は表示用の本文から外す */
export function firstLineExcerpt(post) {
  const text = String(post.text ?? '').split(/\r?\n/).map((line) => line.trim()).find((line) => line && !ATTACHMENT_LINE.test(line)) ?? '';
  return cutExcerpt(post, text);
}

function cutExcerpt(post, text) {
  const image = !text && Boolean(post.attachments?.length) && post.attachments.every((file) => file.kind === 'image');
  const chars = [...(text || (image ? '' : post.attachments?.[0]?.name ?? ''))];
  return { text: chars.length > 72 ? chars.slice(0, 71).join('') + '…' : chars.join(''), image };
}
