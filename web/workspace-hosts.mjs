// 入力欄の「作業場所」ポップ（web/ui/composer/WorkspacePlacePop.tsx）に渡すホストの一覧と、メイン変更の連動。画面のない純粋な関数。
// ホストの状態は web/host-connection.mjs の 8 分類（と ready）で受け取り、元の状態の名前では分けない。
import { t } from './i18n.mjs';
// i18n-dynamic: ui:composer.place.status.

const STATUS_KEY = Object.freeze({
  ready: 'composer.place.status.ready',
  connecting: 'composer.place.status.connecting',
  offline: 'composer.place.status.offline',
  'cloud-stopped': 'composer.place.status.cloudStopped',
  'approval-required': 'composer.place.status.approvalRequired',
  'sign-in-required': 'composer.place.status.signInRequired',
  'no-access': 'composer.place.status.noAccess',
  'update-required': 'composer.place.status.updateRequired',
  error: 'composer.place.status.error',
});

/** メインに選べない状態（選ぶと送れない・開けない）。承認待ちと停止中は、人が選んだときに始める（一覧では選べる） */
const NOT_MAINABLE = new Set(['offline', 'no-access', 'update-required', 'error', 'sign-in-required']);

/** 状態 → 行の下の一言 */
export function hostStatusText(state, { local = false, noTransport = false } = {}) {
  if (noTransport) return t('composer.place.status.noTransport');
  if (local && (state === 'ready' || state === 'connecting')) return t('composer.place.status.local');
  return t(STATUS_KEY[state] ?? STATUS_KEY.error);
}

/**
 * ポップのホストの一覧（HostPickerList の hosts）。先頭は常に手元（この画面が最初につないだホスト）。
 * @param {object} o
 * @param {{ id: string, name?: string }} o.local 手元のホスト
 * @param {Record<string, { name?: string, online?: boolean }> | null} [o.remoteHosts] 委譲でつないでいるホスト（running.remoteHosts）
 * @param {readonly { id: string, name?: string, kind?: string, status?: string, updateRequired?: boolean }[] | null} [o.plusHosts] Plus のホストの一覧（ブラウザーだけ）
 * @param {(hostId: string) => string | undefined} [o.stateOf] ホストの口の状態（web/host-connection.mjs）。口を張っていなければ undefined
 * @param {(hostId: string) => boolean} [o.canOpen] そのホストを「メイン」として開ける口があるか（デスクトップの手元以外は false）
 * @param {WorkspaceHosts | null} [o.workspace] 組織のワークスペース（デスクトップの手元だけ）。個人・ブラウザーの土台は null（今のまま）
 */
export function pickerHosts({ local, remoteHosts = null, plusHosts = null, stateOf = () => undefined, canOpen = () => true, workspace = null }) {
  const localItem = {
    id: local.id,
    name: local.name || t('composer.place.localName'),
    status: hostStatusText(stateOf(local.id) ?? 'ready', { local: true }),
    state: stateOf(local.id) ?? 'ready',
    available: true,
    permitted: true,
  };
  const items = [localItem];
  const seen = new Set([local.id]);
  // 組織では、組織につないだホストだけを使える。ほかの行は消さず、理由と吹き出しを付けて使えない側へ回す
  const inWorkspace = new Set((workspace?.hosts ?? []).map(host => host.id));
  const outside = (item, { connect = false } = {}) => Object.assign(item, {
    available: false,
    status: t(workspace.pcNotAllowed && connect ? 'composer.place.status.pcNotAllowed' : 'composer.place.status.notInWorkspace'),
    tip: t('composer.place.workspaceTip', { workspace: workspace.name }),
    ...(connect && !workspace.pcNotAllowed ? { connect: {
      label: t('composer.place.connect'), aria: t('composer.place.connectAria', { name: item.name, workspace: workspace.name }),
    } } : {}),
  });
  const add = (id, name, derived) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const state = stateOf(id) ?? derived;
    const noTransport = !canOpen(id);
    // 止まっているクラウドには印を付けない（送るときに起こすので、ほかのホストと同じ形に見せる）
    const shownState = state === 'cloud-stopped' ? 'ready' : state;
    const item = {
      id, name: name || id,
      status: hostStatusText(shownState, { noTransport: noTransport && state !== 'no-access' && state !== 'offline' }),
      // 口を張れないホスト（デスクトップから見た組織の PC）は、つなぎ待ちの印を回さない（つながる見込みが無い）
      state: noTransport && state === 'connecting' ? 'ready' : shownState,
      available: !noTransport && !NOT_MAINABLE.has(state),
      permitted: state !== 'no-access',
    };
    items.push(workspace && !inWorkspace.has(id) ? outside(item) : item);
  };
  const derivedOf = host => host.updateRequired ? 'update-required' : host.status === 'offline' ? 'offline'
    : host.kind === 'cloud' && host.status !== 'ready' && host.status !== 'online' ? 'cloud-stopped' : 'connecting';
  for (const host of workspace?.hosts ?? []) {
    add(host.id, host.kind === 'cloud' ? host.name || t('composer.place.cloudName', { workspace: workspace.name }) : host.name, derivedOf(host));
  }
  for (const host of plusHosts ?? []) add(host.id, host.name, derivedOf(host));
  for (const [id, host] of Object.entries(remoteHosts ?? {})) add(id, host?.name,
    host?.online === false ? (host?.cloud === true ? 'cloud-stopped' : 'offline') : 'ready');
  if (workspace && !workspace.localShared) {
    // この PC は一覧の下に「使えない行」として残し、右の欄に「つなぐ」を置く
    items.shift();
    items.push(outside(localItem, { connect: true }));
  }
  return items;
}

/**
 * @typedef {{ name: string, localShared: boolean, pcNotAllowed?: boolean,
 *   hosts?: readonly { id: string, name?: string, kind?: string, status?: string, updateRequired?: boolean }[] }} WorkspaceHosts
 */

/**
 * 新しいチャットの既定のメイン。前に選んだもの（filter の host を含む）→ 使える組織のホストの先頭 → 組織のクラウド → 未選択（null）。
 * 組織でなければ手元。
 * @param {readonly { id: string, available?: boolean }[]} list pickerHosts の結果
 * @param {{ localId: string, workspace: WorkspaceHosts | null, preferred?: string | null }} o
 * @returns {string | null}
 */
export function defaultMainHost(list, { localId, workspace, preferred = null }) {
  if (!workspace) return preferred && list.some(item => item.id === preferred && item.available !== false) ? preferred : localId;
  const usable = list.filter(item => item.available !== false);
  if (preferred && usable.some(item => item.id === preferred)) return preferred;
  if (workspace.localShared) return localId;
  // 組織のクラウドは止まっていても既定にする（送れば起こす）。ただし実 ID の無い仮の行（cloud:<組織>）は開けないので選ばない
  const cloud = (workspace.hosts ?? []).find(host => host.kind === 'cloud' && !host.id.startsWith('cloud:'));
  return usable[0]?.id ?? cloud?.id ?? null;
}

/**
 * メインのホストを変えたときの 3 点の連動（子許可・先頭のフォルダー・表示）。新しいメインは「子にも許可」から外し、
 * フォルダーはそのホストの先頭（最近の先頭、無ければホームの）に切り替える。同じホストを選び直したときは何も変えない。
 * @returns {{ mainHostId: string, childHostIds: string[], cwd: string, changed: boolean }}
 */
export function changeMain({ mainHostId, childHostIds, cwd, nextMainId, firstFolder }) {
  if (nextMainId === mainHostId) return { mainHostId, childHostIds: [...childHostIds], cwd, changed: false };
  return {
    mainHostId: nextMainId,
    childHostIds: childHostIds.filter(id => id !== nextMainId),
    cwd: firstFolder(nextMainId) ?? '',
    changed: true,
  };
}

/** チップの「ホスト名 / フォルダー名」。ホスト名が無い（手元だけで名前も分からない）ときはフォルダー名だけ */
export function placeLabel({ hostName, folderName }) {
  return hostName ? `${hostName} / ${folderName}` : folderName;
}

/**
 * newSession で sourceSessionId を引き継ぎ元として残せるか（作る先のホストが元の会話のホストと同じか）。
 * host-router が別のホストへ送るとき sourceSessionId を落とす判定と、作成側の「子にも許可」引き継ぎ判定を揃える。
 */
export function keepsSourceSession(sourceSessionId, targetHost = 'local', { sessionHost, hostOfSession } = {}) {
  if (!sourceSessionId) return false;
  const target = targetHost || 'local';
  if (sessionHost) {
    const known = sessionHost(sourceSessionId);
    return known === target || (target === 'local' && known === null);
  }
  if (hostOfSession) {
    try { return (hostOfSession(sourceSessionId) ?? 'local') === target; } catch { return false; }
  }
  return target === 'local';
}
