import { ownHostId } from '../../host-ref.mjs';
/** Create the operations shared by the Channels body and sidebar. */
export function createChannelActions(request, { hostId, zoneFor, pageSize } = {}) {
  // 手元の面（null）も宛先を明示する。添付の sessionId はチャンネルの ID で、別のホストの会話と重なりうる。
  const bound = hostId !== undefined;
  const hostNow = typeof hostId === 'function' ? hostId : () => hostId;
  // 宛先は外側の hostId。ルーターが送る前に外すので、サーバーの操作の入力には残らない
  const withHost = (args = {}, explicit) => {
    if (!bound && explicit === undefined) return args;
    const at = explicit === undefined ? hostNow() : explicit;
    return { ...args, hostId: at ?? ownHostId() };
  };
  const requestOnHost = (command, args, options) => request(command, withHost(args), options);
  // extra: 操作の入力ではなく、送り先の接続に渡す外側の欄（状態の操作の workspaceId。core/remote/browser-workspace.mjs の resolveStatusWorkspace）
  const invokeOn = (at, op, args = {}, extra = {}, options) => request('invoke', withHost({ ...extra, op, args }, at), options);
  const invoke = (op, args, extra, options) => invokeOn(undefined, op, args, extra, options);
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
    listDirs: path => request('listDirs', withHost({ path })),
    // チャンネルの設定の「最近」（ほかのホストの分。自分のホストの会話は画面が持っている）
    async listSessions() {
      // 範囲の指定は delta のときだけ効く。since を付けず、毎回先頭から読む。古いホストは配列を返す。
      const range = pageSize ? { paged: true, window: pageSize() } : { listed: true };
      const reply = await request('listSessions', withHost({ delta: true, ...range }), { bulk: true });
      return Array.isArray(reply) ? reply : reply.rows;
    },
    suggestTitle: sessionId => request('suggestTitle', withHost({ sessionId })),
    watchSession: args => request('watchSession', withHost({ slot: 'thread', ...args })),
    // スレッドの作業ログ（web/channels/thread-tools.mjs）。2 回目からは続き・末尾の窓だけを頼む（args）。提示の本文は使わないので印だけ（lazy）。
    // 大きい応答が WebSocket の後ろの返事（子のモーダルの読み込みなど）を待たせないよう、HTTP で受け取れる形（bulk）で頼む
    loadToolSession: (sessionId, args = {}) => request('loadSession', withHost({ sessionId, live: true, lazy: true, ...args }), { bulk: true }),
    setThreadStatus: ({ channelId, threadId, hostId }, status) => invokeOn(hostId, 'channels.setThreadStatus', { channelId, threadId, status }),
    loadThreadIndex: (offset = 0) => invokeOn(hostNow() ?? null, 'channels.threads', {
      homeOnly: true, offset, perChannel: Math.min(50, Math.ceil((globalThis.innerHeight || 720) / 40) + 2),
    }),
    organizeThreads: ({ hostId, ...args }) => invokeOn(hostId, 'channels.organizeThreads', args),
    reportPresence: (visible, sessionId, shownAt, host) => request('presence', withHost({ slot: 'channel', visible, sessionId, shownAt }, host)),
    async scheduleEnvironment(hostZone, host) {
      const target = withHost({}, host);
      const status = await request('remoteStatus', target).catch(() => null);
      if (zoneFor) hostZone = zoneFor(target.hostId, hostZone);
      const resident = status?.resident;
      return { persistent: !resident?.available || Boolean(status?.enabled), hostZone };
    },
    forHost: nextHost => createChannelActions(request, { hostId: nextHost, zoneFor, pageSize }),
  };
}
