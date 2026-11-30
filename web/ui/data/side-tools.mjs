/** Host operations used by the conversation panels. The caller supplies the
 * current connection and records successful control changes for this device.
 * @param {{ request: (command: string, args?: Record<string, any>, options?: { timeoutMs?: number; bulk?: boolean }) => Promise<any>, deviceOperating?: Set<string> }} options
 */
export function createSideToolOperations({ request, deviceOperating }) {
  const call = (command) => (args) => request(command, args);
  const invoke = (op) => (args) => request('invoke', { op, args });
  const files = {
    resolve: call('resolvePath'),
    open: (command, args) => request(command, args),
    // The existing file page router owns path resolution and tab URLs.
    pageRequest: (command, args) => request(command, args),
  };
  const browser = {
    openPage: call('pageOpen'),
    watchPage: call('pageWatch'),
    resolvePage: call('pageResolve'),
    pageResult: call('pageResult'),
    resolvePath: files.resolve,
    watchSession: call('watchSession'),
    navigate: call('chromeNavigate'),
    pinWindow: call('chromePinWindow'),
    address: call('chromeAddress'),
    status: call('chromeStatus'),
    environment: call('pageEnv'),
    cancelDownload: invoke('browser.cancelDownload'),
    listProfiles: invoke('browser.listProfiles'),
    useProfile: invoke('browser.useProfile'),
    startScreencast: call('browserScreencast'),
    stopScreencast: call('browserScreencastStop'),
    acknowledgeScreencast: call('browserScreencastAck'),
    inputScreencast: call('browserScreencastInput'),
    async takeOver(args) {
      const result = await request('chromeTakeOver', args);
      if (args.by === 'device') deviceOperating?.add(args.sessionId);
      return result;
    },
    async resume(args) {
      const result = await request('chromeResume', args);
      deviceOperating?.delete(args.sessionId);
      return result;
    },
  };
  return {
    browser, files,
    git: (command, args) => request(command, args, { timeoutMs: 30_000 }),
    visualizationToken: async (origins) => (await request('vizOnce', { origins }))?.token ?? null,
    context: {
      load: call('sessionContext'),
      backends: call('backends'),
      nativeInstructions: call('nativeInstructions'),
      findings: call('contextFindings'),
      settings: call('contextSettings'),
      scopes: call('contextScopes'),
      saveSetting: call('setContextSettings'),
      agentMcp: call('agentMcp'),
      hooks: call('sessionHooks'),
      diff: call('contextDiff'),
      refresh: call('refreshContext'),
      setMcp: call('setSessionMcp'),
      startMcpAuth: call('mcpAuthStart'),
      // The shared hooks settings sheet still uses the legacy request contract.
      hookRequest: (command, args) => request(command, args),
    },
    worktrees: {
      keep: (id, kept) => request('worktreeKeep', { id, kept }),
      archive: (row) => request('worktreeArchive', { id: row.id }),
      restore: (sessionId, ref) => request('worktreeRestore', { ...(sessionId ? { sessionId } : {}), ref }),
    },
  };
}
