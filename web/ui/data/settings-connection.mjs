import { gateKind, usableReport } from '../../agent-usable.mjs';
import { blockedPreviewOrigins, onBlockedPreviewOrigins } from '../../preview-confirm.mjs';
import { createSettingsOperations } from '../../settings-operations.mjs';
import { CLAUDE_ACCOUNTS_KEY, connectionRequests } from '../../account-utils.mjs';
import { createSettingsTargets } from './settings-target.mjs';

const hostChanged = () => Object.assign(new Error(''), { code: 'SETTINGS_HOST_CHANGED', commandRejected: true });

/**
 * App-lifetime operations. The session data layer remains the owner of account
 * caches, and the transport remains the owner of the connection generation.
 * 設定の読み書きは、選んでいるホスト 1 つの settingsTarget から取る。返事が届く前にホストが替わっていたら、
 * 画面へは反映しない（保存そのものは続く）。
 * @param {{
 *   transport: Pick<ReturnType<typeof import('../../transport.mjs').createTransport>, 'request' | 'subscribe'>,
 *   accounts: ReturnType<typeof import('../../session-store.mjs').createSessionStore>['connections'],
 *   navigate: (route: import('../frame/types').AppRoute) => void | Promise<unknown>,
 *   hostConnections: { hostConnection: Function },
 *   ownHostId: () => string | null,
 *   cloud?: { settle: Function, reason: Function, subscribe: Function },
 *   initial?: Function,
 * }} options
 */
export function createSettingsConnection({ transport, accounts, navigate, hostConnections, ownHostId, cloud, initial }) {
  const targets = createSettingsTargets({ hostConnections, send: transport.request, initial,
    settle: cloud?.settle, reason: cloud?.reason });
  let selection = 0;
  let chosenHostId;
  const selectedTarget = () => targets.settingsTarget(chosenHostId === undefined ? ownHostId() : chosenHostId);
  async function selected(read) {
    attach();
    const target = selectedTarget();
    const version = selection;
    try {
      return await read(target);
    } finally {
      if (version !== selection || target !== selectedTarget()) throw hostChanged();
    }
  }
  const requestFor = section => (...args) => selected(target => target.pending.forSection(section)(...args));
  let activeAccounts;
  const operations = createSettingsOperations(requestFor(''));
  const notifications = createSettingsOperations(requestFor('notify'));
  /** @type {Set<(event: any, generation: number) => void>} */
  const listeners = new Set();
  const frames = new Set();
  const stoppedListeners = new Set();
  let subscribedTarget = null;
  let unsubscribeTarget = null;

  function handleFrame(frame, generation) {
    for (const listener of frames) listener(frame, generation);
    if (frame.kind !== 'event') return;
    const event = frame.event;
    if (event.type === 'claudeAccountsChanged') activeAccounts.claude.invalidate();
    if (event.type === 'agentAccountsChanged') activeAccounts.accounts.invalidate(event.backend);
    if (event.type === 'compatEndpointsChanged') activeAccounts.endpoints.invalidate();
    for (const listener of listeners) listener(event, generation);
  }

  function attach() {
    const target = selectedTarget();
    if (target === subscribedTarget) return;
    unsubscribeTarget?.();
    selection++;
    subscribedTarget = target;
    // 画面の既定だけは会話と同じ控えを使い、別のホストは選び直すたびに読み直す。
    activeAccounts = target.hostId && target.hostId === ownHostId() ? accounts
      : connectionRequests(target.request, () => false, () => target.hostId);
    unsubscribeTarget = target.subscribe((frame, generation) => {
      if (target === subscribedTarget && frame.kind !== 'ready') handleFrame(frame, generation);
    });
  }

  // hello 前は自分の hostId が分からない。ready だけは画面の口で見て、分かった時点でそのホストの宛先の口へ移る
  const bootstrap = transport.subscribe((frame, generation) => {
    if (frame.kind !== 'ready') return;
    accounts.claude.invalidate();
    accounts.accounts.invalidate();
    accounts.endpoints.invalidate();
    attach();
    if (subscribedTarget.hostId === ownHostId()) handleFrame(frame, generation);
  });
  attach();

  const tellStopped = () => { for (const listener of [...stoppedListeners]) listener(); };
  const offStatus = cloud?.subscribe(() => { attach(); subscribedTarget.pending.sync(); });
  const offAggregate = targets.subscribePending(tellStopped);
  const stopped = {
    forSection: section => requestFor(section),
    refresh: section => selectedTarget().pending.refresh(section),
    sync: () => selectedTarget().pending.sync(),
    waiting: () => selectedTarget().pending.waiting(),
    getSnapshot: () => selectedTarget().pending.getSnapshot(),
    subscribe(listener) { stoppedListeners.add(listener); return () => stoppedListeners.delete(listener); },
  };

  return {
    stopped, requestFor,
    settingsTarget: targets.settingsTarget,
    subscribeFrames(listener) { frames.add(listener); return () => frames.delete(listener); },
    /** 引数を省くと画面の既定に戻る。 */
    chooseHost(hostId) {
      chosenHostId = hostId;
      attach();
      tellStopped();
    },
    target: () => selectedTarget(),
    pendingJobs: targets.pendingJobs,
    pendingCounts: targets.pendingCounts,
    subscribePending: targets.subscribePending,
    operations: {
      ...operations,
      notificationStatus: notifications.notificationStatus,
      setPcNotifications: notifications.setPcNotifications,
      setDeviceNotifications: notifications.setDeviceNotifications,
      setPreference: (key, value) => requestFor(key === 'locale' ? 'appearance' : 'input')('setPref', { key, value }),
    },
    /** 設定のページを開く。page は 'ページ' か 'ページ/タブ'、path はその後ろの道筋（エージェントの ID など） */
    openSettings(page = 'connections', path = [], { hostId = undefined } = {}) {
      return navigate({ area: 'settings', ...(hostId && { hostId }), path: [...page.split('/'), ...path] });
    },
    listClaudeAccounts: (options = {}) => selected(() => activeAccounts.claude.get(CLAUDE_ACCOUNTS_KEY, options)),
    listAgentAccounts: (backend, options = {}) => selected(() => activeAccounts.accounts.get(backend, options)),
    listEndpoints: (options = {}) => selected(() => activeAccounts.endpoints.get('endpoints', options)),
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
      attach();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      unsubscribeTarget?.();
      bootstrap();
      offStatus?.();
      offAggregate();
      targets.dispose();
      frames.clear();
      listeners.clear();
      stoppedListeners.clear();
    },
  };
}
