export function createSidebarActions(request) {
  return {
    listSessions: (args, wait) => request('listSessions', args, { ...wait, bulk: true }),
    listStatuses: wait => request('listStatuses', {}, wait),
    loadPrefs: wait => request('prefs', {}, wait),
    listBackends: wait => request('backends', {}, wait),
    loadRunning: wait => request('running', {}, wait),
    setStatus: args => request('setStatus', args),
    setGrouped: args => request('setGrouped', args),
    search: args => request('invoke', { op: 'sessions.search', args }),
    setIcon: (status, icon) => request('setStatusIcon', { status, icon }),
    deleteSession: (sessionId, command) => request(command, { sessionId }),
    lineage: sessionId => request('lineage', { sessionId }),
    compact: sessionId => request('compactConversation', { sessionId }),
    setAutoCompaction: (sessionId, off) => request('setConversationAutoCompaction', { sessionId, off }),
    setTurnSettings: (sessionId, patch) => request('setTurnSettings', { sessionId, ...patch }),
    setMode: (sessionId, mode) => request('setMode', { sessionId, mode, reasonKey: 'menu' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    createStatus: status => request('createStatus', { status }),
    renameStatus: (from, to) => request('renameStatus', { from, to }),
  };
}
