// 発言へのリンク（web/message-link.mjs・web/message-refs.mjs・web/frame-routes.mjs）: 作り方・読み方・短い住所・カードにするかの判定・
// 同じ PC のループバック・Plus のワークスペース・引けない古い返信の札。
import { isDeepStrictEqual } from 'node:util';
import { configureMessageRefs, messageLink, parseMessageLink, shortAddress, MAX_CARDS, resolveMessageRef, resolvePlace } from '../../web/message-refs.mjs';
import { isLoopback } from '../../web/message-link.mjs';
import { frameMessageTarget, readFrameRoute } from '../../web/frame-routes.mjs';
import { renderMarkdown } from '../../web/md-render.mjs';

export const name = 'message-refs';
export const title = '発言へのリンク: 今の住所 + ?msg= で作り、読み戻せる / ループバック・ワークスペース・別の Pleiad・古い返信の見分け';

const ORIGIN = 'http://127.0.0.1:7777';
const loc = (search = '') => ({ origin: ORIGIN, pathname: '/', search });

export default async function (t) {
  configureMessageRefs({ local: () => true, workspace: () => null });

  const chat = messageLink({ sessionId: 'sess-1', uuid: 'u-123456789' }, loc());
  t.ok('会話の発言: 今の住所 + #pleiad/chats/… + ?msg=', chat === ORIGIN + '/#pleiad/chats/sess-1?msg=u-123456789', chat);
  t.ok('今のページの ?… はそのまま写さない（ワークスペースは口から足す）', messageLink({ sessionId: 'sess-1', uuid: 'u' }, loc('?workspace=w')) === ORIGIN + '/#pleiad/chats/sess-1?msg=u');
  const thread = messageLink({ channelId: 'ch-1', threadId: 'th-1', postId: 'p-1' }, loc());
  t.ok('スレッドの返信: チャンネル・スレッドの住所 + ?msg=', thread === ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=p-1', thread);
  t.ok('id に記号があっても読み戻せる', parseMessageLink(messageLink({ sessionId: 's', uuid: 'a b&c' }, loc()), ORIGIN)?.uuid === 'a b&c');
  t.ok('会話もチャンネルも無ければリンクにしない', messageLink({}, loc()) === null);

  configureMessageRefs({ local: (target) => target.sessionId !== 'remote' });
  t.ok('手元の Pleiad のものでなければリンクにしない（ほかの PC の会話）', messageLink({ sessionId: 'remote', uuid: 'u' }, loc()) === null);
  configureMessageRefs({ local: () => true });

  const ref = parseMessageLink(chat, ORIGIN);
  t.ok('読み戻すと会話・発言・同じ Pleiad が分かる', ref?.sessionId === 'sess-1' && ref.uuid === 'u-123456789' && ref.here === true && ref.loose === false && ref.card === true, JSON.stringify(ref));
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

  // ---- 同じ PC のループバック（localhost・127.x・::1）どうしは同じ Pleiad
  t.ok('ループバックの名前', ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '::1', '[::1]'].every(isLoopback)
    && !['example.com', '10.0.0.1', '127.0.0', '128.0.0.1'].some(isLoopback));
  const viaLocalhost = parseMessageLink(chat.replace('127.0.0.1', 'localhost'), ORIGIN);
  t.ok('localhost で作ったリンクを 127.0.0.1 で開いても同じ Pleiad（番号も同じなら loose でない）', viaLocalhost?.here === true && viaLocalhost.loose === false);
  const viaV6 = parseMessageLink(chat.replace('127.0.0.1', '[::1]'), 'http://localhost:7777');
  t.ok('[::1] と localhost も同じ Pleiad', viaV6?.here === true && viaV6.loose === false);
  const otherPort = parseMessageLink(chat.replace(':7777', ':8888'), ORIGIN);
  t.ok('番号が違うループバックは同じ Pleiad として扱い、loose の印を付ける（見つからなくても消えたとは言わない）', otherPort?.here === true && otherPort.loose === true);
  t.ok('http と https が違えば同じとしない', parseMessageLink(chat.replace('http:', 'https:'), ORIGIN)?.here === false);

  // ---- Plus のワークスペース（?workspace= をリンクに含め、開いた側がそのワークスペースで探す）
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-a' });
  const plusLoc = { origin: 'https://plus.example', pathname: '/app/' };
  const plus = messageLink({ channelId: 'ch-1', threadId: 'th-1', postId: 'p-1' }, plusLoc);
  t.ok('Plus のリンクは ?workspace= を持つ', plus === 'https://plus.example/app/?workspace=tenant-a#pleiad/channels/channel/ch-1/th-1?msg=p-1', plus);
  const same = parseMessageLink(plus, 'https://plus.example');
  t.ok('同じワークスペースのリンクはここで探す', same?.workspace === 'tenant-a' && same.here === true && same.elsewhere === false);
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-b' });
  const away = parseMessageLink(plus, 'https://plus.example');
  t.ok('違うワークスペースのリンクは elsewhere（そのワークスペースのページを開き直す）', away?.here === true && away.elsewhere === true);
  t.ok('ワークスペースが違えば鍵も違う（中身を取り違えない）', away.key !== parseMessageLink(thread, ORIGIN).key);
  t.ok('?tenant= でも読む', parseMessageLink(plus.replace('workspace=', 'tenant='), 'https://plus.example')?.workspace === 'tenant-a');
  const awayState = await resolveMessageRef(away).promise;
  t.ok('違うワークスペースのカードは「別のワークスペースの発言」の札（中身は引かない）', awayState.state === 'elsewhere', JSON.stringify(awayState));

  // ---- 中身を引く: 遡っても見つからない古い返信は「消えた」と言わない
  const calls = [];
  const fake = (pages) => async (op, args) => {
    calls.push(op);
    if (op === 'channels.get') return { id: args.channelId, name: 'リリース', kind: 'channel' };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.read') return pages(args);
    throw new Error(`unexpected ${op}`);
  };
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: fake(() => ({ posts: [{ id: 'newer', at: 1 }], nextBefore: 'older' })) });
  const far = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=old-reply', ORIGIN)).promise;
  t.ok('遡りきれない古い返信は far（開けば移れる札）で、行き先はスレッドの名前', far.state === 'far' && far.place === '#リリース のスレッド', JSON.stringify(far));
  const reads = calls.filter((op) => op === 'channels.read').length;
  t.ok('遡るのは上限まで（20 ページ）', reads === 20, String(reads));
  configureMessageRefs({ local: () => true, workspace: () => null,
    invoke: fake(() => ({ posts: [{ id: 'gone-reply', at: 1, deletedAt: 2, author: { kind: 'human' } }], nextBefore: null })) });
  const gone = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=gone-reply', ORIGIN)).promise;
  t.ok('消した印のある投稿だけを「消えた」にする', gone.state === 'gone', JSON.stringify(gone));
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: async (op) => {
    if (op === 'channels.read') throw Object.assign(new Error('nf'), { code: 'POST_NOT_FOUND' });
    if (op === 'channels.get') return { id: 'ch-1', name: 'リリース' };
    return { bots: [] };
  } });
  const loose = await resolveMessageRef(parseMessageLink(ORIGIN.replace(':7777', ':8888') + '/#pleiad/channels/channel/ch-1/th-1?msg=x', ORIGIN)).promise;
  t.ok('番号の違うループバックで見つからないときは、別の Pleiad の札（消えたと言わない）', loose.state === 'ext', JSON.stringify(loose));
  // 引くのに失敗した（通信・知らない答え）: 投げてカードを黙って消さず、開けば移れる札にする。その札は覚えずに、次に描くときに引き直す
  let failing = true;
  const steady = fake(() => ({ posts: [{ id: 'flaky', at: 1, author: { kind: 'human' }, text: '中身' }], nextBefore: null }));
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: async (op, args) => {
    if (op === 'channels.read' && failing) throw Object.assign(new Error('relay'), { code: 'RELAY_TIMEOUT' });
    return steady(op, args);
  } });
  const flaky = parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=flaky', ORIGIN);
  const failed = await resolveMessageRef(flaky).promise.catch((error) => ({ threw: String(error?.message ?? error) }));
  t.ok('引くのに失敗しても投げずに、開けば移れる札（far）にする', failed.state === 'far' && Boolean(failed.place), JSON.stringify(failed));
  failing = false;
  const retried = await resolveMessageRef(flaky).promise.catch((error) => ({ threw: String(error?.message ?? error) }));
  t.ok('失敗の札は覚えず、次に描くときに引き直す', retried.state === 'ok' && retried.text === '中身', JSON.stringify(retried));

  // ---- 図・長い本文: カードは sessions.messageBody の全文と提示（図）を受け取り、字数では切らない
  const longText = '長い本文\n'.repeat(1500) + 'visualize{"path":"/p/chart.html","title":"売上"}';
  const reference = 'visualize{"path":"/p/chart.html","title":"売上"}';
  const figure = { kind: 'visualization', caption: '売上', reference, lazy: { i: 3, content: 9000 } };
  const chatCalls = [];
  configureMessageRefs({ local: () => true, workspace: () => null, agentName: () => 'Claude', invoke: async (op, args) => {
    chatCalls.push(op);
    if (op === 'sessions.messageBody') return { uuid: args.messageId, role: 'assistant', at: 5, text: longText, truncated: false, presents: [figure] };
    if (op === 'sessions.get') return { title: '週次の振り返り', backend: 'claude' };
    throw new Error(`unexpected ${op}`);
  } });
  const figureCard = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/chats/sess-fig?msg=u-fig', ORIGIN)).promise;
  t.ok('会話の発言は本文を字数で切らず全文を受け取る', figureCard.state === 'ok' && figureCard.text === longText && !chatCalls.includes('sessions.read'), String(figureCard.text?.length));
  t.ok('図は会話の id を足した印付きで受け取る（本文は見える近くで /present-body から取る）',
    figureCard.presents?.length === 1 && figureCard.presents[0].lazy.sessionId === 'sess-fig' && figureCard.presents[0].lazy.i === 3, JSON.stringify(figureCard.presents));
  t.ok('保存された図に結び付いた参照の行を、字で出さない行として持つ', isDeepStrictEqual(figureCard.references, [reference]), JSON.stringify(figureCard.references));
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: async (op, args) => {
    if (op === 'sessions.messageBody') return { uuid: args.messageId, role: 'user', at: 5, text: '見て\n[添付] /up/a.png\n[添付] /up/b.txt\n```\n[添付] /up/c.png\n```', truncated: true, presents: [] };
    return { title: '題' };
  } });
  const mine = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/chats/sess-img?msg=u-img', ORIGIN)).promise;
  t.ok('自分の発言の添付は本文の位置のまま、コードの中の印は添付にしない', mine.human === true
    && isDeepStrictEqual(mine.attachments.map((a) => [a.kind, a.path]), [['image', '/up/a.png'], ['file', '/up/b.txt']]) && mine.text.endsWith('…'), JSON.stringify(mine));
  const postFigure = { kind: 'visualization', caption: '図', reference, lazy: { i: 0, content: 5000 } };
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: fake(() => ({
    posts: [{ id: 'with-figure', at: 1, author: { kind: 'bot', botId: 'b' }, text: '結果です', presents: [postFigure], turn: { sessionId: 'turn-sess' } }], nextBefore: null })) });
  const postCard = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/with-figure?msg=with-figure', ORIGIN)).promise;
  t.ok('チャンネルの投稿の図は、その返答の会話の id を足して受け取る', postCard.state === 'ok' && postCard.presents?.[0]?.lazy?.sessionId === 'turn-sess'
    && postCard.human === false && postCard.text === '結果です', JSON.stringify(postCard));

  // ---- 本文のリンクの名前（住所の代わりに行き先の名前）
  configureMessageRefs({ local: () => true, workspace: () => null, sessionTitle: (id) => (id === 'sess-1' ? '週次の振り返り' : null),
    invoke: fake(() => ({ posts: [] })) });
  t.ok('会話のリンクの名前は会話の題', await resolvePlace(parseMessageLink(chat, ORIGIN)).promise === '週次の振り返り');
  t.ok('スレッドのリンクの名前は「#チャンネル のスレッド」', await resolvePlace(parseMessageLink(thread, ORIGIN)).promise === '#リリース のスレッド');
  t.ok('別の Pleiad のリンクは名前を引かない（短い住所を出す）', await resolvePlace(other).promise === null);

  // ---- 引用カードの本文（refs: 'names'）: 普段の発言と同じ Markdown で、リンクは名前だけ（カードを入れ子にしない）
  const body = `**原因**は \`x\` です\n- 一つ目\n- 二つ目\n\n${thread}`;
  const normal = renderMarkdown(body, { refs: true });
  const inCard = renderMarkdown(body, { refs: 'names', mermaid: false });
  t.ok('普段の発言はリンクの下にカードの置き場を作る（比べる元）', normal.includes('<msg-ref-card'), normal);
  t.ok('カードの本文の太字・コード・箇条書きは要素になる',
    inCard.includes('<strong>原因</strong>') && /<code[^>]*>x<\/code>/.test(inCard) && (inCard.match(/<li>/g) ?? []).length === 2, inCard);
  t.ok('カードの本文の発言へのリンクは行き先の名前の札にする', inCard.includes(`<msg-ref-name data-href="${thread}"`), inCard);
  t.ok('カードの本文にはカードの置き場を作らない（入れ子にしない）', !inCard.includes('<msg-ref-card') && !inCard.includes('<!--msgref'), inCard);
}
