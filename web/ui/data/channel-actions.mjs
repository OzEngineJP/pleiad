/** Create the operations shared by the Channels body and sidebar. */
export function createChannelActions(request) {
  // extra: 操作の入力ではなく、送り先の接続に渡す外側の欄（状態の操作の workspaceId。core/remote/browser-workspace.mjs の resolveStatusWorkspace）
  const invoke = (op, args = {}, extra = {}) => request('invoke', { ...extra, op, args });
  // ほかのホストの操作（U-4-3）。ルーターが外側の hostId で振り分け、送る前に外す（web/host-router.mjs）。'local' は今の口
  const invokeOn = (hostId, op, args = {}, extra = {}) => (hostId && hostId !== 'local'
    ? request('invoke', { ...extra, op, args, hostId })
    : request('invoke', { ...extra, op, args }));
  const routing = {
    recheckEndpoint: id => request('compatEndpointRecheck', { id }),
    loadEfforts: args => request('efforts', args),
  };
  return {
    invoke,
    invokeOn,
    routing,
    requestAttachment: request,
    loadModes: backend => request('modes', { backend }),
    loadModels: args => request('models', args),
    loadSkills: (cwd, backend) => request('slashSkills', { cwd: cwd || undefined, ...(backend ? { backend } : {}) }),
    runShell: args => request('runShell', args),
    suggestTitle: sessionId => request('suggestTitle', { sessionId }),
    watchSession: args => request('watchSession', { slot: 'thread', ...args }),
    // スレッドの作業ログ（web/channels/thread-tools.mjs）。2 回目からは続き・末尾の窓だけを頼む（args）。提示の本文は使わないので印だけ（lazy）。
    // 大きい応答が WebSocket の後ろの返事（子のモーダルの読み込みなど）を待たせないよう、HTTP で受け取れる形（bulk）で頼む
    loadToolSession: (sessionId, args = {}) => request('loadSession', { sessionId, live: true, lazy: true, ...args }, { bulk: true }),
    setThreadStatus: ({ channelId, threadId, hostId }, status) => invokeOn(hostId, 'channels.setThreadStatus', { channelId, threadId, status }),
    loadThreadIndex: () => invoke('channels.threads', { all: true }),
    organizeThreads: ({ hostId, ...args }) => invokeOn(hostId, 'channels.organizeThreads', args),
    reportPresence: (visible, sessionId, shownAt) => request('presence', { slot: 'channel', visible, sessionId, shownAt }),
    async scheduleEnvironment(hostZone) {
      const status = await request('remoteStatus').catch(() => null);
      const resident = status?.resident;
      return { persistent: !resident?.available || Boolean(status?.enabled), hostZone };
    },
  };
}
