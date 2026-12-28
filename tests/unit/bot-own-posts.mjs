// bot が「このスレッド（DM）に自分が書いた投稿」を毎ターンの末尾で受け取る一覧（core/bots/own-posts.mjs）。
// 前の投稿へのリンクを貼れるように、ターンの投稿の id（bot に返らない）と自分の投稿の id（包みに来ない）を渡す。
// 自分の投稿の見分け・リンクの形・差分（カーソルより後だけ）・始まりと組み立て直しの後の直近の数件・渡さない投稿を確かめる。
import { isOwnPost, ownPostsContext, OWN_POSTS_SNAPSHOT, OWN_POSTS_MAX } from '../../core/bots/own-posts.mjs';
import { readMessageLink } from '../../web/message-link.mjs';

export const name = 'bot-own-posts';
export const title = '自分の投稿の一覧: 自分の投稿だけ・リンクは住所 + ?msg=・2 回目は差分だけ・始まりと組み立て直しの後は直近の数件・書き途中と消えた投稿は渡さない';

const ORIGIN = 'http://127.0.0.1:56454';

export default async function (t) {
  const me = { sessionId: 's_cur', botId: 'b1' };
  const isOwn = (p) => isOwnPost(p, me);
  const human = (id, text) => ({ id, threadId: 'p_root', author: { kind: 'human' }, text, at: 1 });
  const mine = (id, text, extra = {}) => ({ id, threadId: 'p_root', author: { kind: 'bot', botId: 'b1' }, turn: { botId: 'b1', sessionId: 's_cur' }, text, state: 'done', at: 1, ...extra });
  const other = (id, text) => ({ id, threadId: 'p_root', author: { kind: 'bot', botId: 'b2' }, turn: { botId: 'b2', sessionId: 's_x' }, text, state: 'done', at: 1 });

  t.ok('isOwnPost: この会話のターンの投稿と、同じ bot の投稿（channels.post で足したもの）は自分。ほかの bot・人は違う',
    isOwn(mine('a', 'x')) && isOwn({ author: { kind: 'bot', botId: 'b1' } }) && !isOwn(other('b', 'x')) && !isOwn(human('c', 'x')) && !isOwn(null));

  const posts = [
    { id: 'p_root', threadId: null, author: { kind: 'human' }, text: '進め方を相談したい', at: 1 },
    mine('m1', '返事待ちの件: デザインの確認をお願いします。\n詳しくは下に'),
    human('h1', 'はい'),
    other('o1', 'ほかの bot の返事'),
    mine('m2', 'x'.repeat(100)),
    mine('m3', '消した投稿', { deletedAt: 5 }),
    mine('m4', '…', { state: 'done' }),
    mine('m5', '書いている途中', { state: 'working' }),
    mine('m6', '[[no-reply]] 以外の短い返事'),
  ];
  const base = { posts, isOwn, channelId: 'c_dev', threadId: 'p_root', locale: 'ja', wrap: (s) => `<w>${s}</w>` };

  const first = ownPostsContext({ ...base, cursor: null, origin: ORIGIN });
  const lines = first.text.split('\n');
  t.ok('始まり（カーソル null）: 見出しと、自分の書き終えた投稿だけ（消した・書き途中・「…」だけは渡さない）',
    first.text.startsWith('<w>あなたがこのスレッドに書いた投稿') && first.text.endsWith('</w>') && lines.length === 4
    && ['m1', 'm2', 'm6'].every((id) => first.text.includes(`?msg=${id}`)) && !/msg=(m3|m4|m5|o1|h1)\b/.test(first.text), first.text);
  const link = /- (\S+) /.exec(lines[1])?.[1];
  const ref = link && readMessageLink(link);
  t.ok('リンクは画面が読める住所（チャンネル・スレッド・投稿の id）', Boolean(ref) && ref.channelId === 'c_dev' && ref.threadId === 'p_root' && ref.postId === 'm1' && ref.origin === ORIGIN, String(link));
  const HOST = 'hostbzzzzzzzzzzzzzzq4kuqxt';
  const hosted = ownPostsContext({ ...base, cursor: null, origin: ORIGIN, hostId: HOST });
  t.ok('ホストが分かるときはリンクに host を載せる（別の PC・ブラウザーで同じ id と取り違えない）',
    hosted.text.includes(`?host=${HOST}#pleiad/channels/channel/c_dev/p_root?msg=m1`) && readMessageLink(hosted.text.match(/https?:\/\/\S+/)?.[0])?.hostId === HOST, hosted.text);
  t.ok('書き出しは 1 行に詰めて 60 字まで', lines[1].includes('「返事待ちの件: デザインの確認をお願いします。 詳しくは下に」') && lines[2].includes(`「${'x'.repeat(59)}…」`), lines.slice(1, 3).join('\n'));
  t.ok('カーソルは最後の自分の投稿', first.cursor === 'm6', String(first.cursor));

  const same = ownPostsContext({ ...base, cursor: first.cursor, origin: ORIGIN });
  t.ok('2 回目: 新しい自分の投稿が無ければ何も付けない（カーソルはそのまま）', same.text === null && same.cursor === 'm6', JSON.stringify(same));

  const more = [...posts, human('h2', 'どうなった？'), mine('m7', '続きの返事'), mine('m8', '途中送信で分かれた後ろ')];
  const delta = ownPostsContext({ ...base, posts: more, cursor: first.cursor, origin: ORIGIN });
  t.ok('2 回目: カーソルより後の自分の投稿だけ（途中送信で分かれた投稿も全部）', Boolean(delta.text) && delta.text.includes('?msg=m7') && delta.text.includes('?msg=m8') && !delta.text.includes('?msg=m1') && delta.cursor === 'm8', String(delta.text));

  const many = [posts[0]];
  for (let i = 0; i < 20; i++) many.push(mine(`n${i}`, `返事 ${i}`));
  const snap = ownPostsContext({ ...base, posts: many, cursor: null, origin: ORIGIN });
  t.ok(`組み立て直し・圧縮の後（カーソル null）: 直近 ${OWN_POSTS_SNAPSHOT} 件`, snap.text.split('\n').length === OWN_POSTS_SNAPSHOT + 1 && snap.text.includes('?msg=n19') && snap.text.includes('?msg=n15') && !snap.text.includes('?msg=n14'), snap.text);
  const lost = ownPostsContext({ ...base, posts: many, cursor: 'gone', origin: ORIGIN });
  t.ok('カーソルの投稿が見つからない（消えた・読める範囲の外）ときも直近の数件', lost.text.split('\n').length === OWN_POSTS_SNAPSHOT + 1 && lost.cursor === 'n19');
  const burst = ownPostsContext({ ...base, posts: many, cursor: 'n0', origin: ORIGIN });
  t.ok(`差分が多いときは新しい方から ${OWN_POSTS_MAX} 件`, burst.text.split('\n').length === OWN_POSTS_MAX + 1 && burst.text.includes('?msg=n19') && !burst.text.includes('?msg=n9 '), burst.text);

  const noOrigin = ownPostsContext({ ...base, cursor: null, origin: null });
  t.ok('住所が取れないときは、リンクの代わりに channel-id・thread・post を書く（住所を推測しない）',
    noOrigin.text.includes('channel-id=c_dev thread=p_root post=m1') && !noOrigin.text.includes('#pleiad') && !noOrigin.text.includes('127.0.0.1'), noOrigin.text);
  const dm = ownPostsContext({ ...base, threadId: null, cursor: null, origin: ORIGIN });
  t.ok('DM（スレッドなし）はチャンネルまでのリンクに ?msg=', /#pleiad\/channels\/channel\/c_dev\?msg=m1/.test(dm.text), dm.text);

  const en = ownPostsContext({ ...base, cursor: null, origin: ORIGIN, locale: 'en' });
  t.ok('en: 英語の見出しと引用符', en.text.startsWith('<w>Posts you wrote in this thread') && en.text.includes('"x'), en.text.slice(0, 200));

  const none = ownPostsContext({ ...base, posts: [posts[0], human('h1', 'はい')], cursor: null, origin: ORIGIN });
  t.ok('自分の投稿が無ければ何も付けない（カーソルは null のまま）', none.text === null && none.cursor === null);
}
