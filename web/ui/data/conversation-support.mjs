import { WINDOW_MESSAGES, WINDOW_BYTES } from '../../history-sync.mjs';
import { hostOrOwn, ownHostIdOrNull } from '../../host-ref.mjs';

/**
 * The host operations used by conversation navigation and the work dialog.
 * 書く操作（止める・取り消す・やり直す・既読）には宛先のホストを付け、ほかのホストの会話の操作を手元へ送らない。
 * knownHostOf(sessionId): ルーターが知っている会話のホスト（知らなければ null）。currentHostId(): 今開いている会話のホスト。
 * 作業の面の子（止める・取り消す）は、知らなければ今開いている会話のホストの子とみなす。既読は、知らなければ今までどおり手元。
 * 無ければ今までどおり宛先を付けない（ルーターが sessionId から決める）
 * @param {(command: string, args?: object, options?: object) => Promise<any>} request
 * readOffline(hostId, reads): 止まっている PC の既読を保存先へ書く。書かなかったら false（web/rows/other-rows.mjs）
 * @param {{ knownHostOf?: (sessionId: string) => string|null, currentHostId?: () => string, readOffline?: (hostId: string, reads: [string, number][]) => boolean }} [options]
 */
export function createConversationSupportOperations(request, { knownHostOf, currentHostId, readOffline } = {}) {
  const invoke = (op, args = {}, options, hostId) => request('invoke', { op, args, ...(hostId ? { hostId } : {}) }, options);
  const routed = Boolean(knownHostOf && currentHostId);
  const known = sessionId => (typeof sessionId === 'string' && sessionId ? knownHostOf(sessionId) : null);
  /** 今開いている会話の作業の面に出る子の宛先 */
  const childHost = sessionId => (routed ? { hostId: hostOrOwn(known(sessionId) || currentHostId()) } : {});
  /** 既読は会話のホストごとに分けて送る（ほかのホストの会話の既読を手元へ送ると、向こうでは未読のまま残る） */
  function markCompletionsRead(reads) {
    if (!routed) return request('markRead', { reads });
    const byHost = new Map();
    for (const read of reads ?? []) {
      const hostId = hostOrOwn(known(read?.[0]));
      if (!byHost.has(hostId)) byHost.set(hostId, []);
      byHost.get(hostId).push(read);
    }
    if (byHost.size === 0) { const own = ownHostIdOrNull(); return own ? request('markRead', { reads: [], hostId: own }) : Promise.resolve(); }
    return Promise.all([...byHost].map(([hostId, part]) => readOffline?.(hostId, part) || request('markRead', { reads: part, hostId })));
  }
  return {
    markCompletionsRead,
    resume: (sessionId, hostId) => request('resume', { sessionId, ...(hostId ? { hostId } : {}) }),
    closeChrome: sessionId => request('chromeCloseWindow', { sessionId }),
    chromeWindows: sessionId => invoke('browser.chromeWindows', { sessionId }),
    findSubagent: (sessionId, toolId) => request('findSubagent', { sessionId, toolId }),
    subagents: (sessionId, limit) => invoke('sessions.subagents', { sessionId, limit }),
    subagentPages: (sessionIds, offsets) => invoke('sessions.subagentPage', offsets ? { sessionIds, offsets } : { sessionIds }),
    compact: sessionId => request('compactConversation', { sessionId }),
    // 子の取り消し・止めは、子のホストへ（任せた仕事の taskId は会話を持たないので、子の会話 childId からホストを決める）
    cancelTask: (taskId, childId) => request('cancelAgentTask', { taskId, ...childHost(childId) }),
    abort: (sessionId, turn) => request('abort', { ...(turn ? { sessionId, turn } : { sessionId }), ...childHost(sessionId) }),
    // window: 末尾の窓・持っている分の続き・遡りの頼み（history-sync の serveHistory と同じ形）。無ければ全部。
    // 大きい返事（窓でも 30 万字を超える）は WS の外（bulk）で受ける。読み直しは作業の面が 1 本ずつに並べるので、出来事との順序に頼らない
    loadSubagent: (sessionId, agentId, window) => request('loadSubagent', window ? { sessionId, agentId, window } : { sessionId, agentId }, { bulk: true }),
    hostTaskView: (args, cursor, issuer = currentHostId?.()) => invoke('delegation.hostView', cursor ? { ...args, cursor } : args, undefined, issuer),
    taskStatus: taskId => invoke('delegation.status', { taskId }),
    instructions: (taskId, hostId = currentHostId?.()) => request('agentTaskInstructions', { taskId, ...(hostId ? { hostId } : {}) }),
    childTimeline: (sessionId, options) => {
      if (!options?.window && !options?.older) return request('loadSession', { sessionId, live: true });
      const args = options.older
        ? { sessionId, lazy: true, lazyInput: true, older: options.older }
        : { sessionId, live: true, lazy: true, lazyInput: true, ...(options.exact ? { exact: true } : {}), tail: options.tail ?? WINDOW_MESSAGES, tailBytes: options.tailBytes ?? WINDOW_BYTES };
      return options.bulk ? request('loadSession', args, { bulk: true }) : request('loadSession', args);
    },
    messageAction: (sessionId, messageId, action) => request('messageAction', { sessionId, messageId, action }),
    loadBackground: (sessionId, taskId) => request('loadBackground', { sessionId, taskId }),
    stopBackground: (sessionId, taskId) => request('stopBackground', { sessionId, taskId, ...childHost(sessionId) }),
    delegationRouting: () => request('delegationRouting'),
    // やり直しは、任せた仕事のカードがある所のホストへ。チャンネルのスレッドのカードは見ているチャンネルのホスト（hostId）、
    // 会話のカードはその会話（sessionId。知らなければ今開いている会話）のホスト
    retryTask: (taskId, args, { sessionId, hostId } = {}) => request('retryAgentTask', {
      taskId, ...args, ...(routed && hostId ? { hostId } : childHost(sessionId)),
    }),
    presence: (visible, sessionId, shownAt, slot) => request('presence', {
      visible, sessionId, ...(slot ? { slot } : {}), ...(shownAt ? { shownAt } : {}),
    }),
    watchModal: sessionId => request('watchSession', { sessionId, slot: 'modal' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    search: input => invoke('sessions.search', input),
    invoke,
    // 会話を引数に持たない操作（bot の起こしの取り消しなど）を、会話（sessionId）のホストへ送る。知らなければ今開いている会話のホスト
    invokeFor: (sessionId, op, args = {}) => request('invoke', { op, args, ...childHost(sessionId) }),
    plusLogin: () => request('plusLogin'),
  };
}
