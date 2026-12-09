// 発言へのリンク（web/message-refs.mjs・web/frame-routes.mjs）: 作り方・読み方・短い住所・カードにするかの判定。
import { isDeepStrictEqual } from 'node:util';
import { configureMessageRefs, messageLink, parseMessageLink, shortAddress, MAX_CARDS } from '../../web/message-refs.mjs';
import { frameMessageTarget, readFrameRoute } from '../../web/frame-routes.mjs';

export const name = 'message-refs';
export const title = '発言へのリンク: 今の住所 + ?msg= で作り、読み戻せる / 別の Pleiad・場所だけのリンクの見分け';

const ORIGIN = 'http://127.0.0.1:7777';
const loc = (search = '') => ({ origin: ORIGIN, pathname: '/', search });

export default function (t) {
  configureMessageRefs({ local: () => true });

  const chat = messageLink({ sessionId: 'sess-1', uuid: 'u-123456789' }, loc());
  t.ok('会話の発言: 今の住所 + #pleiad/chats/… + ?msg=', chat === ORIGIN + '/#pleiad/chats/sess-1?msg=u-123456789', chat);
  t.ok('今のページの ?…（ワークスペースなど）は入れない', messageLink({ sessionId: 'sess-1', uuid: 'u' }, loc('?workspace=w')) === ORIGIN + '/#pleiad/chats/sess-1?msg=u');
  const thread = messageLink({ channelId: 'ch-1', threadId: 'th-1', postId: 'p-1' }, loc());
  t.ok('スレッドの返信: チャンネル・スレッドの住所 + ?msg=', thread === ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=p-1', thread);
  t.ok('id に記号があっても読み戻せる', parseMessageLink(messageLink({ sessionId: 's', uuid: 'a b&c' }, loc()), ORIGIN)?.uuid === 'a b&c');
  t.ok('会話もチャンネルも無ければリンクにしない', messageLink({}, loc()) === null);

  configureMessageRefs({ local: (target) => target.sessionId !== 'remote' });
  t.ok('手元の Pleiad のものでなければリンクにしない（ほかの PC の会話）', messageLink({ sessionId: 'remote', uuid: 'u' }, loc()) === null);
  configureMessageRefs({ local: () => true });

  const ref = parseMessageLink(chat, ORIGIN);
  t.ok('読み戻すと会話・発言・同じ Pleiad が分かる', ref?.sessionId === 'sess-1' && ref.uuid === 'u-123456789' && ref.here === true && ref.card === true, JSON.stringify(ref));
  t.ok('ハッシュの後ろの ?msg= は場所の読み取りを邪魔しない', isDeepStrictEqual(readFrameRoute('#pleiad/chats/sess-1?msg=u'), { area: 'chats', path: ['sess-1'] })
    && frameMessageTarget('#pleiad/chats/sess-1?msg=u') === 'u' && frameMessageTarget('#pleiad/chats/sess-1') === null);
  t.ok('短い住所は host/…発言の id の末尾 7 字', shortAddress(ref) === '127.0.0.1:7777/…3456789', shortAddress(ref));

  const post = parseMessageLink(thread, ORIGIN);
  t.ok('スレッドの返信を読み戻す', post?.channelId === 'ch-1' && post.threadId === 'th-1' && post.postId === 'p-1' && post.card === true);
  t.ok('同じ発言なら同じ鍵（同じリンクの 2 回目にカードを出さないため）', parseMessageLink(thread + '', ORIGIN)?.key === post.key && post.key !== ref.key);

  const other = parseMessageLink(chat.replace(ORIGIN, 'https://other.example'), ORIGIN);
  t.ok('origin が違えば別の Pleiad（here: false）', other?.here === false && other.host === 'other.example');
  t.ok('会話だけのリンク（発言を指していない）はカードにしない', parseMessageLink(ORIGIN + '/#pleiad/chats/sess-1', ORIGIN)?.card === false);
  t.ok('チャンネルだけのリンクはカードにしない・スレッドならカードにする',
    parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1', ORIGIN)?.card === false
    && parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/th-1', ORIGIN)?.card === true);
  t.ok('Pleiad の住所でないものは読まない', ['https://example.com/', 'https://example.com/#pleiad/pages/x', 'mailto:a@example.com', 'not a url']
    .every((href) => parseMessageLink(href, ORIGIN) === null));
  t.ok('カードは 1 つの発言に 3 つまで', MAX_CARDS === 3);
}
