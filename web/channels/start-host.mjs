// チャンネル・DM へ書いた時に、新しいスレッドを始めるホスト。始めた後は替えられない（スレッドの行の hostId）。
// 選べるのは web/workspace-hosts.mjs の threadHosts（組織では共有ホストだけ）。止まっている PC は「オフライン」と出て選べない（web/workspace-hosts.mjs の pickerHosts）。
import { t } from '../i18n.mjs';
import { isOtherHost, isOwnHost } from '../host-ref.mjs';
import { channelHosts, threadHosts, workspaceScope, hostStatusText } from '../workspace-hosts.mjs';

/** 選べるホスト。一覧の行が止まっていると知っている PC は、接続の一覧がまだ古くても選べない（止まっているクラウドは送る時に起こす） */
export function withStopped(host, hosts) {
  const rows = host.otherRows?.();
  return hosts.map(row => {
    if (row.available === false || !rows?.offline(row.id) || host.hostConnections?.hostConnection(row.id)?.cloud) return row;
    const status = hostStatusText('offline', { reason: host.hostConnections?.offlineReasonOf?.(row.id) });
    return { ...row, available: false, state: 'offline', status, tip: status };
  });
}

/** 止まっていて送れない理由。止まっているクラウドは送る時に起こすので null */
const offline = (host, row) => hostStatusText('offline', { host: row.name, reason: host.hostConnections?.offlineReasonOf?.(row.id) });
const blockedBy = (host, row) => (row.available !== false ? null : row.state === 'offline' ? offline(host, row) : row.status);

export function unshared(host, hostId) {
  const scope = workspaceScope(host.workspace?.());
  if (!scope?.id || !scope.hosts) return null;
  const id = hostId || host.ownHostId?.();
  // 既存スレッドでは持ち主の同意は不要。ブラウザーの土台は他人の PC のこともある。
  if (!id || (id === host.ownHostId?.() && scope.localAccepts !== undefined && !host.plusBrowser?.())) return null;
  const row = scope.hosts.find(h => h.id === id);
  const team = row?.workspaces?.find(w => w.tenantId?.toLowerCase() === scope.id.toLowerCase());
  // Plus のブラウザーの一覧は他人の行にだけ mine: false が残る（hostSummary）。
  const mine = row?.mine === true || (host.plusBrowser?.() && row && row.mine !== false);
  return team && (team.shared || mine) ? null : t('session.menu.carryUnshared');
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
      add(row.id, plan.posts, plan.offline ? offline(host, row) : blockedBy(host, row));
    }
  }
  return rows.sort((a, b) => a.at - b.at);
}

/** そのホストのスレッドへ送れない理由（自分のホスト・一覧に無いホストは null） */
export function hostBlocked(host, hostId) {
  const removed = unshared(host, hostId);
  if (removed) return removed;
  const row = isOtherHost(hostId) ? withStopped(host, channelHosts(host, 'place')).find((h) => h.id === hostId) : null;
  return row ? blockedBy(host, row) : null;
}

/** 組織に始められるホストが 1 つも無い理由。組織のホストの一覧をまだ読めていない間（id が無い）は null */
function noHostReason(scope, hasShared) {
  if (!scope?.id) return null;
  if (scope.localNeedsFolder) return { title: t('channels:feed.composer.noFolder') };
  if (hasShared) return { title: t('channels:feed.composer.noStartHost') };
  return { title: t('channels:feed.composer.noSharedHost'), noSharedHost: true };
}

/** 自動では振り替え先にしない行（自分のホストが無い画面の空の行・まだ作っていない仮のクラウド・止まっているクラウド）。クラウドは、人が選べば送る時に起こす */
function asleep(host, row) {
  if (!row.id || row.id.startsWith('cloud:')) return true;
  // この画面の土台の行は、一覧の状態がいつも ready なので口を見る
  const base = row.id === host.ownHostId?.() ? host.hostConnections?.hostConnection(row.id) : null;
  if (base) return base.cloud && base.state === 'cloud-stopped';
  return (host.hostStateOf?.(row.id) ?? (row.cloudStopped ? 'cloud-stopped' : null)) === 'cloud-stopped';
}

/**
 * @param {object} host チャンネルの部品の host
 * @param {object} channel 始める先のチャンネル・DM
 * @param {object} o
 * @param {string|null} o.at 今見ているチャンネルの読み先のホスト
 * @param {string|null} o.chosen 人が選んだホスト
 * @param {string|null} [o.usual] 呼ぶ bot のメインのホスト
 * @returns {{ hosts: object[], id: string|null, name: string, blocked: string|null, none: string|null, notice?: object } | null} blocked は送れない理由。
 *   none はそのうち、始められるホストが 1 つも無い理由。始めるホストが読み先の 1 つだけなら null
 */
export function startHostOf(host, channel, { at, chosen, usual = null }) {
  const listed = threadHosts(host, channel, usual ?? host.defaultHost?.() ?? null);
  const hosts = withStopped(host, listed.hosts);
  // 組織では、読み先が共有ホストでなければ、1 つでもそこで始める
  const scope = workspaceScope(host.workspace?.());
  const picked = hosts.find((row) => row.id === chosen);
  const removed = scope?.id && chosen && !picked;
  // 始められるホストが 1 台も無ければ、選ぶ道具の要らない 1 台だけの時も、送信を止めて理由を出す
  const dead = hosts.length > 0 && hosts.every(h => h.available === false);
  if (!dead && (scope ? !removed && hosts.length === 1 && hosts[0].id === at && hosts[0].available !== false : hosts.length < 2)) return null;
  const first = hosts.find((row) => row.id === listed.id);
  const alternative = hosts.find(h => h.available !== false && (scope || !asleep(host, h)));
  const row = picked ?? (first?.available === false ? alternative ?? first : first) ?? hosts[0];
  // 選んだ後に切れた時は、黙って別のホストに替えない
  const reason = hosts.length ? null : noHostReason(scope, listed.hasShared);
  const none = reason?.title ?? (dead && !scope?.id ? t('channels:feed.composer.noStartHost') : null);
  let blocked = none;
  if (!blocked && removed) blocked = t('session.menu.carryUnshared');
  if (!blocked) blocked = row ? blockedBy(host, row) : hosts.find(h => h.tip)?.tip ?? t('channels:bot.hostUnavailable');
  let notice;
  if (scope?.id && blocked) {
    const canShare = host.openSharing && !host.plusBrowser?.() && !scope.pcNotAllowed && (!scope.localAccepts || scope.localNeedsFolder);
    const text = alternative ? t('channels:feed.composer.otherHost')
      : canShare ? (scope.localNeedsFolder ? t('channels:feed.composer.addFolder') : t('channels:feed.composer.sharePC'))
        : reason?.noSharedHost ? undefined : t('channels:feed.composer.needSharedHost');
    notice = { title: blocked, text, ...(canShare && !alternative && { actionLabel: t('channels:feed.composer.openSharing') }) };
  } else if (blocked) {
    // 個人: 送れない理由を投稿欄にも出す。ほかに送れるホストがあれば、替えると送れることを添える。1 台も無いときは、選んでいるホストの状態を添える
    const other = hosts.some(h => h.available !== false && h.id !== row?.id);
    const own = row ? blockedBy(host, row) : null;
    notice = { title: blocked, text: other ? t('channels:feed.composer.switchHost') : own !== blocked ? own ?? undefined : undefined };
  }
  if (removed) return { hosts, id: chosen, name: t('channels:feed.composer.chooseHost'), blocked, none, notice };
  return { hosts, id: row?.id ?? null, name: row?.name ?? '', blocked, none, notice };
}

/** 操作の宛先にするホスト。自分のホストは null */
export const startTarget = (start, reading) => (start?.id ? (isOwnHost(start.id) ? null : start.id) : reading);
