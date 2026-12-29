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

/** 状態 → 行の下の一言
 * @param {string} state
 * @param {{ local?: boolean, noTransport?: boolean, reason?: string, host?: string, compact?: boolean }} [options]
 */
export function hostStatusText(state, { local = false, noTransport = false, reason, host, compact = false } = {}) {
  if (state === 'offline') {
    if (reason === 'blocked') return t('app.remoteStop.blocked.title');
    if (reason === 'limit') return t('app.remoteStop.limit.title');
    if (reason === 'offline') return compact ? t('chat.sys.pcReconnecting') : t('chat.sys.pcDisconnected');
    if (reason === 'paused') return t('app.remotePaused');
    if (reason === 'reconnecting' || reason === 'unknown') return t('chat.sys.pcReconnecting');
    if (host && (reason === 'host-offline' || !reason)) return t('chat.sys.hostOffline', { host });
  }
  if (noTransport) return t('composer.place.status.noTransport');
  if (local && (state === 'ready' || state === 'connecting')) return t('composer.place.status.local');
  return t(STATUS_KEY[state] ?? STATUS_KEY.error);
}

/**
 * 個人の手元の PC 1 台だけと確定したか。Plus・委譲の一覧が両方届いていることだけを見て、オンラインかでは決めない。
 * 止まっているクラウド・オフラインの PC・共有先も「ある」ので、ID が残る限り 1 台ではない。届いていない間は null。
 * @param {object} o
 * @param {{ id: string, cloud?: boolean }} o.local 手元のホスト
 * @param {Record<string, unknown> | null | undefined} [o.remoteHosts] 委譲でつないでいるホスト（未取得は null / undefined）
 * @param {readonly { id?: string }[] | null | undefined} [o.plusHosts] Plus のホストの一覧（未取得は null / undefined）
 * @param {object | null | undefined} [o.workspace] ワークスペースのホストの答え。個人でもオブジェクトで返る
 * @param {string} [o.ownHostId] Plus の土台と同じ手元の実 ID（一覧に含まれていても 2 台目に数えない）
 * @returns {boolean | null} true: 1 台と確定。false: 複数と確定。null: まだ確定していない
 */
export function singleLocalHost({ local, remoteHosts = null, plusHosts = null, workspace = null, ownHostId = '' }) {
  // 組織を選んだときは、ホストの有無にかかわらず場所の選択を残す。個人では、答えに載った別のホストだけを 2 台目に数える。
  // 片方だけでも別のホストが分かれば、残りを待たずに 1 台ではないと決める
  if (!local?.id || local.cloud || (workspace && currentWorkspaceId())) return false;
  const self = new Set([local.id, ownHostId].filter(Boolean));
  const others = new Set();
  for (const host of plusHosts ?? []) if (host?.id && !self.has(host.id)) others.add(host.id);
  for (const id of Object.keys(remoteHosts ?? {})) if (id && !self.has(id)) others.add(id);
  for (const host of workspace?.hosts ?? []) if (host?.id && !self.has(host.id)) others.add(host.id);
  if (others.size > 0) return false;
  if (!remoteHosts || !Array.isArray(plusHosts)) return null;
  return true;
}

/**
 * 手元 1 台の画面でホストの行・ホスト名を省いてよいか。「子にも許可」の案内（summaryNote・explanation）があっても、
 * ほかにホストが無ければ任せる先も選べる物も無いので省く。未選択・ワークスペース外・フォルダーが使えない間は残す。
 * @param {object | undefined} place 作業場所の画面の状態
 */
export function omitHostInSingleLocal(place) {
  return Boolean(place?.singleLocal === true && place.mainHostId && place.localHostId && place.mainHostId === place.localHostId
    && !place.unset && !place.outsideWorkspace && !place.folderUnavailable);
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
    const reason = reasonOf(id);
    const reapprove = state === 'no-access' && reason === 'reapprove';
    const available = !noTransport && !NOT_MAINABLE.has(state);
    const permitted = state !== 'no-access';
    const status = reapprove ? t('settings.remote.hosts.reapprove')
      : hostStatusText(shownState, { reason, host: reason === 'host-offline' ? name : null, noTransport: noTransport && state !== 'no-access' && state !== 'offline' });
    items.push({
      id, name: name || id,
      status,
      // 口を張れないホスト（デスクトップから見た組織の PC）は、つなぎ待ちの印を回さない（つながる見込みが無い）
      state: noTransport && state === 'connecting' ? 'ready' : shownState,
      available,
      permitted,
      // 選べない行には理由の吹き出しを付ける（オーナー名が副題にあっても理由が分かるように）
      ...(!available || !permitted ? { tip: reapprove ? t('composer.place.status.reapproveTip') : status } : {}),
      // 見た目は ready と同じでも、自動の振り替え先にはしない（web/channels/start-host.mjs）
      ...(state === 'cloud-stopped' ? { cloudStopped: true } : {}),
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
  for (const [id, host] of Object.entries(remoteHosts ?? {})) add(id, host?.name,
    host?.online === false ? (host?.cloud === true ? 'cloud-stopped' : 'offline') : 'ready');
  return items;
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
  if (connection?.cloud !== true || !['starting', 'stopped'].includes(hostStateOf(connection.state))) return null;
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
    reasonOf: id => host.hostConnections?.hostReasonIfOpen?.(id),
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
 * チャンネル・DM のスレッドを始めるホスト。組織では、ほかの人も開ける共有ホスト（共有したクラウドを含む）だけで、
 * 自分だけの PC と共有していない自分のクラウドは出さない。普通のメンバーの PC・クラウドは、持ち主がこのチャンネルに入っている時だけ出す。
 * 始めてよいかの最後の判定はホスト（core/server.mjs の requireThreadHost）。
 * @param {object} host チャンネルの部品の host
 * @param {{ people?: readonly { uid: string }[] }} channel 始める先のチャンネル・DM
 * @param {string|null} [usual] 最初に選ぶホスト（bot との DM は bot のメインのホスト、人どうしの DM は前に使ったホスト）
 * @returns {{ hosts: object[], hasShared: boolean, id: string|null }} hosts は pickerHosts の行（name・ownerName・available・tip）。id は最初に選ぶ行で、始められるホストが無ければ null
 */
export function threadHosts(host, channel, usual = null) {
  const scope = workspaceScope(host.workspace?.());
  let hasShared = false;
  const opened = h => {
    if ((host.hostStateOf?.(h.id) ?? h.status) === 'no-access') return false;
    const team = h.workspaces?.find(w => w.shared === true && w.tenantId?.toLowerCase() === scope.id?.toLowerCase());
    if (!team) return false;
    hasShared = true;
    return team.ownerRole !== 'member' || channel.people?.some(p => p.uid === team.ownerUid);
  };
  const workspace = scope && { ...scope, localShared: scope.localAccepts === true && !scope.localNeedsFolder, hosts: (scope.hosts ?? []).filter(opened) };
  const hosts = channelHosts(Object.assign(Object.create(host), { workspace: () => workspace }), 'place');
  const localId = host.ownHostId?.() ?? '';
  if (workspace) return { hosts, hasShared, id: defaultMainHost(hosts, { localId, workspace, preferred: usual }) };
  // 個人: bot のメイン（呼んでいなければ既定）を、止まっていても最初の値にする。つながっているホストへの振り替えは startHostOf がする。
  // まだ作っていないクラウド（cloud:new）は、PC が 1 台でもあれば最初の値にしない
  let main = hosts.find(h => h.id === usual) ?? hosts.find(h => h.id === localId);
  if (main?.id.startsWith('cloud:')) main = hosts.find(h => !h.id.startsWith('cloud:') && !h.cloudStopped) ?? main;
  return { hosts, hasShared, id: main?.id ?? localId };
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
 * localAccepts はデスクトップだけ: この PC を組織に共有していて、持ち主が 設定 › 共有 で同意している
 * @typedef {{ id?: string, name: string, localShared: boolean, localAccepts?: boolean, localNeedsFolder?: boolean, pcNotAllowed?: boolean,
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
