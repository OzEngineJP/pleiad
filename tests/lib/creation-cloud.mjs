import { createHostConnections } from '../../web/host-connection.mjs';
import { createBotEnablement } from '../../web/bot-enablement.mjs';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { workspaceHostsFromPlus } from '../../web/workspace-hosts.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';

// 偽のホスト ID（HostId の形 [a-z2-7]{26}）
export const CLOUD_ID = 'cloudzzzzzzzzzzzzzzsuqzjlw';

// wake が返った後、別の通知で ready になるクラウド。確定前の起動と、ready より早い問い合わせも記録する。
export function creationCloud(kind, { fresh = false } = {}) {
  const current = kind === 'organization' ? 'org' : null;
  const off = watchCurrentWorkspace({ getState: () => ({ current, status: 'ready' }) });
  const events = [];
  const listeners = new Set();
  const hostListeners = new Set();
  const row = { id: fresh ? 'cloud:new' : CLOUD_ID, kind: 'cloud', name: 'Agent', status: 'offline', workspaces: [{ tenantId: 'org' }] };
  const plus = {
    status: { state: 'cloud-stopped', host: row, freshCloud: fresh, tenant: { id: current, kind }, cloudEnabled: true },
    hosts: [row],
    request: async () => ({}),
    subscribeHosts(fn) { hostListeners.add(fn); return () => hostListeners.delete(fn); },
    subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async wakeCloud() { events.push('wake'); publish('cloud-starting'); },
  };
  function publish(state) {
    plus.status.state = state;
    for (const fn of listeners) fn(plus.status);
  }
  // 土台のクラウドがこの画面を配ったホスト（手元）。実 ID の行として出る
  const previousOwn = ownHostIdOrNull();
  setOwnHostSource(() => row.id);
  const connections = createHostConnections({ localHostId: () => row.id, local: plus, plus });
  async function invoke(op) {
    if (['bots.enabled', 'bots.create', 'channels.create'].includes(op)) events.push(op);
    if (op === 'bots.enabled') return { value: true };
    if (op === 'bots.list') return { bots: [] };
    if (op === 'channels.list') return { channels: [] };
    return { id: 'created', dmChannelId: 'dm2' };
  }
  return {
    host: {
      plusHost: plus, hostConnections: connections, ownHostId: () => row.id, defaultHost: () => row.id,
      hostStateOf: id => connections.hostConnection(id).state,
      workspace: () => current && workspaceHostsFromPlus({ workspaceId: current, hosts: plus.hosts, localId: row.id }),
      botEnablement: createBotEnablement(invoke), invoke, invokeOn: (_id, op) => invoke(op),
    },
    events,
    ready() {
      events.push('ready');
      row.id = CLOUD_ID;
      plus.status.freshCloud = false;
      publish('ready');
      if (fresh) for (const fn of hostListeners) fn(plus.hosts);
    },
    dispose() { setOwnHostSource(() => previousOwn ?? ''); connections.closeAll(); off(); watchCurrentWorkspace(null)(); },
  };
}
