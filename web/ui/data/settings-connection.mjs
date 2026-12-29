import { createStoppedSettings } from './stopped-settings.mjs';
import { gateKind, usableReport } from '../../agent-usable.mjs';
import { blockedPreviewOrigins, onBlockedPreviewOrigins } from '../../preview-confirm.mjs';
import { createSettingsOperations } from '../../settings-operations.mjs';
import { CLAUDE_ACCOUNTS_KEY } from '../../account-utils.mjs';

const eventTypes = new Set([
  'auth', 'claudeLogin', 'claudeSdk', 'compatEndpointsChanged', 'apiKeysChanged', 'secretsChanged',
  'agentAccountsChanged', 'claudeAccountsChanged', 'plusStatus', 'plusSyncStatus', 'mcpAuth',
  'remoteStatus', 'remotePairing', 'notifyStatus', 'prefs', 'settingsChanged',
]);

/**
 * App-lifetime operations. The session data layer remains the owner of account
 * caches, and the transport remains the owner of the connection generation.
 * @param {{
 *   transport: Pick<ReturnType<typeof import('../../transport.mjs').createTransport>, 'request' | 'subscribe'>,
 *   accounts: ReturnType<typeof import('../../session-store.mjs').createSessionStore>['connections'],
 *   cloud?: { current: Function, settle: Function, subscribe: Function } | null,
 *   navigate: (route: import('../frame/types').AppRoute) => void | Promise<unknown>,
 * }} options
 */
export function createSettingsConnection({ transport, accounts, navigate, cloud = null }) {
  const stopped = cloud && createStoppedSettings({ ...cloud, send: transport.request });
  const off = stopped && cloud.subscribe(stopped.sync);
  const requestFor = section => stopped?.forSection(section) ?? transport.request;
  const operations = createSettingsOperations(requestFor(''));
  const notifications = createSettingsOperations(requestFor('notify'));
  /** @type {Set<(event: any, generation: number) => void>} */
  const listeners = new Set();
  const unsubscribe = transport.subscribe((frame, generation) => {
    if (frame.kind === 'ready') {
      stopped?.sync();
      accounts.claude.invalidate();
      accounts.accounts.invalidate();
      accounts.endpoints.invalidate();
      return;
    }
    if (frame.kind !== 'event' || !eventTypes.has(frame.event?.type)) return;
    const event = frame.event;
    if (event.type === 'claudeAccountsChanged') accounts.claude.invalidate();
    if (event.type === 'agentAccountsChanged') accounts.accounts.invalidate(event.backend);
    if (event.type === 'compatEndpointsChanged') accounts.endpoints.invalidate();
    for (const listener of listeners) listener(event, generation);
  });

  return {
    stopped, requestFor,
    operations: stopped ? {
      ...operations,
      notificationStatus: notifications.notificationStatus,
      setPcNotifications: notifications.setPcNotifications,
      setDeviceNotifications: notifications.setDeviceNotifications,
      setPreference: (key, value) => requestFor(key === 'locale' ? 'appearance' : 'input')('setPref', { key, value }),
    } : operations,
    /** 設定のページを開く。page は 'ページ' か 'ページ/タブ'、path はその後ろの道筋（エージェントの ID など） */
    openSettings(page = 'connections', path = []) {
      return navigate({ area: 'settings', path: [...page.split('/'), ...path] });
    },
    listClaudeAccounts: (options = {}) => accounts.claude.get(CLAUDE_ACCOUNTS_KEY, options),
    listAgentAccounts: (backend, options = {}) => accounts.accounts.get(backend, options),
    listEndpoints: (options = {}) => accounts.endpoints.get('endpoints', options),
    async readOnboarding({ auth, capabilities, remote }) {
      const confirmedEndpoints = accounts.endpoints.get('endpoints').then(info => {
        if (!info) return null;
        return new Set((info.endpoints ?? []).filter(endpoint => endpoint.verifiedAt).map(endpoint => endpoint.agent));
      }, () => null);
      const [status, endpoints] = await Promise.all([operations.onboardingStatus(), confirmedEndpoints]);
      const agents = status.agents.map(agent => ({ ...agent, capabilities: capabilities(agent.id) }));
      return { status, gate: gateKind({ status, report: usableReport({ agents, auth, endpoints }), remote }) };
    },
    blockedPreviewOrigins,
    onBlockedPreviewOrigins,
    openPreviewSettings: () => navigate({ area: 'settings', path: ['access', 'browser', 'confirmation'] }),
    /** @param {(event: any, generation: number) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      stopped?.dispose();
      off?.();
      unsubscribe();
      listeners.clear();
    },
  };
}
