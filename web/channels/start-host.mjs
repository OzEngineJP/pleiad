// チャンネル・DM へ書いた時に、新しいスレッドを始めるホスト。始めた後は替えられない（スレッドの行の hostId）。
// 選べるのは一覧に出るホスト（組織では共有ホストだけ）。止まっている PC は「オフライン」と出て選べない（web/workspace-hosts.mjs の pickerHosts）。
import { t } from '../i18n.mjs';
import { isOtherHost, isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';
import { channelHosts, defaultMainHost, workspaceScope } from '../workspace-hosts.mjs';

/** 選べるホスト。一覧の行が止まっていると知っている PC は、接続の一覧がまだ古くても選べない（止まっているクラウドは送る時に起こす） */
function placeRows(host) {
  const rows = host.otherRows?.();
  const status = t('composer.place.status.offline');
  return channelHosts(host, 'place').map((row) => (row.available !== false && rows?.offline(row.id) && !host.hostConnections?.hostConnection(row.id)?.cloud
    ? { ...row, available: false, state: 'offline', status, tip: status } : row));
}

/** 止まっていて送れない理由。止まっているクラウドは送る時に起こすので null */
const blockedBy = (row) => (row.available !== false ? null : row.state === 'offline' ? t('ui:chat.sys.hostOffline', { host: row.name }) : row.status);

/** そのホストのスレッドへ送れない理由（自分のホスト・一覧に無いホストは null） */
export function hostBlocked(host, hostId) {
  const row = isOtherHost(hostId) ? placeRows(host).find((h) => h.id === hostId) : null;
  return row ? blockedBy(row) : null;
}

/**
 * @param {object} host チャンネルの部品の host
 * @param {object} o
 * @param {string|null} o.chosen 人が選んだホスト
 * @param {string|null} [o.usual] 呼ぶ bot のメインのホスト
 * @returns {{ hosts: object[], id: string|null, name: string, blocked: string|null } | null} blocked は送れない理由。ホストが 1 つなら null
 */
export function startHostOf(host, { chosen, usual = null }) {
  const hosts = placeRows(host);
  if (hosts.length < 2) return null;
  const picked = hosts.find((row) => row.id === chosen);
  const id = picked?.id ?? defaultMainHost(hosts, { localId: ownHostIdOrNull(), workspace: workspaceScope(host.workspace?.()), preferred: usual ?? host.defaultHost?.() ?? null });
  const row = hosts.find((h) => h.id === id);
  // 選んだ後に切れた時は、黙って別のホストに替えない
  const blocked = !row ? hosts.find((h) => h.tip)?.tip ?? t('composer.place.status.offline')
    : blockedBy(row);
  return { hosts, id, name: row?.name ?? '', blocked };
}

/** 操作の宛先にするホスト。自分のホストは null */
export const startTarget = (start) => (start?.id && !isOwnHost(start.id) ? start.id : null);
