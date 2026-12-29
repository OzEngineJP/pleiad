/** 右パネルが会話のホストを安全に扱うための小さな判定。ホストが衝突している会話は「開けないホスト」として null に落とす */
import { isHostId, isOwnHost, placeKey } from '../../host-ref.mjs';
export function hostOfSessionOrNull(hostOfSession, id) {
  try { return hostOfSession(id) ?? null; } catch { return null; }
}

/** ホストが分からない会話は鍵を作らない（null。覚えもしない） */
export function panelHostKey(hostId, sessionId) {
  return isHostId(hostId) ? placeKey(hostId, sessionId) : null;
}

/**
 * pages: 右パネルに埋め込めるか。window: プレビューの窓（OS の窓）で開けるか（無ければ pages と同じ）。
 * ほかのホストのページは、右パネルの枠では読めない（プロキシが断る）が、窓には main がそのホストの行き先で開ける（desktop/host-pages.cjs）
 */
export function pageCapsForHost(caps, hostId) {
  if (!caps || isOwnHost(hostId)) return caps;
  return typeof caps === 'object' ? { ...caps, pages: false, window: Boolean(caps.pages) } : { pages: false, window: false };
}
