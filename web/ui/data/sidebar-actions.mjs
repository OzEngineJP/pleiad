import { currentWorkspaceId, currentWorkspaceReady, hostInWorkspace, onCurrentWorkspace, workspaceClaim } from '../../current-workspace.mjs';

/**
 * @param {(command: string, args: object, options?: object) => Promise<any>} request
 * @param {() => { id: string, askable?: boolean, workspaces?: object[] }[]} [hostTargets] 問い合わせてよいほかのホスト（U-4-3 の状態の見出しの揃え用）
 */
export function createSidebarActions(request, hostTargets = () => []) {
  // 状態の見出しの作成・改名・アイコンは、同じワークスペースで届くほかのホストにも同じ操作を送る（改名の記録も各ホストに残る）。
  // 届かないホストは後から statuses.renames と突き合わせて揃える（web/status-rename-repair.mjs）。手元の結果は待たせない。
  // 送る操作には、いま見ているワークスペース（workspaceId。個人は null）をはっきり添える: scope の無い PC 同士の接続は、
  // 受け側が今選んでいるワークスペースではなく、この値に従って書く（受け側が別のワークスペースを選んでいても混ざらない）
  const sendFanout = (command, args) => {
    const workspaceId = currentWorkspaceId();
    for (const target of hostTargets() ?? []) {
      if (!target?.id || target.id === 'local' || target.askable === false || !hostInWorkspace(target, workspaceId)) continue;
      request(command, { ...args, ...workspaceClaim(), hostId: target.id }).catch(() => {});
    }
  };
  // ワークスペースの一覧を読み終える前に頼まれた fanout は、順番どおりここに貯める（手元への操作は止めない）
  const waitingFanout = [];
  const fanout = (command, args) => {
    // ワークスペースの一覧を読み終えるまでは、どれが個人か組織か分からないので、ほかのホストへは送らない
    // （送ると scope の無い相手は未指定を個人として扱う）。ready になったら、そのときの claim で同じ順に送る
    if (!currentWorkspaceReady()) { waitingFanout.push({ command, args }); return; }
    sendFanout(command, args);
  };
  // ready になったら貯めた分を送る（ready にならないまま画面を閉じたら、この関数と一緒に捨ててよい）
  onCurrentWorkspace(() => {
    if (!currentWorkspaceReady()) return;
    while (waitingFanout.length) {
      const { command, args } = waitingFanout.shift();
      sendFanout(command, args);
    }
  });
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
    setIcon: (status, icon) => { fanout('setStatusIcon', { status, icon }); return statusRequest('setStatusIcon', { status, icon }); },
    deleteSession: (sessionId, command) => request(command, { sessionId }),
    lineage: sessionId => request('lineage', { sessionId }),
    compact: sessionId => request('compactConversation', { sessionId }),
    setAutoCompaction: (sessionId, off) => request('setConversationAutoCompaction', { sessionId, off }),
    setTurnSettings: (sessionId, patch) => request('setTurnSettings', { sessionId, ...patch }),
    setMode: (sessionId, mode) => request('setMode', { sessionId, mode, reasonKey: 'menu' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    createStatus: status => { fanout('createStatus', { status }); return statusRequest('createStatus', { status }); },
    renameStatus: (from, to) => { fanout('renameStatus', { from, to }); return statusRequest('renameStatus', { from, to }); },
  };
}
