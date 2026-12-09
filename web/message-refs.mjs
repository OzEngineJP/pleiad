// 発言へのリンクと、本文の中の引用カード。
// - リンクはアプリの URL そのもの（今の住所 + ?msg=<発言の id>。web/frame-routes.mjs）。押すとアプリの中で移って元の発言が光る。
//   別の Pleiad（ほかの PC・ほかのワークスペース。origin が違う）のリンクは、外のブラウザーで開く
// - 本文の中のリンクは、字が URL そのものなら、短い住所（host/…末尾 7 字）とリンクの印に変える（色・下線は今のリンクのまま）
// - カードは、そのリンクを最初に書いた行（<br> で区切った 1 まとまり・リストの項目）のすぐ下に出す。AI の返答では段落の間。
//   1 つの発言に 3 つまで（発言の頭から数える）。同じリンクの 2 回目・<URL> の書き方（data-nocard。入力欄の ✕ で外したもの）・
//   場所だけのリンク（発言を指していない）には出さない
// - 中身はサーバーの読む操作（sessions.read・channels.read）から引く。消えた・見る権限が無い・別の Pleiad はそれぞれの札にする
import { t, fmt } from './i18n.mjs';
import { el } from './dom.mjs';
import { frameHash, frameMessageTarget, nativeViewForRoute, readFrameRoute, routeForNativeView } from './frame-routes.mjs';
import { chatGlyph, imageIcon, linkIcon, lockIcon, openInBrowserIcon, trashIcon } from './icons.mjs';
import { botIcon } from './channels/bot-icon.mjs';
import { openExternalLink } from './link-open.mjs';
import { announce, writeClipboard } from './message-actions.mjs';
import { presentImg } from './render.mjs';
import { ATTACHMENT_LINE } from './timeline.mjs';

/** 1 つの発言に出すカードの数 */
export const MAX_CARDS = 3;
/** 短い住所に残す、発言の id の末尾の字数 */
const ID_TAIL = 7;
/** カードに読む本文の字数（4 行で切って見せ、「続きを読む」で全部） */
const BODY_CHARS = 4000;
/** channels.read の 1 回に読む数（サーバーの上限） */
const READ_PAGE = 100;
/** スレッドの返信を遡る回数の上限（READ_PAGE × この数を超える古い返信はカードにしない） */
const READ_PAGES = 20;
/** カードに並べる画像の数（超えた分は最後の画像に +N） */
const IMAGE_TILES = 3;
/** 引いた中身を使い回す時間。消した・直した投稿は、この後に描き直すと新しい中身になる */
const CACHE_MS = 60_000;
/** 「続きを読む」で広げる動き */
const EXPAND_MS = 260;
const EXPAND_EASE = 'cubic-bezier(.2,.7,.2,1)';
/** 長押しのメニューが開いた直後の click はカードの移動にしない（長押しはシートだけ開く） */
const MENU_CLICK_GUARD_MS = 600;
/** 4 行を超えるかを、描く前（幅が無いとき）に字数で見積もる目安 */
const LONG_LINES = 4;
const LONG_CHARS = 180;
/** bot の顔の大きさ（web/channels/bot-icon.mjs の画素合わせの形のうち、頭の印の 20px） */
const BOT_FACE_PX = 20;

const DENY = new Set(['CHANNEL_NOT_FOUND', 'FORBIDDEN', 'NOT_ALLOWED', 'NEEDS_UI']);
const GONE = new Set(['POST_NOT_FOUND', 'MESSAGE_NOT_FOUND', 'SESSION_NOT_FOUND', 'NOT_FOUND']);

const ports = {
  /** @type {null | ((op: string, args?: object) => Promise<any>)} */ invoke: null,
  /** @type {null | ((address: object) => void)} */ navigate: null,
  /** @type {(target: object) => boolean} 発言が手元の Pleiad のものか（ほかの PC の会話・チャンネルはリンクにしない） */ local: () => true,
  /** @type {(sessionId: string) => string | null} */ sessionTitle: () => null,
  /** @type {(backend: string) => string | null} */ agentName: () => null,
};

/** 画面の口をつなぐ（web/client-wire/frame.mjs） */
export function configureMessageRefs(next) {
  Object.assign(ports, next);
  cache.clear();
  bots = null;
}

// ---------------------------------------------------------------- リンク

/**
 * 発言へのリンク。手元の Pleiad でなければ null（ほかの PC の会話・Plus の中継の先）。
 * @param {{ sessionId: string, uuid?: string|null } | { channelId: string, threadId?: string|null, postId?: string|null }} target
 */
export function messageLink(target, loc = globalThis.location) {
  if (!loc || !ports.local(target)) return null;
  const route = target?.sessionId ? { area: 'chats', path: [target.sessionId] }
    : target?.channelId ? routeForNativeView({ channelId: target.channelId, threadId: target.threadId ?? null }, 'channels') : null;
  if (!route?.path.length) return null;
  const id = target.uuid ?? target.postId ?? null;
  return `${loc.origin}${loc.pathname}${frameHash(route)}${id ? `?msg=${encodeURIComponent(id)}` : ''}`;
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
 * here: 同じ Pleiad（origin が同じ）。card: 発言を指している（場所だけのリンクはカードにしない）
 */
export function parseMessageLink(href, origin = globalThis.location?.origin) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const route = readFrameRoute(url.hash);
  const view = route && nativeViewForRoute(route);
  if (!view || view.hostId || !(view.sessionId || view.channelId)) return null;
  const msg = frameMessageTarget(url.hash);
  const base = { href: url.href, host: url.host, here: url.origin === origin };
  if (view.sessionId) {
    return { ...base, sessionId: view.sessionId, uuid: msg, key: `s/${view.sessionId}/${msg ?? ''}`, tail: msg ?? view.sessionId, card: Boolean(msg) };
  }
  const threadId = view.threadId ?? null;
  return { ...base, channelId: view.channelId, threadId, postId: msg, key: `c/${view.channelId}/${threadId ?? ''}/${msg ?? ''}`,
    tail: msg ?? threadId ?? view.channelId, card: Boolean(msg || threadId) };
}

/** 文の中の短い住所: host/…末尾 7 字 */
export const shortAddress = (ref) => `${ref.host}/…${String(ref.tail).slice(-ID_TAIL)}`;

/** アプリの中でその発言へ移る（元の発言が光る）。移れなければ false */
export function openMessageRef(ref) {
  if (!ports.navigate || !ref?.here) return false;
  if (ref.sessionId) ports.navigate({ sessionId: ref.sessionId, ...(ref.uuid ? { uuid: ref.uuid } : {}) });
  else ports.navigate({ channelId: ref.channelId, ...(ref.threadId ? { threadId: ref.threadId } : {}), ...(ref.postId ? { postId: ref.postId } : {}) });
  return true;
}

// ---------------------------------------------------------------- 中身を引く

/** @type {Map<string, { at: number, value?: object, promise: Promise<object> }>} */
const cache = new Map();
/** @type {Promise<Map<string, object>> | null} */
let bots = null;

const errorCode = (error) => error?.code ?? error?.error?.code ?? null;

function botDirectory() {
  bots ??= ports.invoke('bots.list', {}).then((got) => new Map((got?.bots ?? []).map((b) => [b.id, b])), () => new Map());
  return bots;
}

/** 本文から `[添付] パス` の行を抜いて、画像のパスと残りの字に分ける */
function splitAttachments(text) {
  const images = [], lines = [];
  for (const line of String(text ?? '').split('\n')) {
    const mark = ATTACHMENT_LINE.exec(line.trim());
    if (mark) images.push(mark[1].trim());
    else lines.push(line);
  }
  return { images, text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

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

async function readChat(ref) {
  const [read, row] = await Promise.all([
    ports.invoke('sessions.read', { sessionId: ref.sessionId, messageId: ref.uuid, before: 0, after: 0, maxChars: BODY_CHARS }),
    ports.invoke('sessions.get', { sessionId: ref.sessionId }).catch(() => null),
  ]);
  const message = read?.messages?.find((m) => m.uuid === ref.uuid) ?? read?.messages?.[0];
  if (!message) return { state: 'gone' };
  const { images, text } = splitAttachments(message.text);
  const user = message.role === 'user';
  const name = user ? t('chat.refs.you') : (ports.agentName(row?.backend) || row?.backend || initial(row?.title));
  return {
    state: 'ok', name, avatar: initial(name), at: message.at, chat: true,
    place: row?.title || ports.sessionTitle(ref.sessionId) || '',
    text: message.truncated ? `${text}…` : text, images: images.map((p) => presentImg(p)),
  };
}

/** スレッド（か流れの投稿）の中から 1 件を探す。元の投稿は最初のページの頭に来る。返信は古い方へ遡る */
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
  if (!post || post.deletedAt) return { state: 'gone' };
  const channelName = channel?.kind === 'dm' ? (channel?.name ?? '') : `#${channel?.name ?? ''}`;
  const { images, text } = splitAttachments(post.text);
  const attached = (post.attachments ?? []).filter((a) => a.kind === 'image').map((a) => a.path);
  return {
    state: 'ok', ...postAuthor(post.author, directory), at: post.at, chat: false,
    place: post.threadId ? t('chat.refs.thread', { channel: channelName }) : channelName,
    text, images: [...new Set([...attached, ...images])].map((p) => presentImg(p)),
  };
}

async function readRef(ref) {
  if (!ref.here) return { state: 'ext', host: ref.host };
  if (!ports.invoke) throw new Error('message refs are not configured');
  try {
    return ref.sessionId ? await readChat(ref) : await readPost(ref);
  } catch (error) {
    const code = errorCode(error);
    if (DENY.has(code)) return { state: 'deny' };
    if (GONE.has(code)) return { state: 'gone' };
    throw error;
  }
}

/**
 * リンクの指す発言の中身。引いた分はしばらく使い回す（同じリンクのカード・入力欄の札で 1 回だけ引く）。
 * 通信の失敗などは覚えず、次に描くときに引き直す
 */
export function resolveMessageRef(ref) {
  const hit = cache.get(ref.key);
  if (hit && (!hit.value || Date.now() - hit.at < CACHE_MS)) return hit;
  const entry = { at: Date.now(), value: undefined, promise: null };
  entry.promise = readRef(ref).then((value) => { entry.value = value; entry.at = Date.now(); return value; },
    (error) => { if (cache.get(ref.key) === entry) cache.delete(ref.key); throw error; });
  cache.set(ref.key, entry);
  return entry;
}

// ---------------------------------------------------------------- 描く

/** 投稿の時刻（web/channels/post.mjs の whenText と同じ。今日は時分、それ以外は月日と時分） */
function whenText(at) {
  if (at == null) return '';
  const day = (v) => new Date(v).toDateString();
  if (day(at) === day(Date.now())) return fmt.time(at);
  return fmt.dateTime(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function avatarEl(text) {
  return el('span', 'ref-av', text);
}

function placeEl(data) {
  const src = el('span', 'ref-src');
  if (data.chat) src.insertAdjacentHTML('afterbegin', chatGlyph);
  src.append(data.place);
  return src;
}

function imagesEl(images) {
  const box = el('div', 'ref-imgs');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', t('chat.refs.images', { count: images.length }));
  images.slice(0, IMAGE_TILES).forEach((src, i) => {
    const tile = el('span', 'ref-img');
    const img = el('img');
    img.src = src;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    tile.append(img);
    if (i === IMAGE_TILES - 1 && images.length > IMAGE_TILES) tile.append(el('span', 'ref-img-more', `+${images.length - IMAGE_TILES}`));
    box.append(tile);
  });
  return box;
}

function statusCard(icon, text, extra) {
  const card = el(extra ? 'a' : 'div', 'msg-ref st');
  card.insertAdjacentHTML('afterbegin', icon);
  card.append(el('span', 'gone', text));
  return card;
}

/** 4 行で切れたら「続きを読む」を足す（描いた後に測る。幅が無いときは字数で見積もる） */
function addMore(card) {
  const body = card.querySelector('.ref-body');
  if (!body || card.querySelector('.ref-more')) return;
  const text = body.textContent;
  const long = body.clientHeight ? body.scrollHeight > body.clientHeight + 1 : text.split('\n').length > LONG_LINES || text.length > LONG_CHARS;
  if (!long) return;
  const more = el('button', 'ref-more', t('chat.refs.readMore'));
  more.type = 'button';
  body.after(more);
}

/** 中身からカードを作る */
export function messageRefCard(ref, data) {
  if (data.state === 'gone') {
    const card = statusCard(trashIcon, t('chat.refs.deleted'));
    card.classList.add('gone');
    return card;
  }
  if (data.state === 'deny') return statusCard(lockIcon, t('chat.refs.noAccess'));
  if (data.state === 'ext') {
    const card = statusCard(openInBrowserIcon, t('chat.refs.otherPleiad'), true);
    card.classList.add('ext');
    card.href = ref.href;
    card.target = '_blank';
    card.rel = 'noopener noreferrer nofollow';
    card.title = t('chat.refs.openExternal');
    card.append(el('span', 'md-att-up-host ref-host', data.host));
    return card;
  }
  const card = el('div', 'msg-ref');
  card.setAttribute('role', 'link');
  card.tabIndex = 0;
  card.dataset.link = ref.href;
  card.setAttribute('aria-label', t('chat.refs.open', { name: data.name, place: data.place }));
  const head = el('div', 'ref-head');
  head.append(data.bot ? botIcon(data.bot, 'ref-av-bot', BOT_FACE_PX) : avatarEl(data.avatar), el('span', 'ref-name', data.name), el('span', 'ref-time', whenText(data.at)));
  if (data.place) head.append(placeEl(data));
  card.append(head);
  if (data.text) card.append(el('div', 'ref-body', data.text));
  if (data.images?.length) card.append(imagesEl(data.images));
  return card;
}

/** 入力欄の札の中身（web/composer/ref-preview.mjs）: 送った人・場所の 1 行と、本文の頭（画像だけなら画像の印）の 1 行 */
export function messageRefMini(ref, data) {
  if (data.state !== 'ok') {
    const mini = el('div', 'ref-mini st');
    const [glyph, text] = data.state === 'gone' ? [trashIcon, t('chat.refs.deleted')]
      : data.state === 'deny' ? [lockIcon, t('chat.refs.noAccess')] : [openInBrowserIcon, t('chat.refs.otherPleiad')];
    mini.insertAdjacentHTML('afterbegin', glyph);
    mini.append(el('span', data.state === 'gone' ? 'gone' : '', text));
    if (data.state === 'ext') mini.append(el('span', 'md-att-up-host ref-host', data.host ?? ref.host));
    return mini;
  }
  const mini = el('div', 'ref-mini');
  const l1 = el('div', 'ref-l1');
  l1.append(data.bot ? botIcon(data.bot, 'ref-av-bot', BOT_FACE_PX) : avatarEl(data.avatar), el('span', 'ref-name', data.name));
  if (data.place) l1.append(placeEl(data));
  const l2 = el('div', 'ref-l2');
  const head = String(data.text ?? '').replace(/\s+/g, ' ').trim();
  if (head) l2.textContent = head;
  else if (data.images?.length) { l2.insertAdjacentHTML('afterbegin', imageIcon); l2.append(t('chat.refs.image')); }
  mini.append(l1, l2);
  return mini;
}

/** 入力欄の札の読み込み途中: 場所が分かれば先に出し、ほかは流れる棒 */
export function messageRefMiniLoading(ref) {
  const mini = el('div', 'ref-mini');
  mini.setAttribute('aria-busy', 'true');
  const l1 = el('div', 'ref-l1');
  l1.append(el('span', 'ref-bar c'), el('span', 'ref-bar'));
  const title = ref.sessionId ? ports.sessionTitle(ref.sessionId) : null;
  if (title) l1.append(placeEl({ chat: true, place: title }));
  const l2 = el('div', 'ref-l2');
  l2.append(el('span', 'ref-bar'));
  mini.append(l1, l2);
  return mini;
}

/** 読み込み途中のカード: 場所が分かれば先に出し、ほかは流れる棒 */
function loadingCard(ref) {
  const card = el('div', 'msg-ref ld');
  card.setAttribute('aria-busy', 'true');
  const head = el('div', 'ref-head');
  head.append(el('span', 'ref-bar c'), el('span', 'ref-bar'));
  const title = ref.sessionId ? ports.sessionTitle(ref.sessionId) : null;
  if (title) head.append(placeEl({ chat: true, place: title }));
  const lines = el('div', 'ref-lines');
  for (const width of ['92%', '58%']) {
    const bar = el('span', 'ref-bar');
    bar.style.width = width;
    lines.append(bar);
  }
  card.append(head, lines);
  return card;
}

/** カードを 1 つ置く。中身があればすぐ、無ければ骨組みを出してから入れ替える（出てくる動きは入れ替えのときだけ） */
function placeCard(box, ref) {
  const entry = resolveMessageRef(ref);
  if (entry.value) {
    const card = messageRefCard(ref, entry.value);
    box.append(card);
    requestAnimationFrame(() => addMore(card));
    return;
  }
  const waiting = loadingCard(ref);
  box.append(waiting);
  entry.promise.then((value) => {
    if (!waiting.isConnected) return;
    const card = messageRefCard(ref, value);
    card.classList.add('arrive');
    waiting.replaceWith(card);
    requestAnimationFrame(() => addMore(card));
  }, () => {
    waiting.remove();
    if (!box.childElementCount) box.remove();
  });
}

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt';
const BLOCK_CHILD = new Set(['P', 'UL', 'OL', 'DIV', 'PRE', 'BLOCKQUOTE', 'TABLE', 'DL']);

/**
 * カードを置く所。リンクのある行（その塊の中で、次の <br> まで）のすぐ下。
 * <br> があればそれをカードの箱に置き換える（行の区切りを兼ねる）。無ければ段落の後ろ・項目の中の終わり
 */
function slotOf(link, body) {
  let block = link.parentElement?.closest(BLOCKS);
  if (!block || !body.contains(block)) block = body;
  let top = link;
  while (top.parentNode && top.parentNode !== block) top = top.parentNode;
  for (let n = top.nextSibling; n; n = n.nextSibling) {
    if (n.nodeName === 'BR') return { node: n, how: 'replace' };
    if (BLOCK_CHILD.has(n.nodeName)) return { node: n, how: 'before' };
  }
  if (block === body) return { node: top, how: 'after' };
  if (block.tagName === 'P') return { node: block, how: 'after' };
  return { node: block, how: 'append' };
}

function mountBox(slot) {
  const box = el('div', 'msg-refs');
  if (slot.how === 'replace') { box.dataset.br = ''; slot.node.replaceWith(box); }
  else if (slot.how === 'before') slot.node.before(box);
  else if (slot.how === 'after') slot.node.after(box);
  else slot.node.append(box);
  return box;
}

/** 前に置いたカードを外す（同じ本文に描き直すとき）。<br> を置き換えた箱は <br> に戻す */
function clearRefs(body) {
  for (const box of body.querySelectorAll('.msg-refs')) {
    if (box.hasAttribute('data-br')) box.replaceWith(document.createElement('br'));
    else box.remove();
  }
}

/** 文の中の住所を、短い住所とリンクの印にする（字が URL そのもののときだけ。名前を付けたリンクはそのまま） */
function shorten(link, ref) {
  if (link.classList.contains('msg-link')) return;
  const text = link.textContent.trim();
  if (text !== link.getAttribute('href') && text !== link.href) return;
  link.textContent = '';
  link.insertAdjacentHTML('afterbegin', linkIcon);
  link.append(el('span', 'msg-link-addr', shortAddress(ref)));
  link.classList.add('msg-link');
  link.title = ref.href;
}

/**
 * 描いた本文（吹き出し・投稿・AI の返答）の中の発言へのリンクを、短い住所にしてカードを置く。
 * 何度呼んでも同じ形になる（前のカードを外してから置き直す）
 */
export function paintMessageRefs(body) {
  if (!body?.querySelectorAll) return;
  clearRefs(body);
  const seen = new Set();
  const slots = [];
  for (const link of body.querySelectorAll('a.md-link[href]')) {
    if (link.classList.contains('code-link') || link.classList.contains('file-link')) continue;
    const ref = parseMessageLink(link.getAttribute('href'));
    if (!ref) continue;
    shorten(link, ref);
    if (link.hasAttribute('data-nocard') || !ref.card || seen.has(ref.key) || seen.size >= MAX_CARDS) continue;
    seen.add(ref.key);
    slots.push({ ref, slot: slotOf(link, body) });
  }
  const boxes = new Map();
  for (const { ref, slot } of slots) {
    let box = boxes.get(slot.node);
    if (!box) { box = mountBox(slot); boxes.set(slot.node, box); }
    placeCard(box, ref);
  }
}

// ---------------------------------------------------------------- 押したとき

function expand(card) {
  const body = card.querySelector('.ref-body');
  if (!body || card.classList.contains('open')) return;
  const from = body.offsetHeight;
  card.classList.add('open');
  card.querySelector('.ref-more')?.remove();
  const to = body.offsetHeight;
  if (to > from && body.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    body.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: EXPAND_MS, easing: EXPAND_EASE });
  }
}

let menuAt = 0;
const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** カード・「続きを読む」・文の中の発言へのリンク。投稿を押したときの動き（スレッドを開くなど）より先に受ける */
function onClick(e) {
  if (e.defaultPrevented || !(e.target instanceof Element)) return;
  const more = e.target.closest('.msg-refs .ref-more');
  if (more) {
    e.preventDefault();
    e.stopPropagation();
    expand(more.closest('.msg-ref'));
    return;
  }
  const card = e.target.closest('.msg-refs .msg-ref');
  if (card) {
    e.stopPropagation();
    if (Date.now() - menuAt < MENU_CLICK_GUARD_MS) { e.preventDefault(); return; }
    if (card.classList.contains('ext')) {
      e.preventDefault();
      openExternalLink(card.href);
      return;
    }
    e.preventDefault();
    if (card.dataset.link && !card.closest('[contenteditable="true"]')) openMessageRef(parseMessageLink(card.dataset.link));
    return;
  }
  if (!plainClick(e)) return;
  const link = e.target.closest('a.md-link[href]');
  if (!link || link.closest('[contenteditable="true"]')) return;
  const ref = parseMessageLink(link.getAttribute('href'));
  if (ref?.here && openMessageRef(ref)) e.preventDefault();
}

function onKey(e) {
  if (e.defaultPrevented || e.key !== 'Enter' || !(e.target instanceof Element)) return;
  const card = e.target.closest?.('.msg-refs .msg-ref[data-link]');
  if (!card || e.target !== card) return;
  e.preventDefault();
  openMessageRef(parseMessageLink(card.dataset.link));
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('contextmenu', () => { menuAt = Date.now(); }, true);
}
