// ホストごとの口 hostConnection(hostId)（web/host-connection.mjs。決定 docs/decisions/single-screen-multi-host.md）の試験。
//   - classifyHostState: 元の状態の名前 → 8 分類（知らない名前は error）
//   - failureOf: { hostId, state, code?, message? } の失敗の形
//   - 手元・土台のクラウド・ほかの PC・口を張れないホストの 4 通りの口の状態と request
import { classifyHostState, failureOf, createHostConnections, HOST_STATES, HOST_READY } from '../../web/host-connection.mjs';
import { HOST_STATE_WORDS, hostStateOf, isHostState } from '../../core/protocol.mjs';
import { HOST_STATES as SEARCH_STATES } from '../../web/session-search-merge.mjs';

export const name = 'host-connection';
export const title = 'ホストごとの口（8 分類・失敗の形・手元／土台／PC／口なしの状態と request）';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// ホストの ID は中継の ID と同じ形（/^[a-z2-7]{26}$/）
const LOCAL = 'relaylocalzzzzzzzzzuznwnof';
const HOST_LATE_BEFORE = 'relaylateazzzzzzzzzzzzzzzz';
const HOST_LATE_AFTER = 'relaylatebzzzzzzzzzzzzzzzz';
const HOST_CLOUD = 'cloudonezzzzzzzzzzzzzzzzzz';
const HOST_MINE = 'minezzzzzzzzzzzzzzzzzzzzzz';
const HOST_PC = 'pconezzzzzzzzzzzzzzzzzzzzz';
const HOST_PC_NOSESSION = 'pcnosessionzzzzzzzzzzzzzzz';
const HOST_FAR = 'farhostzzzzzzzzzzzzzzzzzzz';

function fakeLink(extra = {}) {
  const sent = [];
  return {
    sent,
    request(command, args) {
      sent.push({ command, args });
      if (command === 'hostCapabilities') return Promise.resolve({ features: { childHosts: true } });
      return Promise.resolve({ ok: true, echo: args });
    },
    subscribe: () => () => {},
    ...extra,
  };
}

export default async function (t) {
  // ---- 分類の表
  {
    const cases = [
      ['plus', 'connecting', 'connecting'], ['plus', 'reconnecting', 'connecting'], ['plus', 'host-offline', 'offline'],
      ['plus', 'cloud-stopped', 'cloud-stopped'], ['plus', 'approval-required', 'approval-required'],
      ['plus', 'sign-in-required', 'sign-in-required'], ['plus', 'access-denied', 'no-access'],
      ['plus', 'update-required', 'update-required'], ['plus', 'version-mismatch', 'update-required'], ['plus', 'ready', HOST_READY],
      ['device', 'revoked', 'no-access'], ['device', 'paused', 'offline'],
      ['delegation', 'HOST_OFFLINE', 'offline'], ['delegation', 'HOST_NOT_ALLOWED', 'no-access'],
      ['view', 'denied', 'no-access'], ['view', 'unsupported', 'update-required'], ['code', 'reauth_required', 'sign-in-required'],
    ];
    for (const [source, value, expected] of cases) t.ok(`${source}/${value} → ${expected}`, classifyHostState(source, value) === expected);
    t.ok('知らない名前は error', classifyHostState('plus', 'weird') === 'error' && classifyHostState('nope', 'ready') === 'error');
    t.ok('Object のもとの名前（toString など）を状態にしない', classifyHostState('plus', 'toString') === 'error' && classifyHostState('plus', '__proto__') === 'error');
    t.ok('8 分類は 8 つ', HOST_STATES.length === 8 && new Set(HOST_STATES).size === 8);
    t.ok('検索の 8 分類は、口の 8 分類と同じ定義（書き写さない）', SEARCH_STATES === HOST_STATES);
    // HostState（core/protocol.mjs）は 1 つ。画面の語は全部これに写り、ready と HostState の語以外は返らない
    t.ok('HostState は 6 語', HOST_STATE_WORDS.length === 6 && new Set(HOST_STATE_WORDS).size === 6 && HOST_STATE_WORDS.every(isHostState));
    t.ok('画面の 8 分類と ready は、全部 HostState に写る', [HOST_READY, ...HOST_STATES].every((w) => isHostState(hostStateOf(w))));
    t.ok('写し方: 停止=stopped・接続中=starting・届かない=unreachable・承認待ちとサインインは no-access',
      hostStateOf('cloud-stopped') === 'stopped' && hostStateOf('connecting') === 'starting' && hostStateOf('offline') === 'unreachable'
      && hostStateOf('approval-required') === 'no-access' && hostStateOf('sign-in-required') === 'no-access' && hostStateOf('update-required') === 'update-required');
    t.ok('知らない語・Object のもとの名前は届かない扱い', hostStateOf('weird') === 'unreachable' && hostStateOf('toString') === 'unreachable' && hostStateOf(undefined) === 'unreachable');
  }

  // ---- 失敗の形
  {
    const e = failureOf('h1', 'offline', { code: 'OFFLINE', message: 'gone' });
    t.ok('失敗の形に hostId・state・code・message', e instanceof Error && e.hostId === 'h1' && e.state === 'offline' && e.code === 'OFFLINE' && e.message === 'gone');
    t.ok('code が無ければ持たない', !('code' in failureOf('h1', 'error')));
  }

  // ---- 手元
  {
    const local = fakeLink({ connected: true, ready: { protocolVersion: 3 }, subscribeStatus: () => () => {} });
    const hosts = createHostConnections({ localHostId: LOCAL, local });
    const a = hosts.hostConnection(LOCAL);
    let aliasFailure = null;
    try { hosts.hostConnection('local'); } catch (error) { aliasFailure = error; }
    t.ok('手元は手元の実 ID の口（kind は own）。手元の別名（local）は口を持たない（NO_HOST）', a.kind === 'own' && a === hosts.hostConnection(LOCAL) && aliasFailure?.code === 'NO_HOST');
    t.ok('つながっていれば ready・protocolVersion を持つ', a.state === HOST_READY && a.protocolVersion === 3);
    await settle();
    t.ok('ready になると hostCapabilities を読む', a.capabilities?.features?.childHosts === true);
    const r = await a.request('sessions.childHosts', { sessionId: 's1' });
    t.ok('request は invoke に包んで送る', local.sent.at(-1).command === 'invoke' && local.sent.at(-1).args.op === 'sessions.childHosts' && r.ok);
    hosts.closeAll();
  }
  {
    const local = fakeLink({ connected: false });
    const hosts = createHostConnections({ localHostId: LOCAL, local });
    const rejected = await hosts.hostConnection(LOCAL).request('x').then(() => null, (e) => e);
    t.ok('つながる前の request は connecting の失敗の形', rejected?.state === 'connecting' && rejected.hostId === LOCAL);
    t.ok('送っていない', local.sent.length === 0);
    for (const empty of ['', null, undefined]) {
      let thrown = null;
      try { hosts.hostConnection(empty); } catch (error) { thrown = error; }
      t.ok(`宛先が空（${String(empty)}）の hostConnection は NO_HOST で失敗する（手元へ倒さない）`, thrown?.code === 'NO_HOST');
    }
    // 自分のホストの ID は関数でも渡せ、hello が届く前（空）は手元の口を張らない
    let helloId = '';
    const late = createHostConnections({ localHostId: () => helloId, local: fakeLink({ connected: true }) });
    t.ok('hello の前は、手元の ID を名乗る口は手元の口にならない', late.hostConnection(HOST_LATE_BEFORE).kind !== 'own');
    helloId = HOST_LATE_AFTER;
    t.ok('hello が届いたあと、その ID の口は手元の口（own）', late.hostConnection(HOST_LATE_AFTER).kind === 'own');
    helloId = HOST_LATE_BEFORE;
    t.ok('hello より前に開いた同じ ID の口も手元の接続を使う', late.hostConnection(helloId).kind === 'own');
    late.closeAll();
  }

  // ---- 初回起動までの仮の接続先を、実在するホストとして残さない
  {
    let sync;
    const first = 'cloud:new';
    const plus = fakeLink({
      status: { state: 'cloud-stopped', freshCloud: true, host: { id: first, kind: 'cloud' } },
      subscribeStatus(fn) { sync = fn; return () => { sync = null; }; },
      async wakeCloud() {
        plus.connected = true;
        plus.status = { state: 'ready', host: { id: HOST_CLOUD, kind: 'cloud' } };
        sync();
      },
    });
    const hosts = createHostConnections({ local: plus, plus });
    const initial = hosts.hostConnection(first);
    t.ok('起動前の口は実在するホストの一覧に出ない', initial.cloud && !hosts.openHosts().length);
    await initial.wake();
    t.ok('起動後は仮の口の購読と記録が消える', !sync && !hosts.hostStateIfOpen(first));
    let error;
    try { hosts.hostConnection(first); } catch (e) { error = e; }
    t.ok('起動後は実 ID だけで接続できる', error?.code === 'NO_HOST' && hosts.hostConnection(HOST_CLOUD).state === HOST_READY);
    hosts.closeAll();
  }

  // ---- 土台のクラウド
  {
    let listener = null;
    const plus = fakeLink({
      status: { state: 'cloud-stopped', host: { id: HOST_CLOUD } },
      hosts: [{ id: HOST_CLOUD, kind: 'cloud' }],
      subscribeStatus(fn) { listener = fn; return () => { listener = null; }; },
      wakeCloud() { plus.woke = (plus.woke ?? 0) + 1; return Promise.resolve(); },
      retry() { plus.retried = true; },
      approve() {},
    });
    const hosts = createHostConnections({ local: fakeLink({ connected: true }), plus });
    const cloud = hosts.hostConnection(HOST_CLOUD);
    t.ok('止まっているクラウドは cloud-stopped', cloud.state === 'cloud-stopped');
    const seen = [];
    cloud.onState((s) => seen.push(s));
    await cloud.wake();
    t.ok('wake は土台の wakeCloud を呼ぶ', plus.woke === 1);
    plus.status = { state: 'ready', host: { id: HOST_CLOUD } };
    listener(plus.status);
    t.ok('土台の状態が変わると口の状態と購読が追う', cloud.state === HOST_READY && seen.includes(HOST_READY));
    await cloud.wake();
    t.ok('ready のときの wake は何もしない', plus.woke === 1);
    cloud.close();
    t.ok('閉じると購読を外す', listener === null);
  }

  // ---- ほかの人のクラウド（共有の行）は、PC と同じ自前の口（plus.openConnection）で開く。自分のクラウドへは送らない
  {
    let onState = null;
    const peer = fakeLink({ ready: { protocolVersion: 3 }, close() { peer.closed = true; },
      wake() { peer.woke = (peer.woke ?? 0) + 1; return Promise.resolve(true); } });
    const plus = fakeLink({
      status: { state: 'ready', host: { id: HOST_MINE, kind: 'cloud' } },
      hosts: [{ id: HOST_MINE, kind: 'cloud', status: 'online' }, { id: HOST_CLOUD, kind: 'cloud', mine: false, status: 'offline' }],
      subscribeStatus: () => () => {},
      openConnection(hostId, opts) { onState = opts.onState; return peer; },
    });
    const hosts = createHostConnections({ local: plus, plus });
    const cloud = hosts.hostConnection(HOST_CLOUD);
    t.ok('ほかの人のクラウドは、一覧の印ではなく自前の口の状態で始まる（connecting）', cloud.kind === 'peer' && cloud.state === 'connecting');
    t.ok('クラウドとして扱う（止まっていれば送るときに起こす）', cloud.cloud === true);
    onState({ state: 'cloud-stopped' });
    t.ok('止まっていれば cloud-stopped', cloud.state === 'cloud-stopped' && cloud.canReadStopped === false);
    await cloud.wake();
    t.ok('wake は共有のクラウド自身の口で起こす（土台の wakeCloud ではない）', peer.woke === 1 && plus.woke === undefined);
    onState({ state: 'ready' });
    await settle();
    t.ok('起きると ready になり、capabilities をそのクラウドの口から読む', cloud.state === HOST_READY && cloud.capabilities?.features?.childHosts === true);
    plus.sent.length = 0;
    await cloud.request('sessions.list', {});
    t.ok('送りはそのクラウドの口へ届き、自分のクラウドには届かない', peer.sent.some((s) => s.command === 'invoke') && plus.sent.length === 0);
    onState({ state: 'cloud-unavailable' });
    t.ok('使えない状態も cloud-stopped に分類される', cloud.state === 'cloud-stopped');
    peer.wake = () => Promise.resolve(false);
    t.ok('起こせなかったら false', (await cloud.wake()) === false);
    hosts.closeAll();
  }

  // ---- ほかの PC（plus.openConnection）
  {
    let onState = null;
    const peer = fakeLink({ ready: { protocolVersion: 3 }, close() { peer.closed = true; } });
    const plus = fakeLink({
      status: { state: 'ready', host: { id: HOST_CLOUD } },
      hosts: [{ id: HOST_CLOUD, kind: 'cloud' }, { id: HOST_PC, kind: 'pc' }],
      subscribeStatus: () => () => {},
      openConnection(hostId, opts) { onState = opts.onState; return hostId === HOST_PC_NOSESSION ? null : peer; },
    });
    const hosts = createHostConnections({ local: fakeLink({ connected: true }), plus });
    const pc = hosts.hostConnection(HOST_PC);
    t.ok('PC の口は最初は connecting', pc.state === 'connecting');
    onState({ state: 'ready' });
    await settle();
    t.ok('PC が ready になると state と capabilities が揃う', pc.state === HOST_READY && pc.capabilities?.features?.childHosts === true);
    await pc.request('sessions.setChildHosts', { sessionId: 's', hosts: [] });
    t.ok('PC の request は PC の口に送る（土台には送らない）', peer.sent.some((s) => s.command === 'invoke') && !plus.sent.some((s) => s.command === 'invoke'));
    onState({ state: 'host-offline' });
    const down = await pc.request('x').then(() => null, (e) => e);
    t.ok('オフラインになると request は offline の失敗の形', down?.state === 'offline' && down.hostId === HOST_PC);
    t.ok('状態を戻すと口に capabilities を持たせ直す準備（offline で空）', pc.capabilities === null);
    const none = hosts.hostConnection(HOST_PC_NOSESSION);
    t.ok('セッションが無ければ sign-in-required', none.state === 'sign-in-required');
    hosts.closeHost(HOST_PC);
    t.ok('閉じると PC の口を閉じる', peer.closed === true);
    t.ok('閉じたあとに呼ぶと新しい口を張る', hosts.hostConnection(HOST_PC) !== pc);
    hosts.closeAll();
  }

  // ---- 口を張れないホスト（デスクトップの手元以外）
  {
    const hosts = createHostConnections({ local: fakeLink({ connected: true }) });
    const far = hosts.hostConnection(HOST_FAR);
    t.ok('口の無いホストは error', far.state === 'error');
    const e = await far.request('x').then(() => null, (err) => err);
    t.ok('request は no-transport の失敗の形', e?.state === 'error' && e.code === 'no-transport' && e.hostId === HOST_FAR);
    t.ok('wake は何もしない', (await far.wake()) === undefined);
  }
}
