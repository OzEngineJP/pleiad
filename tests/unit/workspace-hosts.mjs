// 入力欄の作業場所ポップに渡すホストの一覧とメイン変更の連動（web/workspace-hosts.mjs）の試験。画面のない純粋な関数。
//   - pickerHosts: 先頭は手元・Plus の一覧と委譲のホストを重ねず足す・状態ごとの「選べる／利用権なし」
//   - changeMain: メインを変えると 3 点（子から外す・先頭のフォルダー・表示）が一緒に変わる。同じホストなら何も変えない
//   - placeLabel: 「ホスト名 / フォルダー名」
import { pickerHosts, changeMain, placeLabel, hostStatusText, singleLocalHost, omitHostInSingleLocal } from '../../web/workspace-hosts.mjs';
import { t as t_ } from '../../web/i18n.mjs';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createTransport } from '../../web/transport.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';

export const name = 'workspace-hosts';
export const title = '作業場所ポップのホスト一覧・メイン変更の 3 点の連動・チップの表示';

export default async function (t) {
  {
    const local = { id: 'cloud:new', cloud: true, name: 'クラウド' };
    const hosts = pickerHosts({ local, plusHosts: [local], stateOf: () => 'cloud-stopped' });
    t.ok('未起動のクラウドは 1 行で送信時の起動を案内する', hosts.length === 1 && hosts[0].status === '停止中 · 送ると起動します');
  }
  // ---- 一覧
  {
    const plusHosts = ['ready', 'online', 'approval-required', 'sign-in-required', 'no-access']
      .map(status => ({ id: status, kind: 'pc', status }));
    const local = { id: 'local' };
    const rows = pickerHosts({ local, plusHosts }).slice(1);
    t.ok('接続前の PC は一覧の承認・権限表示にかかわらず接続中で選べる',
      rows.length === plusHosts.length && rows.every(row => row.state === 'connecting' && row.available && row.permitted));
    const [, denied] = pickerHosts({ local, plusHosts, stateOf: id => id === 'ready' ? 'no-access' : undefined });
    t.ok('接続先から利用権なしと分かったら一覧より優先する', denied.state === 'no-access' && !denied.available && !denied.permitted);
  }
  {
    const hosts = pickerHosts({ local: { id: 'local', name: 'Studio' } });
    t.ok('手元だけでも 1 行・選べて利用権あり', hosts.length === 1 && hosts[0].id === 'local' && hosts[0].name === 'Studio' && hosts[0].available && hosts[0].permitted);
    t.ok('手元の名前が無ければ「この PC」', pickerHosts({ local: { id: 'local' } })[0].name === 'この PC');
  }
  {
    const hosts = pickerHosts({
      local: { id: 'local', name: 'Studio' },
      plusHosts: [
        { id: 'cloud1', name: 'Cloud', kind: 'cloud', status: 'stopped' },
        { id: 'pc-off', name: 'Laptop', kind: 'pc', status: 'offline' },
        { id: 'pc-old', name: 'Old', kind: 'pc', status: 'online', updateRequired: true },
        { id: 'pc-ok', name: 'Desk', kind: 'pc', status: 'online' },
      ],
      remoteHosts: { 'pc-ok': { name: 'Desk (delegated)' }, deleg: { name: 'Remote', online: false } },
      stateOf: (id) => (id === 'pc-ok' ? 'ready' : id === 'denied' ? 'no-access' : undefined),
    });
    const by = Object.fromEntries(hosts.map((h) => [h.id, h]));
    t.ok('先頭は手元', hosts[0].id === 'local');
    t.ok('同じ id は 1 行にまとめる（Plus の名前を使う）', hosts.filter((h) => h.id === 'pc-ok').length === 1 && by['pc-ok'].name === 'Desk');
    t.ok('止まっているクラウドは印を付けずに選べる（送ると起こす）', by.cloud1.available && by.cloud1.status === hostStatusText('ready') && by.cloud1.state === 'ready');
    t.ok('オフラインのホストはメインに選べないが、利用権はある', !by['pc-off'].available && by['pc-off'].permitted);
    t.ok('アップデートが要るホストは選べない', !by['pc-old'].available && by['pc-old'].status === hostStatusText('update-required'));
    t.ok('つながっているホストは選べる', by['pc-ok'].available && by['pc-ok'].permitted);
    t.ok('委譲のホストが落ちていればオフライン', !by.deleg.available && by.deleg.status === hostStatusText('offline'));
  }
  {
    const denied = pickerHosts({ local: { id: 'local' }, remoteHosts: { denied: { name: 'Denied' } }, stateOf: (id) => (id === 'denied' ? 'no-access' : undefined) })[1];
    t.ok('利用権の無いホストは permitted:false（子にも許可・メインとも押せない）', denied.permitted === false && denied.available === false);
  }
  {
    const hosts = pickerHosts({ local: { id: 'local' }, remoteHosts: { far: { name: 'Far' } }, stateOf: () => 'ready', canOpen: (id) => id === 'local' });
    t.ok('口が無いホストは、つながる印でも選べず「ここからはまだ使えません」', hosts[1].available === false && hosts[1].permitted && hosts[1].status === hostStatusText('ready', { noTransport: true }));
  }
  {
    const stateOf = (id) => (id === 'ra' || id === 'rv' ? 'no-access' : undefined);
    const rows = pickerHosts({ local: { id: 'local' }, remoteHosts: { ra: { name: 'Reapprove' }, rv: { name: 'Revoked' } }, stateOf, reasonOf: (id) => (id === 'ra' ? 'reapprove' : undefined) });
    const [, ra, rv] = rows;
    t.ok('もう一度の許可が要る PC は、設定の「ほかの PC へ」と同じ言い方で理由と直し方の tip を付ける',
      !ra.available && !ra.permitted && ra.status === t_('settings.remote.hosts.reapprove') && ra.tip === t_('composer.place.status.reapproveTip'));
    t.ok('それ以外の選べない行は、理由の文言をそのまま tip にする', rv.status === hostStatusText('no-access') && rv.tip === rv.status);
    const ok = pickerHosts({ local: { id: 'local' } })[0];
    t.ok('選べる行に tip は付かない', !('tip' in ok));
  }
  {
    // 端末の線の reapprove は、口の no-access の理由として一覧へ届く
    const listeners = new Set();
    const bridge = {
      async open() { return { ok: true, url: 'http://127.0.0.1:52010/?token=tok', status: { state: 'connected' } }; },
      async http() { return { ok: false }; },
      onStatus: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    };
    class Socket { constructor() { this.readyState = 0; } send() {} close() {} }
    const connections = createHostConnections({
      localHostId: 'local', local: { connected: true, generation: 1, ready: {}, request: () => Promise.resolve({}), subscribe: () => () => {}, subscribeStatus: () => () => {} },
      desktop: { create: (hostId) => createDesktopHostConnection(hostId, { bridge, createTransport, message: (k) => k, protocolVersion: 4, WebSocketCtor: Socket }) },
    });
    connections.hostConnection('pcreapprovezzzzzzzzzzzzzzz');
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.ok('口が張れている間は理由が無い', connections.hostReasonIfOpen('pcreapprovezzzzzzzzzzzzzzz') === undefined);
    for (const listener of listeners) listener({ hostId: 'pcreapprovezzzzzzzzzzzzzzz', status: { state: 'reapprove' } });
    t.ok('reapprove で no-access になり、理由が reapprove で残る',
      connections.hostStateIfOpen('pcreapprovezzzzzzzzzzzzzzz') === 'no-access' && connections.hostReasonIfOpen('pcreapprovezzzzzzzzzzzzzzz') === 'reapprove');
    connections.closeAll();
  }
  {
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`h${i}`, { name: `Host ${i}` }]));
    t.ok('12 ホストを並べられる', pickerHosts({ local: { id: 'local' }, remoteHosts: many }).length === 12);
  }

  // ---- 手元の PC 1 台だけかの判定
  {
    const local = { id: 'local' };
    t.ok('個人で両方の一覧が空なら手元 1 台', singleLocalHost({ local, remoteHosts: {}, plusHosts: [] }));
    t.ok('委譲の一覧が未取得なら確定しない', singleLocalHost({ local, remoteHosts: null, plusHosts: [] }) === null);
    t.ok('Plus の一覧が未取得なら確定しない', singleLocalHost({ local, remoteHosts: {}, plusHosts: null }) === null);
    t.ok('オフラインの委譲先も 2 台目に数える', singleLocalHost({ local, remoteHosts: { far: { online: false } }, plusHosts: null }) === false);
    t.ok('停止中のクラウドも 2 台目に数える', !singleLocalHost({ local, remoteHosts: {}, plusHosts: [{ id: 'cloud:1', kind: 'cloud', status: 'stopped' }] }));
    t.ok('共有先も 2 台目に数える', !singleLocalHost({ local, remoteHosts: {}, plusHosts: [{ id: 'shared', mine: false }] }));
    t.ok('手元と同じ実 ID は重ねて数えない', singleLocalHost({ local, remoteHosts: {}, plusHosts: [{ id: 'own-host' }], ownHostId: 'own-host' }));
    t.ok('個人の workspaceHosts の空の答えでも手元 1 台', singleLocalHost({ local, remoteHosts: {}, plusHosts: [], workspace: { workspaceId: null, hosts: [] } }));
    t.ok('個人の workspaceHosts に載った別のホストは 2 台目に数える', !singleLocalHost({ local, remoteHosts: {}, plusHosts: [], workspace: { workspaceId: 'personal', hosts: [{ id: 'pc2' }] } }));
    const offWorkspace = watchCurrentWorkspace({ getState: () => ({ current: 'org', status: 'ready' }) });
    t.ok('組織では手元 1 台にしない', !singleLocalHost({ local, remoteHosts: {}, plusHosts: [], workspace: { workspaceId: 'org', hosts: [] } }));
    offWorkspace();
    watchCurrentWorkspace(null)();
    t.ok('ブラウザーのクラウドは手元の PC にしない', !singleLocalHost({ local: { id: 'cloud:new', cloud: true }, remoteHosts: {}, plusHosts: [] }));
    const plusHosts = [];
    const before = singleLocalHost({ local, remoteHosts: {}, plusHosts });
    plusHosts.push({ id: 'shared-later' });
    t.ok('後から共有先が増えたら 1 台の判定を外れる', before && !singleLocalHost({ local, remoteHosts: {}, plusHosts }));
    const quiet = { mainHostId: 'local', localHostId: 'local' };
    t.ok('1 台と確定した時だけホストを省く', omitHostInSingleLocal({ ...quiet, singleLocal: true }));
    const note = { summaryNote: '子への制限なし', explanation: '案内' };
    t.ok('1 台なら「子にも許可」の案内があっても省き、2 台以上なら省かない',
      omitHostInSingleLocal({ ...quiet, ...note, singleLocal: true }) && !omitHostInSingleLocal({ ...quiet, ...note, singleLocal: false }));
    t.ok('1 台でも未選択・ワークスペース外・フォルダーが使えない間は省かない',
      ['unset', 'outsideWorkspace', 'folderUnavailable'].every(key => !omitHostInSingleLocal({ ...quiet, singleLocal: true, [key]: true })));
    t.ok('確かめられない（未取得・取得失敗の null）時と複数の時は省かない',
      !omitHostInSingleLocal({ ...quiet, singleLocal: null }) && !omitHostInSingleLocal({ ...quiet, singleLocal: false }) && !omitHostInSingleLocal(quiet));
  }

  // ---- メイン変更の 3 点
  {
    const firstFolder = (id) => ({ b: '/home/b/recent', c: undefined })[id];
    const next = changeMain({ mainHostId: 'a', childHostIds: ['b', 'c'], cwd: '/work/a', nextMainId: 'b', firstFolder });
    t.ok('新しいメインは子から外れる', next.changed && next.mainHostId === 'b' && next.childHostIds.join() === 'c');
    t.ok('フォルダーはそのホストの先頭に変わる', next.cwd === '/home/b/recent');
    const empty = changeMain({ mainHostId: 'a', childHostIds: [], cwd: '/work/a', nextMainId: 'c', firstFolder });
    t.ok('先頭のフォルダーが無ければ空にする（前のホストのパスを残さない）', empty.cwd === '' && empty.mainHostId === 'c');
    const same = changeMain({ mainHostId: 'a', childHostIds: ['b'], cwd: '/work/a', nextMainId: 'a', firstFolder });
    t.ok('同じホストを選び直しても何も変えない', !same.changed && same.cwd === '/work/a' && same.childHostIds.join() === 'b');
    const input = ['b'];
    changeMain({ mainHostId: 'a', childHostIds: input, cwd: '', nextMainId: 'b', firstFolder });
    t.ok('元の配列は書き換えない', input.join() === 'b');
  }

  // ---- 表示
  t.ok('ホスト名 / フォルダー名', placeLabel({ hostName: 'Studio', folderName: 'pleiad' }) === 'Studio / pleiad');
  t.ok('ホスト名が無ければフォルダー名だけ', placeLabel({ hostName: '', folderName: 'pleiad' }) === 'pleiad');
  t.ok('知らない状態は「つながりません」', hostStatusText('???') === hostStatusText('error'));
}
