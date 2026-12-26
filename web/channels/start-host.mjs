// チャンネル・DM へ書いた時に、新しいスレッドを始めるホスト。始めた後は替えられない（スレッドの行の hostId）。
// 選べるのは web/workspace-hosts.mjs の threadHosts（組織では共有ホストだけ）。止まっている PC は「オフライン」と出て選べない（web/workspace-hosts.mjs の pickerHosts）。
import { t } from '../i18n.mjs';
import { isOtherHost, isOwnHost } from '../host-ref.mjs';
import { channelHosts, threadHosts, workspaceScope } from '../workspace-hosts.mjs';

/** 選べるホスト。一覧の行が止まっていると知っている PC は、接続の一覧がまだ古くても選べない（止まっているクラウドは送る時に起こす） */
export function withStopped(host, hosts) {
  const rows = host.otherRows?.();
  const status = t('composer.place.status.offline');
  return hosts.map((row) => (row.available !== false && rows?.offline(row.id) && !host.hostConnections?.hostConnection(row.id)?.cloud
    ? { ...row, available: false, state: 'offline', status, tip: status } : row));
}

/** 止まっていて送れない理由。止まっているクラウドは送る時に起こすので null */
const blockedBy = (row) => (row.available !== false ? null : row.state === 'offline' ? t('ui:chat.sys.hostOffline', { host: row.name }) : row.status);

export function unshared(host, hostId) {
  const scope = workspaceScope(host.workspace?.());
  if (!scope?.id || !scope.hosts) return null;
  const id = hostId || host.ownHostId?.();
  if (!id || (id === host.ownHostId?.() && scope.localAccepts)) return null;
  const shared = scope.hosts.find(h => h.id === id)?.workspaces?.some(w => w.shared && w.tenantId?.toLowerCase() === scope.id.toLowerCase());
  return shared ? null : t('session.menu.carryUnshared');
}

/** 流れの予定は全ホスト分、返信はそのスレッドのホストの分だけ。 */
export function channelSchedules(host, channelId, threadId = null) {
  const rows = [];
  const add = (hostId, entries, reason = null) => {
    if (threadId && hostId !== (host.viewHostId?.() ?? null)) return;
    for (const entry of entries) {
      if (entry.kind === 'post' && entry.channelId === channelId && (entry.threadId ?? null) === threadId)
        rows.push({ ...entry, hostId, reason });
    }
  };
  add(null, host.schedules?.() ?? []);
  const plans = host.hostActivity?.postSchedules;
  if (plans?.size) {
    for (const row of withStopped(host, channelHosts(host, 'place'))) {
      const plan = plans.get(row.id);
      if (!plan || !isOtherHost(row.id)) continue;
      add(row.id, plan.posts, plan.offline ? t('ui:chat.sys.hostOffline', { host: row.name }) : blockedBy(row));
    }
  }
  return rows.sort((a, b) => a.at - b.at);
}

/** そのホストのスレッドへ送れない理由（自分のホスト・一覧に無いホストは null） */
export function hostBlocked(host, hostId) {
  const removed = unshared(host, hostId);
  if (removed) return removed;
  const row = isOtherHost(hostId) ? withStopped(host, channelHosts(host, 'place')).find((h) => h.id === hostId) : null;
  return row ? blockedBy(row) : null;
}

/** 組織に始められるホストが 1 つも無い理由。組織のホストの一覧をまだ読めていない間（id が無い）は null */
function noHostReason(scope) {
  if (!scope?.id) return null;
  const shared = scope.localAccepts || scope.hosts?.some((h) => h.workspaces?.some((w) => w.shared === true && w.tenantId?.toLowerCase() === scope.id.toLowerCase()));
  return shared ? t('channels:feed.composer.noStartHost') : t('channels:feed.composer.noSharedHost');
}

/**
 * @param {object} host チャンネルの部品の host
 * @param {object} channel 始める先のチャンネル・DM
 * @param {object} o
 * @param {string|null} o.at 今見ているチャンネルの読み先のホスト
 * @param {string|null} o.chosen 人が選んだホスト
 * @param {string|null} [o.usual] 呼ぶ bot のメインのホスト
 * @returns {{ hosts: object[], id: string|null, name: string, blocked: string|null, none: string|null } | null} blocked は送れない理由。
 *   none はそのうち、始められるホストが 1 つも無い理由。始めるホストが読み先の 1 つだけなら null
 */
export function startHostOf(host, channel, { at, chosen, usual = null }) {
  const listed = threadHosts(host, channel, usual ?? host.defaultHost?.() ?? null);
  const hosts = withStopped(host, listed.hosts);
  // 組織では、読み先が共有ホストでなければ、1 つでもそこで始める
  const scope = workspaceScope(host.workspace?.());
  if (scope ? hosts.length === 1 && hosts[0].id === at : hosts.length < 2) return null;
  const picked = hosts.find((row) => row.id === chosen);
  const first = hosts.find((row) => row.id === listed.id);
  const row = picked ?? (first?.available === false ? hosts.find((h) => h.available !== false) : null) ?? first;
  // 選んだ後に切れた時は、黙って別のホストに替えない
  const none = hosts.length ? null : noHostReason(scope);
  const blocked = row ? blockedBy(row) : none ?? hosts.find((h) => h.tip)?.tip ?? t('channels:bot.hostUnavailable');
  return { hosts, id: row?.id ?? null, name: row?.name ?? '', blocked, none };
}

/** 操作の宛先にするホスト。自分のホストは null */
export const startTarget = (start, reading) => (start?.id ? (isOwnHost(start.id) ? null : start.id) : reading);
