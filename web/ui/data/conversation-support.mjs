import { WINDOW_MESSAGES, WINDOW_BYTES } from '../../history-sync.mjs';

/** The host operations used by conversation navigation and the work dialog. */
export function createConversationSupportOperations(request) {
  const invoke = (op, args = {}) => request('invoke', { op, args });
  return {
    markCompletionsRead: reads => request('markRead', { reads }),
    resume: sessionId => request('resume', { sessionId }),
    closeChrome: sessionId => request('chromeCloseWindow', { sessionId }),
    chromeWindows: sessionId => invoke('browser.chromeWindows', { sessionId }),
    findSubagent: (sessionId, toolId) => request('findSubagent', { sessionId, toolId }),
    subagents: (sessionId, limit) => invoke('sessions.subagents', { sessionId, limit }),
    subagentPages: (sessionIds, offsets) => invoke('sessions.subagentPage', offsets ? { sessionIds, offsets } : { sessionIds }),
    compact: sessionId => request('compactConversation', { sessionId }),
    cancelTask: taskId => request('cancelAgentTask', { taskId }),
    abort: (sessionId, turn) => request('abort', turn ? { sessionId, turn } : { sessionId }),
    // window: 末尾の窓・持っている分の続き・遡りの頼み（history-sync の serveHistory と同じ形）。無ければ全部。
    // 大きい返事（窓でも 30 万字を超える）は WS の外（bulk）で受ける。読み直しは作業の面が 1 本ずつに並べるので、出来事との順序に頼らない
    loadSubagent: (sessionId, agentId, window) => request('loadSubagent', window ? { sessionId, agentId, window } : { sessionId, agentId }, { bulk: true }),
    hostTaskView: (args, cursor) => invoke('delegation.hostView', cursor ? { ...args, cursor } : args),
    taskStatus: taskId => invoke('delegation.status', { taskId }),
    instructions: taskId => request('agentTaskInstructions', { taskId }),
    childTimeline: (sessionId, options) => {
      if (!options?.window && !options?.older) return request('loadSession', { sessionId, live: true });
      const args = options.older
        ? { sessionId, lazy: true, lazyInput: true, older: options.older }
        : { sessionId, live: true, lazy: true, lazyInput: true, tail: options.tail ?? WINDOW_MESSAGES, tailBytes: options.tailBytes ?? WINDOW_BYTES };
      return options.bulk ? request('loadSession', args, { bulk: true }) : request('loadSession', args);
    },
    messageAction: (sessionId, messageId, action) => request('messageAction', { sessionId, messageId, action }),
    loadBackground: (sessionId, taskId) => request('loadBackground', { sessionId, taskId }),
    stopBackground: (sessionId, taskId) => request('stopBackground', { sessionId, taskId }),
    delegationRouting: () => request('delegationRouting'),
    retryTask: (taskId, args) => request('retryAgentTask', { taskId, ...args }),
    presence: (visible, sessionId, shownAt, slot) => request('presence', {
      visible, sessionId, ...(slot ? { slot } : {}), ...(shownAt ? { shownAt } : {}),
    }),
    watchModal: sessionId => request('watchSession', { sessionId, slot: 'modal' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    search: input => invoke('sessions.search', input),
    invoke,
    plusLogin: () => request('plusLogin'),
  };
}
