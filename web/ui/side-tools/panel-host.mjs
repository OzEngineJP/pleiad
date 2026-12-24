/** 右パネルが会話のホストを安全に扱うための小さな判定。ホストが衝突している会話は「開けないホスト」として null に落とす */
import { isHostId, isOwnHost, placeKey } from '../../host-ref.mjs';
export function hostOfSessionOrNull(hostOfSession, id) {
  try { return hostOfSession(id) ?? null; } catch { return null; }
}

/** ホストが分からない会話は鍵を作らない（null。覚えもしない） */
export function panelHostKey(hostId, sessionId) {
  return isHostId(hostId) ? placeKey(hostId, sessionId) : null;
}

export function pageCapsForHost(caps, hostId, pageHost = () => false) {
  if (!caps || isOwnHost(hostId) || pageHost(hostId)) return caps;
  return typeof caps === 'object' ? { ...caps, pages: false } : { pages: false };
}
