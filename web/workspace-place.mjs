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
 * @param {{ hostConnection: (hostId: string) => { state: string, capabilities: object | null, request: Function, wake: Function } }} o.connections
 * @param {(hostId: string) => boolean} [o.canOpen] そのホストをメインとして開けるか。既定は手元だけ
 * @param {() => string} o.getCwd 今の作業場所
 * @param {(path: string) => void} o.setCwd 作業場所を変える（次のターンから適用）
 * @param {() => { value: string }[]} [o.recent] 手元の最近のフォルダー
 * @param {() => string} [o.sessionId] 今の会話（まだ無ければ ''）
 * @param {() => void} o.repaint チップとポップの描き直し
 */
export function createWorkspacePlace({ localHost, remoteHosts = () => null, plusHosts = () => null, connections, canOpen, getCwd, setCwd, recent = () => [], sessionId = () => '', repaint }) {
  let mainHostId = localHost().id;
  let childHostIds = [];
  /** ホストごとに最後に使ったフォルダー（メインを戻したとき、そのホストの先頭に戻す） */
  const lastFolder = new Map();
  const openable = canOpen ?? ((hostId) => hostId === localHost().id || hostId === 'local');

  // 口を張るのは手元とメインに選んだホストだけ（一覧に並べただけのホストに接続を張らない）。ほかは一覧の元の情報から決める
  const stateOf = (hostId) => (hostId === localHost().id || hostId === mainHostId ? connections.hostConnection(hostId).state : undefined);

  function hosts() {
    return pickerHosts({ local: localHost(), remoteHosts: remoteHosts(), plusHosts: plusHosts(), stateOf, canOpen: openable });
  }

  const nameOf = (hostId, list = hosts()) => list.find((host) => host.id === hostId)?.name ?? hostId;

  function firstFolder(hostId) {
    if (lastFolder.has(hostId)) return lastFolder.get(hostId);
    return hostId === localHost().id ? recent()[0]?.value ?? getCwd() : '';
  }

  /** ポップに渡す形 */
  function place() {
    const list = hosts();
    const local = list[0].id;
    return {
      hosts: list, mainHostId, childHostIds,
      mainFixed: false,
      folderUnavailable: !openable(mainHostId),
      cloudStopped: stateOf(mainHostId) === 'cloud-stopped',
      host: nameOf(mainHostId, list),
      localHostId: local,
    };
  }

  /** チップの字（ホスト名 / フォルダー名） */
  function chipText(cwd = getCwd()) {
    const folderName = cwd ? baseName(cwd) : t('composer.cwd.unset');
    return placeLabel({ hostName: nameOf(mainHostId), folderName });
  }

  function selectMain(nextMainId) {
    const from = mainHostId;
    if (getCwd()) lastFolder.set(from, getCwd());
    const next = changeMain({ mainHostId, childHostIds, cwd: getCwd(), nextMainId, firstFolder });
    if (!next.changed) return;
    mainHostId = next.mainHostId;
    childHostIds = next.childHostIds;
    if (next.cwd && next.cwd !== getCwd()) setCwd(next.cwd);
    void saveChildren();
    repaint();
  }

  function toggleChild(hostId, allowed) {
    if (hostId === mainHostId) return;
    const has = childHostIds.includes(hostId);
    if (allowed === has) return;
    childHostIds = allowed ? [...childHostIds, hostId] : childHostIds.filter((id) => id !== hostId);
    void saveChildren();
    repaint();
  }

  /** 会話があり、メインのホストが子の許可の保存を名乗っているときだけ保存する。失敗したら欄の中の値はそのまま残す */
  async function saveChildren() {
    const sid = sessionId();
    const connection = connections.hostConnection(mainHostId);
    if (!sid || !connection.capabilities?.features?.childHosts) return;
    await connection.request('sessions.setChildHosts', { sessionId: sid, hosts: childHostIds }).catch(() => {});
  }

  /** ポップを開いたとき。メインのホストから会話の子に許すホストを読み直す（null は制限なし = メイン以外の許可されたホストすべて） */
  async function refresh() {
    const sid = sessionId();
    const connection = connections.hostConnection(mainHostId);
    if (!sid || !connection.capabilities?.features?.childHosts) return;
    const read = await connection.request('sessions.childHosts', { sessionId: sid }).catch(() => null);
    if (!read) return;
    const list = hosts();
    childHostIds = read.hosts == null
      ? list.filter((host) => host.id !== mainHostId && host.permitted !== false).map((host) => host.id)
      : read.hosts.filter((id) => id !== mainHostId);
    repaint();
  }

  async function wake() {
    await connections.hostConnection(mainHostId).wake().catch(() => {});
    repaint();
  }

  return {
    place, chipText, selectMain, toggleChild, refresh, wake,
    get mainHostId() { return mainHostId; },
    get childHostIds() { return childHostIds; },
  };
}
