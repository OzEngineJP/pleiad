import { t } from '../i18n.mjs';
import { notify } from '../file-actions.mjs';
import { threadHosts, workspaceScope, hostStatusText } from '../workspace-hosts.mjs';
import { plusHostState } from '../sidebar-search.mjs';
import { withStopped } from './start-host.mjs';

export function carryHosts(host, channel, source) {
  const scope = workspaceScope(host.workspace?.());
  if (scope && !scope.id) return [];
  const known = new Map((scope?.hosts ?? host.plusHosts?.() ?? []).map(h => [h.id, h]));
  const rows = withStopped(host, threadHosts(host, channel ?? {}).hosts).filter(h => scope || known.get(h.id)?.mine !== false);
  const ready = h => {
    if (h.available === false || h.permitted === false) return false;
    const remote = host.remoteHosts?.()?.[h.id];
    const listed = known.get(h.id);
    const state = host.hostStateOf?.(h.id);
    if (state) return state === 'ready';
    if (h.id === host.ownHostId?.()) return h.state === 'ready';
    return listed ? plusHostState(listed, remote) === 'ready' : remote?.online === true;
  };
  if (!rows.some(h => h.id === source && ready(h))) return [];
  return rows.filter(h => h.id !== source).map(h => {
    const available = ready(h);
    const state = available ? 'ready' : 'offline';
    return { id: h.id, name: h.name, available, state, status: hostStatusText(state, { reason: host.hostConnections?.hostReasonIfOpen?.(h.id) }) };
  });
}

export async function carryHistory(invoke, source, target, args, requestId, check) {
  let offset = 0;
  for (;;) {
    check();
    const { chunk, last } = await invoke(source, 'sessions.carry', { ...args, requestId, offset });
    check();
    const result = await invoke(target, 'sessions.carry', {
      workspaceId: args.workspaceId, ...(args.channelId ? { channelId: args.channelId } : {}), requestId, offset, chunk, last,
    });
    if (last) return result;
    offset += chunk.length;
  }
}

// 応答が届かなかった時は同じ id で再試行する。
const pending = new Map();

export function carryItems(host, row, channel = null) {
  if (row.unsent || row.deletedBot || (!channel && (row.bot || row.thread))) return [];
  const source = row.hostId || host.ownHostId?.();
  const workspaceId = workspaceScope(host.workspace?.())?.id ?? null;
  const targets = () => carryHosts(host, channel, source);
  if (!source || !targets().length) return [];
  const args = channel ? { workspaceId, channelId: channel.id, threadId: row.threadId } : { workspaceId, sessionId: row.id };
  async function select(target) {
    const key = JSON.stringify([source, target, args]);
    const job = pending.get(key) ?? { id: crypto.randomUUID() };
    if (job.running) return;
    job.running = true;
    pending.set(key, job);
    const check = () => {
      if ((workspaceScope(host.workspace?.())?.id ?? null) !== workspaceId || !targets().some(h => h.id === target && h.available)) throw new Error(t('app.notConnected'));
    };
    try {
      const made = await carryHistory(host.invokeOn, source, target, args, job.id, check);
      check();
      pending.delete(key);
      if (channel) host.openThread(channel.id, made.threadId, { hostId: target });
      else host.openSession(made.sessionId, { hostId: target });
    } catch (error) {
      job.running = false;
      notify(error.message);
    }
  }
  return [{ label: channel ? t('session.menu.carryThread') : t('session.menu.carryChat'),
    picker: () => ({ hosts: targets(), explanation: t('session.menu.carryNote'), onSelectMain: select }) }];
}
