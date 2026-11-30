/**
 * Host operations shared by the settings pages and the application startup.
 * @param {ReturnType<typeof import('./transport.mjs').createTransport>['request']} request
 */
export function createSettingsOperations(request) {
  const invoke = (op, args = {}) => request('invoke', { op, args });
  return {
    invoke,
    setPreference: (key, value) => request('setPref', { key, value }),
    setAutoCompaction: settings => request('setAutoCompaction', { settings }),
    authStatus: (backend, probe = false) => request('authStatus', { backend, ...(probe ? { probe } : {}) }),
    authLogin: args => request('authLogin', args),
    authSubmit: args => request('authSubmit', args),
    authCancel: backend => request('authCancel', { backend }),
    authLogout: args => request('authLogout', args),
    installClaudeSdk: args => request('claudeSdkInstall', args),
    defaultEndpoint: (agent, target) => request('compatEndpointDefault', { agent, ...target }),
    chatGptConnection: (action, args = {}) => request('chatGptConnection', { action, ...args }, {
      timeoutMs: action === 'login' ? 1220000 : 60000,
    }),
    plusStatus: (refresh = false) => request('plusStatus', refresh ? { refresh } : {}),
    plusLogin: () => request('plusLogin'),
    remoteStatus: () => request('remoteStatus'),
    startPairing: () => request('remotePairingStart'),
    cancelPairing: () => request('remotePairingCancel'),
    answerPairing: (id, accept) => request(accept ? 'remotePairingApprove' : 'remotePairingDeny', { id }),
    revokeDevice: id => request('remoteRevoke', { id }),
    onboardingStatus: () => request('onboardingStatus'),
    markOnboardingSeen: () => request('onboardingSeen'),
    completeSetup: args => request('completeSetup', args),
    notificationStatus: () => request('notifyStatus'),
    setPcNotifications: patch => request('setNotifyPc', patch),
    setDeviceNotifications: (id, muted) => request('setNotifyDevice', { id, muted }),
  };
}
