// 別のホストの登録と使用量。手元の設定画面の状態（編集中の名前・ログインの途中など）は共有しない。
import { CLAUDE_ACCOUNTS_KEY, composerAccount, connectionRequests } from './account-utils.mjs';
import { connectionView } from './agent-connections.mjs';
import { createUsageSource } from './usage-source.mjs';
import { isHostId, isOwnHost } from './host-ref.mjs';
import { t } from './i18n.mjs';

export function createHostAccounts({ local, hostConnections, agents, onChange, repaint, openSettings }) {
  const hosts = new Map();
  function create(hostId, connection) {
    // 表示のための読み取りでは、起動を伴う送信処理を通らない。
    const allowed = () => connection.state === 'ready' && connection.ready?.browserAccess !== 'conversation'
      && (connection.kind !== 'peer' || connection.ready?.browserAccess === 'remote');
    // この口で読めた控えだけを停止中も残す。再接続したら権限を確かめ直す。
    const cached = () => connection.state === 'cloud-stopped' && connection.cloud;
    const read = async (name, args) => {
      if (!allowed()) throw new Error('unavailable');
      // 接続が宛先を決めるので、ルーターと同じく hostId は相手へ渡さない。
      const payload = { ...args };
      delete payload.hostId;
      return connection.command(name, payload);
    };
    const connections = connectionRequests(read, () => false, () => hostId);
    const { claude, accounts, endpoints } = connections;
    const endpointInfo = () => endpoints.cache.get('endpoints');
    const compatEndpoints = {
      load: async () => (await endpoints.get('endpoints'))?.endpoints ?? [],
      list: bid => (endpointInfo()?.endpoints ?? []).filter(e => e.agent === bid),
      get: id => endpointInfo()?.endpoints?.find(e => e.id === id),
    };
    const capsOf = bid => agents().capsOn(hostId, bid);
    const getBackends = () => agents().listOn(hostId) ?? [];
    let active = false;
    const usageSource = createUsageSource(async (name, args) => {
      if (!active) throw new Error('inactive');
      return read(name, args);
    }, { visible: () => active && allowed() && !globalThis.document?.hidden });
    usageSource.onResult(() => { if (active) repaint(); });
    const view = connectionView({
      capsOf, compatEndpoints, usageSource,
      openAgentConns: openSettings && (id => openSettings('connections', ['agents', id], { hostId })),
      state: { get backends() { return getBackends(); }, auth: { get: bid => agents().authOn(hostId, bid) } },
      claudeAccounts: { load: () => claude.get(CLAUDE_ACCOUNTS_KEY), list: () => claude.cache.get(CLAUDE_ACCOUNTS_KEY)?.accounts ?? [] },
      agentAccounts: { load: bid => accounts.get(bid), list: bid => accounts.cache.get(bid) ?? [] },
      connIsDefault(bid, kind, id = '') {
        const ep = endpointInfo()?.defaults?.[bid];
        if (ep && compatEndpoints.get(ep)) return kind === 'endpoint' && id === ep;
        const account = composerAccount({ backend: bid, prefs: agents().prefsOn(hostId), kind: capsOf(bid).accounts });
        if (account && view.accountList(bid).some(a => a.id === account)) return kind === 'account' && id === account;
        return kind === 'cli';
      },
    });
    const hasAccounts = bid => capsOf(bid).accounts === 'token'
      ? Array.isArray(claude.cache.get(CLAUDE_ACCOUNTS_KEY)?.accounts) : accounts.cache.has(bid);
    const hasEndpoints = () => Array.isArray(endpointInfo()?.endpoints);
    return {
      hostId, ...view, connections, compatEndpoints, usageSource, getBackends, capsOf, hasAccounts, hasEndpoints,
      allowed, cached, connection,
      accountName(bid, id) {
        const rows = view.accountList(bid);
        return id ? rows.find(a => a.id === id)?.name : rows.length ? t('conn.cliLogin') : '';
      },
      get active() { return active; },
      activate(value) { active = value; usageSource.resume(); },
      changed(ev) {
        if (ev.type === 'usageChanged') {
          if (active) void (ev.backend ? usageSource.refreshKnown(ev.backend) : usageSource.reload()).catch(() => {});
          return;
        }
        if (ev.type === 'claudeAccountsChanged') claude.invalidate();
        else if (ev.type === 'agentAccountsChanged') accounts.invalidate(ev.backend);
        else if (ev.type === 'compatEndpointsChanged') endpoints.invalidate();
        else return;
        if (active) onChange();
      },
    };
  }
  function forget(hostId) {
    const old = hosts.get(hostId);
    if (!old) return;
    hosts.delete(hostId);
    old.usageSource.dispose();
    if (old.active) onChange();
  }
  return {
    of(hostId) {
      if (isOwnHost(hostId)) return local;
      // 初回のクラウドにはまだ実 ID がない。表示のために口を張らない。
      if (!isHostId(hostId)) return null;
      const state = hostConnections.hostStateIfOpen(hostId);
      let entry = hosts.get(hostId);
      if (state === 'cloud-stopped' && entry?.cached()) return entry;
      if (state !== 'ready') return null;
      const connection = hostConnections.hostConnection(hostId);
      if (entry?.connection !== connection) {
        entry?.usageSource.dispose();
        entry = create(hostId, connection);
        hosts.set(hostId, entry);
      }
      return entry.allowed() ? entry : null;
    },
    forget,
    changed(hostId, event) { hosts.get(hostId)?.changed(event); },
  };
}
