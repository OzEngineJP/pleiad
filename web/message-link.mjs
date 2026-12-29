// 発言へのリンクの形（住所を作る・読む）。DOM にも画面の状態にも触らない（web/md-render.mjs と web/message-refs.mjs が使う）。
// - リンクはアプリの URL そのもの: 今の住所 + #pleiad/… + ?msg=<発言の id>（web/frame-routes.mjs）
// - Plus は ?workspace=<ワークスペースの id> を住所に足す（開いたページがそのワークスペースで探す。web/transport.mjs の loadSession）
// - ホストが分かる発言は ?host=<ホストの id> を足す（会話だけでなくチャンネル・スレッドでも同じ形）
import { isHostId } from './host-ref.mjs';
import { frameHash, frameMessageTarget, nativeViewForRoute, readFrameRoute, readPageRoute, routeForNativeView } from './frame-routes.mjs';

/** 組織のリンクを開く Plus の住所 */
export const PLUS_APP_URL = 'https://app.pleiad.dev/';

/** 短い住所に残す、発言の id の末尾の字数 */
const ID_TAIL = 7;
/** 1 つの発言に出す引用カードの数（本文のカードと入力欄の札で同じ） */
export const MAX_REF_CARDS = 3;
/** 同じ PC のループバック。どれで開いても同じ Pleiad として扱う（127.0.0.0/8 はすべて） */
const LOOPBACK = new Set(['localhost', '[::1]', '::1']);

export const isLoopback = (hostname) => {
  const name = String(hostname ?? '').toLowerCase();
  return LOOPBACK.has(name) || /^127(?:\.\d{1,3}){3}$/.test(name);
};

function messageScope(workspace, hostId) {
  const parts = [workspace?.toLowerCase(), hostId].filter(Boolean);
  return parts.length ? `${parts.join('+')}|` : '';
}

/** リンクを載せた発言のホストを補う。本文での重複判定とカードの読み取りで同じ鍵を使う。 */
export function messageOnHost(ref, hostId, own = null) {
  if (!isHostId(hostId) || ref.pageId || ref.hostId) return ref;
  const prefix = messageScope(ref.workspace, hostId);
  const scoped = key => prefix + key.slice(messageScope(ref.workspace, null).length);
  const target = { ...ref, hostId, key: scoped(ref.key), place: scoped(ref.place) };
  // 別の PC の投稿に貼った、手元でコピーした古いリンクも引き続き読めるようにする。
  return own && own !== hostId ? { ...target, fallback: messageOnHost(ref, own) } : target;
}

/** 手元も探すリンクは、最初の宛先が同じでも結果が異なる。 */
export const lookupKey = (ref, field = 'key') => ref.fallback ? `${ref[field]}\n${ref.fallback[field]}` : ref[field];

/** 自分の投稿と bot の案内にも同じ住所を使う。 */
export function messageLinkBase(loc, workspace, hostId) {
  const params = new URLSearchParams();
  if (workspace) params.set('workspace', workspace);
  if (isHostId(hostId)) params.set('host', hostId);
  const base = workspace ? PLUS_APP_URL : `${loc.origin}${loc.pathname}`;
  return params.size ? `${base}?${params}` : base;
}

/**
 * 発言（か場所）へのリンク。場所が作れなければ null。
 * @param {{ sessionId: string, uuid?: string|null } | { channelId: string, threadId?: string|null, postId?: string|null }} target
 * @param {{ origin: string, pathname: string }} loc
 * @param {string | null} [workspace] Plus のワークスペースの id（あれば組織のリンク: 住所は PLUS_APP_URL）
 * @param {{ hostId?: string | null }} [opts] リンクに載せるホスト（既定は target.hostId）。分かるときは自分のホストも載せる
 */
export function buildMessageLink(target, loc, workspace = null, { hostId = target?.hostId ?? null } = {}) {
  const route = target?.sessionId ? routeForNativeView({ sessionId: target.sessionId }, 'chats')
    : target?.channelId ? routeForNativeView({ channelId: target.channelId, threadId: target.threadId ?? null }, 'channels') : null;
  if (!route?.path.length) return null;
  const id = target.uuid ?? target.postId ?? null;
  return `${messageLinkBase(loc, workspace, hostId)}${frameHash(route)}${id ? `?msg=${encodeURIComponent(id)}` : ''}`;
}

/** 今の Pleiad の中への相対のリンク（#pleiad/… と、Plus の ?workspace=…#pleiad/…）か */
export const isAppLink = (href) => /^(?:\?[^#]*)?#pleiad\//.test(String(href ?? ''));

/**
 * 今の Pleiad の中への相対のリンク（AI が書くページのリンク #pleiad/pages/…）を、今の住所で URL にする。ほかの字は null。
 * 今の住所の ?… は足さない（?token= などを持っていることがある）
 * @param {string} href
 * @param {{ origin: string, pathname: string } | undefined} loc
 */
export function absoluteAppLink(href, loc) {
  if (!loc?.origin || !isAppLink(href)) return null;
  try { return new URL(href, `${loc.origin}${loc.pathname ?? '/'}`).href; } catch { return null; }
}

/**
 * 発言（か場所）・ページへのリンクを読む。Pleiad の住所でなければ null。
 * card: 発言を指している（場所だけのリンクはカードにしない）。key: 同じ発言かを比べる鍵
 */
export function readMessageLink(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const route = readFrameRoute(url.hash);
  const workspace = url.searchParams.get('workspace') ?? url.searchParams.get('tenant') ?? null;
  const hostParam = url.searchParams.get('host') ?? url.searchParams.get('hostId') ?? null;
  const base = { href: url.href, host: url.host, hostname: url.hostname, protocol: url.protocol, port: url.port, origin: url.origin, workspace };
  const scopeOf = hostId => messageScope(workspace, hostId);
  // ページ（とその段落）へのリンク: 発言と同じくカードにする（中身はそのページの頭）
  if (route?.area === 'pages' && route.path.length) {
    const page = readPageRoute(route.path);
    if (!page?.path.length) return null;
    const [pageId, blockId = null] = page.path;
    const scope = scopeOf(page.hostId);
    return { ...base, pageId, blockId, ...(page.hostId && { pageHostId: page.hostId }),
      key: `${scope}p/${pageId}`, place: `${scope}p/${pageId}`, tail: pageId, card: true };
  }
  const view = route && nativeViewForRoute(route);
  if (!view || !(view.sessionId || view.channelId)) return null;
  const hostId = hostParam ?? view.hostId ?? null;
  const scope = scopeOf(hostId);
  const hostPart = hostId ? { hostId } : {};
  const msg = frameMessageTarget(url.hash);
  if (view.sessionId) {
    return { ...base, ...hostPart, sessionId: view.sessionId, uuid: msg, key: `${scope}s/${view.sessionId}/${msg ?? ''}`, place: `${scope}s/${view.sessionId}`,
      tail: msg ?? view.sessionId, card: Boolean(msg) };
  }
  const threadId = view.threadId ?? null;
  return { ...base, ...hostPart, channelId: view.channelId, threadId, postId: msg, key: `${scope}c/${view.channelId}/${threadId ?? ''}/${msg ?? ''}`,
    place: `${scope}c/${view.channelId}/${threadId ?? ''}`, tail: msg ?? threadId ?? view.channelId, card: Boolean(msg || threadId) };
}

/**
 * リンクが今の Pleiad を指しているか。'same'（origin が同じ）・'loopback'（どちらも同じ PC のループバックで、字や番号の書き方だけ違う）・null（別の Pleiad）
 * @param {{ origin: string, hostname: string, protocol: string }} ref readMessageLink の結果
 * @param {string | undefined} origin 今の origin
 */
export function linkOrigin(ref, origin) {
  if (!origin) return null;
  if (ref.origin === origin) return 'same';
  let here;
  try { here = new URL(origin); } catch { return null; }
  if ((ref.sessionId || ref.channelId) && !ref.workspace && !isLoopback(here.hostname) && isLoopback(ref.hostname)) return 'loopback';
  return here.protocol === ref.protocol && isLoopback(here.hostname) && isLoopback(ref.hostname) ? 'loopback' : null;
}

/** 文の中の短い住所: host/…末尾 7 字（別の Pleiad・引けないリンクのときだけ使う） */
export const shortAddress = (ref) => `${ref.host}/…${String(ref.tail).slice(-ID_TAIL)}`;
