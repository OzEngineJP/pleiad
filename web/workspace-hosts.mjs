// 入力欄の「作業場所」ポップ（web/ui/composer/WorkspacePlacePop.tsx）に渡すホストの一覧と、メイン変更の連動。画面のない純粋な関数。
// ホストの状態は web/host-connection.mjs の 8 分類（と ready）で受け取り、元の状態の名前では分けない。
import { t } from './i18n.mjs';
import { hostStateOf } from './host-state.mjs';
import { noticeOf } from './plus-host-link.mjs';
import { searchHostList, plusHostState } from './sidebar-search.mjs';
import { currentWorkspaceId, currentWorkspaceName, hostInWorkspace } from './current-workspace.mjs';
import { hostOwnerName, hostSummary, isOwnHost } from './host-ref.mjs';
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
 * 作業場所の一覧。組織では共有済みの手元だけを含める。
 * @param {object} o
 * @param {{ id: string, name?: string }} o.local 手元のホスト
 * @param {Record<string, { name?: string, online?: boolean }> | null} [o.remoteHosts] 委譲でつないでいるホスト（running.remoteHosts）
 * @param {readonly { id: string, name?: string, kind?: string, status?: string, updateRequired?: boolean }[] | null} [o.plusHosts] Plus のホストの一覧（ブラウザーだけ）
 * @param {(hostId: string) => string | undefined} [o.stateOf] ホストの口の状態（web/host-connection.mjs）。口を張っていなければ undefined
 * @param {(hostId: string) => string | undefined} [o.reasonOf] no-access の元の理由（'reapprove' なら「もう一度の許可が要ります」を出す）
 * @param {(hostId: string) => boolean} [o.canOpen] そのホストを「メイン」として開ける口があるか（デスクトップの手元以外は false）
 * @param {WorkspaceHosts | null} [o.workspace] 組織のワークスペース。個人は null
 */
export function pickerHosts({ local, remoteHosts = null, plusHosts = null, stateOf = () => undefined, reasonOf = () => undefined, canOpen = () => true, workspace = null }) {
  const localItem = {
    id: local.id,
    name: local.name || t('composer.place.localName'),
    status: local.cloud && stateOf(local.id) === 'cloud-stopped'
      ? t('composer.place.cloudWake') : hostStatusText(stateOf(local.id) ?? 'ready', { local: !local.cloud }),
    state: stateOf(local.id) ?? 'ready',
    available: true,
    permitted: true,
  };
  const items = [];
  const seen = new Set();
  const add = (id, name, derived, extra = {}) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const state = stateOf(id) ?? derived;
    const noTransport = !canOpen(id);
    // 止まっているクラウドには印を付けない（送るときに起こすので、ほかのホストと同じ形に見せる）
    const shownState = state === 'cloud-stopped' ? 'ready' : state;
    const reapprove = state === 'no-access' && reasonOf(id) === 'reapprove';
    const available = !noTransport && !NOT_MAINABLE.has(state);
    const permitted = state !== 'no-access';
    const status = reapprove ? t('settings.remote.hosts.reapprove')
      : hostStatusText(shownState, { noTransport: noTransport && state !== 'no-access' && state !== 'offline' });
    items.push({
      id, name: name || id,
      status,
      // 口を張れないホスト（デスクトップから見た組織の PC）は、つなぎ待ちの印を回さない（つながる見込みが無い）
      state: noTransport && state === 'connecting' ? 'ready' : shownState,
      available,
      permitted,
      // 選べない行には理由の吹き出しを付ける（オーナー名が副題にあっても理由が分かるように）
      ...(!available || !permitted ? { tip: reapprove ? t('composer.place.status.reapproveTip') : status } : {}),
      ...extra,
    });
  };
  // 接続前の作業場所では、承認や利用権は実際の接続状態が届くまで確定しない。
  const derivedOf = host => {
    const state = plusHostState(host);
    return ['update-required', 'offline', 'cloud-stopped'].includes(state) ? state : 'connecting';
  };
  if (workspace) {
    // 組織では、組織のクラウドとワークスペースに追加した PC だけを出す。追加していない自分の PC も出さない
    if (workspace.localShared && !workspace.hosts?.some(h => h.id === local.id)) {
      items.push(localItem);
      seen.add(local.id);
    }
    for (const host of workspace.hosts ?? []) {
      const ownerName = hostOwnerName(host);
      if (local.cloud && host.id === local.id) { items.push(localItem); seen.add(local.id); continue; }
      add(host.id, host.kind === 'cloud' ? host.name || t('composer.place.cloudName', { workspace: workspace.name }) : host.name, derivedOf(host),
        ownerName ? { ownerName } : {});
    }
    return items;
  }
  items.push(localItem);
  seen.add(local.id);
  for (const host of plusHosts ?? []) {
    const ownerName = hostOwnerName(host);
    add(host.id, host.name, derivedOf(host), ownerName ? { ownerName } : {});
  }
  for (const [id, host] of Object.entries(remoteHosts ?? {})) {
    if (host?.wsl === true) { addWsl(id, host); continue; }
    add(id, host?.name, host?.online === false ? (host?.cloud === true ? 'cloud-stopped' : 'offline') : 'ready');
  }
  return items;

  /**
   * WSL のディストロ（web/wsl-hosts.mjs）。止まっていても選べて、選んだときに起こす（web/workspace-place.mjs の wakeMain）。
   * 行の下は「WSL · 」を前に付けて、ほかの PC と見分ける。Node が足りないディストロは選べない
   */
  function addWsl(id, host) {
    const needNode = host.wslState === 'needNode';
    add(id, host.name, needNode ? 'error' : host.online === false ? 'cloud-stopped' : 'ready', { kind: 'wsl' });
    const item = items.at(-1);
    if (item?.id !== id) return;
    const state = stateOf(id) ?? (needNode ? 'error' : host.online === false ? 'cloud-stopped' : 'ready');
    if (needNode && state !== 'ready' && state !== 'connecting') {
      item.status = t('composer.place.wslNeedNode');
      item.state = 'error';
      item.available = false;
      item.tip = item.status;
      return;
    }
    // 起こしている間は「起動中」（初回の写しの間は「準備中」）。口の「つないでいます」「ここからはまだ使えません」は出さない
    const waking = host.wslState === 'starting' || (state === 'connecting' && host.online === false);
    const status = waking ? (host.phase === 'copying' ? t('composer.place.status.wslCopying') : t('composer.place.status.wslStarting'))
      : state === 'cloud-stopped' ? t('composer.place.status.cloudStopped') : item.status;
    item.status = t('composer.place.wslStatus', { status });
    if (waking) item.state = 'connecting';
    if (item.tip) item.tip = item.status;
  }
}

// 組織の回答待ちに個人の一覧を見せない。
export function workspaceScope(value) {
  return value ?? (currentWorkspaceId() ? { name: currentWorkspaceName(), localShared: false, hosts: [] } : null);
}

/** 一覧の入口。どの用途でも、ホストは実 ID で呼ぶ。 */
export function workspaceHosts(options, purpose = 'place') {
  const { workspace, local, stateOf } = options;
  if (!workspace) return purpose === 'place' ? pickerHosts(options) : searchHostList(options);
  const rows = pickerHosts(options);
  if (purpose === 'place') return rows;
  return rows.map(({ id, name }) => {
    const source = workspace.hosts?.find(h => h.id === id);
    const state = id === local.id ? local.state ?? 'ready' : stateOf?.(id) ?? plusHostState(source, options.remoteHosts?.[id]);
    return {
      id, name, state,
      askable: !id.startsWith('cloud:') && (state === 'ready' || state === 'connecting' || (purpose === 'create' && state === 'cloud-stopped')),
      kind: source?.kind, workspaces: source?.workspaces,
    };
  });
}

/**
 * 作成先 at の口がクラウドで、まだ ready でないときの作成の扱い（PC 版・ブラウザー版・土台以外のクラウドで同じ基準）。
 * 'wait': 設定の確認を作成の確定まで延ばし、確定で起こして待つ。 'blocked': 案内つきの停止・readOnly なので起こさず止める。null: 普通に確かめる。
 * @param {{ hostConnection(id: string): any }|null|undefined} connections host.hostConnections
 * @param {object|null|undefined} status ブラウザーの土台の状態（host.plusHost?.status）。案内つきの停止かの判定にだけ使う
 */
export function creationGate(connections, status, at) {
  const connection = at ? connections?.hostConnection(at) : null;
  if ((connection?.wakeable ?? connection?.cloud) !== true || !['starting', 'stopped'].includes(hostStateOf(connection.state))) return null;
  const guarded = isOwnHost(at) && status && !status.freshCloud;
  return guarded && (status.readOnly || noticeOf(status)) ? 'blocked' : 'wait';
}

/** チャンネル、bot、スレッドで使う接続先。自分のホストも実 ID の行で出す。 */
export function channelHosts(host, purpose = 'directory') {
  const workspace = workspaceScope(host.workspace?.());
  const ownHostId = host.ownHostId?.() ?? '';
  const local = host.localHost?.() ?? { name: '' };
  const rows = workspaceHosts({
    workspace,
    local: { ...local, id: ownHostId, state: host.hostStateOf?.(ownHostId) ?? 'ready' },
    remoteHosts: host.remoteHosts?.(), plusHosts: host.plusHosts?.(),
    stateOf: purpose === 'place' ? undefined : id => host.hostStateOf?.(id),
  }, purpose);
  if (purpose === 'create') {
    const wait = creationGate(host.hostConnections, host.plusHost?.status, ownHostId);
    const baseRow = rows.find(row => row.id === ownHostId);
    if (wait && baseRow) baseRow.askable = wait === 'wait';
  }
  if (!workspace || purpose !== 'place') return rows;
  // スレッドでは、そのチャンネルがあるホストが固定のメイン（先頭）。
  const main = host.viewHostId?.() || ownHostId;
  return [...rows].sort((a, b) => Number(b.id === main) - Number(a.id === main));
}

/**
 * ブラウザー版の組織のホスト（Plus の /session/hosts の行から組む。デスクトップは core/server.mjs の workspaceHosts が同じ形を返す）。
 * Plus の行は既に今の組織で絞られている。workspaces の無い行は組織のものと見なさない（古い Plus 向けの分岐は持たない）
 */
export function workspaceHostsFromPlus({ workspaceId, name = '', hosts = [], localId = '' }) {
  const rows = (hosts ?? []).filter(host => host?.id && hostInWorkspace(host, workspaceId)).map(hostSummary);
  return {
    id: workspaceId,
    name: name || workspaceId,
    workspaceId,
    localShared: Boolean(localId && rows.some((host) => host.id === localId)),
    pcNotAllowed: false,
    hosts: rows,
  };
}

/**
 * @typedef {{ name: string, localShared: boolean, pcNotAllowed?: boolean,
 *   hosts?: readonly { id: string, name?: string, kind?: string, status?: string, updateRequired?: boolean, ownerName?: string, mine?: boolean }[] }} WorkspaceHosts
 */

/**
 * 新しいチャットの既定のメイン。前に選んだもの（filter の host を含む）→ 組織のクラウド → 使える組織のホストの先頭 → 未選択（null）。
 * 組織でなければ手元。
 * @param {readonly { id: string, available?: boolean }[]} list pickerHosts の結果
 * @param {{ localId: string, workspace: WorkspaceHosts | null, preferred?: string | null }} o
 * @returns {string | null}
 */
export function defaultMainHost(list, { localId, workspace, preferred = null }) {
  if (!workspace) return preferred && list.some(item => item.id === preferred && item.available !== false) ? preferred : localId;
  const usable = list.filter(item => item.available !== false);
  if (preferred && usable.some(item => item.id === preferred)) return preferred;
  // 組織の既定はクラウド。止まっていても選ぶ（送れば起こす）。ただし実 ID の無い仮の行（cloud:<組織>）は開けないので選ばない
  const clouds = (workspace.hosts ?? []).filter(host => host.kind === 'cloud'
    && (!host.id.startsWith('cloud:') || (host.id === localId && usable.some(item => item.id === host.id))));
  const cloud = clouds.find(host => host.mine !== false) ?? clouds[0];
  return cloud?.id ?? usable[0]?.id ?? null;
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
export function keepsSourceSession(sourceSessionId, targetHost, { sessionHost, hostOfSession } = {}) {
  if (!sourceSessionId || !targetHost) return false;
  if (sessionHost) {
    const known = sessionHost(sourceSessionId);
    return known === targetHost || (known === null && isOwnHost(targetHost));
  }
  if (hostOfSession) {
    try { return hostOfSession(sourceSessionId) === targetHost; } catch { return false; }
  }
  return isOwnHost(targetHost);
}
