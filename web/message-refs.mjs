// 発言へのリンクと、本文の中の引用カードの中身（DOM は作らない。描くのは web/ui/history/MessageRefs.tsx）。
// - リンクはアプリの URL そのもの（web/message-link.mjs）。押すとアプリの中で移って元の発言が光る。
//   同じ PC のループバック（localhost・127.x・::1）どうしは同じ Pleiad として扱う。別の Pleiad のリンクは外のブラウザーで開く。
//   Plus は ?workspace= を持ち、今と違うワークスペースのリンクはそのワークスペースのページを開き直す
// - 本文の中のリンクは、住所の代わりに行き先の名前（「#リリース のスレッド」・会話の題）を出す。引けないときだけ短い住所
// - カードの中身はサーバーの読む操作（sessions.read・channels.read）から引く。消えた・見る権限が無い・別の Pleiad はそれぞれの札。
//   返信を取得できないときも、開けば移れる札にする。
//   引くのに失敗した（通信・知らない答え）ときも、カードを消さずに同じ札にする
// - ページへのリンク（AI が書く #pleiad/pages/…）も同じカードにする。中身はページの頭（題・置き場所・最初の数段・最初の画像）。
//   読むのは画面に映ったカードだけ（描く側が待つ）で、60 秒覚える。押すとアプリの中でページを開き、ページの頭の「会話に戻る」で元の発言へ戻る。
//   ほかの PC の個人のページはその PC で開く。会話だけの接続では、その会話の権限で読む。
import { t } from './i18n.mjs';
import { isHostId, isOwnHost, noHost, ownHostIdOrNull } from './host-ref.mjs';
import { announce } from './message-actions.mjs';
import { writeClipboard } from './clipboard.mjs';
import { MAX_REF_CARDS, PLUS_APP_URL, absoluteAppLink, buildMessageLink, isAppLink, lookupKey, messageOnHost, linkOrigin, readMessageLink, shortAddress } from './message-link.mjs';
import { setRefHostSource } from './md-render.mjs';
import { readFrameRoute } from './frame-routes.mjs';
import { openExternalLink } from './link-open.mjs';
import { codeFenceMask } from './render.mjs';
import { ATTACHMENT_LINE } from './timeline.mjs';
import { withPresentSession } from './present-lazy.mjs';
import { PEOPLE_OFF, loadChannelPeople, personLookup, viewSides, whoIs } from './channels/channel-people.mjs';

export { shortAddress };

/** 1 つの発言に出すカードの数 */
export const MAX_CARDS = MAX_REF_CARDS;
/** 画像として並べる添付の拡張子（ほかは札） */
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;
/** 引いた中身を使い回す時間。消した・直した投稿は、この後に描き直すと新しい中身になる */
const CACHE_MS = 60_000;

const DENY = new Set(['CHANNEL_NOT_FOUND', 'FORBIDDEN', 'NOT_ALLOWED', 'NEEDS_UI']);
const GONE = new Set(['POST_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'SESSION_NOT_FOUND', 'NOT_FOUND']);

/** ページのカードに持つ本文の段の数（カードは 4 行で切る。それより先は読んでも見えない） */
const PEEK_BLOCKS = 6;
/** 1 段に持つ字数 */
const PEEK_CHARS = 280;
/** ページのカードに持つ本文の字数（続きは上のリンクでページを開く） */
const PAGE_BODY_CHARS = 4_000;
/** カードの右の小さな画像に読む添付の大きさの上限（バイト）。大きな写真は読まず、画像の無いカードにする */
const THUMB_MAX_BYTES = 1_500_000;
/** base64 の字数とバイト数の比（4 字で 3 バイト） */
const BASE64_PER_BYTE = 4 / 3;
const PAGE_DENY = new Set(['FORBIDDEN', 'WORKSPACE_FORBIDDEN', 'UNAUTHORIZED', 'NOT_ALLOWED']);
const PAGE_GONE = new Set(['NOT_FOUND', 'PAGE_NOT_FOUND']);
/** 字を持つ段（図の mermaid は字にしない） */
const PEEK_TEXT = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock', 'toggleTitle']);
const PEEK_LISTS = new Set(['bulletList', 'orderedList']);
/** 中の段を読む入れ物（引用・開閉・囲み） */
const PEEK_BOXES = new Set(['listItem', 'blockquote', 'pageToggle', 'pageCallout']);

const ports = {
  /** @type {null | ((op: string, args?: object) => Promise<any>)} */ invoke: null,
  /** @type {null | ((hostId: string, op: string, args?: object) => Promise<any>)} ホストを指定して読む口 */ invokeOn: null,
  /** @type {null | ((address: object) => void)} */ navigate: null,
  /** @type {(target: object) => boolean} 発言が手元の Pleiad のものか */ local: () => true,
  /** @type {(target: object) => string | null} リンクに載せるホストの実 ID */ linkHost: () => null,
  /** @type {(sessionId: string) => string | null} */ sessionTitle: () => null,
  /** @type {(backend: string) => string | null} */ agentName: () => null,
  /** @type {() => string | null} ログインしている Plus の uid（チャンネルの人を読まないときの「あなた」。web/channels/post.mjs の getSelfPerson().uid と同じ） */
  selfUid: () => null,
  /** @type {() => string | null} 今の Plus のワークスペースの id（Plus でなければ null） */ workspace: () => null,
  /** @type {null | ((at: { pageId: string, place?: 'pc' | 'server' | 'plus', hostId: string, sessionId: string | null }) => Promise<any>)} ページ 1 つ（本文つき） */
  readPage: null,
  /** @type {null | ((at: { pageId: string, attachmentId: string, place?: 'pc' | 'server' | 'plus', hostId: string, sessionId: string | null }) => Promise<{ bytes?: string, mediaType?: string }>)} */
  readAttachment: null,
  /** @type {() => { hostId: string, sessionId: string | null }} 見ている会話・チャンネルのホストと、会話の id */
  viewHost: () => ({ hostId: ownHostIdOrNull(), sessionId: null }),
  /** @type {(hostId: string) => string | null} ほかの PC の名前 */ hostName: () => null,
  /** @type {(workspaceId: string | null) => Promise<{ place: 'pc' | 'server' | 'plus', elsewhere: boolean }>} この画面がリンクのページを読む先（web/ui/workspace-pages/page-location.ts） */
  pageTarget: async (workspaceId) => ({ place: workspaceId ? 'plus' : 'pc', elsewhere: false }),
  /** @type {null | ((pageId: string, blockId: string | null, hostId?: string | null) => void)} アプリの中でページを開く */ openPage: null,
  /** @type {null | ((ref: object, value: object|undefined, from: Element|null, full: Promise<object>) => void)} 会話のホストから読んだページを表示する */ previewPage: null,
  /** @type {(hostId: string) => boolean} その PC のページを編集画面で開ける接続か */ canOpenPageHost: () => false,
  /** @type {() => Promise<boolean>} 画面のワークスペースを個人に切り替える。個人のページを開ける所になれば true */ enterPersonal: async () => true,
  /** @type {null | ((route: { area: string, path: string[] }) => void)} アプリの中で今の Pleiad の場所を開く（ページ・発言以外のリンク） */
  openRoute: null,
  /** @type {(mark: { uuid: string | null, postId: string | null }) => object | null} 「会話に戻る」の行き先（今見ている会話・チャンネルと、その発言） */
  viewAddress: () => null,
};

/** 画面の口をつなぐ（web/client-wire/frame.mjs） */
export function configureMessageRefs(next) {
  Object.assign(ports, next);
  setRefHostSource(() => ports.viewHost()?.hostId);
  cache.clear();
  places.clear();
  pageImages.clear();
  botDirectories = new Map();
}

// ---------------------------------------------------------------- リンク

/**
 * 発言へのリンク。ホストが分かれば自分のホストも載せる。
 * @param {{ sessionId: string, uuid?: string|null, hostId?: string|null } | { channelId: string, threadId?: string|null, postId?: string|null, hostId?: string|null }} target
 */
export function messageLink(target, loc = globalThis.location) {
  const workspace = ports.workspace();
  if (!loc) return null;
  // ホストが分かる先は、そのホストを示すリンクを作る。自分のホストも載せる（同じ id を別のホストと取り違えない）
  const hostId = isHostId(target?.hostId) ? target.hostId : ports.linkHost(target);
  if (!isHostId(hostId) && (workspace || !ports.local(target))) return null;
  return buildMessageLink(target, loc, workspace, { hostId });
}

/** リンクをコピーして知らせる。リンクにできない・写せなければ false */
export async function copyMessageLink(target) {
  const link = messageLink(target);
  if (!link || !(await writeClipboard(link))) return false;
  announce(t('chat.message.linkCopied'));
  return true;
}

/**
 * 発言（か場所）へのリンクを読む。Pleiad の住所でなければ null。
 * here: 今の Pleiad（origin が同じか、どちらも同じ PC のループバック）。loose: ループバックで番号が違う（別の Pleiad かもしれない）。
 * elsewhere: Plus で、今と違うワークスペースを指している。card: 発言を指している（場所だけのリンクはカードにしない）
 * @param {string} href
 * @param {string} [origin]
 * @param {string} [sourceHostId] リンクを載せた発言のホスト。省略時は今見ている会話のホスト。
 */
export function parseMessageLink(href, origin = globalThis.location?.origin, sourceHostId) {
  const ref = readMessageLink(href);
  if (!ref) return null;
  const how = linkOrigin(ref, origin);
  let loose = false;
  if (how === 'loopback') {
    try { loose = new URL(origin).port !== ref.port; } catch { loose = true; }
  }
  const current = ports.workspace();
  // 組織のリンクは Plus の住所（app.pleiad.dev）。PC 版の中で押したときも、同じ組織ならその場で開く
  const plusHere = !how && ref.hostname === new URL(PLUS_APP_URL).hostname && ref.workspace && current
    && ref.workspace.toLowerCase() === current.toLowerCase();
  if (plusHere) ref.origin = origin;

  const here = Boolean(how || plusHere || (!ref.workspace && ref.hostId && ref.origin === new URL(PLUS_APP_URL).origin));
  const elsewhere = Boolean(here && ref.workspace && current && ref.workspace.toLowerCase() !== current.toLowerCase());
  const view = here && !elsewhere ? ports.viewHost() : null;
  const source = here && !elsewhere && isHostId(sourceHostId) && sourceHostId !== view?.hostId
    ? { hostId: sourceHostId, sessionId: null } : view;
  const target = messageOnHost(ref, source?.hostId, ownHostIdOrNull());
  const scope = !here ? `${ref.origin}|` : loose && !target.hostId ? `${ref.host}|` : '';
  const parsed = { ...target, key: scope + target.key, place: scope + target.place, here, loose, elsewhere, writtenHostId: ref.hostId };
  if (ref.pageHostId) {
    const via = source?.hostId === ref.pageHostId ? source : { hostId: ref.pageHostId, sessionId: null };
    return { ...parsed, via };
  }
  if (ref.pageId && !ref.workspace && source?.hostId && !isOwnHost(source.hostId)) {
    return { ...parsed, via: source, key: `${source.hostId}|${parsed.key}`, place: `${source.hostId}|${parsed.place}` };
  }
  return parsed;
}

/**
 * アプリの中でその発言へ移る（元の発言が光る）。違うワークスペースは、そのワークスペースのページを開き直す。移れなければ false。
 * ページは、アプリの中でページを開く（from: リンクかカードの要素。載っている発言を「会話に戻る」の行き先にする）
 * @param {object | null} ref
 * @param {Element | null} [from]
 */
export function openMessageRef(ref, from = null) {
  if (!ref?.here) return false;
  if (ref.pageId) return openPageRef(ref, from);
  if (ref.elsewhere) {
    globalThis.location?.assign(ref.href);
    return true;
  }
  if (!ports.navigate) return false;
  // カードを読んでいる途中に押しても、読み終えて見つけたホストへ移る。
  if (ref.fallback) {
    const entry = ref.card ? cache.get(lookupKey(ref, 'key')) : places.get(lookupKey(ref, 'place'));
    if (entry?.promise && entry.value === undefined) {
      void entry.promise.then(() => openMessageRef(ref), () => openMessageRef({ ...ref, fallback: null }));
      return true;
    }
  }
  const hostId = resolvedHost(ref);
  const host = isHostId(hostId) ? { hostId } : {};
  if (ref.sessionId) ports.navigate({ sessionId: ref.sessionId, ...(ref.uuid ? { uuid: ref.uuid } : {}), ...host });
  else ports.navigate({ channelId: ref.channelId, ...(ref.threadId ? { threadId: ref.threadId } : {}), ...(ref.postId ? { postId: ref.postId } : {}), ...host });
  return true;
}

/** リンク（かカード）が載っている発言と、今見ている会話・チャンネル。「会話に戻る」でそこへ移り、その発言が光る */
function returnPoint(from) {
  const holder = from?.closest?.('[data-uuid],[data-post-id]');
  return ports.viewAddress({ uuid: holder?.dataset?.uuid ?? null, postId: holder?.dataset?.postId ?? null });
}

function openPageRef(ref, from) {
  // Plus のブラウザーで、今と違うワークスペースのページ: そのワークスペースで開き直す
  if (ref.elsewhere) {
    globalThis.location?.assign(ref.href);
    return true;
  }
  // 別の PC の個人のページは、確認済みの宛先でだけ編集できる。
  if (ref.via) {
    if (ports.canOpenPageHost?.(ref.via.hostId) && ports.openPage) {
      const back = returnPoint(from);
      setReturn(back);
      ports.openPage(ref.pageId, ref.blockId ?? null, ref.via.hostId);
      return true;
    }
    if (ref.pageHostId && !ref.via.sessionId && ports.openPage) {
      setReturn(returnPoint(from));
      ports.openPage(ref.pageId, ref.blockId ?? null, ref.pageHostId);
      return true;
    }
    if (!ref.via.sessionId || !ports.previewPage) return false;
    ports.previewPage(ref, cachedMessageRef(ref), from, readPageRef(ref, true));
    return true;
  }
  if (!ports.openPage) return false;
  const back = returnPoint(from);
  const apart = cache.get(ref.key)?.value?.state === 'elsewhere';
  const open = (address) => { setReturn(address); ports.openPage(ref.pageId, ref.blockId ?? null); };
  // チームを開いている時と、札が別のワークスペースの時は、読む先を確かめてから開く
  if (!apart && !ports.workspace()) {
    open(back);
    return true;
  }
  void (async () => {
    const target = await ports.pageTarget(ref.workspace ?? null).catch(() => null);
    // 個人のページは、個人へ切り替えて開く（戻る先は前のワークスペースの会話なので、出さない）
    if (target?.personal && ports.workspace()) {
      if (await ports.enterPersonal().catch(() => false)) open(null);
      else announce(t('chat.refs.pageElsewhere'));
    } else if (target ? target.elsewhere : apart) announce(t('chat.refs.pageElsewhere'));
    else open(back);
  })();
  return true;
}

// ---------------------------------------------------------------- 会話に戻る

/** ページを開いた元（「会話に戻る」の行き先）。shown: ページの画面を一度出した。その後にページの画面の外へ移ったら消す */
let back = null;
const backListeners = new Set();
const tellBack = () => { for (const listener of [...backListeners]) listener(); };

/** 「会話に戻る」の行き先（無ければ null。ページの頭の「‹ 会話に戻る」はこの間だけ出る） */
export const getReturn = () => back?.address ?? null;

export function subscribeReturn(listener) {
  backListeners.add(listener);
  return () => { backListeners.delete(listener); };
}

/** ページを開く前に、戻る先を覚える（null で消す） */
export function setReturn(address) {
  back = address ? { address, shown: false } : null;
  tellBack();
}

/** 画面の領域が変わった（web/client-wire/frame.mjs が知らせる）。ページの画面を出した後に、ほかの領域へ移ったら戻る先を消す */
export function noteRoute(area) {
  if (!back) return;
  if (area === 'pages') back.shown = true;
  else if (back.shown) setReturn(null);
}

/** 元の会話へ戻り、元の発言を光らせる。戻る先が無ければ false */
export function backToChat() {
  const address = back?.address;
  if (!address || !ports.navigate) return false;
  setReturn(null);
  ports.navigate({ ...address, restorePosition: true });
  return true;
}

// ---------------------------------------------------------------- 中身を引く

/** @type {Map<string, { at: number, value?: object, promise: Promise<object> }>} */
const cache = new Map();
/** @type {Map<string, { at: number, value?: string | null, promise: Promise<string | null> }>} */
const pageImages = new Map();
/** @type {Map<string, { at: number, value?: string, hostId?: string, promise: Promise<string> }>} */
const places = new Map();
/** @type {Map<string, Promise<Map<string, object>>>} ホストごとの bot の名簿 */
let botDirectories = new Map();

const errorCode = (error) => error?.code ?? error?.error?.code ?? null;

/** ホストを指定して読む。自分のホスト（またはホストが分からない旧い口）は今までどおり invoke。ほかのホストへ invokeOn が無ければ読まない */
function invokeHost(hostId, op, args) {
  if (isHostId(hostId) && ports.invokeOn) return ports.invokeOn(hostId, op, args);
  if (isHostId(hostId) && !isOwnHost(hostId)) return Promise.reject(noHost(`message ref: ${op}`));
  return ports.invoke(op, args);
}

function botDirectory(hostId) {
  const key = isHostId(hostId) ? hostId : '';
  if (!botDirectories.has(key)) {
    botDirectories.set(key, invokeHost(hostId, 'bots.list', {}).then((got) => new Map((got?.bots ?? []).map((b) => [b.id, b])), () => new Map()));
  }
  return botDirectories.get(key);
}

/** 本文の `[添付] パス` の行（コードの中を除く）を、描き方の部品（web/user-message.mjs）が読む添付の形にする。本文はそのまま使う（行の位置に置く） */
function attachmentsOf(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const fenced = codeFenceMask(lines);
  const out = [];
  lines.forEach((line, i) => {
    const mark = fenced[i] ? null : ATTACHMENT_LINE.exec(line.trim());
    if (!mark) return;
    const path = mark[1].trim();
    out.push({ kind: IMAGE_EXT.test(path) ? 'image' : 'file', path, name: path.split(/[\\/]/).pop() });
  });
  return out;
}

/** 提示（図・画像など）に、本文・原本を取りに行く会話の id を足す（/present-body から取る。web/present-lazy.mjs） */
function withSession(p, sessionId, hostId) {
  const event = withPresentSession(p, sessionId);
  return hostId ? { ...event, mediaHost: hostId } : event;
}

/** 本文の中の可視化の参照の行のうち、保存された図に結び付いたもの（字で出さず、図を描く） */
const referencesOf = (presents) => presents.map((p) => p?.reference).filter((r) => typeof r === 'string');

const initial = (name) => [...String(name ?? '').trim()][0] ?? '?';

/**
 * 投稿の書き手の名前と頭の字（web/channels/post.mjs の authorInfo と同じ言い方。読み込みの輪を作らないよう、ここに持つ）。
 * 人は authorInfo と同じ決め方（channel-people.mjs の whoIs）: uid の無い投稿はホストのオーナー、「あなた」は画面の人だけ。名前は名簿の表示名
 */
async function postAuthor(author, people, hostId) {
  switch (author?.kind) {
    case 'human': {
      const { uid, you } = whoIs(author.uid, viewSides(people, ports.selfUid()));
      const name = you ? t('chat.refs.you') : personLookup(people)(uid)?.name || t('channels:feed.unknownPerson');
      return { name, avatar: initial(name) };
    }
    case 'bot': {
      const bot = (await botDirectory(hostId)).get(author.botId);
      const name = bot?.name ?? t('channels:feed.unknownBot');
      return { name, avatar: initial(name), bot: { color: bot?.color ?? null } };
    }
    case 'agent': {
      const title = hostId && !isOwnHost(hostId)
        ? (await invokeHost(hostId, 'sessions.get', { sessionId: author.sessionId }).catch(() => null))?.title
        : ports.sessionTitle(author.sessionId);
      return { name: title ? t('chat.message.sentByConversation', { title }) : t('chat.message.sentByAnother'), avatar: '◇' };
    }
    case 'routine': return { name: t('channels:feed.routine'), avatar: '⏱' };
    default: return { name: t('channels:feed.system'), avatar: '·' };
  }
}

const channelLabel = (channel) => (channel?.kind === 'dm' ? (channel?.name ?? '') : `#${channel?.name ?? ''}`);
const postPlace = (channel, threadId) => (threadId ? t('chat.refs.thread', { channel: channelLabel(channel) }) : channelLabel(channel));

// クリックと右クリックは、手元で見つかった場合も同じ宛先を使う。
function resolvedHost(ref) {
  const readHost = ref.card ? cache.get(lookupKey(ref))?.value?.hostId : places.get(lookupKey(ref, 'place'))?.hostId;
  return readHost ?? ref.hostId;
}

async function readChat(ref, hostId) {
  // 本文は字数で切らず全部（畳みは見せ方の共通の畳み）。図などの提示も同じ口で受ける（sessions.messageBody）
  const [message, row] = await Promise.all([
    invokeHost(hostId, 'sessions.messageBody', { sessionId: ref.sessionId, messageId: ref.uuid }),
    invokeHost(hostId, 'sessions.get', { sessionId: ref.sessionId }).catch(() => null),
  ]);
  if (!message?.uuid) return { state: 'gone' };
  const user = message.role === 'user';
  const name = user ? t('chat.refs.you') : (ports.agentName(row?.backend) || row?.backend || initial(row?.title));
  const presents = (message.presents ?? []).map((p) => withSession(p, ref.sessionId, hostId));
  const text = String(message.text ?? '');
  const own = !isHostId(hostId) || isOwnHost(hostId);
  return {
    state: 'ok', name, avatar: initial(name), at: message.at, chat: true, human: user,
    place: row?.title || (own ? ports.sessionTitle(ref.sessionId) : null) || '',
    text: message.truncated ? `${text}…` : text,
    attachments: user ? attachmentsOf(text) : [], presents, references: referencesOf(presents),
  };
}

/** 元の投稿は最初のページの頭に来る。返信は ID を指定して直接読む。 */
async function findPost(hostId, channelId, threadId, postId) {
  const got = await invokeHost(hostId, 'channels.read', { channelId, threadId, limit: 1, ...(postId !== threadId && { around: postId }) });
  return got?.posts?.find(p => p.id === postId) ?? null;
}

async function readPost(ref, hostId) {
  const channel = await invokeHost(hostId, 'channels.get', { channelId: ref.channelId });
  const postId = ref.postId ?? ref.threadId;
  const threadId = ref.threadId ?? ref.postId;
  const post = await findPost(hostId, ref.channelId, threadId, postId);
  // 見つからなくても消えたとは限らないので、開けば移れる札にする
  if (!post) return { state: 'far', place: postPlace(channel, ref.threadId && ref.postId && ref.postId !== ref.threadId ? ref.threadId : null) };
  if (post.deletedAt) return { state: 'gone' };
  const presents = (post.presents ?? []).map((p) => withSession(p, post.turn?.sessionId, hostId));
  // 人の投稿だけ、チャンネルの人（オーナー・画面の人・名簿の名前）を同じホストから読む。人を読まないチャンネル・読めないときは PEOPLE_OFF（今の読み方）
  const people = post.author?.kind === 'human' ? await loadChannelPeople({ invoke: (op, args) => invokeHost(hostId, op, args) }, channel) : PEOPLE_OFF;
  return {
    state: 'ok', ...await postAuthor(post.author, people, hostId), at: post.at, chat: false, human: post.author?.kind === 'human',
    place: postPlace(channel, post.threadId),
    text: String(post.text ?? ''), attachments: post.attachments ?? [], presents, references: referencesOf(presents),
  };
}

// ---------------------------------------------------------------- ページの頭

/** 段の中の字（改行は空白にし、続く空白を 1 つにして、長ければ切る） */
function inlineText(nodes) {
  const text = (nodes ?? []).map((node) => (node?.type === 'text' ? String(node.text ?? '') : node?.type === 'hardBreak' ? ' ' : '')).join('');
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > PEEK_CHARS ? `${flat.slice(0, PEEK_CHARS)}…` : flat;
}

/** 箇条の 1 項目の字（項目の中の最初の字を持つ段） */
function itemText(item) {
  for (const block of item?.content ?? []) {
    if (PEEK_TEXT.has(block?.type)) return inlineText(block.content);
  }
  return '';
}

/** カードの右に出せる画像の添付か（読めない・画像でない・大きすぎるものは出さない） */
function usableImage(block, attachments) {
  const id = block?.attrs?.attachmentId;
  if (block?.type !== 'image' || !id) return false;
  const info = attachments?.[id];
  if (info === null) return false;
  if (info?.mediaType && !String(info.mediaType).startsWith('image/')) return false;
  return !(Number(info?.size) > THUMB_MAX_BYTES);
}

function firstImage(blocks, attachments) {
  for (const block of blocks ?? []) {
    if (usableImage(block, attachments)) return block.attrs.attachmentId;
    const inner = Array.isArray(block?.content) ? firstImage(block.content.filter((b) => b?.type !== 'text'), attachments) : null;
    if (inner) return inner;
  }
  return null;
}

/** blocks の中の、カードの本文に出せる画像の添付の id（出現順・重複なし） */
function imageIdsIn(blocks, attachments) {
  const ids = [];
  const walk = (items) => {
    for (const block of items ?? []) {
      if (usableImage(block, attachments) && !ids.includes(block.attrs.attachmentId)) ids.push(block.attrs.attachmentId);
      if (Array.isArray(block?.content)) walk(block.content.filter((b) => b?.type !== 'text'));
    }
  };
  walk(blocks);
  return ids;
}

const INLINE_BLOCKS = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock', 'mermaid', 'toggleTitle']);
const ATOMIC_BLOCKS = new Set(['horizontalRule', 'childPage', 'databaseView', 'image', 'file', 'notetaker']);

/**
 * ページの本文を、カードに持てる 4,000 字までのブロックの写しにする。字は block の構造のまま（描く側が会話と同じ .md-content に寄せる）。
 * 途中で切ったときは truncated。構造の写しなので、元のページを変えてもこちらは勝手に変わらない
 */
export function pageBody(doc, maxChars = PAGE_BODY_CHARS) {
  let left = Math.max(0, Math.trunc(maxChars) || 0);
  let truncated = false;
  const inline = (nodes) => {
    const out = [];
    for (const node of nodes ?? []) {
      if (truncated) break;
      if (node?.type === 'hardBreak') {
        if (left <= 0) { truncated = true; break; }
        left -= 1;
        out.push({ type: 'hardBreak' });
        continue;
      }
      if (node?.type !== 'text') continue;
      const value = String(node.text ?? '');
      if (!value) continue;
      if (value.length > left) {
        if (left > 0) out.push({ ...node, text: `${value.slice(0, Math.max(0, left - 1))}…` });
        left = 0;
        truncated = true;
        break;
      }
      left -= value.length;
      out.push({ ...node, text: value });
    }
    return out;
  };
  const copy = (block) => {
    if (!block || truncated) return null;
    const type = block.type;
    const attrs = { ...(block.attrs ?? {}) };
    if (INLINE_BLOCKS.has(type)) {
      const content = inline(block.content);
      if (!content.length && type !== 'codeBlock' && type !== 'mermaid') return null;
      return { ...block, attrs, content };
    }
    if (type === 'markdownTable') {
      const cost = (attrs.header ?? []).join('').length + (attrs.rows ?? []).flat().join('').length;
      if (cost > left) { truncated = true; return null; }
      left -= cost;
      return { ...block, attrs, content: [] };
    }
    if (ATOMIC_BLOCKS.has(type)) {
      if (left <= 0) { truncated = true; return null; }
      left -= 1;
      return { ...block, attrs, content: [] };
    }
    if (Array.isArray(block.content)) {
      const content = [];
      for (const child of block.content) {
        const item = copy(child);
        if (item) content.push(item);
        if (truncated) break;
      }
      return content.length ? { ...block, attrs, content } : null;
    }
    if (left <= 0) { truncated = true; return null; }
    left -= 1;
    return { ...block, attrs, content: [] };
  };
  const blocks = [];
  for (const block of doc?.blocks ?? []) {
    const item = copy(block);
    if (item) blocks.push(item);
    if (truncated) break;
  }
  return { blocks, truncated };
}

// ---------------------------------------------------------------- 本文を Markdown に（カードは会話の本文と同じ描き方で出す）

const escapeMd = (text) => String(text ?? '').replace(/[\\`*_[\]]/g, '\\$&');

/** 字の断片を Markdown の行内の書き方に。リンクは [字](住所)、太字・斜体・取消し・コードは記号。下線・メンションは記号の無い字のまま */
function inlineMarkdown(nodes) {
  let out = '';
  for (const node of nodes ?? []) {
    if (node?.type === 'hardBreak') { out += '  \n'; continue; }
    if (node?.type !== 'text') continue;
    let text = escapeMd(node.text);
    if (!text) continue;
    const marks = node.marks ?? [];
    if (marks.some((m) => m.type === 'code')) text = `\`${text}\``;
    if (marks.some((m) => m.type === 'bold' || m.type === 'strong')) text = `**${text}**`;
    if (marks.some((m) => m.type === 'italic' || m.type === 'em')) text = `*${text}*`;
    if (marks.some((m) => m.type === 'strike')) text = `~~${text}~~`;
    const link = marks.find((m) => m.type === 'link' && m.attrs?.href);
    if (link) {
      const href = String(link.attrs.href);
      text = `[${text}](${/[\s()]/.test(href) ? `<${href}>` : href})`;
    }
    out += text;
  }
  return out;
}

function listMarkdown(block, ordered, depth) {
  const pad = '  '.repeat(depth);
  const lines = [];
  let n = Number(block.attrs?.start) || 1;
  for (const item of block.content ?? []) {
    if (item?.type !== 'listItem') continue;
    let first = true;
    for (const child of item.content ?? []) {
      if (child?.type === 'bulletList') lines.push(listMarkdown(child, false, depth + 1));
      else if (child?.type === 'orderedList') lines.push(listMarkdown(child, true, depth + 1));
      else {
        const text = inlineMarkdown(child?.content);
        if (first) { lines.push(`${pad}${ordered ? `${n++}.` : '-'} ${text}`); first = false; }
        else if (text) lines.push(`${pad}  ${text}`);
      }
    }
    if (first) lines.push(`${pad}${ordered ? `${n++}.` : '-'}`);
  }
  return lines.join('\n');
}

const tableCell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** ブロック 1 つを Markdown に。表はパイプの表、コードはフェンス（mermaid は言語 mermaid。会話の本文と同じ描き方になる） */
function blockMarkdown(block) {
  const type = block?.type;
  const attrs = block?.attrs ?? {};
  if (type === 'paragraph') return inlineMarkdown(block.content);
  if (type === 'heading') return `${'#'.repeat(Math.min(6, Math.max(1, Number(attrs.level) || 1)))} ${inlineMarkdown(block.content)}`;
  if (type === 'checklistItem') return `- [${attrs.checked ? 'x' : ' '}] ${inlineMarkdown(block.content)}`;
  if (type === 'bulletList') return listMarkdown(block, false, 0);
  if (type === 'orderedList') return listMarkdown(block, true, 0);
  if (type === 'blockquote') {
    const inner = (block.content ?? []).map(blockMarkdown).filter(Boolean).join('\n\n');
    return inner.split('\n').map((line) => `> ${line}`).join('\n');
  }
  if (type === 'toggleTitle') return `**${inlineMarkdown(block.content)}**`;
  if (type === 'pageToggle' || type === 'pageCallout') {
    return (block.content ?? []).map(blockMarkdown).filter(Boolean).join('\n\n');
  }
  if (type === 'codeBlock') return `\`\`\`${attrs.language ?? ''}\n${plainOf(block.content)}\n\`\`\``;
  if (type === 'mermaid') return `\`\`\`mermaid\n${plainOf(block.content)}\n\`\`\``;
  if (type === 'horizontalRule') return '---';
  if (type === 'markdownTable') {
    const head = (attrs.header ?? []).map(tableCell);
    const rows = (attrs.rows ?? []).map((row) => `| ${row.map(tableCell).join(' | ')} |`);
    return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows].join('\n');
  }
  // image は描く側が元の位置に挟む。file・childPage・databaseView・notetaker はカードでは出さない（続きはページで見る）
  return '';
}

function plainOf(nodes) {
  return (nodes ?? []).map((node) => (node?.type === 'text' ? String(node.text ?? '') : node?.type === 'hardBreak' ? '\n' : '')).join('');
}

/**
 * ページの本文（pageBody の写し）を、会話の本文と同じ Markdown 1 本に。連続するチェックの項目は 1 つの箇条書きに並べる
 *（描く側で ✓ / ○ の印になる）。カードの描きは、この Markdown を renderAssistantMarkdown に通す（会話と同じ描き方）
 */
export function blocksToMarkdown(blocks) {
  const chunks = [];
  let checks = [];
  const flush = () => { if (checks.length) { chunks.push(checks.join('\n')); checks = []; } };
  for (const block of blocks ?? []) {
    if (block?.type === 'checklistItem') { checks.push(blockMarkdown(block)); continue; }
    flush();
    const md = blockMarkdown(block);
    if (md) chunks.push(md);
  }
  flush();
  return chunks.join('\n\n');
}

/**
 * ページの頭に出す本文（最初の数段）と、右に出す最初の画像の添付の id。
 * peek: { kind: 'h' | 'p' | 'check', text, checked? } と { kind: 'ul' | 'ol', items, start? } の並び（空の段は飛ばす）
 */
export function pagePeek(doc) {
  const peek = [];
  const walk = (blocks) => {
    for (const block of blocks ?? []) {
      if (peek.length >= PEEK_BLOCKS) return;
      const type = block?.type;
      if (PEEK_LISTS.has(type)) {
        const items = (block.content ?? []).map(itemText).filter(Boolean);
        if (items.length) peek.push({ kind: type === 'orderedList' ? 'ol' : 'ul', items, ...(type === 'orderedList' && Number(block.attrs?.start) > 1 ? { start: Number(block.attrs.start) } : {}) });
      } else if (PEEK_TEXT.has(type)) {
        const text = inlineText(block.content);
        if (!text) continue;
        if (type === 'heading') peek.push({ kind: 'h', text });
        else if (type === 'checklistItem') peek.push({ kind: 'check', text, checked: Boolean(block.attrs?.checked) });
        else peek.push({ kind: 'p', text });
      } else if (PEEK_BOXES.has(type)) {
        walk(block.content);
      }
    }
  };
  walk(doc?.blocks);
  return { peek, imageId: firstImage(doc?.blocks, doc?.references?.attachments) };
}

/** ページの画像（data: の URL）。読めない・画像でない・大きすぎるときは null（画像の無い置き場にする） */
async function readThumb(at, attachmentId) {
  if (!attachmentId || !ports.readAttachment) return null;
  try {
    const got = await ports.readAttachment({ ...at, attachmentId });
    const type = String(got?.mediaType ?? '');
    const bytes = typeof got?.bytes === 'string' ? got.bytes : '';
    if (!/^image\/[\w.+-]+$/.test(type) || !bytes || bytes.length > THUMB_MAX_BYTES * BASE64_PER_BYTE) return null;
    return `data:${type};base64,${bytes}`;
  } catch {
    return null;
  }
}

/** ページの置き場所の名前（ほかの PC のページはその PC の名前） */
// i18n-dynamic: ui:workspacePages.places.
const pagePlaceName = (where, via) => (via ? ports.hostName(via.hostId) || t('workspacePages.places.pc')
  : where === 'server' ? t('dataLocation.place.server') : t(`workspacePages.places.${where}`));

/** ページのリンクの置き場所（読む前にリンクから分かる分。読み込み中のカードに先に出す）。where: pc・plus */
export function pagePlaceOf(ref) {
  const where = ref?.workspace ? 'plus' : 'pc';
  return { where, name: pagePlaceName(where, ref?.via), remote: Boolean(ref?.via) };
}

/** ページとその添付を読む宛先。ほかの PC の会話の中のページはその PC 経由で、どこに保存しているかはその PC が決める */
async function pageReadTarget(ref) {
  const at = { pageId: ref.pageId, hostId: ref.via?.hostId ?? ownHostIdOrNull(), sessionId: ref.via?.sessionId ?? null };
  return ref.via ? at : { ...at, ...await ports.pageTarget(ref.workspace ?? null) };
}

async function readPageRef(ref, full = false) {
  if (!ref.here) return { state: 'ext', page: true, host: ref.host };
  if (ref.elsewhere) return { state: 'elsewhere', page: true, host: ref.host };
  // 会話の外のカードは、その PC の個人のページを直接開けるときだけ読む。
  if (ref.via && !ref.via.sessionId && !ports.canOpenPageHost?.(ref.via.hostId)) return { state: 'none' };
  if (!ports.readPage) return { state: 'none', retry: true };
  try {
    const { elsewhere, ...at } = await pageReadTarget(ref);
    // デスクトップ版: ページの画面が今開いているのと違うワークスペースのページ（そのまま開くと別のページを探す）
    if (elsewhere) return { state: 'elsewhere', page: true, host: ref.host, stay: true };
    const where = at.place ?? 'pc';
    const place = pagePlaceName(where, ref.via);
    const doc = await ports.readPage(at);
    if (!doc?.id) return { state: 'gone', page: true };
    const kind = doc.kind === 'database' || doc.kind === 'row' ? doc.kind : 'page';
    // データベースは頭の行だけ（本文は表で、カードの数行には収まらない）
    const { peek, imageId } = kind === 'database' ? { peek: [], imageId: null } : pagePeek(doc);
    const body = kind === 'database' ? { blocks: [], truncated: false } : pageBody(doc, full ? Infinity : PAGE_BODY_CHARS);
    const name = String(doc.title ?? '').trim()
      || t(kind === 'database' ? 'workspacePages.database.untitled' : 'workspacePages.actions.untitled');
    const imageIds = kind === 'database' ? [] : imageIdsIn(body.blocks, doc?.references?.attachments);
    const image = imageId ? await readThumb(at, imageId) : null;
    const images = imageId && image ? { [imageId]: image } : {};
    return {
      state: 'ok', page: true, kind, name, place, where,
      peek, body: body.blocks, truncated: body.truncated, imageId, imageIds,
      image, images, view: Boolean(ref.via && !ports.canOpenPageHost?.(ref.via.hostId)),
    };
  } catch (error) {
    const code = errorCode(error);
    if (!full && ref.loose && (PAGE_GONE.has(code) || PAGE_DENY.has(code))) return { state: 'ext', page: true, host: ref.host };
    if (PAGE_DENY.has(code)) return { state: 'deny', page: true };
    if (PAGE_GONE.has(code)) return { state: 'gone', page: true };
    // 通信の失敗・この画面では読めない場所（NOT_HERE）: カードを出さない（覚えずに、次に描くときに引き直す）
    console.warn('[message-refs] could not read the linked page', code ?? error?.message ?? error);
    return { state: 'none', retry: true };
  }
}

/** ページの本文の画像 1 枚（同じページの同じ添付は 1 回だけ読み、カードと同じ 60 秒覚える） */
export function resolvePageImage(ref, attachmentId) {
  return remember(pageImages, `${ref.key}\nimage\n${attachmentId}`, () => pageReadTarget(ref).then((at) => readThumb(at, attachmentId), () => null));
}

/** 見つからない・見られないの答えを札にする。host の無い番号の違うループバックは別の Pleiad かもしれないので、消えたとは言わない */
function failedState(ref, error) {
  const code = errorCode(error);
  if (ref.loose && !ref.writtenHostId && (GONE.has(code) || DENY.has(code))) return { state: 'ext', host: ref.host, missing: true };
  if (DENY.has(code)) return { state: 'deny' };
  if (GONE.has(code)) return { state: 'gone' };
  return null;
}

async function readRef(ref) {
  if (ref.pageId) return readPageRef(ref);
  if (!ref.here) return { state: 'ext', host: ref.host };
  if (ref.elsewhere) return { state: 'elsewhere', host: ref.host };
  if (!ports.invoke && !ports.invokeOn) throw new Error('message refs are not configured');
  try {
    const value = await (ref.sessionId ? readChat(ref, ref.hostId) : readPost(ref, ref.hostId));
    if (value.state === 'gone') return failedState(ref, { code: 'NOT_FOUND' });
    return { ...value, hostId: ref.hostId };
  } catch (error) {
    const state = failedState(ref, error);
    if (state) return state;
    // 通信の失敗・知らない答え: カードを黙って消さず、開けば移れる札にする（retry: 覚えずに、次に描くときに引き直す）
    console.warn('[message-refs] could not read the linked message', errorCode(error) ?? error?.message ?? error);
    return { state: 'far', place: knownPlace(ref) ?? shortAddress(ref), retry: true };
  }
}

/** 引いた分をしばらく使い回す入れ物。通信の失敗など（retry の札も）は覚えず、次に描くときに引き直す */
function remember(map, key, read) {
  const hit = map.get(key);
  if (hit && (hit.value === undefined || Date.now() - hit.at < CACHE_MS)) return hit;
  const entry = { at: Date.now(), value: undefined, promise: null };
  entry.promise = read().then((value) => { entry.value = value; entry.at = value?.retry ? 0 : Date.now(); return value; },
    (error) => { if (map.get(key) === entry) map.delete(key); throw error; });
  map.set(key, entry);
  return entry;
}

/**
 * リンクの指す発言の中身（同じリンクのカード・入力欄の札で 1 回だけ引く）。
 * value.state: ok・gone（消えた）・deny（見られない）・ext（別の Pleiad）・elsewhere（違うワークスペース）・far（古くて引けない・引くのに失敗した。開けば移れる）
 */
export function resolveMessageRef(ref) {
  return remember(cache, lookupKey(ref, 'key'), async () => {
    const first = await readRef(ref);
    if (!ref.fallback || !(first.missing || first.state === 'gone' || first.state === 'deny')) return first;
    const local = await resolveMessageRef({ ...ref.fallback, here: true }).promise;
    return local.state === 'ok' || local.retry ? local : first;
  });
}

/** 引いて覚えている中身（まだ引いていない・引いている途中・古いときは undefined）。覚えているカードは、画面に映るのを待たずに出す */
export function cachedMessageRef(ref) {
  const hit = ref ? cache.get(lookupKey(ref, 'key')) : null;
  return hit?.value !== undefined && Date.now() - hit.at < CACHE_MS ? hit.value : undefined;
}

async function readPlace(ref) {
  if (!ref.here || ref.elsewhere) return null;
  // ページ: カードと同じ 1 回の読みから、ページの題。読むのに失敗したら、題が無いとは覚えない（次に描くときに引き直す）
  if (ref.pageId) {
    const value = await resolveMessageRef(ref).promise;
    if (value?.retry) throw new Error('the linked page could not be read');
    return value?.state === 'ok' ? value.name : null;
  }
  if (!ports.invoke && !ports.invokeOn) return null;
  try {
    const readAt = async (hostId) => {
      if (ref.sessionId) {
        const own = !isHostId(hostId) || isOwnHost(hostId);
        const known = own ? ports.sessionTitle(ref.sessionId) : null;
        if (known) return known;
        const row = await invokeHost(hostId, 'sessions.get', { sessionId: ref.sessionId });
        return row?.title || null;
      }
      const channel = await invokeHost(hostId, 'channels.get', { channelId: ref.channelId });
      return channel?.name ? postPlace(channel, ref.threadId) : null;
    };
    return await readAt(ref.hostId);
  } catch (error) {
    if (failedState(ref, error)) {
      if (!ref.fallback) return null;
      const name = await resolvePlace({ ...ref.fallback, here: true }).promise;
      const hit = places.get(lookupKey(ref, 'place'));
      if (name && hit) hit.hostId = ref.fallback.hostId;
      return name;
    }
    throw error;
  }
}

/** 本文のリンクに出す行き先の名前が、引く前に分かれば返す（会話の題は手元にある） */
export function knownPlace(ref) {
  if (!ref?.here || ref.elsewhere) return null;
  if (ref.pageId) {
    const value = cache.get(ref.key)?.value;
    return value?.state === 'ok' ? value.name : null;
  }
  const card = cachedMessageRef(ref);
  if (card?.state === 'ok' && card.place) return card.place;
  const hit = places.get(lookupKey(ref, 'place'));
  if (hit?.value && Date.now() - hit.at < CACHE_MS) return hit.value;
  const own = !isHostId(ref.hostId) || isOwnHost(ref.hostId);
  return ref.sessionId && own ? ports.sessionTitle(ref.sessionId) : null;
}

/** 本文のリンクに出す行き先の名前（会話の題・「#名前」・「#名前 のスレッド」）。引けなければ null（短い住所を出す） */
export function resolvePlace(ref) {
  // 同じ場所でも投稿が一方のホストにしかないことがある。見つけた発言と同じ場所の名前を出す。
  if (ref.fallback && ref.card) {
    const entry = resolveMessageRef(ref);
    const name = value => value?.place || null;
    return { value: entry.value === undefined ? undefined : name(entry.value), promise: entry.promise.then(name) };
  }
  return remember(places, lookupKey(ref, 'place'), () => readPlace(ref));
}

// ---------------------------------------------------------------- 描く部品が使うもの

/** 投稿の時刻（チャンネルの投稿と同じ書き方） */
export { whenText } from './client-format.mjs';

const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** 右クリックで開く・コピーする住所にも、本文で見つけた宛先を残す。 */
export function bodyLinkAddress(link) {
  const ref = parseMessageLink(link.href, undefined, link.dataset?.refHost);
  if (!ref?.here || ref.elsewhere || ref.pageId || ref.writtenHostId) return link.href;
  const hostId = resolvedHost(ref);
  if (!isHostId(hostId)) return link.href;
  const url = new URL(link.href);
  url.searchParams.set('host', hostId);
  return url.href;
}

/** 本文の中のリンク（入力欄の中は除く） */
function bodyLink(e) {
  if (!(e.target instanceof Element)) return null;
  const link = e.target.closest('a.md-link[href]');
  return link && !link.closest('[contenteditable="true"]') ? link : null;
}

/**
 * 文の中の発言・ページ・今の Pleiad の場所へのリンクを押したら、アプリの中で移る（投稿を押したときの動きより先に受ける）。
 * 相対のリンク（#pleiad/…）は、受けなければ住所の # が変わって、今の画面の外の場所が開いてしまうので、ページは必ず受ける
 */
function onClick(e) {
  if (e.defaultPrevented || !plainClick(e)) return;
  const link = bodyLink(e);
  if (!link) return;
  const href = link.getAttribute('href');
  const abs = absoluteAppLink(href, globalThis.location) ?? href;
  const ref = parseMessageLink(abs, undefined, link.dataset.refHost);
  if (ref?.pageId && ref.here) {
    e.preventDefault();
    openMessageRef(ref, link);
    return;
  }
  if (ref?.here && openMessageRef(ref, link)) {
    e.preventDefault();
    return;
  }
  if (!isAppLink(href) || !ports.openRoute) return;
  let route = null;
  try { route = readFrameRoute(new URL(abs).hash); } catch { route = null; }
  if (!route) return;
  e.preventDefault();
  ports.openRoute(route);
}

/** 今の Pleiad の中への相対のリンクを Ctrl・中ボタンで押したら、外のブラウザーで開く（今の住所の ?… は付けない） */
function onOutsideClick(e) {
  const outside = e.type === 'auxclick' ? e.button === 1 : e.button === 0 && (e.ctrlKey || e.metaKey);
  if (e.defaultPrevented || !outside) return;
  const link = bodyLink(e);
  const href = link?.getAttribute('href');
  if (!isAppLink(href)) return;
  const abs = absoluteAppLink(href, globalThis.location);
  if (!abs) return;
  e.preventDefault();
  // ほかの PC の会話の中のページは見るだけ（この画面の住所で開くと、この PC の別のページになる）
  if (parseMessageLink(abs, undefined, link.dataset.refHost)?.via) return;
  openExternalLink(abs);
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', onClick, true);
  document.addEventListener('click', onOutsideClick, true);
  document.addEventListener('auxclick', onOutsideClick, true);
}
