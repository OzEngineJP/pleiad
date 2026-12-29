/**
 * 会話の行を返す所。自分のホストの会話は手元の一覧（state.sessions）、ほかのホストの会話はそのホストから読んだ行を返す。
 * 一覧を id で直に探すと、ほかのホストの会話だけ「行が無い」扱いになる（tests/unit/conversation-rows.mjs が新しい直の探索を止める）。
 *
 * @param {object} o
 * @param {() => readonly any[]} o.list 手元の一覧
 * @param {() => string | null} o.currentId 画面に開いている会話
 * @param {() => string | null | undefined} o.currentHost 画面に開いている会話のホスト
 * @param {(hostId: string) => boolean} o.isOwnHost
 * @param {(sessionId: string) => string | null | undefined} [o.knownHost] 開いていない会話のホスト（ルーターが知っていれば）
 * @param {(sessionId: string, hostId: string) => any} [o.held] ほかのホストで開いている会話の行（web/open-remote-session.mjs）
 * @param {(hostId: string, sessionId: string) => any} [o.hostRow] ほかのホストの行（web/rows/other-rows.mjs の hostRows）
 */
export function createConversationRows({ list, currentId, currentHost, isOwnHost, knownHost, held, hostRow }) {
  /** 会話のホスト。手元なら '' */
  function hostOf(sessionId) {
    const host = (sessionId && sessionId === currentId() ? currentHost() : knownHost?.(sessionId)) ?? '';
    return host && !isOwnHost(host) ? host : '';
  }
  /** hostId を省くと、会話のホストを引く。ほかのホストの行は、手元の一覧へ倒さない（まだ読めていなければ null） */
  function find(sessionId, hostId) {
    if (!sessionId) return null;
    const host = hostId === undefined ? hostOf(sessionId) : hostId && !isOwnHost(hostId) ? hostId : '';
    if (!host) return list().find(row => row.id === sessionId) ?? null;
    return held?.(sessionId, host) ?? hostRow?.(host, sessionId) ?? null;
  }
  return { find, hostOf, current: () => find(currentId()) };
}
