// bot が「このスレッド（DM）に自分が書いた投稿」を毎ターンの末尾で受け取る一覧。前の投稿へのリンクを貼るための材料。
// ターンの投稿は Pleiad が作り（core/bots/dispatch.mjs turnExtras）、id は bot に返らない。自分の投稿は包み（<pleiad-channel>）にも来ない
// （buildPrompt が自分の投稿を文脈から外す）。会話を組み立て直した引き継ぎの「これまでの返事」も本文だけで id が無い。
// そこで、前のターンまでに書いた自分の投稿を、リンクと書き出しで渡す。
// 送り方は差分: 前に渡した最後の投稿（sidecar の ownPostsCursor）より後のものだけ。会話の始まり・圧縮や組み立て直しの後（カーソルが null）は直近 OWN_POSTS_SNAPSHOT 件。
// 本文は投稿に出した文だけ（思考は投稿に入らないので、ここにも入らない）。文は辞書 agent:channel.ownPosts.*（会話の言語）。材料として包む（呼び出し側の wrap）。
//
//   isOwnPost(post, { sessionId, botId }) → boolean
//   ownPostsContext({ posts, isOwn, cursor, channelId, threadId, origin, locale, wrap }) → { text: string | null, cursor: string | null }
import { agentT } from '../i18n.mjs';
import { buildMessageLink } from '../../web/message-link.mjs';

/** 会話の始まり・圧縮や組み立て直しの後に渡す、直近の自分の投稿の数 */
export const OWN_POSTS_SNAPSHOT = 5;
/** 差分で 1 ターンに渡す上限（途中送信で投稿が多く分かれたターンの後でも、新しい方から） */
export const OWN_POSTS_MAX = 10;
/** 書き出しの字数 */
const HEAD_CHARS = 60;
/** 書き途中の印（dispatch.mjs の PLACEHOLDER と同じ字） */
const PLACEHOLDER = '…';

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, max) => { const a = [...oneLine(s)]; return a.length > max ? `${a.slice(0, max - 1).join('')}…` : a.join(''); };

/** 自分の投稿か: この会話のターンが書いた投稿と、同じ bot が書いた投稿（bot が channels.post で足した投稿も含む） */
export const isOwnPost = (post, { sessionId, botId }) => Boolean(post)
  && (post.turn?.sessionId === sessionId || (post.author?.kind === 'bot' && post.author.botId === botId));

/** 渡せる自分の投稿: 消えていない・書き終えた・本文がある */
const shown = (p) => !p.deletedAt && !p.withdrawnAt && p.state !== 'working' && oneLine(p.text) && oneLine(p.text) !== PLACEHOLDER;

/**
 * @param {object} a
 * @param {object[]} a.posts スレッド（DM はタイムライン）の投稿。古い順
 * @param {(post: object) => boolean} a.isOwn
 * @param {string | null} a.cursor 前に渡した最後の自分の投稿の id。null なら直近 OWN_POSTS_SNAPSHOT 件
 * @param {string} a.channelId
 * @param {string | null} a.threadId
 * @param {string | null} [a.origin] 今のサーバーの住所。無ければリンクの代わりに id を書く（住所を推測しない）
 * @param {string | null} [a.hostId] このホストの実 ID。リンクに載せ、別の PC・ブラウザーで同じ id と取り違えないようにする
 * @param {string} a.locale
 * @param {(body: string) => string} [a.wrap]
 */
export function ownPostsContext({ posts, isOwn, cursor, channelId, threadId, origin, hostId = null, locale, wrap = (s) => s }) {
  const own = (posts ?? []).filter((p) => isOwn(p) && shown(p));
  const at = cursor ? own.findIndex((p) => p.id === cursor) : -1;
  const fresh = (at >= 0 ? own.slice(at + 1) : own.slice(-OWN_POSTS_SNAPSHOT)).slice(-OWN_POSTS_MAX);
  const next = own.at(-1)?.id ?? null;
  if (!fresh.length) return { text: null, cursor: at >= 0 ? cursor : next };
  const lines = fresh.map((p) => {
    const link = origin ? buildMessageLink({ channelId, threadId, postId: p.id }, { origin, pathname: '/' }, null, { hostId }) : null;
    const where = link ?? `channel-id=${channelId}${threadId ? ` thread=${threadId}` : ''} post=${p.id}`;
    return agentT(locale, 'channel.ownPosts.line', { where, head: clip(p.text, HEAD_CHARS) });
  });
  return { text: wrap([agentT(locale, 'channel.ownPosts.heading'), ...lines].join('\n')), cursor: next };
}
