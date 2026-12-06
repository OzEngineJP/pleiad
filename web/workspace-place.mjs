// チャットの入力欄の作業場所（チップとポップ）のデータ側。メインのホスト・子にも許すホスト・ホストごとのフォルダーを持ち、
// ポップ（web/ui/composer/WorkspacePlacePop.tsx）に渡す形（place）と、選んだときの連動（メインの変更）を返す。画面は持たない。
//   - ホストの状態は web/host-connection.mjs の口（hostConnection(hostId).state）だけを見る
//   - 子に許すホストの保存は、メインのホストの口へ sessions.setChildHosts を送る（会話がまだ無いあいだは欄の中だけに持つ）
import { t } from './i18n.mjs';
import { pickerHosts, changeMain, placeLabel } from './workspace-hosts.mjs';
import { baseName } from './path-names.mjs';

/**
 * @param {object} o
 * @param {() => { id: string, name?: string }} o.localHost 手元のホスト
 * @param {() => Record<string, { name?: string, online?: boolean }> | null} [o.remoteHosts] 委譲でつないでいるホスト
 * @param {() => readonly object[] | null} [o.plusHosts] Plus のホストの一覧（ブラウザーだけ）
 * @param {{ hostConnection: (hostId: string) => any, hostStateIfOpen?: (hostId: string) => string | undefined, hasTransport?: (hostId: string) => boolean }} o.connections
 * @param {(hostId: string) => boolean} [o.canOpen] そのホストをメインとして開けるか。既定は手元と、口が ready（または起こせる cloud-stopped）のホスト
 * @param {() => boolean} [o.mainFixed] 会話が始まっていて、メインのホストを変えられないか（最初の実行まで false）
 * @param {() => string} o.getCwd 今の作業場所
 * @param {(path: string) => void} o.setCwd 作業場所を変える（次のターンから適用）
 * @param {() => { value: string }[]} [o.recent] 手元の最近のフォルダー
 * @param {() => string} [o.sessionId] 今の会話（まだ無ければ ''）
 * @param {() => void} o.repaint チップとポップの描き直し
 */
export function createWorkspacePlace({ localHost, remoteHosts = () => null, plusHosts = () => null, connections, canOpen, mainFixed = () => false, getCwd, setCwd, recent = () => [], sessionId = () => '', repaint }) {
  // 手元の名前はウィンドウから読むので、作るときには引かない（最初に使うときに決める）
  let chosenMain = null;
  let childHostIds = [];
  const mainId = () => chosenMain ?? localHost().id;
  /** ホストごとに最後に使ったフォルダー（メインを戻したとき、そのホストの先頭に戻す） */
  const lastFolder = new Map();
  const watched = new Set();

  const isLocalId = (hostId) => hostId === localHost().id || hostId === 'local';
  const hasTransport = (hostId) => isLocalId(hostId) || Boolean(connections.hasTransport?.(hostId));

  // 口の状態変化でポップ・チップを描き直す（1 ホストにつき 1 回だけ購読）
  function watchHost(hostId) {
    if (isLocalId(hostId) || watched.has(hostId) || !hasTransport(hostId)) return;
    watched.add(hostId);
    const conn = connections.hostConnection(hostId);
    conn.onState?.(() => { repaint(); });
  }

  // 口が ready のホストは開ける。cloud-stopped は人が選んで起こせるのでメイン選択は許し、フォルダー面で起動を案内する
  const defaultCanOpen = (hostId) => {
    if (isLocalId(hostId)) return true;
    const state = connections.hostStateIfOpen?.(hostId);
    if (state === 'ready' || state === 'cloud-stopped') return true;
    if (!hasTransport(hostId)) return false;
    // 口を張れる環境で、一覧上のクラウド停止中は選んで起こせる
    const plus = (plusHosts() ?? []).find(h => h.id === hostId);
    if (plus?.kind === 'cloud' && plus.status !== 'ready' && plus.status !== 'online' && !plus.updateRequired) return true;
    return false;
  };
  const openable = canOpen ?? defaultCanOpen;

  // すでに張ってある口の状態を優先。メインに選んだホストと手元は必ず口を見る
  const stateOf = (hostId) => {
    if (isLocalId(hostId) || hostId === mainId()) return connections.hostConnection(hostId).state;
    return connections.hostStateIfOpen?.(hostId);
  };

  function hosts() {
    return pickerHosts({ local: localHost(), remoteHosts: remoteHosts(), plusHosts: plusHosts(), stateOf, canOpen: openable });
  }

  const nameOf = (hostId, list = hosts()) => list.find((host) => host.id === hostId)?.name ?? hostId;

  function firstFolder(hostId) {
    if (lastFolder.has(hostId)) return lastFolder.get(hostId);
    if (isLocalId(hostId)) return recent()[0]?.value ?? getCwd();
    return connections.hostConnection(hostId)?.ready?.homeDir ?? '';
  }

  /** ポップに渡す形 */
  function place() {
    const list = hosts();
    const local = list[0].id;
    const main = isLocalId(mainId()) ? local : mainId();
    const mainState = stateOf(main);
    return {
      hosts: list, mainHostId: main, childHostIds,
      mainFixed: Boolean(mainFixed()),
      folderUnavailable: !isLocalId(main) && mainState !== 'ready',
      cloudStopped: mainState === 'cloud-stopped',
      host: nameOf(main, list),
      localHostId: local,
    };
  }

  /** チップの字（ホスト名 / フォルダー名） */
  function chipText(cwd = getCwd()) {
    const folderName = cwd ? baseName(cwd) : t('composer.cwd.unset');
    return placeLabel({ hostName: nameOf(mainId()), folderName });
  }

  function selectMain(nextMainId) {
    // 会話が始まったあとはメインのホストを変えない（一覧でも押せない。ほかの道から来ても断る）
    if (mainFixed()) return;
    const from = mainId();
    if (getCwd()) lastFolder.set(from, getCwd());
    watchHost(nextMainId);
    const next = changeMain({ mainHostId: from, childHostIds, cwd: getCwd(), nextMainId, firstFolder });
    if (!next.changed) return;
    chosenMain = next.mainHostId;
    childHostIds = next.childHostIds;
    if (next.cwd && next.cwd !== getCwd()) setCwd(next.cwd);
    void saveChildren();
    repaint();
  }

  /** 会話を開いたときに、その会話のホストへ入力欄のメインを合わせる（フォルダーは会話の cwd を使う） */
  function setMainHost(hostId) {
    const nextId = !hostId || hostId === 'local' ? localHost().id : hostId;
    if (nextId === mainId()) return;
    watchHost(nextId);
    chosenMain = nextId;
    childHostIds = childHostIds.filter((id) => id !== nextId);
    repaint();
  }

  function toggleChild(hostId, allowed) {
    if (hostId === mainId()) return;
    const has = childHostIds.includes(hostId);
    if (allowed === has) return;
    childHostIds = allowed ? [...childHostIds, hostId] : childHostIds.filter((id) => id !== hostId);
    void saveChildren();
    repaint();
  }

  /** 会話があり、メインのホストが子の許可の保存を名乗っているときだけ保存する。失敗したら欄の中の値はそのまま残す */
  async function saveChildren() {
    const sid = sessionId();
    const connection = connections.hostConnection(mainId());
    if (!sid || !connection.capabilities?.features?.childHosts) return;
    await connection.request('sessions.setChildHosts', { sessionId: sid, hosts: childHostIds }).catch(() => {});
  }

  /** 使ってよいオンラインのホストの口を張る（cloud-stopped は起こさず、未承認 PC には承認を求めない） */
  function warmHosts() {
    for (const [id, host] of Object.entries(remoteHosts() ?? {})) {
      if (host?.online !== false && hasTransport(id)) watchHost(id);
    }
    for (const host of plusHosts() ?? []) {
      if (!host?.id || !hasTransport(host.id) || host.updateRequired || host.status === 'offline') continue;
      if (host.kind === 'cloud' && host.status !== 'ready' && host.status !== 'online') continue;
      if (host.kind === 'pc' && host.approved !== true) continue;
      watchHost(host.id);
    }
  }

  /** ポップを開いたとき。使ってよいホストの口を温め、メインのホストから会話の子に許すホストを読み直す */
  async function refresh() {
    warmHosts();
    const sid = sessionId();
    const main = mainId();
    const connection = connections.hostConnection(main);
    if (!sid || !connection.capabilities?.features?.childHosts) return;
    const read = await connection.request('sessions.childHosts', { sessionId: sid }).catch(() => null);
    if (!read) return;
    const list = hosts();
    childHostIds = read.hosts == null
      ? list.filter((host) => host.id !== main && host.permitted !== false).map((host) => host.id)
      : read.hosts.filter((id) => id !== main);
    repaint();
  }

  async function wake() {
    await connections.hostConnection(mainId()).wake().catch(() => {});
    repaint();
  }

  return {
    place, chipText, selectMain, setMainHost, toggleChild, refresh, warmHosts, wake,
    /** 画面の外へ渡す鍵。手元（Plus のブラウザーでは土台）は実 ID でも 'local' で返す（会話の作成・読み込みが 'local' を手元の印に使う） */
    get mainHostId() { return isLocalId(mainId()) ? 'local' : mainId(); },
    get childHostIds() { return childHostIds; },
  };
}
