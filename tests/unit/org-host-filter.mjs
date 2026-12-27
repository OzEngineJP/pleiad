// 組織のワークスペースで組織につないでいない PC を使わせない（A）と、サイドバーの絞り込みを作る物の初期値に引き継ぐ（B）の試験。画面のない部分。
//   - creationDefaults（web/new-item-defaults.mjs）: chat・thread・bot・channel ごとに引き継ぐ値・既定のエージェント・つないでいないホスト
//   - pickerHosts / defaultMainHost（web/workspace-hosts.mjs）: 組織の行・使えない行の理由と「つなぐ」・新しい会話の既定
//   - createWorkspacePlace（web/workspace-place.mjs）: 既定のホスト・つないでいないホスト・送れない理由・絞り込みからの初期値
//   - newDraft（web/channels/bot-model.mjs）: bot の下書きに絞り込みの初期値を入れる
import { creationDefaults } from '../../web/new-item-defaults.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceHosts, channelHosts, pickerHosts, threadHosts, defaultMainHost, workspaceHostsFromPlus } from '../../web/workspace-hosts.mjs';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';
import { newDraft } from '../../web/channels/bot-model.mjs';
import { t as tr } from '../../web/i18n.mjs';
import { createWorkspaceHostGate } from '../../web/workspace-host-gate.mjs';
import { createPlusReachWatch } from '../../core/plus/reach-watch.mjs';
import { watchCurrentWorkspace, hostInWorkspace } from '../../web/current-workspace.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'org-host-filter';
export const title = '組織につないでいない PC を使わせない・絞り込みを作る物の初期値に引き継ぐ';

const ORG = { name: 'Acme Studio', localShared: false, hosts: [{ id: 'pcorgzzzzzzzzzzzzzztgtrg23', name: 'Desk', kind: 'pc', status: 'online' }] };

function place({ workspace = () => null, plusHosts = () => null, remoteHosts = () => null } = {}) {
  const caps = { features: { childHosts: true }, hostName: 'Studio' };
  const connection = { capabilities: caps, onState: () => () => {}, readCapabilities: async () => caps, request: async () => ({ hosts: [] }) };
  let cwd = 'D:/work';
  return createWorkspacePlace({
    localHost: () => ({ id: 'hostownzzzzzzzzzzzzl56od73', name: 'Studio' }),
    remoteHosts, plusHosts,
    connections: { hostConnection: () => connection, hostStateIfOpen: () => 'ready', hasTransport: () => true },
    canOpen: () => true,
    getCwd: () => cwd, setCwd: (p) => { cwd = p; },
    repaint: () => {},
    workspace,
  });
}

export default async function (t) {
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  t.after?.(() => setOwnHostSource(null));
  // ---- creationDefaults
  {
    const opts = { defaultHost: 'hostownzzzzzzzzzzzzl56od73', defaultBackend: 'codex', blockedHost: (id) => id === 'pc-out' };
    const filter = { backends: ['claude', 'codex'], dir: 'D:/repo', status: '作業中', origin: 'external', host: 'pcorgzzzzzzzzzzzzzztgtrg23' };
    const chat = creationDefaults(filter, opts, 'chat');
    t.ok('chat はホスト・フォルダー・状態・エージェントを引き継ぐ', chat.hostId === 'pcorgzzzzzzzzzzzzzztgtrg23' && chat.cwd === 'D:/repo' && chat.status === '作業中' && chat.backend === 'codex', chat);
    t.ok('複数のエージェントを選んでいて既定が無ければ先頭', creationDefaults({ backends: ['claude', 'agy'] }, opts, 'chat').backend === 'claude');
    t.ok('出所（Pleiad の外）は初期値に使わない', !('origin' in chat));
    t.ok('つないでいないホストを絞り込んでいても、作成には既定のホストを使う', creationDefaults({ host: 'pc-out' }, opts, 'chat').hostId === 'hostownzzzzzzzzzzzzl56od73');
    t.ok('ホストを絞っていなければ既定のホスト', creationDefaults({}, { ...opts, defaultHost: 'cloudzzzzzzzzzzzzzzsuqzjlw' }, 'chat').hostId === 'cloudzzzzzzzzzzzzzzsuqzjlw');
    t.ok('状態を絞っていなければ undefined（呼び手の既定のまま）、状態なし（null）はそのまま', creationDefaults({}, opts, 'chat').status === undefined && creationDefaults({ status: null }, opts, 'chat').status === null);
    const thread = creationDefaults(filter, opts, 'thread');
    t.ok('スレッドはフォルダーと状態だけ（エージェントの絞り込みは使わない）', thread.cwd === 'D:/repo' && thread.status === '作業中' && !('backend' in thread) && !('hostId' in thread));
    const bot = creationDefaults(filter, opts, 'bot');
    t.ok('bot はホスト・触れてよいフォルダー・エージェント', bot.hostId === 'pcorgzzzzzzzzzzzzzztgtrg23' && bot.backend === 'codex' && bot.folders.length === 1 && bot.folders[0].path === 'D:/repo' && bot.folders[0].access === 'rw');
    t.ok('フォルダーを絞っていなければ bot のフォルダーは空', creationDefaults({}, opts, 'bot').folders.length === 0);
    const channel = creationDefaults(filter, opts, 'channel');
    t.ok('チャンネルはホストだけ', Object.keys(channel).join() === 'hostId' && channel.hostId === 'pcorgzzzzzzzzzzzzzztgtrg23');
  }

  // ---- pickerHosts（組織）
  {
    const list = pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73', name: 'Studio' }, remoteHosts: { 'pc-home': { name: 'Home' } }, workspace: ORG });
    const by = Object.fromEntries(list.map((h) => [h.id, h]));
    t.ok('組織につないだホストは使える', by['pcorgzzzzzzzzzzzzzztgtrg23'].available !== false && !by['pcorgzzzzzzzzzzzzzztgtrg23'].tip);
    t.ok('組織に追加していない PC は、自分のものでも出さない（グレーでも出さない）', !by['pc-home'] && !by.local && list.length === 1, list.map((h) => h.id));
    const shared = pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: { ...ORG, localShared: true } });
    t.ok('この PC を組織に追加していれば先頭で使える', shared[0].id === 'hostownzzzzzzzzzzzzl56od73' && shared[0].available !== false);
    const owned = pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: { ...ORG, hosts: [{ id: 'pcorgzzzzzzzzzzzzzztgtrg23', name: 'Desk', kind: 'pc', status: 'online', ownerName: '佐藤 葵' }] } });
    t.ok('ホストに持ち主の名前を付ける', owned[0].ownerName === '佐藤 葵', owned);
    t.ok('個人のワークスペースは今のまま（理由を付けない）', pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, remoteHosts: { 'pc-home': { name: 'Home' } } }).every((h) => !h.tip));
  }

  // ---- 組織のホストの判定は 1 か所（Plus のホストの一覧の workspaces）
  {
    const rows = [
      { id: 'cloudzzzzzzzzzzzzzzsuqzjlw', name: 'Cloud', kind: 'cloud', status: 'ready', workspaces: [{ tenantId: 'org-1', shared: true }] },
      { id: 'pc-added', name: 'Added', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org-1', shared: true }], ownerName: '田中' },
      { id: 'pc-mine', name: 'Mine', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org-1', shared: false }] },
      { id: 'pcotherzzzzzzzzzzzz4kwj5hs', name: 'Other', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org-2', shared: true }] },
      { id: 'pc-old', name: 'Old', kind: 'pc', status: 'online' },
    ];
    t.ok('hostInWorkspace: 追加した PC とクラウドだけ。追加していない自分の PC・別の組織の PC・workspaces の無い行（古い Plus）は含めない',
      rows.filter((h) => hostInWorkspace(h, 'org-1')).map((h) => h.id).join() === 'cloudzzzzzzzzzzzzzzsuqzjlw,pc-added');
    const web = fileURLToPath(new URL('../../web/', import.meta.url));
    const bypass = readdirSync(web, { recursive: true }).filter(file =>
      /\.(?:mjs|js|tsx?)$/.test(file) && !/^(generated|vendor)[\\/]/.test(file) &&
      !['workspace-hosts.mjs', 'sidebar-search.mjs'].includes(file) &&
      /\b(?:pickerHosts|searchHostList)\b/.test(readFileSync(join(web, file), 'utf8').replace(/\/\/.*/g, '')));
    t.ok('画面から元のホスト一覧を直接使わない', bypass.length === 0, bypass);
    for (const own of ['pc-mine', 'cloudzzzzzzzzzzzzzzsuqzjlw']) {
      const workspace = workspaceHostsFromPlus({ workspaceId: 'org-1', hosts: rows, localId: own });
      const local = { id: own, name: 'Base' };
      const host = { workspace: () => workspace, ownHostId: () => own, plusHosts: () => rows,
        remoteHosts: () => ({ private: { name: 'Private' } }) };
      const ids = list => list.map(h => h.id).join();
      for (const list of [workspaceHosts({ workspace, local }), channelHosts(host, 'create'), channelHosts(host), channelHosts(host, 'place')]) {
        t.ok(own + ' の入力欄・作成・脇の一覧・スレッドで共有先と名前が一致する',
          ids(list) === 'cloudzzzzzzzzzzzzzzsuqzjlw,pc-added' && list[0].name === 'Cloud', list);
      }
      host.workspace = () => null;
      t.ok('個人では手元・ほかの Plus ホスト・直接接続を残す', channelHosts(host).map(h => h.id).join() ===
        [own, ...rows.filter(h => h.id !== own).map(h => h.id), 'private'].join());
    }
    const org = workspaceHostsFromPlus({ workspaceId: 'org-1', name: 'Acme', hosts: rows, localId: 'pc-mine' });
    t.ok('ブラウザーが組む組織のホスト: 追加した PC とクラウド、持ち主の名前つき。追加していない PC は入れない',
      org.hosts.map((h) => h.id).join() === 'cloudzzzzzzzzzzzzzzsuqzjlw,pc-added' && org.hosts[1].ownerName === '田中' && org.localShared === false, org);
    t.ok('新しい会話の既定は組織のクラウド（組織の PC が先に並んでいても）', defaultMainHost(pickerHosts({ local: { id: 'x' }, workspace: { ...org, hosts: [org.hosts[1], org.hosts[0]] } }), { localId: 'x', workspace: org }) === 'cloudzzzzzzzzzzzzzzsuqzjlw');
  }
  {
    // ブラウザーが組む組織の行も、ほかの人のクラウドの印（mine: false）を保つ。落とすと、既定が他人のクラウドになり、止まったときの読みが自分の側へ向く
    const shared = [{ id: 'others', kind: 'cloud', mine: false, workspaces: [{ tenantId: 'org-1', shared: true }] },
      { id: 'own', kind: 'cloud', workspaces: [{ tenantId: 'org-1' }] }];
    const org = workspaceHostsFromPlus({ workspaceId: 'org-1', hosts: shared });
    t.ok('workspaceHostsFromPlus は mine: false だけを残す', org.hosts[0].mine === false && !('mine' in org.hosts[1]), org);
    t.ok('他人のクラウドが先頭でも、自分のクラウドを既定にする',
      defaultMainHost(pickerHosts({ local: { id: 'x' }, workspace: org }), { localId: 'x', workspace: org }) === 'own');
  }
  // ---- スレッドを始めるホスト
  {
    const row = (id, kind, shared, more = {}) => ({ id, name: id, kind, status: kind === 'cloud' ? 'ready' : 'online', workspaces: [{ tenantId: 'org-1', shared }], ...more });
    const listed = [row('cloud-mine', 'cloud', false), row('cloud-team', 'cloud', true, { mine: false, ownerName: '田中' }), row('pc-team', 'pc', true)];
    const at = (workspace, own = 'pc-own') => ({ workspace: () => workspace, ownHostId: () => own, localHost: () => ({ name: 'Own' }), remoteHosts: () => ({ direct: { name: 'Direct' } }) });
    const desk = (more, hosts = listed) => at({ id: 'org-1', name: 'Acme', localShared: true, hosts, ...more });
    const ids = r => r.hosts.map(h => h.id).join();
    const room = { people: [{ uid: 'me' }, { uid: 'mate' }] };
    const open = threadHosts(desk({ localAccepts: true }), room);
    t.ok('チームのスレッドは共有ホストだけで始める。共有していない自分のクラウドと直接つないだ PC は出さない', ids(open) === 'pc-own,cloud-team,pc-team', open);
    t.ok('残るホストの名前と持ち主が分かる', open.hosts[1].name === 'cloud-team' && open.hosts[1].ownerName === '田中', open.hosts);
    const closed = threadHosts(desk({ localAccepts: false }), room);
    t.ok('持ち主が同意していないこの PC では始めない', ids(closed) === 'cloud-team,pc-team', closed);
    t.ok('最初に選ぶのは渡したホスト。始められないホストなら共有ホストから選ぶ',
      threadHosts(desk({}), room, 'pc-team').id === 'pc-team' && threadHosts(desk({}), room, 'cloud-mine').id === 'cloud-team', threadHosts(desk({}), room, 'cloud-mine'));
    const none = threadHosts(desk({}, [listed[0]]), room);
    t.ok('共有ホストが無ければ何も選ばない', none.hosts.length === 0 && none.id === null, none);
    const browser = own => threadHosts(at(workspaceHostsFromPlus({ workspaceId: 'org-1', hosts: listed, localId: own }), own), room);
    t.ok('ブラウザー版も同じ。土台が共有していない自分のクラウドでも出さない', ids(browser('cloud-mine')) === 'cloud-team,pc-team' && ids(browser('pc-team')) === 'pc-team,cloud-team', browser('cloud-mine'));
    const personal = threadHosts(at(null), room, 'direct');
    t.ok('個人では今までどおり全部から選べる', ids(personal) === 'pc-own,direct' && personal.id === 'direct' && threadHosts(at(null), room).id === 'pc-own', personal);
    const owned = (id, kind, ownerUid, ownerRole) => row(id, kind, true, { workspaces: [{ tenantId: 'org-1', shared: true, ownerUid, ownerRole }] });
    const roles = threadHosts(desk({}, [owned('cloud-other', 'cloud', 'other', 'member'), owned('cloud-admin', 'cloud', 'other', 'owner'), owned('pc-admin', 'pc', 'other', 'admin'), owned('pc-mate', 'pc', 'mate', 'member'), owned('pc-other', 'pc', 'other', 'member')]), room);
    t.ok('普通のメンバーの PC・クラウドは、持ち主が入っているチャンネルでだけ選べる。所有者・管理者の物はいつでも選べる', ids(roles) === 'cloud-admin,pc-admin,pc-mate', roles);
  }
  // ---- defaultMainHost
  {
    const hosts = [{ id: 'shared', kind: 'cloud', mine: false }, { id: 'own', kind: 'cloud', status: 'stopped' }];
    t.ok('他人の共有クラウドが先頭でも、自分の停止中のクラウドを選ぶ',
      defaultMainHost(hosts, { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: { hosts } }) === 'own');
  }
  {
    const list = pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: ORG });
    t.ok('組織の既定は、使える組織のホストの先頭', defaultMainHost(list, { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: ORG }) === 'pcorgzzzzzzzzzzzzzztgtrg23');
    t.ok('前に選んだホストが使えればそれ', defaultMainHost(pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: { ...ORG, hosts: [...ORG.hosts, { id: 'pc-2', kind: 'pc', status: 'online' }] } }), { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: ORG, preferred: 'pc-2' }) === 'pc-2');
    t.ok('前に選んだホストが組織につないでいなければ使わない', defaultMainHost(list, { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: ORG, preferred: 'hostownzzzzzzzzzzzzl56od73' }) === 'pcorgzzzzzzzzzzzzzztgtrg23');
    const cloudOnly = { name: 'Acme Studio', localShared: false, hosts: [{ id: 'cloudzzzzzzzzzzzzzz2bvbtnh', kind: 'cloud', status: 'stopped' }] };
    t.ok('止まっている組織のクラウドも既定にする（送れば起こす）', defaultMainHost(pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: cloudOnly }), { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: cloudOnly }) === 'cloudzzzzzzzzzzzzzz2bvbtnh');
    const placeholder = { name: 'Acme Studio', localShared: false, hosts: [{ id: 'cloud:acme', kind: 'cloud', status: 'none' }] };
    t.ok('実 ID の無い仮のクラウドの行は既定にしない（未選択）', defaultMainHost(pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' }, workspace: placeholder, canOpen: (id) => !id.startsWith('cloud:') }), { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: placeholder }) === null);
    t.ok('個人のワークスペースは手元', defaultMainHost(pickerHosts({ local: { id: 'hostownzzzzzzzzzzzzl56od73' } }), { localId: 'hostownzzzzzzzzzzzzl56od73', workspace: null }) === 'hostownzzzzzzzzzzzzl56od73');
  }

  // ---- 新しい組織のワークスペースの未作成クラウド（cloud:new）
  {
    const fresh = { id: 'cloud:new', kind: 'cloud', status: 'offline', workspaces: [{ tenantId: 'org-new', shared: false }] };
    const local = { id: 'cloud:new', cloud: true, name: 'クラウド' };
    const wsOnly = workspaceHostsFromPlus({ workspaceId: 'org-new', name: 'New Org', hosts: [fresh], localId: 'cloud:new' });
    t.ok('未作成のクラウドは新しい組織のホスト一覧に含まれ、localShared になる',
      wsOnly.localShared === true && wsOnly.hosts.length === 1 && wsOnly.hosts[0].id === 'cloud:new', wsOnly);
    const listOnly = pickerHosts({ local, workspace: wsOnly, stateOf: () => 'cloud-stopped' });
    t.ok('未作成のクラウドは組織の作業場所に 1 行出て、送ると起動する案内になる',
      listOnly.length === 1 && listOnly[0].id === 'cloud:new' && listOnly[0].available === true && listOnly[0].status === tr('composer.place.cloudWake'), listOnly);
    t.ok('未作成のクラウドだけの組織では cloud:new が既定になる',
      defaultMainHost(listOnly, { localId: 'cloud:new', workspace: wsOnly }) === 'cloud:new');
    const wsWithOthers = workspaceHostsFromPlus({
      workspaceId: 'org-new', name: 'New Org', localId: 'cloud:new',
      hosts: [
        { id: 'pc-shared', name: 'Shared PC', kind: 'pc', status: 'ready', workspaces: [{ tenantId: 'org-new', shared: true }] },
        { id: 'cloud-other', name: 'Others Cloud', kind: 'cloud', mine: false, status: 'ready', workspaces: [{ tenantId: 'org-new', shared: true }] },
        fresh,
      ],
    });
    const listWithOthers = pickerHosts({ local, workspace: wsWithOthers, stateOf: (id) => id === 'cloud:new' ? 'cloud-stopped' : 'ready' });
    t.ok('共有 PC や他人のクラウドが先頭にあっても、自分の未作成クラウド（cloud:new）を既定にする',
      defaultMainHost(listWithOthers, { localId: 'cloud:new', workspace: wsWithOthers }) === 'cloud:new', listWithOthers);
    const cloudConn = { state: 'cloud-stopped', cloud: true, capabilities: null, onState: () => () => {} };
    const freshPlace = createWorkspacePlace({
      localHost: () => local,
      connections: { hostConnection: () => cloudConn, hostStateIfOpen: () => 'cloud-stopped', hasTransport: () => true },
      getCwd: () => '', setCwd: () => {}, repaint: () => {},
      workspace: () => wsOnly,
      plusHosts: () => [fresh],
    });
    t.ok('新しい組織で未作成クラウドがあるときはブロックせず、未作成のクラウドが既定になる',
      freshPlace.defaultHostId === fresh.id && freshPlace.mainHostId === fresh.id && freshPlace.blockReason === null
      && freshPlace.place().hosts.length === 1 && freshPlace.place().hosts[0].id === 'cloud:new', freshPlace.place());
    const createRows = channelHosts({
      workspace: () => wsOnly, ownHostId: () => 'cloud:new', localHost: () => local,
      hostStateOf: () => 'cloud-stopped',
      hostConnections: { hostConnection: () => cloudConn },
      plusHost: { status: { state: 'cloud-stopped', freshCloud: true, cloudEnabled: true, host: fresh } },
    }, 'create');
    t.ok('新しい組織の未作成クラウドはチャンネル・bot の作成先として選べる',
      createRows.length === 1 && createRows[0].id === fresh.id && createRows[0].askable === true, createRows);
  }

  // ---- createWorkspacePlace
  {
    let ws = ORG;
    const p = place({ workspace: () => ws, remoteHosts: () => ({ 'pc-home': { name: 'Home' } }) });
    t.ok('組織の新しい会話の既定は組織のホスト', p.defaultHostId === 'pcorgzzzzzzzzzzzzzztgtrg23' && p.mainHostId === 'pcorgzzzzzzzzzzzzzztgtrg23');
    t.ok('つないでいないこの PC・ほかの PC は作成に使わない', p.blockedHost('hostownzzzzzzzzzzzzl56od73') && p.blockedHost('pc-home') && !p.blockedHost('pcorgzzzzzzzzzzzzzztgtrg23'));
    t.ok('知らないホストも組織のホストでなければ使わない', p.blockedHost('pc-unknown'));
    t.ok('組織のホストなら送れる', p.blockReason === null);
    p.presetDraftMain('pc-home');
    t.ok('絞り込みのホストがつないでいなければ、新しい会話は組織の既定のまま', p.mainHostId === 'pcorgzzzzzzzzzzzzzztgtrg23' && p.blockReason === null);
    ws = { ...ORG, hosts: [] };
    t.ok('組織につないだホストが 1 つも無ければ未選択で、送れない', p.defaultHostId === null && p.blockReason === 'unset' && p.chipText() === tr('composer.place.chooseHost'));
    ws = null;
    t.ok('個人のワークスペースでは何も断らない', !p.blockedHost('pc-home') && p.blockReason === null && p.defaultHostId === 'hostownzzzzzzzzzzzzl56od73');
    p.presetDraftMain('pc-home');
    t.ok('個人では絞り込みのホストが新しい会話のメインになる', p.mainHostId === 'pc-home');
    p.presetDraftMain('hostownzzzzzzzzzzzzl56od73');
    t.ok('絞り込みが手元なら手元', p.mainHostId === 'hostownzzzzzzzzzzzzl56od73');
  }

  // ---- bot の下書き
  {
    const d = newDraft([], { hostId: 'pcorgzzzzzzzzzzzzzztgtrg23', folders: [{ path: 'D:/repo', access: 'rw' }], backend: 'codex' });
    t.ok('bot の下書きは絞り込みのホスト・フォルダー・エージェントで始まる', d.hostId === 'pcorgzzzzzzzzzzzzzztgtrg23' && d.folders[0].path === 'D:/repo' && d.backend === 'codex' && d.step === 1);
    const plain = newDraft([]);
    t.ok('初期値が無ければこの PC・フォルダーなし', plain.hostId === 'hostownzzzzzzzzzzzzl56od73' && plain.folders.length === 0 && plain.backend === undefined);
  }

  // ---- 組織のゲート: 新しい会話の欄を開くだけでは会話を作らない（deferDraft）の判定
  {
    let selected = 'personal';
    let status = 'loading';
    const listeners = new Set();
    const store = {
      getState: () => ({ status, current: selected,
        items: [{ id: 'personal', kind: 'personal' }, { id: 'org-1', kind: 'organization', name: 'Acme Studio' }] }),
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
    const unwatch = watchCurrentWorkspace(store);
    try {
      let desktop = true;
      const gate = createWorkspaceHostGate({ request: () => new Promise(() => {}), enabled: () => desktop, onChange: () => {}, target: null });
      t.ok('選択が読めるまでは、組織かもしれないので作成を遅らせる', gate.active === true);
      const { createMainControls } = await import('../../web/composer/main-controls.mjs');
      const startup = (request) => createMainControls({
        transport: { request }, runtime: {}, sessions: [], hostConnections: { hostConnection: () => null },
      }).deferDraftSettled();
      const cloud = Promise.withResolvers();
      const delayed = startup(() => cloud.promise);
      status = 'ready';
      for (const fn of [...listeners]) fn();
      await new Promise(resolve => setTimeout(resolve, 10));
      cloud.resolve({ workspaceId: null, hosts: [{ id: 'cloud', kind: 'cloud' }] });
      t.ok('起動時に個人の一覧が遅れて届いてもクラウドがあれば手元に下書きを作らない', await delayed);
      const noReply = () => new Promise(() => {});
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        status = 'loading';
        for (const fn of [...listeners]) fn();
        let result;
        void startup(noReply).then(value => { result = value; });
        mock.timers.tick(500);
        status = 'ready';
        for (const fn of [...listeners]) fn();
        await setImmediate();
        mock.timers.tick(999);
        await setImmediate();
        t.ok('個人の一覧を待つ間は合計 1499 ms ではまだ決めない', result === undefined);
        mock.timers.tick(1);
        await setImmediate();
        t.ok('個人の一覧が届かなければ合計 1500 ms で手元に下書きを作る', result === false);
      } finally {
        mock.timers.reset();
      }
      t.ok('個人のワークスペースでは作成を遅らせない', gate.active === false);
      const localOnly = createWorkspaceHostGate({ enabled: () => true, includePersonal: true,
        request: async () => { throw new Error('offline'); }, onChange: () => {}, target: null, retryMs: [] });
      const loading = localOnly.load();
      t.ok('個人のホスト一覧が届く前も手元に下書きを作れる', !localOnly.active);
      await loading;
      t.ok('個人のホスト一覧を読めなくても手元に下書きを作れる', !localOnly.active);
      {
        const pc = { ...ORG.hosts[0], status: 'offline' };
        const catalog = createWorkspaceHostGate({ enabled: () => true, includePersonal: true,
          request: async () => ({ hosts: [pc] }), onChange() {}, target: null });
        await catalog.load();
        for (const workspace of [null, { ...ORG, hosts: [pc] }]) {
          let online = false;
          let opened;
          const host = { workspace: () => workspace, ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
            plusHosts: () => catalog.personalHosts, remoteHosts: () => ({ [pc.id]: { online } }),
            hostStateOf: () => opened };
          const row = () => channelHosts(host).find(h => h.id === pc.id);
          const scope = workspace ? '組織' : '個人';
          t.ok(scope + 'で起動時にオフラインの PC には問い合わせない', row()?.state === 'offline' && !row().askable);
          online = true;
          t.ok(scope + 'で Plus の一覧を取り直す前に復旧した PC へ、また問い合わせる',
            row()?.state === 'ready' && row().askable, row());
          opened = 'no-access';
          t.ok(scope + 'で画面の接続が拒否されたら問い合わせない', row()?.state === 'no-access' && !row().askable);
        }
      }
      {
        // 個人では、読めない（ホスト自身の画面だけ等の恒久の断り）も正しい空の答えも、読み直さない
        for (const [label, answer] of [['恒久の断り', Object.assign(new Error('host only'), { code: 'host_only' })], ['空の正しい答え', { workspaceId: null, hosts: [] }]]) {
          let calls = 0;
          const personal = createWorkspaceHostGate({ enabled: () => true, includePersonal: true,
            request: async () => { calls++; if (answer instanceof Error) throw answer; return answer; }, onChange: () => {}, target: null, retryMs: [1, 1, 1] });
          await personal.load();
          await new Promise(resolve => setTimeout(resolve, 30)); // wait: 読み直しが起きないことを確かめる（試験。ref 付きなので Node は生きている）
          t.ok('個人では' + label + 'とき読み直さない', calls === 1, String(calls));
        }
      }
      {
        // 起動の直後（サインイン前の空・Plus に届かない失敗）の後にログインが決まる・Plus に届くようになったら、
        // サーバーが出す workspaceHostsChanged（core/plus/reach-watch.mjs）で個人の一覧に停止中のクラウドが出る
        const stoppedCloud = { id: 'personal-cloud', name: 'Cloud', kind: 'cloud', status: 'stopped' };
        const target = new EventTarget();
        const reached = createPlusReachWatch();
        let session = { signedIn: false, reachable: true, account: null, uid: null };
        let phase = 'beforeSignIn';
        const answerNow = async () => {
          if (phase === 'beforeSignIn') return { workspaceId: null, hosts: [], localShared: false }; // signedIn が偽: 成功として空
          if (phase === 'unreachable') throw new Error('workspace unavailable'); // 個人の取得・host-catalog の失敗
          return { workspaceId: null, hosts: [stoppedCloud], localShared: false };
        };
        const personal = createWorkspaceHostGate({ target, enabled: () => true, includePersonal: true, onChange() {}, retryMs: [1, 1, 1], request: answerNow });
        const announce = next => { session = { ...session, ...next }; if (reached(session)) target.dispatchEvent(new Event('pleiad:workspace-hosts-changed')); };
        await personal.load();
        t.ok('起動の直後（サインイン前）は個人の一覧に Plus のホストが無い', personal.personalHosts?.length === 0);
        phase = 'unreachable';
        announce({ signedIn: true, uid: 'u1' }); // サインインしたが、まだ Plus に届かない
        await personal.settled();
        t.ok('サインインしただけで Plus に届かないうちは、Plus のホストは出ない', !personal.personalHosts?.length);
        phase = 'reachable';
        announce({ account: { uid: 'u1', status: 'plus' } });
        await personal.settled();
        t.ok('Plus に届くようになったら、個人の一覧に停止中のクラウドが出る', personal.personalHosts?.[0]?.id === 'personal-cloud' && personal.personalHosts[0].status === 'stopped');
        // 同じ人のままの 5 分ごとの読み直し・表示名の更新では、読み直さない
        let calls = 0;
        const counting = createWorkspaceHostGate({ target, enabled: () => true, includePersonal: true, onChange() {}, retryMs: [], request: async () => { calls++; return answerNow(); } });
        await counting.load();
        const before = calls;
        announce({ account: { uid: 'u1', status: 'plus', displayName: 'A' } });
        announce({ reachable: true });
        await counting.settled();
        t.ok('届いたままの間は何度来ても読み直さない', calls === before, String(calls - before));
        // 届かなくなって、また届いたときは 1 回だけ読み直す
        announce({ reachable: false });
        announce({ reachable: true });
        await counting.settled();
        t.ok('届かなくなった後に届き直したら 1 回だけ読み直す', calls === before + 1, String(calls - before));
        announce({ signedIn: false, account: null, uid: null });
        announce({ signedIn: true, uid: 'u2', account: { uid: 'u2', status: 'plus' } });
        await counting.settled();
        t.ok('ログアウトと、サインインし直し（別のアカウントでも）で 1 回ずつ読み直す', calls === before + 3, String(calls - before));
      }
      const catalog = createWorkspaceHostGate({ request: async () => ({ workspaceId: null, hosts: [{ id: 'personal-cloud' }] }),
        enabled: () => true, includePersonal: true, onChange: () => {}, target: null });
      await catalog.load();
      t.ok('個人のクラウドも一覧に出す', catalog.personalHosts?.[0]?.id === 'personal-cloud' && catalog.active);
      const refreshing = catalog.load();
      t.ok('個人の一覧の再取得中もクラウドを絞り込める', catalog.personalHosts?.[0]?.id === 'personal-cloud');
      await refreshing;
      selected = 'org-1';
      for (const fn of [...listeners]) fn();
      t.ok('組織に切り替えた直後から個人の一覧を使わない', catalog.personalHosts === null);
      t.ok('組織では、ホストの答えが届く前から作成を遅らせる', gate.active === true && gate.value === null);
      const immediate = await Promise.race([startup(noReply), setImmediate()]);
      t.ok('組織では一覧が返らなくても次のイベントループを待たずに作成の保留を返す', immediate === true);
      for (const kind of ['chat', 'bot', 'channel']) {
        t.ok(kind + ' は絞り込みより組織のクラウドが優先', creationDefaults({ host: 'pc-added' }, { defaultHost: 'cloudzzzzzzzzzzzzzzsuqzjlw' }, kind).hostId === 'cloudzzzzzzzzzzzzzzsuqzjlw');
      }
      // 起動の直後: 種類が分からないうちは個人と答える → 後で組織と分かる。一覧は出来事なしでも読み直して出る
      {
        const answers = [{ workspaceId: null, hosts: [] }, new Error('offline'), { workspaceId: 'ORG-1', hosts: [{ id: 'cloudzzzzzzzzzzzzzzsuqzjlw', kind: 'cloud' }] }];
        let calls = 0;
        const shown = Promise.withResolvers();
        const retrying = createWorkspaceHostGate({
          request: async () => { const a = answers[Math.min(calls++, answers.length - 1)]; if (a instanceof Error) throw a; return a; },
          enabled: () => true, onChange: () => { if (retrying.value?.hosts.length) shown.resolve(); }, target: null, retryMs: [1, 1, 1] });
        await retrying.load();
        t.ok('組織の違う答え（個人）は捨てて、一覧は空のまま', retrying.value === null && calls === 1);
        // 読み直しの待ち時間は unref なので、試験の間だけ Node を生かしておく
        const keepAlive = setInterval(() => {}, 1000); // wait: 試験の間プロセスを生かす
        await shown.promise;
        clearInterval(keepAlive);
        t.ok('種類が分かった後の読み直しで、組織のホストの一覧が出る', retrying.value?.hosts[0]?.id === 'cloudzzzzzzzzzzzzzzsuqzjlw' && calls === 3, String(calls));
        await new Promise(resolve => setTimeout(resolve, 20)); // wait: 読み直しが止まったことを確かめる（試験）
        t.ok('組織の答えが読めたら読み直しをやめる', calls === 3, String(calls));
      }
      {
        let calls = 0;
        const never = createWorkspaceHostGate({ request: async () => { calls++; return { workspaceId: null, hosts: [] }; },
          enabled: () => true, onChange: () => {}, target: null, retryMs: [1, 1] });
        await never.load();
        await new Promise(resolve => setTimeout(resolve, 30)); // wait: 上限で止まることを確かめる（試験。ref 付きなので Node は生きている）
        t.ok('読み直しは上限の回数で止まる（最初の 1 回 + 2 回）', calls === 3 && never.value === null, String(calls));
      }
      {
        // サーバーが種類を覚え直したときの出来事（workspaceHostsChanged）でも読み直す
        const handlers = [];
        let answer = { workspaceId: null, hosts: [] };
        const evented = createWorkspaceHostGate({ request: async () => answer, enabled: () => true, onChange: () => {}, retryMs: [],
          target: { addEventListener: (type, fn) => { if (type === 'pleiad:workspace-hosts-changed') handlers.push(fn); } } });
        await evented.load();
        answer = { workspaceId: 'org-1', hosts: [{ id: 'cloudzzzzzzzzzzzzzzsuqzjlw' }] };
        for (const fn of handlers) fn();
        await evented.settled();
        t.ok('ホストの一覧が変わった出来事で組織の一覧を読み直す', evented.value?.hosts[0]?.id === 'cloudzzzzzzzzzzzzzzsuqzjlw');
      }
      {
        const target = new EventTarget();
        let online = false;
        const gate = createWorkspaceHostGate({ target, enabled: () => true, retryMs: [], onChange() {},
          request: async () => online ? { workspaceId: 'org-1', localShared: true, hosts: [] } : null });
        await gate.load();
        online = true;
        target.dispatchEvent(new Event('pleiad:workspace-switched'));
        await gate.settled();
        t.ok('通知の移動先を判定する前に、新しい接続で組織の共有先を取り直す', gate.value?.localShared === true);
      }
      {
        const document = Object.assign(new EventTarget(), { hidden: true });
        let tick, delay, calls = 0, paints = 0, hosts = [];
        const target = { document, setTimeout(fn, ms) { tick = fn; delay = ms; } };
        const browser = createWorkspaceHostGate({
          target, enabled: () => true, onChange() { paints++; },
          read: () => ({ workspaceId: 'org-1', hosts }),
          async refreshHosts() {
            calls++;
            hosts = [{ id: 'shared' }];
            await browser.load(); // Plus の subscribeHosts
          },
        });
        await browser.load();
        await tick();
        t.ok('ブラウザー版は非表示のまま 60 秒過ぎても問い合わせない', delay === 60000 && !calls);
        document.hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        await browser.settled();
        t.ok('表示に戻ると Plus の一覧を一度取り直す', calls === 1 && browser.value?.hosts[0]?.id === 'shared');
        await tick();
        t.ok('同じ一覧なら描き直さない', calls === 2 && paints === 2);
      }
      desktop = false;
      t.ok('ブラウザー版（土台がクラウド）では今のまま', gate.active === false);

      // 問い合わせが同期で投げても（transport がまだ無い等）、load は reject せず、絞らない（null）
      let changed = 0;
      const throwing = createWorkspaceHostGate({ request: () => { throw new TypeError('no transport'); }, enabled: () => true, onChange: () => { changed++; }, target: null, retryMs: [] });
      const settled = await throwing.load().then(() => 'resolved', (error) => `rejected: ${error?.message}`);
      t.ok('問い合わせが同期で投げても load は reject せず、ホストを絞らない', settled === 'resolved' && throwing.value === null && changed === 1, JSON.stringify({ settled, changed }));
    } finally {
      // このモジュールは画面全体で 1 つの状態を持つ。組織を選んだまま残すと、同じ worker の後の suite が組織の扱いになる。個人に戻しておく
      status = 'ready';
      selected = 'personal';
      for (const fn of [...listeners]) fn();
      unwatch();
    }
  }
}
