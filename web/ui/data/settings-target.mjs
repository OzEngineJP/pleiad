import { hostAccessLost } from '../../host-connection.mjs';
import { isHostId, noHost } from '../../host-ref.mjs';
import { t } from '../../i18n.mjs';
import { createStoppedSettings } from './stopped-settings.mjs';

/** 設定の読み書きと変更の知らせを受け取る出来事。ほかのホストの分は、そのホストの口からだけ取る */
const SETTINGS_EVENT_TYPES = new Set([
  'auth', 'claudeLogin', 'claudeSdk', 'compatEndpointsChanged', 'apiKeysChanged', 'secretsChanged',
  'agentAccountsChanged', 'claudeAccountsChanged', 'plusStatus', 'plusSyncStatus', 'mcpAuth',
  'cliSelection', 'chromeBrowser', 'delegationRoutingChanged', 'autoCompactionSettings',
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
  const offConnection = hostConnections.onConnection?.((id, next) => targets.get(id)?.connect(next));
  const aggregateListeners = new Set();

  const tellAggregate = () => { for (const listener of [...aggregateListeners]) listener(); };

  function make(hostId) {
    const valid = isHostId(hostId);
    let connection = valid ? hostConnections.hostConnection(hostId) : unavailableHost;
    const listeners = new Set();
    let detach;
    function listen() {
      detach?.();
      detach = listeners.size ? connection.subscribe((frame, generation) => {
        if (frame?.kind === 'ready' || frame?.kind === 'event' && SETTINGS_EVENT_TYPES.has(frame.event?.type)) {
          for (const fn of listeners) fn(frame, generation);
        }
      }) : null;
    }
    const targetHostId = valid ? hostId : null;
    const sendToHost = (command, args = {}, options) => {
      if (!targetHostId) return Promise.reject(noHost('settings'));
      if (connection === unavailableHost) hostConnections.hostConnection(hostId);
      if (hostAccessLost(connection.state)) return Promise.reject(noHost('settings'));
      return send(command, { ...args, hostId: targetHostId }, connection.state === 'cloud-stopped' ? { ...options, settingsPage: true } : options);
    };
    // 起動待ちの列に並べない送り（ログイン。web/ui/data/connections/away-login.mjs）。止まったクラウドは先に起こす
    const direct = async (command, args) => {
      await settle?.(connection);
      if (connection.state === 'cloud-stopped') throw new Error(reason?.(connection) ?? t('stopped.unavailable'));
      return sendToHost(command, args);
    };
    const pending = createStoppedSettings({
      host: valid ? connection : null,
      settle,
      send: sendToHost,
      reconnectForRetry: () => hostConnections.hostConnection(hostId),
      reason,
    });
    const request = pending.forSection('');
    pending.subscribe(tellAggregate);
    const target = {
      hostId: targetHostId,
      capabilities: () => connection.readCapabilities?.(),
      get revoked() { return connection.reason === 'revoked'; },
      removed: () => connection.removed?.(),
      retry: () => connection.retry?.(),
      wake: () => connection.wake?.('settings'),
      approve: () => connection.approve?.(),
      get name() { return connection.ready?.hostName ?? connection.ready?.name ?? targetHostId ?? ''; },
      get kind() { return connection.cloud ? 'cloud' : 'pc'; },
      get state() { return connection.state; },
      get initial() {
        const { prefs, backends, locale } = initial?.(targetHostId) ?? connection.ready ?? {};
        return { prefs, backends, locale };
      },
      request,
      direct,
      invoke: (op, args = {}, options) => request('invoke', { op, args }, options),
      subscribe(listener) {
        listeners.add(listener);
        if (listeners.size === 1) listen();
        return () => { listeners.delete(listener); if (!listeners.size) listen(); };
      },
      pending,
    };
    return { target, pending, dispose() { detach?.(); pending.dispose(); },
      connect(next) {
        if (connection === next) return;
        connection = next ?? unavailableHost;
        listen();
        pending.reconnect(next);
      } };
  }

  return {
    /** hostId の宛先の口。同じホストにはいつも同じ 1 つを返す */
    settingsTarget(hostId) {
      const key = isHostId(hostId) ? hostId : '';
      let target = targets.get(key);
      if (!target) targets.set(key, target = make(hostId));
      else if (key) target.connect(hostConnections.hostConnection(key));
      return target.target;
    },
    pendingJobs(id) { return targets.get(id)?.pending.getSnapshot().jobs ?? []; },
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
      offConnection?.();
      for (const entry of targets.values()) entry.dispose();
      targets.clear();
      aggregateListeners.clear();
    },
  };
}
