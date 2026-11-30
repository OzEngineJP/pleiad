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
    compact: sessionId => request('compactConversation', { sessionId }),
    cancelTask: taskId => request('cancelAgentTask', { taskId }),
    abort: sessionId => request('abort', { sessionId }),
    loadSubagent: (sessionId, agentId) => request('loadSubagent', { sessionId, agentId }),
    hostTaskView: (args, cursor) => invoke('delegation.hostView', cursor ? { ...args, cursor } : args),
    taskStatus: taskId => invoke('delegation.status', { taskId }),
    instructions: taskId => request('agentTaskInstructions', { taskId }),
    childTimeline: sessionId => request('loadSession', { sessionId, live: true }),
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
