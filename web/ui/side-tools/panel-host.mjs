/** 右パネルが会話のホストを安全に扱うための小さな判定。ホストが衝突している会話は「開けないホスト」として null に落とす */
import { isOwnHost, placeKey } from '../../host-ref.mjs';
export function hostOfSessionOrNull(hostOfSession, id) {
  try { return hostOfSession(id) ?? null; } catch { return null; }
}

export function panelHostKey(hostId, sessionId) {
  return placeKey(hostId ?? '?', sessionId);
}

export function pageCapsForHost(caps, hostId) {
  if (!caps || isOwnHost(hostId)) return caps;
  return typeof caps === 'object' ? { ...caps, pages: false } : { pages: false };
}
