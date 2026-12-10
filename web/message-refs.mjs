// 発言へのリンクと、本文の中の引用カードの中身（DOM は作らない。描くのは web/ui/history/MessageRefs.tsx）。
// - リンクはアプリの URL そのもの（web/message-link.mjs）。押すとアプリの中で移って元の発言が光る。
//   同じ PC のループバック（localhost・127.x・::1）どうしは同じ Pleiad として扱う。別の Pleiad のリンクは外のブラウザーで開く。
//   Plus は ?workspace= を持ち、今と違うワークスペースのリンクはそのワークスペースのページを開き直す
// - 本文の中のリンクは、住所の代わりに行き先の名前（「#リリース のスレッド」・会話の題）を出す。引けないときだけ短い住所
// - カードの中身はサーバーの読む操作（sessions.read・channels.read）から引く。消えた・見る権限が無い・別の Pleiad はそれぞれの札。
//   スレッドを遡っても見つからない古い返信は「消えた」とは言わず、開けば移れる札にする（id で 1 件を引く口が無いため）。
//   引くのに失敗した（通信・知らない答え）ときも、カードを消さずに同じ札にする
import { t, fmt } from './i18n.mjs';
import { announce, writeClipboard } from './message-actions.mjs';
import { MAX_REF_CARDS, buildMessageLink, linkOrigin, readMessageLink, shortAddress } from './message-link.mjs';
import { codeFenceMask } from './render.mjs';
import { ATTACHMENT_LINE } from './timeline.mjs';

export { shortAddress };

/** 1 つの発言に出すカードの数 */
export const MAX_CARDS = MAX_REF_CARDS;
/** 画像として並べる添付の拡張子（ほかは札） */
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;
/** channels.read の 1 回に読む数（サーバーの上限） */
const READ_PAGE = 100;
/** スレッドの返信を遡る回数の上限（READ_PAGE × この数より古い返信は、開けば移れる札にする） */
const READ_PAGES = 20;
/** 引いた中身を使い回す時間。消した・直した投稿は、この後に描き直すと新しい中身になる */
const CACHE_MS = 60_000;
/** 長押しのメニューが開いた直後の click はカードの移動にしない（長押しはシートだけ開く） */
const MENU_CLICK_GUARD_MS = 600;

const DENY = new Set(['CHANNEL_NOT_FOUND', 'FORBIDDEN', 'NOT_ALLOWED', 'NEEDS_UI']);
const GONE = new Set(['POST_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'SESSION_NOT_FOUND', 'NOT_FOUND']);

const ports = {
  /** @type {null | ((op: string, args?: object) => Promise<any>)} */ invoke: null,
  /** @type {null | ((address: object) => void)} */ navigate: null,
  /** @type {(target: object) => boolean} 発言が手元の Pleiad のものか（ほかの PC の会話・チャンネルはリンクにしない） */ local: () => true,
  /** @type {(sessionId: string) => string | null} */ sessionTitle: () => null,
  /** @type {(backend: string) => string | null} */ agentName: () => null,
  /** @type {() => string | null} 今の Plus のワークスペースの id（Plus でなければ null） */ workspace: () => null,
};

/** 画面の口をつなぐ（web/client-wire/frame.mjs） */
export function configureMessageRefs(next) {
  Object.assign(ports, next);
  cache.clear();
  places.clear();
  bots = null;
}

// ---------------------------------------------------------------- リンク

/**
 * 発言へのリンク。手元の Pleiad でなければ null（ほかの PC の会話・Plus の中継の先）。
 * @param {{ sessionId: string, uuid?: string|null } | { channelId: string, threadId?: string|null, postId?: string|null }} target
 */
export function messageLink(target, loc = globalThis.location) {
  if (!loc || !ports.local(target)) return null;
  return buildMessageLink(target, loc, ports.workspace());
}

/** リンクをコピーして知らせる。リンクにできなければ false */
export async function copyMessageLink(target) {
  const link = messageLink(target);
  if (!link) return false;
  await writeClipboard(link);
  announce(t('chat.message.linkCopied'));
  return true;
}

/**
 * 発言（か場所）へのリンクを読む。Pleiad の住所でなければ null。
 * here: 今の Pleiad（origin が同じか、どちらも同じ PC のループバック）。loose: ループバックで番号が違う（別の Pleiad かもしれない）。
 * elsewhere: Plus で、今と違うワークスペースを指している。card: 発言を指している（場所だけのリンクはカードにしない）
 */
export function parseMessageLink(href, origin = globalThis.location?.origin) {
  const ref = readMessageLink(href);
  if (!ref) return null;
  const how = linkOrigin(ref, origin);
  let loose = false;
  if (how === 'loopback') {
    try { loose = new URL(origin).port !== ref.port; } catch { loose = true; }
  }
  const current = how ? ports.workspace() : null;
  const elsewhere = Boolean(how && ref.workspace && current && ref.workspace.toLowerCase() !== current.toLowerCase());
  // 別の Pleiad・番号の違うループバックは、同じ id でも手元の発言と取り違えないよう、鍵に住所を足す
  const scope = !how ? `${ref.origin}|` : loose ? `${ref.host}|` : '';
  return { ...ref, key: scope + ref.key, place: scope + ref.place, here: Boolean(how), loose, elsewhere };
}

/** アプリの中でその発言へ移る（元の発言が光る）。違うワークスペースは、そのワークスペースのページを開き直す。移れなければ false */
export function openMessageRef(ref) {
  if (!ref?.here) return false;
  if (ref.elsewhere) {
    globalThis.location?.assign(ref.href);
    return true;
  }
  if (!ports.navigate) return false;
  if (ref.sessionId) ports.navigate({ sessionId: ref.sessionId, ...(ref.uuid ? { uuid: ref.uuid } : {}) });
  else ports.navigate({ channelId: ref.channelId, ...(ref.threadId ? { threadId: ref.threadId } : {}), ...(ref.postId ? { postId: ref.postId } : {}) });
  return true;
}

// ---------------------------------------------------------------- 中身を引く

/** @type {Map<string, { at: number, value?: object, promise: Promise<object> }>} */
const cache = new Map();
/** @type {Map<string, { at: number, value?: string, promise: Promise<string> }>} */
const places = new Map();
/** @type {Promise<Map<string, object>> | null} */
let bots = null;

const errorCode = (error) => error?.code ?? error?.error?.code ?? null;

function botDirectory() {
  bots ??= ports.invoke('bots.list', {}).then((got) => new Map((got?.bots ?? []).map((b) => [b.id, b])), () => new Map());
  return bots;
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

/** 提示（図・画像など）に、本文を取りに行く会話の id を足す（印の付いた本文は /present-body から取る。web/present-lazy.mjs） */
const withSession = (p, sessionId) => (p?.lazy && sessionId ? { ...p, lazy: { ...p.lazy, sessionId } } : p);

/** 本文の中の可視化の参照の行のうち、保存された図に結び付いたもの（字で出さず、図を描く） */
const referencesOf = (presents) => presents.map((p) => p?.reference).filter((r) => typeof r === 'string');

const initial = (name) => [...String(name ?? '').trim()][0] ?? '?';

/** 投稿の書き手の名前と頭の字（web/channels/post.mjs の authorInfo と同じ言い方。読み込みの輪を作らないよう、ここに持つ） */
function postAuthor(author, directory) {
  switch (author?.kind) {
    case 'human': { const name = t('chat.refs.you'); return { name, avatar: initial(name) }; }
    case 'bot': {
      const bot = directory.get(author.botId);
      const name = bot?.name ?? t('channels:feed.unknownBot');
      return { name, avatar: initial(name), bot: { color: bot?.color ?? null } };
    }
    case 'agent': {
      const title = ports.sessionTitle(author.sessionId);
      return { name: title ? t('chat.message.sentByConversation', { title }) : t('chat.message.sentByAnother'), avatar: '◇' };
    }
    case 'routine': return { name: t('channels:feed.routine'), avatar: '⏱' };
    default: return { name: t('channels:feed.system'), avatar: '·' };
  }
}

const channelLabel = (channel) => (channel?.kind === 'dm' ? (channel?.name ?? '') : `#${channel?.name ?? ''}`);
const postPlace = (channel, threadId) => (threadId ? t('chat.refs.thread', { channel: channelLabel(channel) }) : channelLabel(channel));

async function readChat(ref) {
  // 本文は字数で切らず全部（畳みは見せ方の共通の畳み）。図などの提示も同じ口で受ける（sessions.messageBody）
  const [message, row] = await Promise.all([
    ports.invoke('sessions.messageBody', { sessionId: ref.sessionId, messageId: ref.uuid }),
    ports.invoke('sessions.get', { sessionId: ref.sessionId }).catch(() => null),
  ]);
  if (!message?.uuid) return { state: 'gone' };
  const user = message.role === 'user';
  const name = user ? t('chat.refs.you') : (ports.agentName(row?.backend) || row?.backend || initial(row?.title));
  const presents = (message.presents ?? []).map((p) => withSession(p, ref.sessionId));
  const text = String(message.text ?? '');
  return {
    state: 'ok', name, avatar: initial(name), at: message.at, chat: true, human: user,
    place: row?.title || ports.sessionTitle(ref.sessionId) || '',
    text: message.truncated ? `${text}…` : text,
    attachments: user ? attachmentsOf(text) : [], presents, references: referencesOf(presents),
  };
}

/** スレッド（か流れの投稿）の中から 1 件を探す。元の投稿は最初のページの頭に来る。返信は古い方へ遡る。見つからなければ null */
async function findPost(channelId, threadId, postId) {
  let before;
  for (let page = 0; page < READ_PAGES; page++) {
    const got = await ports.invoke('channels.read', { channelId, threadId, limit: postId === threadId ? 1 : READ_PAGE, ...(before ? { before } : {}) });
    const hit = got?.posts?.find((p) => p.id === postId);
    if (hit) return hit;
    if (!got?.nextBefore || postId === threadId) return null;
    before = got.nextBefore;
  }
  return null;
}

async function readPost(ref) {
  const channel = await ports.invoke('channels.get', { channelId: ref.channelId });
  const postId = ref.postId ?? ref.threadId;
  const threadId = ref.threadId ?? ref.postId;
  const [post, directory] = await Promise.all([findPost(ref.channelId, threadId, postId), botDirectory()]);
  // 遡りきれなかった（とても古い返信）: 消えたとは限らないので、開けば移れる札にする
  if (!post) return { state: 'far', place: postPlace(channel, ref.threadId && ref.postId && ref.postId !== ref.threadId ? ref.threadId : null) };
  if (post.deletedAt) return { state: 'gone' };
  const presents = (post.presents ?? []).map((p) => withSession(p, post.turn?.sessionId));
  return {
    state: 'ok', ...postAuthor(post.author, directory), at: post.at, chat: false, human: post.author?.kind === 'human',
    place: postPlace(channel, post.threadId),
    text: String(post.text ?? ''), attachments: post.attachments ?? [], presents, references: referencesOf(presents),
  };
}

/** 見つからない・見られないの答えを札にする。番号の違うループバックは別の Pleiad かもしれないので、消えたとは言わない */
function failedState(ref, error) {
  const code = errorCode(error);
  if (ref.loose && (GONE.has(code) || DENY.has(code))) return { state: 'ext', host: ref.host };
  if (DENY.has(code)) return { state: 'deny' };
  if (GONE.has(code)) return { state: 'gone' };
  return null;
}

async function readRef(ref) {
  if (!ref.here) return { state: 'ext', host: ref.host };
  if (ref.elsewhere) return { state: 'elsewhere', host: ref.host };
  if (!ports.invoke) throw new Error('message refs are not configured');
  try {
    const value = ref.sessionId ? await readChat(ref) : await readPost(ref);
    return ref.loose && value.state === 'gone' ? { state: 'ext', host: ref.host } : value;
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
  return remember(cache, ref.key, () => readRef(ref));
}

async function readPlace(ref) {
  if (!ref.here || ref.elsewhere || !ports.invoke) return null;
  try {
    if (ref.sessionId) {
      const known = ports.sessionTitle(ref.sessionId);
      if (known) return known;
      const row = await ports.invoke('sessions.get', { sessionId: ref.sessionId });
      return row?.title || null;
    }
    const channel = await ports.invoke('channels.get', { channelId: ref.channelId });
    return channel?.name ? postPlace(channel, ref.threadId) : null;
  } catch (error) {
    if (failedState(ref, error)) return null;
    throw error;
  }
}

/** 本文のリンクに出す行き先の名前が、引く前に分かれば返す（会話の題は手元にある） */
export function knownPlace(ref) {
  if (!ref?.here || ref.elsewhere) return null;
  const hit = places.get(ref.place);
  if (hit?.value) return hit.value;
  return ref.sessionId ? ports.sessionTitle(ref.sessionId) : null;
}

/** 本文のリンクに出す行き先の名前（会話の題・「#名前」・「#名前 のスレッド」）。引けなければ null（短い住所を出す） */
export function resolvePlace(ref) {
  return remember(places, ref.place, () => readPlace(ref));
}

// ---------------------------------------------------------------- 描く部品が使うもの

/** 投稿の時刻（web/channels/post.mjs の whenText と同じ。今日は時分、それ以外は月日と時分） */
export function whenText(at) {
  if (at == null) return '';
  const day = (v) => new Date(v).toDateString();
  if (day(at) === day(Date.now())) return fmt.time(at);
  return fmt.dateTime(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

let menuAt = 0;
/** 長押しでメニューが開いた直後か（その click ではカードを開かない） */
export const justOpenedMenu = () => Date.now() - menuAt < MENU_CLICK_GUARD_MS;

const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** 文の中の発言へのリンクを押したら、アプリの中で移る（投稿を押したときの動きより先に受ける） */
function onClick(e) {
  if (e.defaultPrevented || !plainClick(e) || !(e.target instanceof Element)) return;
  const link = e.target.closest('a.md-link[href]');
  if (!link || link.closest('[contenteditable="true"]')) return;
  const ref = parseMessageLink(link.getAttribute('href'));
  if (ref?.here && openMessageRef(ref)) e.preventDefault();
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', onClick, true);
  document.addEventListener('contextmenu', () => { menuAt = Date.now(); }, true);
}
