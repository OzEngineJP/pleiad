import { workspaceClaim } from '../../current-workspace.mjs';
import { ownHostId } from '../../host-ref.mjs';

export function createSidebarActions(request, target = ownHostId) {
  const statusRequest = (command, args) => request(command, { ...args, ...workspaceClaim() });
  return {
    listSessions: (args, wait) => request('listSessions', args, { ...wait, bulk: true }),
    listStatuses: wait => request('listStatuses', { ...workspaceClaim() }, wait),
    loadPrefs: wait => request('prefs', {}, wait),
    listBackends: wait => request('backends', {}, wait),
    loadRunning: wait => request('running', {}, wait),
    setStatus: args => request('setStatus', args),
    setGrouped: args => request('setGrouped', args),
    search: args => request('invoke', { op: 'sessions.search', args }),
    setIcon: (status, icon) => statusRequest('setStatusIcon', { status, icon }),
    // 削除は一覧の行のホストに固定する。開いている会話の古い宛先を使わない。
    deleteSession: async (sessionId, command) => request(command, { sessionId, hostId: target() }),
    lineage: sessionId => request('lineage', { sessionId }),
    compact: sessionId => request('compactConversation', { sessionId }),
    setAutoCompaction: (sessionId, off) => request('setConversationAutoCompaction', { sessionId, off }),
    setTurnSettings: (sessionId, patch) => request('setTurnSettings', { sessionId, ...patch }),
    setMode: (sessionId, mode) => request('setMode', { sessionId, mode, reasonKey: 'menu' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    createStatus: status => statusRequest('createStatus', { status }),
    renameStatus: (from, to) => statusRequest('renameStatus', { from, to }),
  };
}
