import { currentWorkspaceId, currentWorkspaceReady, hostInWorkspace, onCurrentWorkspace, workspaceClaim } from '../../current-workspace.mjs';
import { storedWorkspace } from '../../workspace-key.mjs';
import { isOwnHost, ownHostId } from '../../host-ref.mjs';

/**
 * @param {(command: string, args: object, options?: object) => Promise<any>} request
 * @param {() => { id: string, askable?: boolean, workspaces?: object[] }[]} [hostTargets] 問い合わせてよいほかのホスト（U-4-3 の状態の見出しの揃え用）
 */
export function createSidebarActions(request, hostTargets = () => []) {
  // 状態の見出しの作成・改名・アイコンは、同じワークスペースで届くほかのホストにも同じ操作を送る（改名の記録も各ホストに残る）。
  // 届かないホストは後から statuses.renames と突き合わせて揃える（web/status-rename-repair.mjs）。手元の結果は待たせない。
  // 送る操作には、いま見ているワークスペース（workspaceId。個人は null）をはっきり添える: scope の無い PC 同士の接続は、
  // 受け側が今選んでいるワークスペースではなく、この値に従って書く（受け側が別のワークスペースを選んでいても混ざらない）
  // The fanout goes to the workspace the local write really went to (the server answers it), not to the one the
  // screen shows when the queue is flushed: a switch in another window meanwhile must not move it.
  const sendFanout = (command, args, workspaceId) => {
    const claim = workspaceId === undefined ? workspaceClaim() : { workspaceId };
    for (const target of hostTargets() ?? []) {
      if (!target?.id || isOwnHost(target.id) || target.askable === false || !hostInWorkspace(target, storedWorkspace(claim.workspaceId))) continue;
      request(command, { ...args, ...claim, hostId: target.id }).catch(() => {});
    }
  };
  // Fanout waits here while the workspace list is still loading, in the order the local writes were issued.
  const waitingFanout = [];
  let flushing = false;
  const flush = async () => {
    if (flushing) return;
    flushing = true;
    try {
      while (waitingFanout.length) {
        if (!currentWorkspaceReady()) return;
        const { command, args, written } = waitingFanout[0];
        const settled = await written.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
        if (!currentWorkspaceReady()) return;
        waitingFanout.shift();
        // 手元で失敗した・書いた場所が答えに無い操作は、別のワークスペースへ送らない（送り先が分からないため捨てる）
        if (!settled.ok || settled.value === null || typeof settled.value !== 'object' || !Object.hasOwn(settled.value, 'workspaceId')) {
          console.warn('状態の見出しの fanout を捨てた: 手元の書き込みの結果に workspaceId が無い', command, settled.ok ? settled.value : settled.error);
          continue;
        }
        sendFanout(command, args, settled.value.workspaceId);
      }
    } finally {
      flushing = false;
    }
  };
  // The local write is issued now (in call order); its answer names the workspace its fanout goes to.
  const fanout = (command, args, local) => {
    const written = local();
    // Ready with nothing waiting: the claim is exactly the workspace the local write goes to, so send now.
    if (currentWorkspaceReady() && !waitingFanout.length && !flushing) {
      sendFanout(command, args, workspaceClaim().workspaceId);
      return written;
    }
    waitingFanout.push({ command, args, written });
    if (currentWorkspaceReady()) void flush();
    return written;
  };
  onCurrentWorkspace(() => {
    if (currentWorkspaceReady()) void flush();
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
    setIcon: (status, icon) => fanout('setStatusIcon', { status, icon }, () => statusRequest('setStatusIcon', { status, icon })),
    // 削除メニューを持つのは手元の一覧の行だけ。開いている会話の古い宛先を使わない。
    deleteSession: async (sessionId, command) => request(command, { sessionId, hostId: ownHostId() }),
    lineage: sessionId => request('lineage', { sessionId }),
    compact: sessionId => request('compactConversation', { sessionId }),
    setAutoCompaction: (sessionId, off) => request('setConversationAutoCompaction', { sessionId, off }),
    setTurnSettings: (sessionId, patch) => request('setTurnSettings', { sessionId, ...patch }),
    setMode: (sessionId, mode) => request('setMode', { sessionId, mode, reasonKey: 'menu' }),
    changes: sessionId => request('sessionChanges', { sessionId }),
    createStatus: status => fanout('createStatus', { status }, () => statusRequest('createStatus', { status })),
    renameStatus: (from, to) => fanout('renameStatus', { from, to }, () => statusRequest('renameStatus', { from, to })),
  };
}
