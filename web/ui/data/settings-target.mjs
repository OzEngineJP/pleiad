import { hostAccessLost } from '../../host-connection.mjs';
import { isHostId, noHost } from '../../host-ref.mjs';
import { createStoppedSettings } from './stopped-settings.mjs';

/** 設定の読み書きと変更の知らせを受け取る出来事。ほかのホストの分は、そのホストの口からだけ取る */
const SETTINGS_EVENT_TYPES = new Set([
  'auth', 'claudeLogin', 'claudeSdk', 'compatEndpointsChanged', 'apiKeysChanged', 'secretsChanged',
  'agentAccountsChanged', 'claudeAccountsChanged', 'plusStatus', 'plusSyncStatus', 'mcpAuth',
  'chromeBrowser', 'delegationRoutingChanged', 'autoCompactionSettings',
  'remoteStatus', 'remotePairing', 'notifyStatus', 'prefs', 'settingsChanged', 'botEnablementChanged',
]);

const unavailableHost = {
  state: 'connecting', cloud: false, ready: null,
  onState: () => () => {},
  subscribe: () => () => {},
};

/**
 * ホスト 1 つにつき 1 つの、設定の宛先の口。request / invoke / subscribe / pending は全部同じ hostId を通す。
 * hostId が分からない口も作れるが、読み書きは NO_HOST で失敗する（手元へ倒さない）。
 */
export function createSettingsTargets({ hostConnections, send, settle, reason, initial = undefined }) {
  const targets = new Map();
  const aggregateListeners = new Set();

  const tellAggregate = () => { for (const listener of [...aggregateListeners]) listener(); };

  function make(hostId) {
    const valid = isHostId(hostId);
    const connection = valid ? hostConnections.hostConnection(hostId) : unavailableHost;
    const targetHostId = valid ? hostId : null;
    const sendToHost = (command, args = {}, options) => {
      if (!targetHostId) return Promise.reject(noHost('settings'));
      if (hostAccessLost(connection.state)) return Promise.reject(noHost('settings'));
      return send(command, { ...args, hostId: targetHostId }, options);
    };
    const pending = createStoppedSettings({
      host: valid ? connection : null,
      settle,
      send: sendToHost,
      reason,
    });
    const request = pending.forSection('');
    pending.subscribe(tellAggregate);
    return {
      hostId: targetHostId,
      get name() { return connection.ready?.hostName ?? connection.ready?.name ?? targetHostId ?? ''; },
      get kind() { return connection.cloud ? 'cloud' : 'pc'; },
      get state() { return connection.state; },
      get initial() {
        const { prefs, backends, locale } = initial?.(targetHostId) ?? connection.ready ?? {};
        return { prefs, backends, locale };
      },
      request,
      invoke: (op, args = {}, options) => request('invoke', { op, args }, options),
      subscribe(listener) {
        return connection.subscribe((frame, generation) => {
          if (frame?.kind === 'ready') { listener(frame, generation); return; }
          if (frame?.kind !== 'event' || !SETTINGS_EVENT_TYPES.has(frame.event?.type)) return;
          listener(frame, generation);
        });
      },
      pending,
    };
  }

  return {
    /** hostId の宛先の口。同じホストにはいつも同じ 1 つを返す */
    settingsTarget(hostId) {
      const key = isHostId(hostId) ? hostId : '';
      let target = targets.get(key);
      if (!target) targets.set(key, target = make(hostId));
      return target;
    },
    /** 全ホストの保存待ちの数。エラーで残っているものも、再試行できる限り待ちとして数える */
    pendingCounts() {
      const byHost = {};
      let total = 0;
      for (const [key, target] of targets) {
        const count = target.pending.getSnapshot().jobs.length;
        if (!count) continue;
        byHost[key] = count;
        total += count;
      }
      return { total, byHost };
    },
    subscribePending(listener) {
      aggregateListeners.add(listener);
      return () => aggregateListeners.delete(listener);
    },
    dispose() {
      for (const target of targets.values()) target.pending.dispose();
      targets.clear();
      aggregateListeners.clear();
    },
  };
}
