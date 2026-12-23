// WSL のホストの口（desktop/wsl-connections.cjs）: 一覧・止まっていれば起こさない・wake で起こす・失敗の理由・HTTP の宛先・止める・消す。
// WSL も Electron も要らない。desktop/wsl.cjs の createWslHosts は身代わり。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createWslConnections, createWslProvider, attachWslIpc } = require('../../desktop/wsl-connections.cjs');

export const name = 'desktop-wsl';
export const title = 'WSL のホストの口: 一覧・起こす・失敗・HTTP の宛先・止める・消す';

const ID_A = 'a'.repeat(26);
const ID_B = 'b'.repeat(26);
const ID_C = 'c'.repeat(26);

function fakeHosts(rows) {
  const calls = [];
  const state = { rows, startResult: null, startError: null, gate: null };
  return {
    state, calls,
    async listDistros(opts = {}) { calls.push(['list', opts.withNode]); if (state.listGate) await state.listGate; return state.rows.map(r => ({ ...r, nodeOk: opts.withNode ? r.nodeOk : null })); },
    async start(distro, { onPhase = () => {} } = {}) {
      calls.push(['start', distro]);
      onPhase('copying');
      if (state.gate) await state.gate;
      onPhase('starting');
      if (state.startError) throw state.startError;
      return state.startResult ?? { hostId: state.rows.find(r => r.name === distro).hostId, origin: 'http://127.0.0.1:7531', token: 'f'.repeat(32), url: '', installed: true };
    },
    async stop(distro) { calls.push(['stop', distro]); return { stopped: true, wasRunning: true }; },
    async remove(distro) { calls.push(['remove', distro]); return { removed: true }; },
  };
}

export default async function (t) {
  // 一覧と起こさない口
  {
    const hosts = fakeHosts([
      { name: 'Ubuntu', hostId: ID_A, isDefault: true, awake: true, nodeOk: true, installed: true, running: true },
      { name: 'Debian', hostId: ID_B, awake: false, nodeOk: null, installed: null, running: false },
      { name: 'Old', hostId: ID_C, awake: true, nodeOk: false, installed: false, running: false },
    ]);
    let notified = 0;
    const c = createWslConnections({ hosts, notify: () => { notified++; } });
    const rows = await c.list();
    const by = id => rows.find(r => r.hostId === id);
    t.ok('一覧の行は ホスト ID・名前・状態（running / stopped / needNode）', by(ID_A)?.state === 'running' && by(ID_B)?.state === 'stopped' && by(ID_C)?.state === 'needNode'
      && by(ID_A)?.name === 'Ubuntu' && by(ID_A)?.isDefault === true, JSON.stringify(rows));
    t.ok('最初の一覧だけ Node を探す', hosts.calls[0][0] === 'list' && hosts.calls[0][1] === true);
    await c.list();
    t.ok('2 回目からは Node を探さず、覚えた判定を使う（対話のシェルを毎回起こさない）', hosts.calls[1][1] === false
      && c.rows().find(r => r.hostId === ID_C)?.state === 'needNode');
    t.ok('WSL のホスト ID だけを自分のものとする', c.owns(ID_A) && c.owns(ID_B) && !c.owns('z'.repeat(26)));
    const stopped = await c.open(ID_B);
    t.ok('止まっているディストロは、wake が無ければ起こさず cloud-stopped', stopped.ok === false && stopped.code === 'cloud-stopped'
      && !hosts.calls.some(([k]) => k === 'start'));
    t.ok('知らないホスト ID は unknown-host', (await c.open('z'.repeat(26))).code === 'unknown-host');
    t.ok('動いていないと HTTP の宛先は無い', c.httpTarget(ID_B) === null);

    const running = await c.open(ID_A);
    t.ok('中のサーバーが動いていれば、wake が無くても付け直す（トークンと URL を返す）', running.ok === true && running.hostId === ID_A
      && running.url === `http://127.0.0.1:7531/?token=${'f'.repeat(32)}` && running.token === 'f'.repeat(32));
    t.ok('付けたあとの HTTP の宛先は WSL のサーバーと画面のトークンのクッキー', c.httpTarget(ID_A)?.origin === 'http://127.0.0.1:7531'
      && c.httpTarget(ID_A)?.cookie === `pleiad_token=${'f'.repeat(32)}`);
    t.ok('起こしている間・終わりを知らせる', notified >= 2);
  }

  // wake で起こす・段階を出す・同じディストロは 1 本・失敗の理由
  {
    const hosts = fakeHosts([{ name: 'Debian', hostId: ID_B, awake: false, running: false }]);
    let release;
    hosts.state.gate = new Promise(resolve => { release = resolve; });
    const c = createWslConnections({ hosts });
    await c.list();
    const a = c.open(ID_B, { wake: true });
    const b = c.open(ID_B, { wake: true });
    await new Promise(resolve => setImmediate(resolve));
    const mid = c.rows().find(r => r.hostId === ID_B);
    t.ok('起こしている間は starting と段階（copying）を出す', mid?.state === 'starting' && mid.phase === 'copying', JSON.stringify(mid));
    const c2 = c.open(ID_B);
    release();
    const [ra, rb, rc] = await Promise.all([a, b, c2]);
    t.ok('同じディストロを同時に起こしても 1 回だけ起こす（wake の無い口も起こし終わりを待つ）', hosts.calls.filter(([k]) => k === 'start').length === 1
      && ra.ok && rb.ok && rc.ok);
    t.ok('起きたら running', c.rows().find(r => r.hostId === ID_B)?.state === 'running');

    const failing = fakeHosts([{ name: 'X', hostId: ID_C, awake: true, nodeOk: true, running: false }]);
    failing.state.startError = Object.assign(new Error('no node'), { code: 'no-node' });
    const f = createWslConnections({ hosts: failing });
    await f.list();
    const nn = await f.open(ID_C, { wake: true });
    t.ok('Node が無くて起こせなければ、止まったまま（cloud-stopped）で理由 wsl-no-node を返し、行は needNode', nn.ok === false && nn.code === 'cloud-stopped'
      && nn.reason === 'wsl-no-node' && f.rows()[0].state === 'needNode' && f.rows()[0].failure === 'no-node');
    failing.state.startError = Object.assign(new Error('late'), { code: 'start-timeout' });
    const late = await f.open(ID_C, { wake: true });
    t.ok('ほかの失敗は wsl-start-failed', late.reason === 'wsl-start-failed');
  }

  // 起きている WSL のサーバーの口を、この PC のサーバーへ渡す（右の欄のページの中継）
  {
    const hosts = fakeHosts([{ name: 'Debian', hostId: ID_B, awake: false, running: false }]);
    const sent = [];
    const c = createWslConnections({ hosts, onTargets: list => sent.push(list) });
    await c.list();
    t.ok('起きているサーバーが無いうちは渡さない', sent.length === 0);
    await c.open(ID_B, { wake: true });
    t.ok('起きたら、そのホストの口（127.0.0.1 の origin とトークン）を渡す', sent.length === 1 && sent[0].length === 1
      && sent[0][0].hostId === ID_B && sent[0][0].origin === 'http://127.0.0.1:7531' && sent[0][0].token === 'f'.repeat(32), JSON.stringify(sent));
    t.ok('今の口は読み直せる（サーバーが立ち直したときに渡し直す）', c.targets().length === 1);
    await c.stop('Debian');
    t.ok('止めたら空の一覧を渡す', sent.length === 2 && sent[1].length === 0);
  }

  // 中のサーバーが前から別のホスト ID を持っていた
  {
    const hosts = fakeHosts([{ name: 'Ubuntu', hostId: ID_A, awake: false, running: false }]);
    hosts.state.startResult = { hostId: ID_B, origin: 'http://127.0.0.1:7532', token: 'e'.repeat(32), installed: false };
    const c = createWslConnections({ hosts });
    await c.list();
    const r = await c.open(ID_A, { wake: true });
    t.ok('起こしたら中の ID が違った: 古い ID の口は unknown-host、一覧は中の ID で出し直す', r.ok === false && r.code === 'unknown-host'
      && c.rows()[0].hostId === ID_B && c.owns(ID_B) && c.httpTarget(ID_B)?.origin === 'http://127.0.0.1:7532');
  }

  // 読み直しの間に起き上がったディストロの口は、読み直しの古い行（起こす前の running: false）で捨てない
  {
    const hosts = fakeHosts([{ name: 'Debian', hostId: ID_B, awake: false, running: false }]);
    const c = createWslConnections({ hosts });
    await c.list();
    let release;
    hosts.state.listGate = new Promise(resolve => { release = resolve; });
    const listing = c.list();
    await c.open(ID_B, { wake: true });   // 読み直しが返る前に起こしが終わる
    release();
    const rows = await listing;
    t.ok('一覧が起こしの後から返っても、覚えた口を捨てない（running のまま・中継も続く）', c.httpTarget(ID_B)?.origin === 'http://127.0.0.1:7531'
      && c.rows().find(r => r.hostId === ID_B)?.state === 'running' && rows.find(r => r.hostId === ID_B)?.state === 'running');
  }

  // 中のサーバーが読めない一覧（running: null。wsl.exe の時間切れなど）では、覚えた口を捨てない
  {
    const hosts = fakeHosts([{ name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: null, installed: null, running: null }]);
    const c = createWslConnections({ hosts });
    const rows = await c.list();
    t.ok('動いているかを読めなかった行は unknown（停止中・needNode にしない）', rows[0].state === 'unknown' && rows[0].nodeOk === null, JSON.stringify(rows));
    await c.open(ID_A, { wake: true });
    hosts.state.rows = [{ name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: null, installed: null, running: null }];
    await c.list();
    t.ok('読めない一覧が返っても、付けた口は残る', c.httpTarget(ID_A)?.origin === 'http://127.0.0.1:7531' && c.rows()[0].state === 'running');
  }

  // 止める・消す
  {
    const hosts = fakeHosts([{ name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: true, installed: true, running: true }]);
    const c = createWslConnections({ hosts });
    await c.list();
    await c.open(ID_A);
    await c.stop('Ubuntu');
    t.ok('止めたら口を捨て、行は stopped', c.httpTarget(ID_A) === null && c.rows()[0].state === 'stopped' && hosts.calls.some(([k, d]) => k === 'stop' && d === 'Ubuntu'));
    await c.remove('Ubuntu');
    t.ok('写したファイルを消したら installed: false', c.rows()[0].installed === false && hosts.calls.some(([k]) => k === 'remove'));
  }

  // 入れ物（desktop/remote-hosts.cjs へ渡す）と IPC
  {
    const provider = createWslProvider();
    t.ok('差し込む前は、どのホスト ID も WSL のものではない', provider.owns(ID_A) === false && provider.httpTarget(ID_A) === null
      && (await provider.open(ID_A)).code === 'unknown-host');
    const hosts = fakeHosts([{ name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: true, running: false }]);
    const c = createWslConnections({ hosts });
    provider.use(c);
    await c.list();
    t.ok('差し込んだあとは WSL の口へ回す', provider.owns(ID_A) === true && (await provider.open(ID_A)).code === 'cloud-stopped');

    const handles = new Map();
    const checked = [];
    attachWslIpc({ ipcMain: { handle: (ch, fn) => handles.set(ch, fn) }, trust: { check: (_e, kinds) => { checked.push(kinds.join()); } }, connections: c });
    const listed = await handles.get('pleiad:wsl-hosts')({});
    t.ok('一覧の IPC は本体の窓（local）だけに答え、hosts を返す', listed.ok === true && listed.hosts.length === 1 && checked.every(k => k === 'local'));
    const brokenHosts = { ...fakeHosts([]), listDistros: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } };
    const handles2 = new Map();
    attachWslIpc({ ipcMain: { handle: (ch, fn) => handles2.set(ch, fn) }, trust: { check() {} }, connections: createWslConnections({ hosts: brokenHosts }) });
    t.ok('wsl.exe が無ければ wsl-unavailable（ホストに出さない）', (await handles2.get('pleiad:wsl-hosts')({})).code === 'wsl-unavailable');
    t.ok('別の窓種からは断る（trust.check が投げる）', await (async () => {
      const h3 = new Map();
      attachWslIpc({ ipcMain: { handle: (ch, fn) => h3.set(ch, fn) }, trust: { check() { throw new Error('untrusted'); } }, connections: c });
      try { await h3.get('pleiad:wsl-stop')({}, 'Ubuntu'); return false; } catch { return true; }
    })());
  }

  // Node の判定を探し直す条件（止まったディストロの古い判定では探し直さない・読めなかったのは「Node が無い」にしない）
  {
    const hosts = fakeHosts([
      { name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: true, installed: true, running: false },
      { name: 'Debian', hostId: ID_B, awake: true, nodeOk: true, installed: true, running: false },
    ]);
    let clock = 0;
    const c = createWslConnections({ hosts, now: () => clock });
    await c.list();
    // Debian を止めて 11 分たつ: Ubuntu の判定も古いので 1 回は探し直すが、その後は止まった Debian の古い判定では探し直さない
    hosts.state.rows = hosts.state.rows.map(r => r.name === 'Debian' ? { ...r, awake: false, nodeOk: null } : r);
    clock = 11 * 60_000;
    await c.list();
    const before = hosts.calls.filter(([k, withNode]) => k === 'list' && withNode === true).length;
    await c.list();
    await c.list();
    const after = hosts.calls.filter(([k, withNode]) => k === 'list' && withNode === true).length;
    t.ok('止まったディストロの古い判定だけでは、動いているディストロの Node を探し直さない', before === 2 && after === 2, JSON.stringify(hosts.calls));

    // 中を読めなかった（nodeOk: null）: 「Node が足りない」にせず、選べる停止中のままにする
    const unread = fakeHosts([{ name: 'Ubuntu', hostId: ID_A, awake: true, nodeOk: null, installed: null, running: false }]);
    const u = createWslConnections({ hosts: unread });
    const rows = await u.list();
    t.ok('中を読めなかったディストロは needNode にしない（停止中で選べる）', rows[0].state === 'stopped' && rows[0].nodeOk === null);
  }
}
