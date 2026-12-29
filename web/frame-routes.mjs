import { isHostId, isOtherHost } from './host-ref.mjs';
const PREFIX = '#pleiad/';
export const frameId = /^[a-z][a-z0-9-]*$/;

export function frameHash({ area, path }) {
  return PREFIX + [area, ...path].map(encodeURIComponent).join('/');
}

/** @param {string|null} hostId @param {readonly string[]} [path] */
export function pageRoutePath(hostId, path = []) {
  return hostId === null ? [...path] : ['host', hostId, ...path];
}

/** An invalid explicit destination has no route. The unqualified route belongs to this PC.
 * @param {readonly string[]} path
 */
export function readPageRoute(path) {
  if (path[0] !== 'host') return { hostId: null, path };
  return isHostId(path[1]) && path.length <= 4 ? { hostId: path[1], path: path.slice(2) } : null;
}

// アカウントの入口は設定の「Pleiad Plus」1 つにまとめた。古い履歴・ブックマークの住所（#pleiad/account/… と、なくなった項目）は
// 同じ中身を持つ Pleiad Plus のページへ読み替える。
const retiredSettings = new Set(['profile', 'local-account', 'billing', 'organization', 'organization-billing', 'operator']);

// 設定の左の「使用量」の項目は、設定 › エージェント（setup）の中の使用量（setup/usage）に組み込んだ。古い住所はそこへ読み替える。
const movedSettings = new Map([['usage', ['setup', 'usage']], ['general', ['remote']]]);

export function currentFrameRoute({ area, path }) {
  if (area === 'hosts') {
    const [hostId, kind, ...rest] = path;
    if (hostId && kind === 'chats') return { area: 'chats', path: rest[0] ? [hostId, rest[0]] : [] };
    if (hostId && kind === 'channels') return { area: 'channels', path: ['host', hostId, ...rest] };
    return { area: 'chats', path: [] };
  }
  if (area === 'account') return { area: 'settings', path: path.length === 0 || retiredSettings.has(path[0]) ? ['plus'] : path };
  if (area === 'settings' && retiredSettings.has(path[0])) return { area, path: ['plus'] };
  if (area === 'settings' && movedSettings.has(path[0])) return { area, path: movedSettings.get(path[0]) };
  return { area, path };
}

// 発言へのリンクは、場所の住所の後ろに ?msg=<発言の id> を付ける（#pleiad/channels/channel/<ch>/<thread>?msg=<post>）。
// 住所の部分は encodeURIComponent で ? を残さないので、最初の ? から後ろは住所に含めない。
const QUERY = '?';

export function readFrameRoute(hash) {
  if (!hash.startsWith(PREFIX)) return null;
  const parts = hash.slice(PREFIX.length).split(QUERY)[0].split('/');
  let explicitPageHost = false;
  try {
    const area = decodeURIComponent(parts[0]);
    explicitPageHost = area === 'pages' && decodeURIComponent(parts[1] ?? '') === 'host';
    const path = parts.slice(1).map(decodeURIComponent);
    if (frameId.test(area) && path.every(Boolean)) return currentFrameRoute({ area, path });
  } catch { /* Invalid encoding. Preserve an explicit page destination below. */ }
  return explicitPageHost ? { area: 'pages', path: ['host'] } : null;
}

/** 住所の後ろの ?msg= が指す発言の id。無ければ null */
export function frameMessageTarget(hash) {
  if (!hash.startsWith(PREFIX)) return null;
  const at = hash.indexOf(QUERY);
  if (at < 0) return null;
  return new URLSearchParams(hash.slice(at + 1)).get('msg') || null;
}

export function routeForNativeView(address, tab) {
  if (tab === 'chats') return { area: tab, path: address?.sessionId ? [...(isOtherHost(address.hostId) ? [address.hostId] : []), address.sessionId] : [] };
  if (address?.botId) return { area: tab, path: ['bot', address.botId] };
  if (address?.routineId) return { area: tab, path: ['routine', address.routineId] };
  if (address?.channelId && address.channelId !== 'home') {
    const channel = ['channel', address.channelId, ...(address.threadId ? [address.threadId] : [])];
    return { area: tab, path: isOtherHost(address.hostId) ? ['host', address.hostId, ...channel] : channel };
  }
  return { area: tab, path: [] };
}

export function nativeViewForRoute({ area, path }) {
  if (area === 'chats' && path.length === 1) return { sessionId: path[0] };
  if (area === 'chats' && path.length === 2) return { hostId: path[0], sessionId: path[1] };
  if (area !== 'channels') return null;
  if (path[0] === 'host' && path.length >= 4 && path[2] === 'channel') {
    const [, hostId, , channelId, threadId, ...extra] = path;
    if (!hostId || !channelId || extra.length) return null;
    return { hostId, channelId, ...(threadId ? { threadId } : {}) };
  }
  const [kind, id, threadId] = path;
  if (!id) return null;
  if (kind === 'channel' && path.length <= 3) return { channelId: id, ...(threadId ? { threadId } : {}) };
  if (kind === 'bot' && path.length === 2) return { botId: id };
  if (kind === 'routine' && path.length === 2) return { routineId: id };
  return null;
}
