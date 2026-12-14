import { isOwnHost } from '../../host-ref.mjs';
/** Create the operations shared by the Channels body and sidebar. */
export function createChannelActions(request, { hostId } = {}) {
  // hostId を渡して作った口は、その面を見ている間だけ有効な束縛。自分のホストの ID・null は手元（hostId を付けない）
  const bound = hostId !== undefined;
  const hostNow = typeof hostId === 'function' ? hostId : () => hostId;
  const hostFor = (explicit) => {
    const at = explicit !== undefined ? explicit : (bound ? hostNow() : null);
    return at && !isOwnHost(at) ? at : null;
  };
  // 宛先は外側の hostId。ルーターが送る前に外すので、サーバーの操作の入力には残らない
  const withHost = (args = {}, explicit) => {
    if (!bound && explicit === undefined) return args;
    const clean = { ...(args ?? {}) };
    delete clean.hostId;
    const at = hostFor(explicit);
    return at ? { ...clean, hostId: at } : clean;
  };
  const requestOnHost = (command, args, options) => request(command, withHost(args), options);
  // extra: 操作の入力ではなく、送り先の接続に渡す外側の欄（状態の操作の workspaceId。core/remote/browser-workspace.mjs の resolveStatusWorkspace）
  const invoke = (op, args = {}, extra = {}, options) => request('invoke', { ...extra, op, args }, options);
  // ほかのホストの操作（U-4-3）。ルーターが外側の hostId で振り分け、送る前に外す（web/host-router.mjs）。自分のホストの ID・空は今の口
  const invokeOn = (hostId, op, args = {}, extra = {}, options) => (hostId && !isOwnHost(hostId)
    ? request('invoke', { ...extra, op, args, hostId }, options)
    : request('invoke', { ...extra, op, args }, options));
  const routing = {
    recheckEndpoint: id => request('compatEndpointRecheck', { id }),
    loadEfforts: args => request('efforts', withHost(args)),
  };
  return {
    invoke,
    invokeOn,
    routing,
    requestAttachment: requestOnHost,
    loadModes: backend => request('modes', withHost({ backend })),
    loadModels: args => request('models', withHost(args)),
    loadSkills: (cwd, backend) => request('slashSkills', withHost({ cwd: cwd || undefined, ...(backend ? { backend } : {}) })),
    runShell: args => request('runShell', withHost(args)),
    suggestTitle: sessionId => request('suggestTitle', withHost({ sessionId })),
    watchSession: args => request('watchSession', withHost({ slot: 'thread', ...args })),
    // スレッドの作業ログ（web/channels/thread-tools.mjs）。2 回目からは続き・末尾の窓だけを頼む（args）。提示の本文は使わないので印だけ（lazy）。
    // 大きい応答が WebSocket の後ろの返事（子のモーダルの読み込みなど）を待たせないよう、HTTP で受け取れる形（bulk）で頼む
    loadToolSession: (sessionId, args = {}) => request('loadSession', withHost({ sessionId, live: true, lazy: true, ...args }), { bulk: true }),
    setThreadStatus: ({ channelId, threadId, hostId }, status) => invokeOn(hostId, 'channels.setThreadStatus', { channelId, threadId, status }),
    loadThreadIndex: () => invoke('channels.threads', { all: true }),
    organizeThreads: ({ hostId, ...args }) => invokeOn(hostId, 'channels.organizeThreads', args),
    reportPresence: (visible, sessionId, shownAt, host) => request('presence', withHost({ slot: 'channel', visible, sessionId, shownAt }, host)),
    async scheduleEnvironment(hostZone, host) {
      const status = await request('remoteStatus', withHost({}, host)).catch(() => null);
      const resident = status?.resident;
      return { persistent: !resident?.available || Boolean(status?.enabled), hostZone };
    },
    forHost: nextHost => createChannelActions(request, { hostId: nextHost }),
  };
}
