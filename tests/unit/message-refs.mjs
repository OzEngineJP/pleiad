// 発言へのリンク（web/message-link.mjs・web/message-refs.mjs・web/frame-routes.mjs）: 作り方・読み方・短い住所・カードにするかの判定・
// 同じ PC のループバック・Plus のワークスペース・引けない古い返信の札。
import { isDeepStrictEqual } from 'node:util';
import { configureMessageRefs, messageLink, parseMessageLink, shortAddress, MAX_CARDS, resolveMessageRef, resolvePlace,
  pagePeek, cachedMessageRef, openMessageRef, getReturn, setReturn, noteRoute, backToChat } from '../../web/message-refs.mjs';
import { absoluteAppLink, isAppLink, isLoopback } from '../../web/message-link.mjs';
import { frameMessageTarget, readFrameRoute } from '../../web/frame-routes.mjs';
import { renderMarkdown } from '../../web/md-render.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'message-refs';
export const title = '発言へのリンク: 今の住所 + ?msg= で作り、読み戻せる / ループバック・ワークスペース・別の Pleiad・古い返信の見分け';

// 自分のホストの実 ID（手元を表す別名は持たない）
const OWN = 'ownhostownhostownhoqgp5zic';
const CLOUD = 'cloudzzzzzzzzzzzzzzsuqzjlw'; // 組織のクラウドのホストの実 ID（/^[a-z2-7]{26}$/）
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt'; // 別のホストの実 ID

const ORIGIN = 'http://127.0.0.1:7777';
const loc = (search = '') => ({ origin: ORIGIN, pathname: '/', search });

export default async function (t) {
  setOwnHostSource(() => OWN);
  try { await verify(t); } finally { setOwnHostSource(null); }
}

async function verify(t) {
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
  t.ok('Pleiad の住所でないものは読まない', ['https://example.com/', 'https://example.com/#pleiad/nope', 'mailto:a@example.com', 'not a url']
    .every((href) => parseMessageLink(href, ORIGIN) === null));
  const farPage = parseMessageLink('https://example.com/#pleiad/pages/x', ORIGIN);
  t.ok('別の origin のページのリンクは「別の Pleiad のページ」として読む（here: false）', farPage?.pageId === 'x' && farPage.here === false, JSON.stringify(farPage));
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

  // ---- Plus のワークスペース（組織のリンクは app.pleiad.dev + ?workspace= + 持ち主のホスト。どこで開いていても同じ形）
  const APP = 'https://app.pleiad.dev';
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-a', linkHost: () => CLOUD });
  const plusLoc = { origin: 'https://plus.example', pathname: '/app/' };
  const pcLoc = { origin: 'http://127.0.0.1:7777', pathname: '/' };
  const plus = messageLink({ channelId: 'ch-1', threadId: 'th-1', postId: 'p-1' }, plusLoc);
  t.ok('組織のリンクは app.pleiad.dev + ?workspace= + ?host= を持つ（開いている場所の住所は使わない）',
    plus === APP + `/?workspace=tenant-a&host=${CLOUD}#pleiad/channels/channel/ch-1/th-1?msg=p-1`, plus);
  t.ok('PC 版（127.0.0.1）でも同じ形（その PC でしか開けない住所を写さない）',
    messageLink({ sessionId: 's-1', uuid: 'u-1' }, pcLoc) === APP + `/?workspace=tenant-a&host=${CLOUD}#pleiad/chats/s-1?msg=u-1`,
    messageLink({ sessionId: 's-1', uuid: 'u-1' }, pcLoc));
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-a', linkHost: () => null });
  t.ok('持ち主のホストが分からなければリンクにしない（開けないリンクを渡さない）', messageLink({ sessionId: 's-1', uuid: 'u-1' }, pcLoc) === null);
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-a', linkHost: () => CLOUD });
  const hosted = parseMessageLink(plus, pcLoc.origin);
  t.ok('組織のリンクは、PC 版からでも今の組織ならここで読める（here）',
    hosted?.here === true && hosted.workspace === 'tenant-a' && hosted.hostId === CLOUD && hosted.elsewhere === false, JSON.stringify(hosted));
  const same = parseMessageLink(plus, APP);
  t.ok('同じワークスペースのリンクはここで探す', same?.workspace === 'tenant-a' && same.here === true && same.elsewhere === false);
  configureMessageRefs({ local: () => true, workspace: () => 'tenant-b', linkHost: () => CLOUD });
  const away = parseMessageLink(plus, APP);
  t.ok('違うワークスペースのリンクは elsewhere（そのワークスペースのページを開き直す）', away?.here === true && away.elsewhere === true);
  t.ok('ワークスペースが違えば鍵も違う（中身を取り違えない）', away.key !== parseMessageLink(thread, ORIGIN).key);
  t.ok('?tenant= でも読む', parseMessageLink(plus.replace('workspace=', 'tenant='), APP)?.workspace === 'tenant-a');
  const awayState = await resolveMessageRef(away).promise;
  t.ok('違うワークスペースのカードは「別のワークスペースの発言」の札（中身は引かない）', awayState.state === 'elsewhere', JSON.stringify(awayState));

  // ---- 中身を引く: 見つからない返信は「消えた」と言わない
  const reads = [];
  const fake = (pages) => async (op, args) => {
    if (op === 'channels.get') return { id: args.channelId, name: 'リリース', kind: 'channel' };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.read') { reads.push(args); return pages(args); }
    throw new Error(`unexpected ${op}`);
  };
  configureMessageRefs({ local: () => true, workspace: () => null, invoke: fake(() => ({ posts: [{ id: 'newer', at: 1 }], nextBefore: 'older' })) });
  const far = await resolveMessageRef(parseMessageLink(ORIGIN + '/#pleiad/channels/channel/ch-1/th-1?msg=old-reply', ORIGIN)).promise;
  t.ok('見つからない返信は far（開けば移れる札）で、行き先はスレッドの名前', far.state === 'far' && far.place === '#リリース のスレッド', JSON.stringify(far));
  t.ok('古い返信は ID で 1 件だけ読み、前のページをたどらない', reads.length === 1
    && reads[0].channelId === 'ch-1' && reads[0].threadId === 'th-1' && reads[0].around === 'old-reply' && reads[0].limit === 1);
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

  // ---- リンクのホスト解決。host があればそのホスト、無ければリンクを載せた会話・スレッドのホストから読む
  configureMessageRefs({ local: () => true, workspace: () => null, linkHost: () => OWN, viewHost: () => null });
  const ownHosted = messageLink({ sessionId: 'sess-own', uuid: 'u-own' }, loc());
  t.ok('自分のホストの発言にもリンクへ host を載せる（同じ id を別のホストと取り違えない）',
    ownHosted === `${ORIGIN}/?host=${OWN}#pleiad/chats/sess-own?msg=u-own`, ownHosted);

  const remoteView = () => ({ hostId: HOST_B, sessionId: 'sess-remote' });
  const hostCalls = [];
  const moves = [];
  const remoteRead = async (hostId, op, args) => {
    hostCalls.push([hostId, op]);
    if (op === 'sessions.get') return { title: '会話' };
    if (op === 'sessions.messageBody') return { uuid: args.messageId, text: '本文', presents: [{ lazy: { length: 12 } }] };
    if (op === 'channels.get') return { id: args.channelId, name: '開発', kind: 'channel' };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.read') return { posts: [{ id: 'p-remote', threadId: 'th-remote', at: 1, author: { kind: 'human' }, text: '別ホストの本文' }], nextBefore: null };
    throw new Error(`unexpected ${op}`);
  };
  const configureRemote = (hostId) => configureMessageRefs({ navigate: address => moves.push(address), local: () => true, workspace: () => null, viewHost: () => ({ hostId }),
    invoke: async () => { throw new Error('local must not be read'); }, invokeOn: remoteRead });
  const remotePath = '#pleiad/channels/channel/c-remote/th-remote?msg=p-remote';
  for (const [label, origin] of [
    ['スレッドのホストの画面', 'http://127.0.0.1:56454'],
    ['別の PC の PC 版', 'http://127.0.0.1:51111'],
    ['ブラウザー版', 'https://app.pleiad.dev'],
  ]) {
    for (const hosted of [false, true]) {
      hostCalls.length = 0;
      const expected = origin.endsWith(':56454') ? OWN : HOST_B;
      configureRemote(expected);
      const href = `http://127.0.0.1:56454/${hosted ? `?host=${expected}` : ''}${remotePath}`;
      const target = parseMessageLink(href, origin);
      const card = await resolveMessageRef(target).promise;
      openMessageRef(target);
      const chatTarget = parseMessageLink(href.replace(remotePath, '#pleiad/chats/s?msg=u'), origin);
      const quote = await resolveMessageRef(chatTarget).promise;
      openMessageRef(chatTarget);
      t.ok(`${label}・host ${hosted}: 会話の図と両方の移動先`, quote.state === 'ok' && quote.presents[0].mediaHost === expected
        && moves.at(-2)?.hostId === expected && moves.at(-1)?.hostId === expected);
      t.ok(`${label}・host ${hosted ? '有り' : '無し'}: ループバックのリンクを見ているスレッドのホストから読む`,
        target?.here === true && target.hostId === expected && card.state === 'ok' && card.text === '別ホストの本文'
        && hostCalls.length > 0 && hostCalls.every(([hostId]) => hostId === expected)
        && target.key.startsWith(`${expected}|c/`) && target.place.startsWith(`${expected}|c/`),
        JSON.stringify({ target, card, hostCalls }));
    }
  }

  // host の無い古いリンクだけ、見ているホストに無ければ自分のホストへ 1 回だけフォールバックする
  const fallbackCalls = [];
  const configureFallback = () => configureMessageRefs({ local: () => true, workspace: () => null, viewHost: remoteView,
    invoke: async () => { throw new Error('local must not be read'); },
    invokeOn: async (hostId, op, args) => {
      fallbackCalls.push([hostId, op]);
      if (op === 'channels.get') return { id: args.channelId, name: hostId === OWN ? '手元' : '開発', kind: 'channel' };
      if (op === 'bots.list') return { bots: [] };
      if (op === 'channels.read') {
        if (hostId === HOST_B) throw Object.assign(new Error('not found'), { code: 'POST_NOT_FOUND' });
        return { posts: [{ id: 'p-own', threadId: 'th-own', at: 1, author: { kind: 'human' }, text: '自分のホストの本文' }], nextBefore: null };
      }
      if (op === 'sessions.messageBody') {
        if (hostId === HOST_B) throw Object.assign(new Error('not found'), { code: 'MESSAGE_NOT_FOUND' });
        return { uuid: args.messageId, role: 'assistant', at: 1, text: '自分のホストの発言', truncated: false, presents: [] };
      }
      if (op === 'sessions.get') return { title: '自分の会話', backend: 'claude' };
      throw new Error(`unexpected ${op}`);
    } });
  configureFallback();
  const fallbackRef = parseMessageLink(`http://127.0.0.1:56454/#pleiad/channels/channel/c-own/th-own?msg=p-own`, 'https://app.pleiad.dev');
  const fallbackCard = await resolveMessageRef(fallbackRef).promise;
  t.ok('host 無し: 見ているホストで POST_NOT_FOUND のときだけ自分のホストをもう一度読む',
    fallbackCard.state === 'ok' && fallbackCard.text === '自分のホストの本文' && fallbackCard.hostId === OWN
    && fallbackCalls.some(([hostId, op]) => hostId === HOST_B && op === 'channels.read')
    && fallbackCalls.some(([hostId, op]) => hostId === OWN && op === 'channels.read'), JSON.stringify({ fallbackCard, fallbackCalls }));

  t.ok('同じチャンネル ID で投稿だけ手元にあれば、名前も手元のもの', (await resolvePlace(fallbackRef).promise)?.includes('手元'));
  openMessageRef(fallbackRef);
  const explicit = parseMessageLink(fallbackRef.href.replace('/#', '/?host=' + HOST_B + '#'), ORIGIN);
  t.ok('見つけたホストへ移り、明示された別ホストのカードには流用しない',
    moves.at(-1)?.hostId === OWN && (await resolveMessageRef(explicit).promise).state === 'gone');
  for (const links of [[explicit.href, fallbackRef.href], [fallbackRef.href, explicit.href]]) {
    const mixed = renderMarkdown(links.join(' '), { refs: true });
    t.ok('手元を再検索するリンクだけが見つかる場合は、順序を問わず両方を残す', mixed.split('<msg-ref-card').length === 3);
  }
  const ownLink = explicit.href.replace(HOST_B, OWN);
  const sameHost = renderMarkdown(ownLink + ' ' + fallbackRef.href, { refs: true, refHostId: OWN });
  t.ok('手元の投稿で同じ手元を指す host 有り・無しはカードを重ねない', sameHost.split('<msg-ref-card').length === 2);
  for (const code of ['FORBIDDEN', 'OFFLINE', 'stopped-unavailable']) {
    const reads = [];
    configureMessageRefs({ invokeOn: async (hostId, op, args) => {
      reads.push(hostId);
      if (hostId === HOST_B) throw Object.assign(new Error(code), { code });
      return remoteRead(hostId, op, args);
    } });
    const result = await resolveMessageRef(parseMessageLink(ORIGIN + '/' + remotePath, ORIGIN)).promise;
    t.ok(code + ' のとき権限エラーだけ再検索', code === 'FORBIDDEN' ? result.hostId === OWN && result.state === 'ok'
      : result.state === 'far' && reads.join() === HOST_B);
  }
  fallbackCalls.length = 0;
  configureFallback();
  const noFallbackRef = parseMessageLink(`http://127.0.0.1:56454/?host=${HOST_B}#pleiad/channels/channel/c-own/th-own?msg=p-own`, 'https://app.pleiad.dev');
  const noFallbackCard = await resolveMessageRef(noFallbackRef).promise;
  t.ok('host 有り: 書かれたホストに無ければ自分のホストへは読み直さない',
    noFallbackCard.state === 'gone' && !fallbackCalls.some(([hostId]) => hostId === OWN), JSON.stringify({ noFallbackCard, fallbackCalls }));

  fallbackCalls.length = 0;
  configureFallback();
  const fallbackChat = await resolveMessageRef(parseMessageLink(`http://127.0.0.1:56454/#pleiad/chats/s-own?msg=u-own`, 'https://app.pleiad.dev')).promise;
  t.ok('会話のリンクも同じフォールバックで読む',
    fallbackChat.state === 'ok' && fallbackChat.text === '自分のホストの発言' && fallbackChat.hostId === OWN
    && fallbackCalls.some(([hostId, op]) => hostId === HOST_B && op === 'sessions.messageBody')
    && fallbackCalls.some(([hostId, op]) => hostId === OWN && op === 'sessions.messageBody'), JSON.stringify({ fallbackChat, fallbackCalls }));

  configureRemote(HOST_B);
  const sameId = hostId => parseMessageLink(`${ORIGIN}/?host=${hostId}#pleiad/chats/s?msg=u`, ORIGIN);
  const ownRef = sameId(OWN);
  const otherRef = sameId(HOST_B);
  const ownCard = await resolveMessageRef(ownRef).promise;
  const otherCard = await resolveMessageRef(otherRef).promise;
  openMessageRef(ownRef);
  t.ok('同じ ID の会話でもリンクのホストを優先し、カードと名前を混ぜない',
    ownCard.hostId === OWN && otherCard.hostId === HOST_B && moves.at(-1).hostId === OWN
    && resolvePlace(ownRef) !== resolvePlace(otherRef));
  const phone = parseMessageLink(ORIGIN + '/' + remotePath, 'https://mobile.example');
  openMessageRef(phone);
  t.ok('スマートフォンの別の住所からもアプリ内で開く', phone.here && moves.at(-1).hostId === HOST_B);
  configureMessageRefs({ invokeOn: null, navigate: null, viewHost: LOCAL_VIEW });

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

  // ---- 人の投稿の書き手: 投稿の画面（authorInfo）と同じ決め方。uid の無い投稿はホストのオーナー、「あなた」は画面の人だけ。名前は名簿の表示名
  const orgPosts = { 'p-none': {}, 'p-owner': { uid: 'u1' }, 'p-member': { uid: 'u2' } };
  const quoteAuthors = async (viewerUid, { org = true } = {}) => {
    const peopleCalls = [];
    configureMessageRefs({ local: () => true, workspace: () => null, selfUid: () => viewerUid, invoke: async (op, args) => {
      if (op === 'channels.get') return { id: args.channelId, name: '開発', kind: 'channel', ...(org ? { workspaceId: 'w1' } : {}) };
      if (op === 'bots.list') return { bots: [] };
      if (op === 'channels.people') {
        peopleCalls.push(args.channelId);
        return { enabled: true, ownerUid: 'u1', viewerUid, canRemove: false, candidates: [],
          people: [{ uid: 'u1', name: '梅子' }, { uid: 'u2', name: '竹子' }] };
      }
      if (op === 'channels.read') return { posts: [{ id: args.threadId, at: 1, author: { kind: 'human', ...orgPosts[args.threadId] }, text: '本文' }], nextBefore: null };
      throw new Error(`unexpected ${op}`);
    } });
    const names = {};
    // 開く人・チャンネルの組ごとに、覚えたカードを使わないよう別のチャンネルの id にする
    const cid = `ch-${viewerUid}-${org}`;
    for (const id of Object.keys(orgPosts)) {
      const card = await resolveMessageRef(parseMessageLink(`${ORIGIN}/#pleiad/channels/channel/${cid}/${id}?msg=${id}`, ORIGIN)).promise;
      names[id] = card.name;
    }
    return { names, peopleCalls };
  };
  const ownerQuote = await quoteAuthors('u1');
  t.ok('引用のカード（オーナーの画面）: uid の無い投稿と自分の投稿は「あなた」、メンバーの投稿は名簿の表示名',
    isDeepStrictEqual(ownerQuote.names, { 'p-none': 'あなた', 'p-owner': 'あなた', 'p-member': '竹子' }), JSON.stringify(ownerQuote.names));
  const memberQuote = await quoteAuthors('u2');
  t.ok('引用のカード（メンバーの画面）: uid の無い投稿とオーナーの投稿はオーナーの表示名、自分の投稿だけ「あなた」',
    isDeepStrictEqual(memberQuote.names, { 'p-none': '梅子', 'p-owner': '梅子', 'p-member': 'あなた' }), JSON.stringify(memberQuote.names));
  const personalQuote = await quoteAuthors('u1', { org: false });
  t.ok('引用のカード（人を読まないチャンネル）: channels.people を読まず、uid の無い投稿と自分の投稿は今までどおり「あなた」',
    personalQuote.peopleCalls.length === 0 && personalQuote.names['p-none'] === 'あなた' && personalQuote.names['p-owner'] === 'あなた', JSON.stringify(personalQuote));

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

  await pageLinks(t);
}

const text = (s) => ({ type: 'text', text: s });
const para = (s) => ({ type: 'paragraph', content: [text(s)] });
const item = (s) => ({ type: 'listItem', content: [para(s)] });
const LOCAL_VIEW = () => ({ hostId: OWN, sessionId: null });

/** ページへのリンク（#pleiad/pages/<id>）: カードにし、画面に映ったらページの頭を読み、押すとアプリの中で開く */
async function pageLinks(t) {
  configureMessageRefs({ local: () => true, workspace: () => null, viewHost: LOCAL_VIEW });

  // ---- 読み方
  const pageRef = parseMessageLink(ORIGIN + '/#pleiad/pages/pg-1', ORIGIN);
  t.ok('ページのリンクはカードにする（ページの id・この Pleiad・ほかの PC 経由でない）',
    pageRef?.pageId === 'pg-1' && pageRef.blockId === null && pageRef.card === true && pageRef.here === true && !pageRef.via, JSON.stringify(pageRef));
  t.ok('段落へのリンクは段落の id も読む', parseMessageLink(ORIGIN + '/#pleiad/pages/pg-1/blk-9', ORIGIN)?.blockId === 'blk-9');
  const plusPage = parseMessageLink('https://plus.example/app/?workspace=tenant-a#pleiad/pages/pg-1', 'https://plus.example');
  t.ok('Plus のページのリンクはワークスペースを持ち、鍵がこの PC の同じ id のページと違う', plusPage?.workspace === 'tenant-a' && plusPage.key !== pageRef.key);

  // ---- AI が書く相対のリンク（#pleiad/…）
  t.ok('今の Pleiad の中への相対のリンクを見分ける', ['#pleiad/pages/x', '?workspace=w#pleiad/pages/x', '#pleiad/chats/s'].every(isAppLink)
    && !['https://a.example/#pleiad/pages/x', '#other', 'pages/x', ''].some(isAppLink));
  const tokenLoc = { origin: ORIGIN, pathname: '/app/', search: '?token=secret' };
  t.ok('相対のリンクを今の住所で URL にし、今の ?token= は写さない', absoluteAppLink('#pleiad/pages/x', tokenLoc) === ORIGIN + '/app/#pleiad/pages/x',
    String(absoluteAppLink('#pleiad/pages/x', tokenLoc)));
  t.ok('リンクの ?workspace= は残す', absoluteAppLink('?workspace=w#pleiad/pages/x', tokenLoc) === ORIGIN + '/app/?workspace=w#pleiad/pages/x');
  t.ok('アプリの中へのリンクでなければ URL にしない', absoluteAppLink('https://example.com/', tokenLoc) === null && absoluteAppLink('#pleiad/pages/x', undefined) === null);

  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const savedLocation = globalThis.location;
  globalThis.location = tokenLoc;
  try {
    const named = renderMarkdown('資料: [設計メモ](#pleiad/pages/pg-1)', { refs: true });
    t.ok('相対のページのリンクにカードを付け、カードは今の住所の URL で引く（?token= は写さない）',
      named.includes(`<msg-ref-card data-href="${ORIGIN}/app/#pleiad/pages/pg-1"`) && !named.includes('token='), named);
    t.ok('リンクの href は書かれたまま（相対）', named.includes('href="#pleiad/pages/pg-1"'), named);
    const bare = renderMarkdown('[#pleiad/pages/pg-2](#pleiad/pages/pg-2)', { refs: true });
    t.ok('名前の無いページのリンクは、ページの名前の札にする', bare.includes(`<msg-ref-name data-href="${ORIGIN}/app/#pleiad/pages/pg-2"`), bare);
    const chatRel = renderMarkdown('[会話](#pleiad/chats/sess-1?msg=u)', { refs: true });
    t.ok('相対の会話のリンクはカードにしない（アプリの中で開く普通のリンク）', !chatRel.includes('<msg-ref-card') && chatRel.includes('href="#pleiad/chats/sess-1?msg=u"'), chatRel);
    const many = renderMarkdown(['a', 'b', 'c', 'd'].map((id) => `[${id}](#pleiad/pages/${id})`).join('\n'), { refs: true });
    t.ok('ページのカードも 1 つの発言に 3 つまで', (many.match(/<msg-ref-card/g) ?? []).length === 3, many);
  } finally {
    if (hadLocation) globalThis.location = savedLocation;
    else delete globalThis.location;
  }

  // ---- ページの頭（最初の数段と最初の画像）
  const long = 'あ'.repeat(400);
  const doc = {
    id: 'pg-1', title: '設計メモ', kind: 'page',
    blocks: [
      { type: 'heading', attrs: { level: 1 }, content: [text('目的')] },
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [text('一行目'), { type: 'hardBreak' }, text('二行目')] },
      { type: 'image', attrs: { attachmentId: 'big' } },
      { type: 'bulletList', content: [item('A'), item('B')] },
      { type: 'orderedList', attrs: { start: 3 }, content: [item('C')] },
      { type: 'checklistItem', attrs: { checked: true }, content: [text('済み')] },
      { type: 'blockquote', content: [para(long)] },
      para('7 段目は出さない'),
      { type: 'image', attrs: { attachmentId: 'ok' } },
    ],
    references: { attachments: { big: { mediaType: 'image/png', size: 2_000_000 }, ok: { mediaType: 'image/png', size: 1000 } } },
  };
  const { peek, imageId } = pagePeek(doc);
  t.ok('頭の数段: 見出し・段落（改行は空白）・箇条・番号（始まりの番号）・チェック・引用の中の段。空の段は飛ばし、6 段まで',
    isDeepStrictEqual(peek.slice(0, 5), [
      { kind: 'h', text: '目的' }, { kind: 'p', text: '一行目 二行目' }, { kind: 'ul', items: ['A', 'B'] },
      { kind: 'ol', items: ['C'], start: 3 }, { kind: 'check', text: '済み', checked: true },
    ]) && peek.length === 6 && peek[5].kind === 'p', JSON.stringify(peek));
  t.ok('長い段は切る', peek[5].text.length === 281 && peek[5].text.endsWith('…'), String(peek[5]?.text?.length));
  t.ok('右の画像は最初の使える 1 枚（大きすぎる画像は飛ばす）', imageId === 'ok', String(imageId));
  t.ok('消えた添付・画像でない添付は右に出さない', pagePeek({ blocks: [{ type: 'image', attrs: { attachmentId: 'gone' } }, { type: 'image', attrs: { attachmentId: 'pdf' } }],
    references: { attachments: { gone: null, pdf: { mediaType: 'application/pdf' } } } }).imageId === null);

  // ---- 中身を引く（画面に映ったカードだけ。60 秒覚える）
  const pageReads = [];
  const thumbReads = [];
  let flaky = true;
  const docs = {
    'pg-1': doc,
    'db-1': { id: 'db-1', title: ' ', kind: 'database', blocks: [{ type: 'image', attrs: { attachmentId: 'ok' } }], references: doc.references },
    'pg-flaky': { id: 'pg-flaky', title: 'たまに読めない', blocks: [] },
    'pg-huge': { id: 'pg-huge', title: '大きな画像', blocks: [{ type: 'image', attrs: { attachmentId: 'huge' } }] },
    'pg-html': { id: 'pg-html', title: '画像でない', blocks: [{ type: 'image', attrs: { attachmentId: 'html' } }] },
  };
  const readPage = async (at) => {
    pageReads.push(at);
    if (at.pageId === 'pg-deny') throw Object.assign(new Error('no'), { code: 'FORBIDDEN' });
    if (at.pageId === 'pg-flaky' && flaky) throw Object.assign(new Error('relay'), { code: 'RELAY_TIMEOUT' });
    const found = docs[at.pageId];
    if (!found) throw Object.assign(new Error('nf'), { code: 'NOT_FOUND' });
    return found;
  };
  const readAttachment = async (at) => {
    thumbReads.push(at);
    if (at.attachmentId === 'huge') return { mediaType: 'image/png', bytes: 'A'.repeat(2_000_004) };
    if (at.attachmentId === 'html') return { mediaType: 'text/html', bytes: 'PGh0bWw+' };
    return { mediaType: 'image/png', bytes: 'iVBOR' };
  };
  const pageTarget = async workspaceId => ({ place: workspaceId ? 'plus' : 'pc', elsewhere: false });
  configureMessageRefs({ local: () => true, workspace: () => null, viewHost: LOCAL_VIEW, readPage, readAttachment, pageTarget });
  const at = (id) => parseMessageLink(`${ORIGIN}/#pleiad/pages/${id}`, ORIGIN);
  t.ok('引く前は覚えていない（カードは画面に映るまで待つ）', cachedMessageRef(pageRef) === undefined && pageReads.length === 0);
  const card = await resolveMessageRef(pageRef).promise;
  t.ok('ページのカード: 題・置き場所（この PC）・頭の数段・右の画像', card.state === 'ok' && card.page === true && card.kind === 'page' && card.name === '設計メモ'
    && card.where === 'pc' && card.peek?.length === 6 && card.image === 'data:image/png;base64,iVBOR' && card.view === false, JSON.stringify(card));
  t.ok('この PC から読み、画像は使える最初の 1 枚だけ読む', isDeepStrictEqual(pageReads[0], { pageId: 'pg-1', place: 'pc', hostId: OWN, sessionId: null })
    && thumbReads.length === 1 && thumbReads[0].attachmentId === 'ok', JSON.stringify({ pageReads, thumbReads }));
  t.ok('読んだ中身は覚え、次のカードは映るのを待たずに出す', cachedMessageRef(pageRef)?.name === '設計メモ');
  await resolveMessageRef(at('pg-1')).promise;
  t.ok('60 秒の間は読み直さない', pageReads.length === 1, String(pageReads.length));
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    t.ok('60 秒を過ぎたら覚えた中身を使わない', cachedMessageRef(pageRef) === undefined);
    await resolveMessageRef(pageRef).promise;
    t.ok('60 秒を過ぎたら読み直す', pageReads.length === 2, String(pageReads.length));
  } finally {
    Date.now = realNow;
  }

  const db = await resolveMessageRef(at('db-1')).promise;
  t.ok('データベースは頭の行だけ（本文・画像を読まず、題が無ければ無題の名前）', db.state === 'ok' && db.kind === 'database' && db.peek.length === 0 && db.image === null
    && db.name.trim() !== '' && thumbReads.length === 2, JSON.stringify(db));
  t.ok('消えたページは「削除されました」の札', (await resolveMessageRef(at('pg-missing')).promise).state === 'gone');
  t.ok('見る権限の無いページは「権限が無い」の札', (await resolveMessageRef(at('pg-deny')).promise).state === 'deny');
  const failedPage = await resolveMessageRef(at('pg-flaky')).promise;
  t.ok('読むのに失敗したらカードを出さず、覚えない', failedPage.state === 'none' && failedPage.retry === true && cachedMessageRef(at('pg-flaky')) === undefined, JSON.stringify(failedPage));
  flaky = false;
  t.ok('次に描くときに読み直す', (await resolveMessageRef(at('pg-flaky')).promise).state === 'ok');
  const loosePage = parseMessageLink(ORIGIN.replace(':7777', ':8888') + '/#pleiad/pages/pg-missing', ORIGIN);
  t.ok('番号の違うループバックで見つからないページは、消えたと言わず別の Pleiad の札', (await resolveMessageRef(loosePage).promise).state === 'ext');
  t.ok('別の Pleiad のページは読みに行かない', (await resolveMessageRef(parseMessageLink('https://other.example/#pleiad/pages/pg-1', ORIGIN)).promise).state === 'ext'
    && !pageReads.some((read) => read.pageId === 'pg-1' && read.hostId !== OWN));
  t.ok('大きすぎる画像・画像でない添付は右に出さない', (await resolveMessageRef(at('pg-huge')).promise).image === null
    && (await resolveMessageRef(at('pg-html')).promise).image === null);

  // ---- ワークスペース（デスクトップ版で、ページの画面が今開いているのと違うワークスペースのページ）
  configureMessageRefs({ readPage, readAttachment, pageTarget: async () => ({ place: 'plus', elsewhere: true }) });
  const awayPage = await resolveMessageRef(parseMessageLink(`${ORIGIN}/?workspace=tenant-a#pleiad/pages/pg-1`, ORIGIN)).promise;
  t.ok('ページの画面のワークスペースと違えば「別のワークスペースのページ」の札（読まない）', awayPage.state === 'elsewhere' && awayPage.stay === true, JSON.stringify(awayPage));
  const before = pageReads.length;
  configureMessageRefs({ pageTarget });
  const plusCard = await resolveMessageRef(parseMessageLink(`${ORIGIN}/?workspace=tenant-a#pleiad/pages/pg-1`, ORIGIN)).promise;
  t.ok('同じワークスペースなら Plus のページとして読む', plusCard.state === 'ok' && plusCard.where === 'plus' && pageReads.length === before + 1
    && pageReads.at(-1).place === 'plus', JSON.stringify(plusCard));

  // ---- PC が住所にあるリンクと、会話だけの権限で開くリンク
  const explicitPage = parseMessageLink(ORIGIN + '/#pleiad/pages/host/hostbzzzzzzzzzzzzzzq4kuqxt/pg-1/blk-2', ORIGIN);
  t.ok('PC を明記したページのリンクは、手元の同じ id のカードと混ぜずに段落まで読む',
    explicitPage?.via?.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && explicitPage.pageId === 'pg-1' &&
    explicitPage.blockId === 'blk-2' && explicitPage.key !== pageRef.key);
  const opened = [];
  configureMessageRefs({ viewHost: () => ({ hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', sessionId: 'sess-b' }),
    hostName: (id) => (id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? '家の PC' : null), openPage: (id, block) => opened.push([id, block]) });
  const remote = parseMessageLink(`${ORIGIN}/#pleiad/pages/pg-1`, ORIGIN);
  t.ok('ほかの PC の会話の中のページのリンクは、その PC のページ（この PC の同じ id と鍵を分ける）',
    remote?.via?.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remote.via.sessionId === 'sess-b' && remote.key !== pageRef.key, JSON.stringify(remote));
  const previews = [];
  configureMessageRefs({ previewPage: (ref, value, from, full) => previews.push([ref.via, value, full]) });
  const remoteCard = await resolveMessageRef(remote).promise;
  t.ok('その PC からその会話を通して読み、見るだけのカードにする（置き場所はその PC の名前）', remoteCard.state === 'ok' && remoteCard.view === true
    && remoteCard.place === '家の PC' && pageReads.at(-1).hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && pageReads.at(-1).sessionId === 'sess-b', JSON.stringify(remoteCard));
  const accepted = openMessageRef(remote, null);
  t.ok('押した時点で読み済みの本文を渡す', previews[0]?.[1] === remoteCard);
  const full = await previews[0]?.[2];
  t.ok('同じ id の手元のページを開かず、会話の PC の本文を開く', accepted && opened.length === 0
    && previews[0]?.[0] === remote.via && full?.name === remoteCard.name);
  configureMessageRefs({ previewPage: null });
  configureMessageRefs({ viewHost: () => ({ hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', sessionId: null }) });
  t.ok('その PC の会話の外では読みに行けない（カードを出さない）', (await resolveMessageRef(parseMessageLink(`${ORIGIN}/#pleiad/pages/pg-1`, ORIGIN)).promise).state === 'none');

  // ---- 押すとアプリの中で開き、「会話に戻る」で元の発言へ戻る
  const moves = [];
  configureMessageRefs({ viewHost: LOCAL_VIEW, navigate: (address) => moves.push(address), viewAddress: (mark) => ({ sessionId: 'sess-1', uuid: mark.uuid }) });
  const holder = { dataset: { uuid: 'u-from' } };
  const from = { closest: (selector) => (selector.includes('data-uuid') ? holder : null) };
  setReturn(null);
  t.ok('ページのリンクを押すと、アプリの中でそのページ（と段落）を開く', openMessageRef(parseMessageLink(`${ORIGIN}/#pleiad/pages/pg-1/blk-2`, ORIGIN), from) === true
    && isDeepStrictEqual(opened, [['pg-1', 'blk-2']]), JSON.stringify(opened));
  t.ok('開く前に、リンクを載せた発言を「会話に戻る」の行き先に覚える', isDeepStrictEqual(getReturn(), { sessionId: 'sess-1', uuid: 'u-from' }), JSON.stringify(getReturn()));
  noteRoute('chats');
  t.ok('ページの画面が出る前の移りでは行き先を消さない', getReturn() !== null);
  noteRoute('pages');
  t.ok('ページの画面を出しても行き先は残る', getReturn() !== null);
  t.ok('「会話に戻る」で元の会話の発言へ移り、行き先を消す', backToChat() === true && isDeepStrictEqual(moves, [{ sessionId: 'sess-1', uuid: 'u-from', restorePosition: true }]) && getReturn() === null);
  t.ok('戻った後の「会話に戻る」は何もしない', backToChat() === false && moves.length === 1);
  openMessageRef(pageRef, from);
  noteRoute('pages');
  noteRoute('settings');
  t.ok('ページの画面からほかの場所へ移ったら行き先を消す', getReturn() === null);

  configureMessageRefs({ readPage: null, readAttachment: null, openPage: null, navigate: null, viewHost: LOCAL_VIEW, hostName: () => null,
    pageTarget, viewAddress: () => null });
}
