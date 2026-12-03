/** Create the operations shared by the Channels body and sidebar. */
export function createChannelActions(request) {
  const invoke = (op, args = {}) => request('invoke', { op, args });
  const routing = {
    recheckEndpoint: id => request('compatEndpointRecheck', { id }),
    loadEfforts: args => request('efforts', args),
  };
  return {
    invoke,
    routing,
    requestAttachment: request,
    loadModes: backend => request('modes', { backend }),
    loadModels: args => request('models', args),
    loadSkills: (cwd, backend) => request('slashSkills', { cwd: cwd || undefined, ...(backend ? { backend } : {}) }),
    runShell: args => request('runShell', args),
    suggestTitle: sessionId => request('suggestTitle', { sessionId }),
    watchSession: args => request('watchSession', { slot: 'thread', ...args }),
    loadToolSession: sessionId => request('loadSession', { sessionId, live: true }),
    setThreadStatus: ({ channelId, threadId }, status) => invoke('channels.setThreadStatus', { channelId, threadId, status }),
    loadThreadIndex: () => invoke('channels.threads', { all: true }),
    organizeThreads: args => invoke('channels.organizeThreads', args),
    reportPresence: (visible, sessionId, shownAt) => request('presence', { slot: 'channel', visible, sessionId, shownAt }),
    async scheduleEnvironment(hostZone) {
      const status = await request('remoteStatus').catch(() => null);
      const resident = status?.resident;
      return { persistent: !resident?.available || Boolean(status?.enabled && resident.keepRunning), hostZone };
    },
  };
}
