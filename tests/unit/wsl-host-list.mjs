// WSL のディストロを本体の窓のホストとして出す画面の側（docs/specs/desktop.md）。DOM も Electron も要らない。
//   - web/wsl-hosts.mjs: main の一覧 → remoteHosts の行・running の一覧へ足す・読み直し
//   - web/workspace-hosts.mjs: 作業場所のホストの行（WSL の印・止まっていれば「停止中」・Node が足りなければ選べない）
//   - web/workspace-place.mjs: 止まった WSL は選んだとき・面を開いたときに起こし、フォルダーの欄に待ち・失敗を出す（wslWait）
//   - web/sidebar-search.mjs: 止まった WSL は検索で問い合わせない
//   - web/host-connection.mjs・web/host-router.mjs: 止まった WSL は送るときに起こす（クラウドの止まったまま読む口は使わない）
//   - web/desktop-host-transport.mjs: ready の hostId が違うサーバーには付けない
import { wslHostRows, mergeWslHosts, createWslHostList, wslRowSnapshot } from '../../web/wsl-hosts.mjs';
import { pickerHosts } from '../../web/workspace-hosts.mjs';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';
import { searchHostList } from '../../web/sidebar-search.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { settleForSend, WSL_WAKE_READY_LIMIT_MS, WAKE_READY_LIMIT_MS } from '../../web/host-router.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';
import { createTransport } from '../../web/transport.mjs';
import { t as t_ } from '../../web/i18n.mjs';

export const name = 'wsl-host-list';
export const title = 'WSL のディストロを本体の窓のホストに出す: 一覧・作業場所の行・送るときに起こす・ready の hostId';

const ID_A = 'a'.repeat(26);
const ID_B = 'b'.repeat(26);
const ID_C = 'c'.repeat(26);
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

export default async function (t) {
  // ---- main の一覧 → remoteHosts の行
  {
    const rows = wslHostRows([
      { hostId: ID_A, name: 'Ubuntu', state: 'running' },
      { hostId: ID_B, name: 'Debian', state: 'starting', phase: 'copying' },
      { hostId: '', name: 'broken' },
    ]);
    t.ok('ホスト ID の無い行は捨て、running だけ online', Object.keys(rows).length === 2 && rows[ID_A].online === true && rows[ID_B].online === false
      && rows[ID_A].wsl === true && rows[ID_B].phase === 'copying' && rows[ID_A].name === 'Ubuntu');
    const merged = mergeWslHosts({ [ID_C]: { name: 'PC', online: true } }, rows);
    t.ok('running の一覧に足す（もとの行は残す）', Object.keys(merged).length === 3 && merged[ID_C].name === 'PC');
    const none = { x: 1 };
    t.ok('WSL の行が無ければ、もとの一覧をそのまま返す', mergeWslHosts(none, {}) === none);
  }

  // ---- 読み直しと変化の知らせ
  {
    const replies = [{ ok: true, hosts: [{ hostId: ID_A, name: 'Ubuntu', state: 'stopped' }] }];
    let changed = 0;
    let pushed = null;
    let timerFn = null;
    const list = createWslHostList({
      bridge: { list: async () => replies.shift() ?? { ok: true, hosts: [{ hostId: ID_A, name: 'Ubuntu', state: 'running' }] }, onChange: fn => { pushed = fn; return () => { pushed = null; }; } },
      onChange: () => { changed++; },
      setTimer: fn => { timerFn = fn; return 1; }, clearTimer: () => { timerFn = null; },
    });
    await settle();
    t.ok('作ったら 1 回読み、WSL の行を持つ', changed === 1 && list.has(ID_A) && list.hosts()[ID_A].online === false);
    replies.push({ ok: true, hosts: [{ hostId: ID_A, name: 'Ubuntu', state: 'stopped' }] });
    await list.refresh();
    t.ok('中身が同じなら知らせない', changed === 1);
    pushed();
    await settle();
    t.ok('main の知らせで読み直し、変われば知らせる', changed === 2 && list.hosts()[ID_A].online === true);
    replies.push({ ok: false, code: 'error' });
    await list.refresh();
    t.ok('読めなかったときは前の一覧を残す', list.has(ID_A) && changed === 2);
    t.ok('定期の読み直しを持つ', typeof timerFn === 'function');
    list.dispose();
    t.ok('捨てたら知らせと時計を外す', pushed === null && timerFn === null);
    const off = createWslHostList({ bridge: null });
    t.ok('WSL の口が無い（Windows 以外・リモートの窓）ときは何もしない', off.has(ID_A) === false && Object.keys(off.hosts()).length === 0);
  }

  // ---- 作業場所のホストの行
  {
    const remoteHosts = {
      [ID_A]: { name: 'Ubuntu', online: false, wsl: true, wslState: 'stopped' },
      [ID_B]: { name: 'Ubuntu-22.04', online: false, wsl: true, wslState: 'needNode' },
      [ID_C]: { name: 'Debian', online: true, wsl: true, wslState: 'running' },
    };
    const rows = pickerHosts({ local: { id: 'local' }, remoteHosts });
    const row = id => rows.find(r => r.id === id);
    t.ok('WSL の行には印（kind: wsl）を付ける', [ID_A, ID_B, ID_C].every(id => row(id)?.kind === 'wsl'));
    t.ok('止まった WSL は選べて「WSL · 停止中」（選ぶと起こす）', row(ID_A).available && row(ID_A).status === t_('composer.place.wslStatus', { status: t_('composer.place.status.cloudStopped') }));
    t.ok('Node が足りない WSL は選べず、理由を tip に出す', !row(ID_B).available && row(ID_B).status === t_('composer.place.wslNeedNode') && row(ID_B).tip === row(ID_B).status);
    t.ok('動いている WSL は「WSL · オンライン」', row(ID_C).available && row(ID_C).status === t_('composer.place.wslStatus', { status: t_('composer.place.status.ready') }));
    const connecting = pickerHosts({ local: { id: 'local' }, remoteHosts, stateOf: id => id === ID_A ? 'connecting' : undefined });
    t.ok('起こしている間は「WSL · 起動中」（口の「つないでいます」は出さない）', connecting.find(r => r.id === ID_A).status === t_('composer.place.wslStatus', { status: t_('composer.place.status.wslStarting') })
      && connecting.find(r => r.id === ID_A).state === 'connecting');
    const copying = pickerHosts({ local: { id: 'local' }, remoteHosts: { ...remoteHosts, [ID_A]: { ...remoteHosts[ID_A], wslState: 'starting', phase: 'copying' } }, stateOf: id => id === ID_A ? 'connecting' : undefined });
    t.ok('初回の写しの間は「WSL · 準備中」', copying.find(r => r.id === ID_A).status === t_('composer.place.wslStatus', { status: t_('composer.place.status.wslCopying') }));
    const search = searchHostList({ local: { id: 'local', name: '', state: 'ready' }, remoteHosts });
    t.ok('止まった WSL は検索で問い合わせない（起こさない）', search.find(h => h.id === ID_A)?.askable === false && search.find(h => h.id === ID_C)?.askable === true);
  }

  // ---- 送るときに起こす（クラウドと同じ道。止まったまま読む口は使わない）
  {
    const opens = [];
    let wakeOk = true;
    const bridge = {
      async open(hostId, opts) {
        opens.push(opts?.wake === true);
        if (!opts?.wake) return { ok: false, code: 'cloud-stopped' };
        return wakeOk ? { ok: true, url: 'http://127.0.0.1:7531/?token=tok', status: { state: 'connected' } } : { ok: false, code: 'cloud-stopped', reason: 'wsl-start-failed' };
      },
      async http() { return { ok: false }; },
    };
    const sockets = [];
    class Socket { constructor(url) { this.url = url; sockets.push(this); } send() {} close() { this.onclose?.(); } receive(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); } }
    const failures = [];
    const connections = createHostConnections({
      localHostId: 'local', local: { connected: true, generation: 1, ready: {}, request: () => Promise.resolve({}), subscribe: () => () => {}, subscribeStatus: () => () => {} },
      isWslHost: id => id === ID_A,
      stoppedRead: { request: () => Promise.reject(new Error('should not read stopped')), command: () => Promise.reject(new Error('should not read stopped')) },
      desktop: { create: hostId => createDesktopHostConnection(hostId, { bridge, createTransport, message: k => k, protocolVersion: 4, WebSocketCtor: Socket,
        expectHostId: true, onWakeFailure: reason => failures.push(reason) }) },
    });
    const conn = connections.hostConnection(ID_A);
    await settle();
    t.ok('止まった WSL の口は cloud-stopped で、wsl・wakeable だがクラウドではない', conn.state === 'cloud-stopped' && conn.wsl === true && conn.wakeable === true && conn.cloud === false);
    t.ok('止まった WSL は止まったまま読まない（クラウドの stopped-read を使わない）', conn.canReadStopped === false);
    const waiting = settleForSend(conn, { setTimer: () => 0, clearTimer: () => {} });
    t.ok('送るときは起こして待つ', waiting !== null);
    await settle();
    t.ok('起こすのは wake つきの open', opens.join() === 'false,true');
    sockets.at(-1).receive({ kind: 'ready', protocolVersion: 4, hostId: ID_A });
    await waiting;
    t.ok('ready の hostId が合えば ready', conn.state === 'ready');
    t.ok('WSL を起こす待ちはクラウドより長い（初めは WSL へ写す）', WSL_WAKE_READY_LIMIT_MS > WAKE_READY_LIMIT_MS);

    // 別のサーバーに当たった
    const other = createDesktopHostConnection(ID_B, { bridge: { ...bridge, open: async () => ({ ok: true, url: 'http://127.0.0.1:7420/?token=x', status: { state: 'connected' } }) },
      createTransport, message: k => k, protocolVersion: 4, WebSocketCtor: Socket, expectHostId: true });
    await settle();
    sockets.at(-1).receive({ kind: 'ready', protocolVersion: 4, hostId: ID_C });
    t.ok('ready の hostId が違うサーバーには付けず、つなぎ直さない（no-access・mismatch）', other.state === 'no-access' && other.reason === 'mismatch');
    other.close();

    // 起こせなかった
    wakeOk = false;
    const failing = createDesktopHostConnection(ID_C, { bridge, createTransport, message: k => k, protocolVersion: 4, WebSocketCtor: Socket,
      expectHostId: true, onWakeFailure: reason => failures.push(reason) });
    await settle();
    await failing.wake();
    t.ok('起こせなければ止まったままで、理由（wsl-start-failed）を案内へ渡す', failing.state === 'cloud-stopped' && failures.includes('wsl-start-failed'));
    failing.close();
    connections.closeAll();
  }

  // ---- 作業場所: 選んだらその場で起こし、フォルダーの欄に待ち・失敗を出す
  {
    const OWN = 'o'.repeat(26);
    let state = 'cloud-stopped';
    let wakes = 0;
    let row = { name: 'Ubuntu', online: false, wsl: true, wslState: 'stopped', features: {} };
    const listeners = [];
    const wslConnection = {
      get state() { return state; }, wsl: true, wakeable: true, capabilities: null, ready: null,
      onState(fn) { listeners.push(fn); return () => {}; },
      async wake() { wakes++; state = 'connecting'; },
      request: async () => ({}),
    };
    const connections = {
      hasTransport: () => true,
      hostStateIfOpen: id => (id === OWN ? 'ready' : state),
      hostConnection: id => (id === OWN ? { state: 'ready', capabilities: {}, request: async () => ({}), onState: () => () => {} } : wslConnection),
    };
    let cwd = '';
    let repaints = 0;
    const place = createWorkspacePlace({
      connections, localHost: () => ({ id: OWN, name: 'PC' }), remoteHosts: () => ({ [ID_A]: row }),
      getCwd: () => cwd, setCwd: next => { cwd = next; }, repaint: () => { repaints++; },
    });
    await place.refresh();
    t.ok('止まった WSL の行は選べる', place.place().hosts.find(h => h.id === ID_A)?.available === true);
    t.ok('一覧を見ただけでは起こさない', wakes === 0);
    place.selectMain(ID_A);
    t.ok('選んだらその場で起こす（送るまで待たない）', wakes === 1 && place.mainHostId === ID_A);
    t.ok('起こしている間、フォルダーの欄は「起動中」', place.place().wslWait?.kind === 'starting' && place.place().wslWait?.host === 'Ubuntu' && place.place().hostKind === 'wsl');
    row = { ...row, wslState: 'starting', phase: 'copying' };
    t.ok('初回の写しの間は「準備中」', place.place().wslWait?.kind === 'copying');
    place.wakeMain();
    t.ok('起こしている間に面を開き直しても、もう一度は起こさない', wakes === 1);
    state = 'ready';
    row = { name: 'Ubuntu', online: true, wsl: true, wslState: 'running', features: {} };
    t.ok('動き出せば待ちの欄は消え、フォルダーを選べる', !place.place().wslWait && place.place().folderUnavailable === false);
    state = 'cloud-stopped';
    row = { ...row, online: false, wslState: 'stopped', failure: 'start-timeout' };
    t.ok('起こせなければ、フォルダーの欄に失敗（もう一度）を出す', place.place().wslWait?.kind === 'failed');
    row = { ...row, failure: 'no-node' };
    t.ok('Node が無くて起こせなければ、その理由を出す', place.place().wslWait?.kind === 'noNode');
    row = { ...row, failure: undefined };
    t.ok('失敗の記録が無く止まっていれば「停止中」と起動のボタン', place.place().wslWait?.kind === 'stopped');
    place.wakeMain();
    t.ok('面を開いたとき（wakeMain）も、止まっていれば起こす', wakes === 2 && state === 'connecting');
  }

  // ---- 新しい会話の既定: 最後に新しい会話を作ったホストと、そのホストで最後に使ったフォルダー
  {
    const OWN = 'o'.repeat(26);
    const row = { name: 'Ubuntu', online: false, wsl: true, wslState: 'stopped', features: {} };
    const wslConnection = { state: 'cloud-stopped', wsl: true, wakeable: true, capabilities: null, ready: { homeDir: '/home/u' },
      onState: () => () => {}, async wake() {}, request: async () => ({}) };
    const connections = {
      hasTransport: () => true,
      hostStateIfOpen: id => (id === OWN ? 'ready' : 'cloud-stopped'),
      hostConnection: id => (id === OWN ? { state: 'ready', capabilities: {}, request: async () => ({}), onState: () => () => {} } : wslConnection),
    };
    let remembered = null;
    let cwd = 'C:\\work';
    let sid = '';
    const make = (hosts = { [ID_A]: row }) => createWorkspacePlace({
      connections, localHost: () => ({ id: OWN, name: 'PC' }), remoteHosts: () => hosts,
      getCwd: () => cwd, setCwd: next => { cwd = next; }, repaint: () => {}, sessionId: () => sid,
      recent: () => [{ value: 'C:\\work' }],
      recentOn: id => (id === ID_A ? [{ value: '/home/u/proj' }, { value: '/home/u/old' }] : []),
      lastMain: { get: () => remembered, set: id => { remembered = id; } },
    });
    let place = make();
    t.ok('覚えが無ければ、新しい会話の既定はこの PC', place.defaultHostId === OWN);
    place.selectMain(ID_A);
    t.ok('WSL を選ぶと、そのホストで最後に使ったフォルダーへ移る（ホームより先）', cwd === '/home/u/proj', cwd);
    await place.applyNewSession('s1', [], { hostId: ID_A });
    t.ok('WSL に新しい会話を作ると、そのホストを覚える', remembered === ID_A);
    place = make();
    t.ok('次の新しい会話の既定は、最後に作ったホスト（止まっていても選べる WSL）', place.defaultHostId === ID_A);
    t.ok('そのホストが一覧から消えていれば、この PC', make({}).defaultHostId === OWN);
    await place.applyNewSession('s2', [], { hostId: OWN });
    t.ok('この PC に作ると、覚えを消す', remembered === null && make().defaultHostId === OWN);
  }

  // ---- 止まった WSL の会話の行の控え（脇から消えないように、最後に読めた行を端末に残す）
  {
    const store = new Map();
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const snap = wslRowSnapshot(id => id === 'wsl1', storage);
    snap.save('wsl1', [{ id: 'a', title: 'x' }]);
    snap.save('pc1', [{ id: 'b' }]);
    t.ok('WSL のホストの行だけ控え、読み戻せる', snap.load('wsl1')?.[0]?.id === 'a' && snap.load('pc1') === null && store.size === 1);
    store.set('pleiad-wsl-rows:wsl1', '{broken');
    t.ok('壊れた控えは無いものとして扱う', snap.load('wsl1') === null);
  }
}
