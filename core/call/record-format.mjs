import { createHash } from 'node:crypto';

/** 持つ控えの件数（古いものから捨てる。PC は数日のうちに写すので、これで足りる） */
export const RECORDS_MAX = 500;

export const minutesOf = (ms) => Math.max(1, Math.round(ms / 60_000));

/** 通話の投稿を専用の表示にできない画面に残す代替文。t は言語を選択済み。 */
export function callNoticeText(notice, t) {
  if (notice.kind === 'callStarted') return t('ui:inbox.line.call');
  const params = { minutes: minutesOf(notice.endedAt - notice.startedAt) };
  return notice.keep ? t('agent:channel.call.ended', params) : t('agent:channel.call.endedNotKept', params);
}

// 分割位置でサロゲートペアを切らない。続きにも再取得時に同じ識別子を付ける。
export function* splitPost(post, limit) {
  let offset = 0;
  do {
    let end = offset + limit;
    if (end < post.text.length && /[\uD800-\uDBFF]/.test(post.text[end - 1])) end--;
    const id = offset ? createHash('sha256').update(JSON.stringify([post.id, limit, offset])).digest('hex') : post.id;
    yield { ...post, id, text: post.text.slice(offset, end) };
    offset = end;
  } while (offset < post.text.length);
}

/** 通話のチャットと bot の依頼が入るスレッド。チャンネルの通話は開始の投稿のスレッド、スレッド・DM はその会話。 */
export const chatThread = ({ room, startId }) => room.kind === 'channel' ? startId ?? null : room.threadId ?? null;

/** uid の無い人の投稿（ホストのオーナー。Plus でない PC）の話し手の id */
export const OWNER = 'owner';
