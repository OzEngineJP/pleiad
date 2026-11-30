const PREFIX = '#pleiad/';
export const frameId = /^[a-z][a-z0-9-]*$/;

export function frameHash({ area, path }) {
  return PREFIX + [area, ...path].map(encodeURIComponent).join('/');
}

// アカウントの入口は設定の「Pleiad Plus」1 つにまとめた。古い履歴・ブックマークの住所（#pleiad/account/… と、なくなった項目）は
// 同じ中身を持つ Pleiad Plus のページへ読み替える。
const retiredSettings = new Set(['profile', 'local-account', 'billing', 'organization', 'organization-billing', 'operator']);

export function currentFrameRoute({ area, path }) {
  if (area === 'account') return { area: 'settings', path: path.length === 0 || retiredSettings.has(path[0]) ? ['plus'] : path };
  if (area === 'settings' && retiredSettings.has(path[0])) return { area, path: ['plus'] };
  return { area, path };
}

export function readFrameRoute(hash) {
  if (!hash.startsWith(PREFIX)) return null;
  try {
    const [area, ...path] = hash.slice(PREFIX.length).split('/').map(decodeURIComponent);
    return frameId.test(area) && path.every(Boolean) ? currentFrameRoute({ area, path }) : null;
  } catch {
    return null;
  }
}

export function routeForNativeView(address, tab) {
  if (tab === 'chats') return { area: tab, path: address?.sessionId ? [address.sessionId] : [] };
  if (address?.botId) return { area: tab, path: ['bot', address.botId] };
  if (address?.routineId) return { area: tab, path: ['routine', address.routineId] };
  if (address?.channelId && address.channelId !== 'home') {
    return { area: tab, path: ['channel', address.channelId, ...(address.threadId ? [address.threadId] : [])] };
  }
  return { area: tab, path: [] };
}

export function nativeViewForRoute({ area, path }) {
  if (area === 'chats' && path.length === 1) return { sessionId: path[0] };
  if (area !== 'channels') return null;
  const [kind, id, threadId] = path;
  if (!id) return null;
  if (kind === 'channel' && path.length <= 3) return { channelId: id, ...(threadId ? { threadId } : {}) };
  if (kind === 'bot' && path.length === 2) return { botId: id };
  if (kind === 'routine' && path.length === 2) return { routineId: id };
  return null;
}
