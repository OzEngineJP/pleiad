import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createClientTransport, createTransport } from '../../web/transport.mjs';
import { createPlusHostTransport } from '../../web/plus-host-transport.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { createHostMemory } from '../../web/plus-host-memory.mjs';
import { workspaceHostsFromPlus, pickerHosts, defaultMainHost } from '../../web/workspace-hosts.mjs';

export const name = 'plus-host-transport';
export const title = 'Plus 固定版とホストの通信契約（土台はクラウドのホスト・PC は窓の接続）';

const scenarios = [];
const scenario = (label, run) => scenarios.push({ label, run });

export default async function (t) {
  for (const { label, run } of scenarios) {
    const cleanups = [];
    let timer;
    try {
      await Promise.race([
        run(cleanup => cleanups.push(cleanup)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out')), 5000); }),
      ]);
      t.ok(label, true);
    } catch (error) {
      t.ok(label, false, error.stack);
    } finally {
      clearTimeout(timer);
      for (const cleanup of cleanups.reverse()) cleanup();
    }
  }
}

const team = { id: 'team', name: 'Team', kind: 'organization', role: 'member' };
const personal = { id: 'personal', name: 'Personal', kind: 'personal', own: true, role: 'owner' };
const pc = { id: 'pchostzzzzzzzzzzzzz5ho3tqr', name: 'PC', kind: 'pc', status: 'ready', publicKey: 'host-key', origin: 'https://pc.example.test' };
const cloud = { ...pc, id: 'cloud-host', name: 'Cloud', kind: 'cloud', origin: 'https://cloud.example.test' };
const cloudRunning = { state: 'running', relayHostId: cloud.id, relayHostKey: cloud.publicKey,
  generation: 2, origin: cloud.origin, relayUrl: 'wss://relay.example.test/v1/device' };
const hostReady = { kind: 'ready', protocolVersion: 4, version: '1.2.3', build: 'host-build' };
const basicAccount = { accountId: 'owner', csrf: 'old-token', tenants: [team, personal],
  accountUrl: 'https://account.example.test/account', relayUrl: 'wss://relay.example.test/v1/device' };
const bulkPath = '/bulk/' + 'b'.repeat(32);
const ticketPath = (tenant, host) => `/v1/tenants/${tenant.id}/hosts/${host.id}/ticket`;
const json = (value, status = 200) => Response.json(value, { status });

function waitForStatus(transport, state) {
  if (transport.status.state === state) return Promise.resolve(transport.status);
  return new Promise(resolve => {
    const stop = transport.subscribeStatus(status => {
      if (status.state !== state) return;
      stop();
      resolve(status);
    });
  });
}

// 土台はクラウドのホスト（既定は、一覧にクラウドが 1 つあり、起動している）。PC は openWindow で窓に開く
function fixture(after, { account = basicAccount, hosts = [cloud], send, canSend, hostMemory = createHostMemory({ storage: null }), wait } = {}) {
  const requests = [];
  const mounts = [];
  const transport = createPlusHostTransport({ createTransport, protocolVersion: 4, message: key => key, canSend, hostMemory,
    plusBrowser: { loadSession: async () => ({ account, tenant: team }) },
    async fetch(path, options) {
      const request = { path, method: options.method ?? 'GET', csrf: options.headers?.['X-CSRF-Token'],
        body: options.body ? JSON.parse(options.body) : undefined, signal: options.signal };
      requests.push(request);
      return await send?.(request) ?? (path.startsWith('/session/hosts?') ? json({ hosts, updatesRequired: ['Old PC'] })
        : /^\/session\/cloud-host\/[^/]+$/.test(path) ? json(cloudRunning)
        : path.endsWith('/challenge') ? json({ challengeId: 'challenge', nonce: 'nonce' })
        : path.endsWith('/ticket') ? json({ relay: 'relay-ticket', admission: 'admission-ticket' }) : json({}, 404));
    },
    mountHost(options) {
      let bus;
      const mount = { options, pair: 0, closed: false, report: event => options.onStatus(event),
        tickets: (devicePub = 'device-key') => options.getTickets({ hostId: options.hostId, devicePub, prove: async challenge => {
          assert.equal(challenge.nonce, 'nonce');
          return 'proof';
        } }),
        bindRequests(port) {
          bus = port;
          bus.start();
          return () => bus.close();
        },
        allowApproval() { mount.pair++; },
        close() { mount.closed = true; },
        stream: async () => {
          const [{ type, head }, port] = await nextBusMessage();
          return { type, head, port, raw: value => port.postMessage(value), frame: value => {
            port.postMessage({ type: 'data', data: JSON.stringify(value), index: 1 });
          }, async receive(type) {
            for await (const [message] of messages(port)) {
              if (message.type === type) return type === 'send' ? JSON.parse(message.data) : message;
            }
          } };
        },
      };
      function nextBusMessage() {
        return new Promise(resolve => bus.addEventListener('message', event => {
          after(() => event.ports[0].close());
          resolve([event.data, event.ports[0]]);
        }, { once: true }));
      }
      mounts.push(mount);
      return mount;
    },
    wait: wait ?? (async (_ms, signal) => signal.throwIfAborted()),
  });
  after(() => transport.close());
  return { transport, requests, mounts };
}

async function* messages(port) {
  while (true) yield await once(port, 'message');
}

async function open(mount) {
  const opening = mount.stream();
  mount.report({ state: 'ready' });
  const socket = await opening;
  assert.deepEqual([socket.type, socket.head], ['ws', { path: '/ws' }]);
  socket.raw({ type: 'open' });
  return socket;
}

scenario('Plus startup metadata selects the host adapter while the desktop uses the original transport', async () => {
  const release = 'a'.repeat(64);
  const options = { message: key => key, canSend: () => true, protocolVersion: 4, location: { search: '?workspace=team' } };
  const desktop = createClientTransport({ ...options, document: { querySelector: () => null } });
  assert.equal(typeof desktop.transport.attach, 'function');
  assert.equal(desktop.plusBrowser, null);
  const plus = createClientTransport({ ...options,
    document: { querySelector: () => ({ content: `/_app/releases/${release}/startup.json` }) },
    fetch: async path => json(path === '/session' ? { ...basicAccount, appApi: { browser: 1 } } : { release, api: { browser: 1 } }),
  });
  assert.equal(plus.transport, plus.plusHost);
  // 起動の入口（web/plus-entrance.mjs）を通るまで、quiet でない読み込みは始めない。入口は quiet で読み、ログイン済みなら admitSession を呼ぶ
  const early = plus.plusBrowser.loadSession();
  assert.equal(await Promise.race([early, new Promise(done => setTimeout(() => done('pending'), 15))]), 'pending');
  assert.equal((await plus.plusBrowser.loadSession({ quiet: true })).tenant.id, team.id);
  plus.plusBrowser.admitSession();
  assert.equal((await early).tenant.id, team.id);
  assert.equal((await plus.plusBrowser.loadSession()).tenant.id, team.id);
  await assert.rejects(plus.requestHost('listSessions'), { commandRejected: true });
});

scenario('ready gates commands, correlates replies, forwards events and reads bulk history', async t => {
  const { transport, mounts, requests } = fixture(t, { canSend: command => command !== 'blocked' });
  const frames = [];
  const unsubscribe = transport.subscribe((frame, generation) => frames.push([frame, generation]));
  await transport.connect();
  assert.equal(transport.status.tenant, team);
  assert.deepEqual(transport.status.updatesRequired, ['Old PC']);
  assert.deepEqual(transport.status.host, { id: cloud.id, name: cloud.name, kind: cloud.kind, status: cloud.status });
  assert.equal(transport.status.accountId, basicAccount.accountId);
  assert.equal(mounts[0].options.hostOrigin, cloud.origin);
  assert.equal(mounts[0].options.interactive, false);
  assert.equal('iframe' in mounts[0].options, false, 'the base talks over the command port, not through a frame');
  await mounts[0].tickets();
  assert.deepEqual(requests.slice(2).map(({ path, csrf, body }) => [path, csrf, body]), [
    [ticketPath(team, cloud) + '/challenge', 'old-token', { publicKey: 'device-key' }],
    [ticketPath(team, cloud), 'old-token', { challengeId: 'challenge', proof: 'proof' }],
  ]);
  const socket = await open(mounts[0]);
  await assert.rejects(transport.request('listSessions'), { commandRejected: true });
  socket.frame({ kind: 'event', event: 'before-ready' });
  socket.frame(hostReady);
  await waitForStatus(transport, 'ready');
  assert.deepEqual(transport.ready, hostReady);
  assert.equal(transport.connected, true);
  await assert.rejects(transport.request('blocked'), { commandRejected: true });

  const receive = socket.receive('send');
  const listing = transport.request('listSessions', { limit: 2 });
  const { id } = await receive;
  const next = socket.receive('send');
  const failed = assert.rejects(transport.request('sendMessage'), { commandRejected: true, code: 'denied' });
  const denied = await next;
  socket.frame({ kind: 'response', id: denied.id, ok: false, error: 'denied', code: 'denied' });
  socket.frame({ kind: 'response', id, ok: true, result: [{ id: 'one' }] });
  await failed;
  assert.deepEqual(await listing, [{ id: 'one' }]);
  const idleCommand = socket.receive('send');
  const timeout = assert.rejects(transport.request('idle', {}, { timeoutMs: 10 }), { noReply: true });
  assert.equal((await idleCommand).command, 'idle');
  await timeout;

  const getCommand = socket.receive('send');
  const history = transport.request('loadHistory', {}, { bulk: true });
  const command = await getCommand;
  assert.equal(command.bulk, true);
  const opening = mounts[0].stream();
  socket.frame({ kind: 'response', id: command.id, ok: true, bulk: bulkPath });
  const download = await opening;
  assert.deepEqual([download.type, download.head], ['http', { path: bulkPath, method: 'GET' }]);
  const event = { kind: 'event', event: { type: 'token' } };
  socket.frame(event);
  download.raw({ type: 'response', head: { status: 200 } });
  const bytes = new TextEncoder().encode('["履歴"]');
  const credit = download.receive('credit');
  download.raw({ type: 'data', data: bytes.slice(0, 3), index: 1 });
  assert.equal((await credit).index, 1);
  download.raw({ type: 'data', data: bytes.slice(3), index: 2 });
  download.raw({ type: 'end' });
  assert.deepEqual(await history, ['履歴']);
  assert.deepEqual(frames, [[hostReady, 1], [event, 1]]);
  unsubscribe();
});


scenario('browser rows use the cookie session path rather than the desktop token path', async t => {
  const { transport, requests } = fixture(t);
  await transport.connect();
  const store = transport.rowStore;
  assert.equal(store.key, 'plus:owner');
  await store.send('/v1/rows/list', { method: 'POST', body: '{}', headers: {}, signal: AbortSignal.timeout(100) }).catch(() => {});
  assert.equal(requests.at(-1).path, '/session/rows/list');
  assert.equal(requests.at(-1).method, 'POST');
  assert.equal(requests.at(-1).csrf, 'old-token');
});

scenario('cloud chat streams audio independently and cancels opening on screen disconnect', async t => {
  const { transport, mounts } = fixture(t);
  await transport.connect();
  const screen = await open(mounts[0]);
  assert.throws(() => transport.openChatVoiceSocket());
  assert.throws(() => transport.openChatVoiceSocket('call'));
  screen.frame({ ...hostReady, cloudChatVoice: 1, cloudCallVoice: 1 });
  await waitForStatus(transport, 'ready');
  const pending = mounts[0].stream();
  const voice = transport.openChatVoiceSocket();
  const audio = await pending;
  assert.deepEqual(audio.head, { path: '/voice-ws' });
  const opened = new Promise(resolve => { voice.onopen = resolve; });
  audio.raw({ type: 'open' });
  await opened;
  const reply = new Promise(resolve => { voice.onmessage = resolve; });
  const credit = audio.receive('credit');
  const bytes = new Uint8Array([1, 2, 0, 0, 0, 4, 0]);
  audio.raw({ type: 'data', index: 9, data: bytes });
  assert.deepEqual((await reply).data, bytes);
  assert.equal((await credit).index, 9);
  const upstream = once(audio.port, 'message');
  voice.send(bytes.buffer);
  assert.deepEqual((await upstream)[0].data, bytes.buffer);
  const command = screen.receive('send');
  const result = transport.request('listSessions');
  screen.frame({ kind: 'response', id: (await command).id, ok: true, result: [] });
  await result;
  const closed = new Promise(resolve => { voice.onclose = resolve; });
  audio.raw({ type: 'reset' });
  assert.equal((await closed).code, 1006);
  assert.ok(transport.connected);
  const opening = mounts[0].stream();
  const next = transport.openChatVoiceSocket('call');
  const dm = await opening;
  assert.deepEqual(dm.head, { path: '/voice-ws?mode=call' });
  const cancel = dm.receive('cancel');
  mounts[0].report({ state: 'disconnected' });
  await cancel;
  assert.equal(next.readyState, WebSocket.CLOSED);
  screen.frame({ ...hostReady, cloudChatVoice: 1, cloudCallVoice: 1 });
  const second = await open(mounts[0]);
  // 通話の声だけ開く画面（組織のメンバー）: AI チャットの声は開かない
  second.frame({ ...hostReady, voice: 1, cloudCallVoice: 1 });
  await waitForStatus(transport, 'ready');
  assert.throws(() => transport.openChatVoiceSocket());
  assert.ok(transport.callVoiceSignal && !transport.chatVoiceSignal);
});

scenario('reconnect advances the generation and cancels pending requests and bulk from the prior connection', async t => {
  const { transport, mounts } = fixture(t);
  const frames = [];
  transport.subscribe((frame, generation) => frames.push([frame, generation]));
  await transport.connect();
  const first = await open(mounts[0]);
  first.frame(hostReady);
  await waitForStatus(transport, 'ready');
  const firstCommand = first.receive('send');
  const failed = assert.rejects(transport.request('loadHistory', {}, { bulk: true }), { disconnected: true });
  const { id } = await firstCommand;
  const opening = mounts[0].stream();
  first.frame({ kind: 'response', id, ok: true, bulk: bulkPath });
  const download = await opening;
  const canceled = download.receive('cancel');
  mounts[0].report({ state: 'disconnected' });
  await failed;
  await canceled;
  assert.equal(transport.ready, null);
  assert.equal(transport.status.state, 'reconnecting');
  first.frame({ kind: 'event', event: 'stale' });
  const second = await open(mounts[0]);
  second.frame(hostReady);
  await waitForStatus(transport, 'ready');
  assert.deepEqual(frames, [[hostReady, 1], [hostReady, 2]]);
  assert.equal(transport.generation, 2);
});

scenario('a host with an incompatible protocol never becomes ready', async t => {
  const { transport, mounts, requests } = fixture(t);
  await transport.connect({ tenantId: personal.id });
  assert.match(requests[0].path, /tenantId=personal$/);
  const socket = await open(mounts[0]);
  const frames = [];
  transport.subscribe(frame => frames.push(frame));
  socket.frame({ ...hostReady, protocolVersion: 5 });
  const mismatch = await waitForStatus(transport, 'version-mismatch');
  assert.equal(mismatch.expectedProtocolVersion, 4);
  assert.equal(mismatch.protocolVersion, 5);
  assert.equal(mismatch.build, 'host-build');
  assert.equal(transport.connected, false);
  assert.deepEqual(frames, []);
  assert.equal(mounts[0].closed, true);
});

scenario('wake refreshes a stopped cloud even after runtime_exited; an old cloud host that still refuses approval becomes retryable unavailable', async t => {
  let awake = false;
  let waking = false;
  let polls = 0;
  const stopped = { ...cloud, status: 'offline' };
  const { transport, mounts, requests } = fixture(t, { account: { ...basicAccount, cloudEnabled: true },
    send({ path }) {
      if (path.startsWith('/session/hosts?')) return json({ hosts: [awake ? cloud : stopped, pc] });
      if (path.endsWith('/wake')) {
        waking = true;
        return json({ state: 'starting', reason: 'booting' }, 202);
      }
      if (path === '/session/cloud-host/team') {
        if (!waking) return json({ state: 'stopped', reason: 'runtime_exited', retryAt: '2026-12-01T00:00:00Z' });
        if (++polls === 1) return json({ state: 'starting', reason: 'booting' });
        awake = true;
        return json(cloudRunning);
      }
    },
  });
  await transport.connect();
  assert.equal(transport.status.state, 'cloud-stopped');
  assert.equal(transport.status.reason, 'runtime_exited');
  assert.equal(transport.status.retryAt, '2026-12-01T00:00:00Z');
  assert.equal(mounts.length, 0);
  const starting = waitForStatus(transport, 'cloud-starting');
  await transport.wakeCloud();
  await starting;
  assert.equal(transport.status.host.id, cloud.id);
  assert.equal(mounts[0].options.interactive, false);
  await mounts[0].tickets();
  mounts[0].report({ state: 'stopped', reason: 'approval' });
  assert.equal(transport.status.state, 'cloud-unavailable');
  assert.equal(transport.status.reason, 'approval');
  assert.equal(typeof transport.confirmCloud, 'undefined');
});


scenario('a reauth-required ticket refusal becomes the ordinary sign-in guidance, not cloud confirmation', async t => {
  const { transport, mounts } = fixture(t, { account: { ...basicAccount, cloudEnabled: true },
    send({ path }) {
      if (path === '/session/cloud-host/team') return json(cloudRunning);
      if (path.endsWith('/ticket')) return json({ error: { code: 'reauth_required' } }, 403);
    },
  });
  await transport.connect();
  await mounts[0].tickets();
  mounts[0].report({ state: 'stopped', reason: 'ticket' });
  assert.equal(transport.status.state, 'sign-in-required');
  assert.equal(transport.status.reason, 'reauth_required');
  assert.equal(transport.status.httpStatus, 403);
});

scenario('a scope switch cancels catalog and ticket work and never selects a host from another workspace', async t => {
  let resolveCatalog;
  const waiting = new Promise(resolve => { resolveCatalog = resolve; });
  const { transport, mounts, requests } = fixture(t, {
    send({ path }) {
      if (path.endsWith('tenantId=team')) return waiting;
      if (path.endsWith('tenantId=personal')) return json({ hosts: [pc] });
    },
  });
  const previous = transport.connect();
  await Promise.resolve();
  await transport.connect({ tenantId: personal.id });
  assert.equal(transport.status.tenant.id, personal.id);
  assert.equal(requests[0].signal.aborted, true);
  // 個人のワークスペースには、クラウドのホストが無い（PC だけ）。古いワークスペースの一覧（クラウド）を選ばない
  assert.equal(transport.status.state, 'access-denied');
  assert.equal(transport.status.reason, 'cloud_hosts_pending');
  resolveCatalog(json({ hosts: [cloud] }));
  await previous;
  assert.equal(mounts.length, 0);
  assert.equal(transport.status.state, 'access-denied');
  assert.equal(transport.status.tenant.id, personal.id);
});

/// ---- 土台はクラウドのホスト。PC は窓の接続（openWindow）で、土台とは別の接続として iframe に開く
const otherPc = { ...pc, id: 'other-pc', name: 'Other PC', publicKey: 'other-key', origin: 'https://other.example.test' };
const stoppedCloud = { ...cloud, status: 'offline' };

/** 窓を開き、窓に届く状態の列を集める */
function openPcWindow(transport, hostId, extra = {}) {
  const states = [];
  const frame = { tag: 'iframe' };
  const handle = transport.openWindow(hostId, { frame, sessionId: 'session-1', onState: event => states.push(event), ...extra });
  return { handle, states, frame, last: () => states.at(-1) };
}
async function until(check) {
  for (let i = 0; i < 50 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(check(), 'the condition was not reached');
}

scenario('Plus のホスト一覧と組織の行で所有者名の優先順・空欄・他人の印を保つ', async t => {
  const owner = { displayName: ' C ', name: ' D ' };
  const hosts = [
    { ...pc, mine: false, updateRequired: true, ownerName: ' A ', ownerDisplayName: ' B ', owner },
    { ...otherPc, ownerName: ' ', ownerDisplayName: ' B ', owner },
    { ...cloud, ownerName: '  ' },
    { ...pc, id: 'display-only', owner: { displayName: ' C ' } },
    { ...pc, id: 'name-only', owner: { name: ' D ' } },
    { ...pc, id: 'both-names', owner },
  ].map(host => ({ ...host, workspaces: [{ tenantId: team.id, shared: true }] }));
  const { transport } = fixture(t, { hosts });
  await transport.connect();
  const workspace = rows => workspaceHostsFromPlus({ workspaceId: team.id, hosts: rows, localId: pc.id });
  for (const rows of [transport.hosts, workspace(hosts).hosts]) {
    assert.deepEqual(rows.map(row => row.ownerName), ['A', 'B', undefined, 'C', 'D', 'C']);
    assert.equal('ownerName' in rows[2], false);
    assert.deepEqual(rows[0], {
      id: pc.id, name: pc.name, kind: pc.kind, status: pc.status, mine: false,
      updateRequired: true, ownerName: 'A', workspaces: hosts[0].workspaces,
    });
    assert.equal('mine' in rows[1], false);
    assert.equal('updateRequired' in rows[1], false);
  }
  assert.equal(workspace(transport.hosts).localShared, true);
});

scenario('find approved personal PCs before chat without starting the cloud', async t => {
  const hostMemory = createHostMemory({ storage: null });
  hostMemory.used(basicAccount.accountId, personal.id, pc);
  const { transport, requests, mounts } = fixture(t, { hostMemory, hosts: [pc] });
  const discover = () => transport.personalHosts({ account: basicAccount, tenant: personal });
  assert.equal((await discover()).hosts[0].approved, true);
  assert.equal(requests.length, 1);
  assert.equal(mounts.length, 0);
  assert.equal(transport.status.state, 'idle');
});

scenario('the base is the cloud host even when PCs are listed first or already approved', async t => {
  const hostMemory = createHostMemory({ storage: null });
  hostMemory.used(basicAccount.accountId, team.id, pc);
  const { transport, mounts } = fixture(t, { hostMemory, account: { ...basicAccount, cloudEnabled: true },
    hosts: [otherPc, pc, stoppedCloud] });
  await transport.connect();
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].options.hostId, cloud.id);
  assert.deepEqual(transport.status.hosts.map(host => [host.id, host.approved]),
    [[otherPc.id, undefined], [pc.id, true], [cloud.id, undefined]]);
  assert.deepEqual(transport.hosts, transport.status.hosts);
});

for (const [discover, stopped] of [[true, false], [true, true], [false, false]]) {
  scenario(`a PC lists the ${stopped ? 'stopped' : 'running'} base cloud ${discover ? 'after personalHosts' : 'during connect'}`, async t => {
    const mine = { ...cloud, id: 'cloudonezzzzzzzzzzzzzzzzzz', status: stopped ? 'offline' : 'ready' };
    const hostMemory = createHostMemory({ storage: null });
    hostMemory.used(basicAccount.accountId, personal.id, pc);
    const catalog = Promise.withResolvers();
    let hold = !discover;
    const { transport, mounts, requests } = fixture(t, { hosts: [pc, mine], hostMemory,
      send({ path }) {
        if (hold && path.startsWith('/session/hosts?')) {
          hold = false;
          return catalog.promise;
        }
        if (path === '/session/cloud-host/personal') return json(stopped ? { state: 'stopped' }
          : { ...cloudRunning, relayHostId: mine.id });
      },
    });
    const connections = createHostConnections({ local: transport, plus: transport });
    t(() => connections.closeAll());
    const states = [], frames = [];
    let early;
    t(transport.subscribeHosts(() => {
      for (const host of transport.status.hosts) {
        const connection = connections.hostConnection(host.id);
        if (host.id !== mine.id || early) continue;
        early = connection;
        states.push(early.state);
        t(early.onState(state => states.push(state)));
        t(early.subscribe(frame => frames.push(frame.kind)));
      }
    }));

    const connect = () => transport.connect({ tenantId: personal.id });
    let connecting;
    if (discover) {
      const listed = await transport.personalHosts({ account: basicAccount, tenant: personal });
      assert.equal(listed.hosts[0].approved, true);
    } else {
      connecting = connect();
      await until(() => !hold);
    }
    assert.equal(connections.hostConnection(pc.id).kind, 'peer');
    await until(() => mounts.length > 0);
    assert.ok(!transport.status.host);
    assert.ok(early);
    catalog.resolve(json({ hosts: [pc, mine] }));
    await (connecting ?? connect());
    if (stopped) {
      assert.equal(mounts.length, 1);
      assert.ok(!requests.some(request => request.method === 'POST'));
    } else {
      const socket = await open(mounts[1]);
      socket.frame(hostReady);
      await waitForStatus(transport, 'ready');
    }
    assert.ok(!states.includes('no-access'), states.join(','));
    assert.equal(early, connections.hostConnection(mine.id));
    assert.equal(states.at(-1), stopped ? 'cloud-stopped' : 'ready');
    if (!stopped) assert.ok(frames.includes('ready'));
  });
}

scenario('a PC window fills its own iframe over its own connection, is remembered when ready and forgotten when it refuses', async t => {
  const hostMemory = createHostMemory({ storage: null });
  const { transport, mounts } = fixture(t, { hostMemory, hosts: [cloud, otherPc] });
  await transport.connect();
  const win = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 2);
  const [, mount] = mounts;
  assert.equal(mount.options.hostId, otherPc.id);
  assert.equal(mount.options.hostOrigin, otherPc.origin);
  assert.equal(mount.options.iframe, win.frame);
  assert.equal(mount.options.sessionId, 'session-1');
  assert.equal(mount.options.interactive, false);
  assert.equal(win.last().state, 'connecting');
  mount.report({ state: 'ready' });
  assert.equal(win.last().state, 'ready');
  assert.deepEqual(win.last().host, { id: otherPc.id, name: otherPc.name, kind: 'pc', status: 'ready' });
  assert.deepEqual(hostMemory.read(basicAccount.accountId, team.id), { last: otherPc.id, approved: [otherPc.id], windows: undefined });
  assert.equal(transport.hosts.find(host => host.id === otherPc.id).approved, true);
  assert.equal(transport.status.state, 'connecting', 'the base keeps its own state');

  // PC の Pleiad を入れ直した・ブラウザーの許可を取り消した: 窓を出さない受け入れを断る
  mount.report({ state: 'stopped', reason: 'approval' });
  assert.equal(win.last().state, 'approval-required');
  assert.equal(mount.closed, true);
  assert.deepEqual(hostMemory.read(basicAccount.accountId, team.id), { last: undefined, approved: [], windows: undefined });
  assert.equal(transport.hosts.find(host => host.id === otherPc.id).approved, undefined);
  win.handle.approve();
  assert.equal(mounts[2].options.interactive, true);
  assert.equal(mounts[2].options.iframe, win.frame);
  mounts[2].report({ state: 'waiting', code: '123456' });
  assert.equal(win.last().state, 'approval-waiting');
  assert.equal(win.last().code, '123456');
  mounts[2].report({ state: 'ready' });
  assert.equal(win.last().state, 'ready');
  assert.equal(transport.status.state, 'connecting', 'the base is untouched by the window');
});

scenario('a PC that is offline or too old never mounts; an offline PC is looked at again without flicker', async t => {
  const offline = { ...otherPc, status: 'offline' };
  const stale = { ...pc, updateRequired: true };
  let online = false;
  const { transport, mounts } = fixture(t, { hosts: [cloud, offline, stale],
    send({ path }) { if (path.startsWith('/session/hosts?') && online) return json({ hosts: [cloud, otherPc, stale] }); } });
  await transport.connect();
  const win = openPcWindow(transport, offline.id);
  await until(() => win.last()?.state === 'host-offline');
  const old = openPcWindow(transport, stale.id);
  await until(() => old.last()?.state === 'update-required');
  assert.equal(old.last().name, stale.name);
  assert.equal(old.last().host.updateRequired, true);
  assert.equal(mounts.length, 1, 'only the base is mounted');

  const before = win.states.length;
  await win.handle.retry({ quiet: true });
  assert.deepEqual(win.states.slice(before).map(event => event.state), ['host-offline']);
  online = true;
  await win.handle.retry();
  assert.equal(mounts.length, 2);
  assert.equal(mounts[1].options.hostId, otherPc.id);
  assert.equal(win.last().state, 'connecting');
});

scenario('a window whose host left the list, or whose list cannot be read, reports the same stop states as the base', async t => {
  let signedOut = false;
  const { transport } = fixture(t, { hosts: [cloud, pc],
    send({ path }) { if (path.startsWith('/session/hosts?') && signedOut) return json({ error: { code: 'unauthorized' } }, 401); } });
  await transport.connect();
  const gone = openPcWindow(transport, 'missing');
  await until(() => gone.last()?.state === 'access-denied');
  assert.equal(gone.last().reason, 'host_removed');
  signedOut = true;
  const out = openPcWindow(transport, pc.id);
  await until(() => out.last()?.state === 'sign-in-required');
  assert.equal(transport.status.state, 'connecting', 'the base is untouched');
});

scenario('a ticket 404 for a host still in the list is not reported as removal', async t => {
  const hostMemory = createHostMemory({ storage: null });
  hostMemory.used(basicAccount.accountId, team.id, otherPc);
  const { transport, mounts } = fixture(t, { hostMemory, hosts: [cloud, otherPc],
    send({ path }) {
      if (path.startsWith('/session/hosts?')) return json({ hosts: [cloud, otherPc] });
      if (path.endsWith('/ticket')) return json({ error: { code: 'not_found' } }, 404);
    } });
  await transport.connect();
  const win = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 2);
  await mounts[1].tickets();
  mounts[1].report({ state: 'stopped', reason: 'ticket' });
  await until(() => win.last()?.state === 'access-denied');
  assert.equal(win.last().reason, 'host_unavailable');
  assert.equal(win.last().httpStatus, 404);
  assert.deepEqual(hostMemory.read(basicAccount.accountId, team.id), { last: otherPc.id, approved: [otherPc.id], windows: undefined });
});

scenario('a ticket 404 whose host-list check fails is not reported as removal', async t => {
  let failList = false;
  const hostMemory = createHostMemory({ storage: null });
  hostMemory.used(basicAccount.accountId, team.id, otherPc);
  const { transport, mounts } = fixture(t, { hostMemory, hosts: [cloud, otherPc],
    send({ path }) {
      if (path.startsWith('/session/hosts?')) {
        if (failList) return json({ error: { code: 'plus_unavailable' } }, 500);
        return json({ hosts: [cloud, otherPc] });
      }
      if (path.endsWith('/ticket')) return json({ error: { code: 'not_found' } }, 404);
    } });
  await transport.connect();
  const win = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 2);
  await mounts[1].tickets();
  failList = true;
  mounts[1].report({ state: 'stopped', reason: 'ticket' });
  await until(() => win.last()?.state === 'error');
  assert.equal(win.last().reason, 'plus_unavailable');
  assert.equal(win.last().httpStatus, 500);
  assert.deepEqual(hostMemory.read(basicAccount.accountId, team.id), { last: otherPc.id, approved: [otherPc.id], windows: undefined });
});

scenario('windows keep their connection when the base retries, and close with the base only when the workspace changes or the transport closes', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc] });
  assert.equal(transport.openWindow(otherPc.id, { frame: {}, onState() {} }), null, 'no window before the account and workspace are known');
  await transport.connect();
  const win = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 2);
  mounts[1].report({ state: 'ready' });
  await transport.retry();
  assert.equal(mounts[1].closed, false, 'a base retry leaves the window connected');
  assert.equal(win.handle.state, 'ready');

  const count = win.states.length;
  win.handle.close();
  assert.equal(mounts[1].closed, true);
  mounts[1].report({ state: 'disconnected' });
  assert.equal(win.states.length, count, 'a closed window reports nothing');

  const second = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 4);
  mounts[3].report({ state: 'ready' });
  await transport.connect({ tenantId: personal.id });
  assert.equal(mounts[3].closed, true, 'a window of another workspace is closed');
  // 閉じる前に最後の状態を窓へ伝える（閉じたあとの emit は届かないので、ready のまま残らない）
  assert.equal(second.handle.state, 'access-denied');
  assert.equal(second.last().state, 'access-denied');
  assert.equal(second.last().reason, 'account_changed');
  assert.equal(win.states.length, count, 'a window the user already closed is not told anything');
  mounts[3].report({ state: 'disconnected' });
  assert.equal(second.last().state, 'access-denied', 'nothing is reported after the final state');
  const third = openPcWindow(transport, otherPc.id);
  await until(() => mounts.length === 6);
  transport.close();
  assert.equal(mounts[5].closed, true);
  assert.equal(third.handle.state, 'connecting');
});

// ---- 土台以外の PC への、画面のない自前の口（openConnection。hostConnection(hostId) の PC 側）
scenario('a PC connection has its own ready, command, bulk and HTTP channel, separate from the base', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc] });
  assert.equal(transport.openConnection(otherPc.id, { onState() {} }), null, 'no connection before the workspace is known');
  await transport.connect();
  const base = await open(mounts[0]);
  base.frame(hostReady);
  await waitForStatus(transport, 'ready');

  const states = [];
  const peer = transport.openConnection(otherPc.id, { onState: event => states.push(event.state) });
  await until(() => mounts.length === 2);
  assert.equal('iframe' in mounts[1].options, false, 'a PC connection has no frame');
  assert.equal(mounts[1].options.hostId, otherPc.id);
  assert.equal(peer.connected, false);
  await assert.rejects(peer.request('listSessions'), { commandRejected: true }, 'commands wait for the PC to be ready');

  const socket = await open(mounts[1]);
  const pcReady = { ...hostReady, voice: 1 };
  socket.frame(pcReady);
  await until(() => peer.connected);
  assert.deepEqual(peer.ready, pcReady);
  const stream = mounts[1].stream();
  const dictate = peer.openChatVoiceSocket('dictate');
  assert.deepEqual((await stream).head, { path: '/voice-ws?mode=dictate' });
  dictate.close();
  assert.equal(states.at(-1), 'ready');
  assert.equal(transport.connected, true, 'the base is untouched');
  assert.equal(transport.status.state, 'ready');

  const receive = socket.receive('send');
  const reply = peer.request('listSessions', { limit: 1 });
  const sent = await receive;
  assert.equal(sent.command, 'listSessions');
  socket.frame({ kind: 'response', id: sent.id, ok: true, result: { sessions: [] } });
  assert.deepEqual(await reply, { sessions: [] });

  const events = [];
  const stop = peer.subscribe(frame => events.push(frame));
  const baseEvents = [];
  const stopBase = transport.subscribe(frame => baseEvents.push(frame));
  socket.frame({ kind: 'event', event: 'from-pc' });
  await until(() => events.length === 1);
  assert.equal(events[0].event, 'from-pc');
  assert.deepEqual(baseEvents, [], 'the base does not see the PC\'s events');
  stop();
  stopBase();

  // 大きい返事の別取り（bulk）と HTTP（プレビュー・ページ）も、その PC 自身の bus（暗号化チャネル）を通る
  const bulkCommand = socket.receive('send');
  const history = peer.request('loadHistory', {}, { bulk: true });
  const command = await bulkCommand;
  const bulkHttp = mounts[1].stream();
  socket.frame({ kind: 'response', id: command.id, ok: true, bulk: bulkPath });
  const bulkStream = await bulkHttp;
  assert.equal(bulkStream.type, 'http');
  assert.equal(bulkStream.head.path, bulkPath);
  bulkStream.raw({ type: 'response', head: { status: 200 } });
  bulkStream.raw({ type: 'data', index: 1, data: new TextEncoder().encode(JSON.stringify({ messages: [{ text: 'from-pc-bulk' }] })) });
  bulkStream.raw({ type: 'end' });
  assert.deepEqual(await history, { messages: [{ text: 'from-pc-bulk' }] });

  const previewHttp = mounts[1].stream();
  const previewPromise = peer.http('/file-preview?path=README.md', { headers: { accept: 'application/json' } });
  const previewStream = await previewHttp;
  assert.equal(previewStream.type, 'http');
  assert.equal(previewStream.head.path, '/file-preview?path=README.md');
  assert.equal(previewStream.head.method, 'GET');
  previewStream.raw({ type: 'response', head: { status: 200, headers: { 'content-type': 'application/json' } } });
  previewStream.raw({ type: 'data', index: 1, data: new TextEncoder().encode(JSON.stringify({ name: 'README.md' })) });
  previewStream.raw({ type: 'end' });
  const previewReply = await previewPromise;
  assert.equal(previewReply.status, 200);
  assert.deepEqual(await previewReply.json(), { name: 'README.md' });
});

scenario('a PC connection stops reading an HTTP reply that is larger than the cap, from the header or from the bytes', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc] });
  await transport.connect();
  const base = await open(mounts[0]);
  base.frame(hostReady);
  await waitForStatus(transport, 'ready');
  const peer = transport.openConnection(otherPc.id, { onState() {} });
  await until(() => mounts.length === 2);
  const socket = await open(mounts[1]);
  socket.frame(hostReady);
  await until(() => peer.connected);
  const bytes = n => new Uint8Array(n).fill(97);

  // 申告された大きさが上限を超える: 本文を待たずに断る
  let announced = mounts[1].stream();
  const byHeader = peer.http('/file-preview?path=big.bin', { maxBytes: 16 }).then(() => null, error => error);
  const headerStream = await announced;
  headerStream.raw({ type: 'response', head: { status: 200, headers: { 'Content-Length': '17' } } });
  const headerError = await byHeader;
  assert.equal(headerError?.code, 'too-large');

  // 申告が無い（または嘘）でも、読んだ分が上限を超えたら断り、それ以上は貯めない
  announced = mounts[1].stream();
  const byBytes = peer.http('/file-preview?path=stream.bin', { maxBytes: 16 })
    .then(async reply => await reply.arrayBuffer().then(() => null, error => error), error => error);
  const dataStream = await announced;
  dataStream.raw({ type: 'response', head: { status: 200, headers: {} } });
  dataStream.raw({ type: 'data', index: 1, data: bytes(10) });
  dataStream.raw({ type: 'data', index: 2, data: bytes(10) });
  dataStream.raw({ type: 'data', index: 3, data: bytes(10) });
  const bytesError = await byBytes;
  assert.equal(bytesError?.code, 'too-large');

  // 上限ちょうどは通る
  announced = mounts[1].stream();
  const exact = peer.http('/file-preview?path=ok.bin', { maxBytes: 16 });
  const okStream = await announced;
  okStream.raw({ type: 'response', head: { status: 200, headers: { 'content-length': '16' } } });
  okStream.raw({ type: 'data', index: 1, data: bytes(16) });
  okStream.raw({ type: 'end' });
  assert.equal((await (await exact).arrayBuffer()).byteLength, 16);

  // 既定の上限は原本と同じ 500,000,000 バイト。ちょうどは通し（本文は待たずに読み始められる）、1 超えたら理由を付けて断る
  announced = mounts[1].stream();
  const half = peer.http('/present-body?sessionId=s&id=a');
  const halfStream = await announced;
  halfStream.raw({ type: 'response', head: { status: 200, headers: { 'content-length': '500000000' } } });
  const halfReply = await half;
  assert.equal(halfReply.status, 200);
  assert.ok(halfReply.body, '本文は stream で渡る');
  halfStream.raw({ type: 'data', index: 1, data: bytes(4) });
  const reader = halfReply.body.getReader();
  assert.equal((await reader.read()).value.length, 4);
  await reader.cancel();

  announced = mounts[1].stream();
  const over = peer.http('/present-body?sessionId=s&id=b').then(() => null, error => error);
  const overStream = await announced;
  overStream.raw({ type: 'response', head: { status: 200, headers: { 'content-length': '500000001' } } });
  assert.equal((await over)?.code, 'too-large');

  // 範囲の要求は 206 の長さ（部分）で判定し、全体が上限を超えていても部分は通す
  announced = mounts[1].stream();
  const ranged = peer.http('/present-body?sessionId=s&id=c', { headers: { range: 'bytes=499999000-499999999' } });
  const rangedStream = await announced;
  rangedStream.raw({ type: 'response', head: { status: 206, headers: { 'content-length': '5', 'content-range': 'bytes 499999000-499999004/500000000' } } });
  rangedStream.raw({ type: 'data', index: 1, data: bytes(5) });
  rangedStream.raw({ type: 'end' });
  const rangedReply = await ranged;
  assert.equal(rangedReply.status, 206);
  assert.equal((await rangedReply.arrayBuffer()).byteLength, 5);
});

scenario('an HTTP reply whose body nobody reads is closed after a while, while a reader that keeps reading is not cut', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc] });
  await transport.connect();
  const base = await open(mounts[0]);
  base.frame(hostReady);
  await waitForStatus(transport, 'ready');
  const peer = transport.openConnection(otherPc.id, { onState() {} });
  await until(() => mounts.length === 2);
  const socket = await open(mounts[1]);
  socket.frame(hostReady);
  await until(() => peer.connected);
  const bytes = n => new Uint8Array(n).fill(97);

  // ok/status だけ見て本文を読まずに捨てる呼び手: 相手が送り続けても、読まれない本文は一定の時間で閉じる（相手を止めたままチャネルを残さない）
  let announced = mounts[1].stream();
  const dropped = peer.http('/present-body?sessionId=s&id=drop', { unreadMs: 30 });
  const droppedStream = await announced;
  const cancelled = droppedStream.receive('cancel');
  droppedStream.raw({ type: 'response', head: { status: 404, headers: {} } });
  const droppedReply = await dropped;
  assert.equal(droppedReply.status, 404);
  droppedStream.raw({ type: 'data', index: 1, data: bytes(8) });
  droppedStream.raw({ type: 'data', index: 2, data: bytes(8) });
  droppedStream.raw({ type: 'data', index: 3, data: bytes(8) });
  assert.equal((await cancelled).type, 'cancel', '読まれない本文は閉じられる');
  await assert.rejects(droppedReply.arrayBuffer(), /was not read/);

  // 読み続ける呼び手は、読む間隔が unreadMs より短ければ切られない
  announced = mounts[1].stream();
  const slow = peer.http('/present-body?sessionId=s&id=slow', { unreadMs: 60 });
  const slowStream = await announced;
  slowStream.raw({ type: 'response', head: { status: 200, headers: {} } });
  const slowReply = await slow;
  for (let i = 1; i <= 4; i++) slowStream.raw({ type: 'data', index: i, data: bytes(4) });
  slowStream.raw({ type: 'end' });
  const reader = slowReply.body.getReader();
  let read = 0;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 30));
    const { done, value } = await reader.read();
    if (done) break;
    read += value.length;
  }
  assert.equal(read, 16);
});

scenario('closing a PC connection leaves the base and the other connections alone', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc, pc] });
  await transport.connect();
  const base = await open(mounts[0]);
  base.frame(hostReady);
  await waitForStatus(transport, 'ready');
  const first = transport.openConnection(otherPc.id, { onState() {} });
  const second = transport.openConnection(pc.id, { onState() {} });
  await until(() => mounts.length === 3);
  const [a, b] = [await open(mounts[1]), await open(mounts[2])];
  a.frame(hostReady);
  b.frame(hostReady);
  await until(() => first.connected && second.connected);
  first.close();
  assert.equal(mounts[1].closed, true);
  assert.equal(first.connected, false);
  assert.equal(second.connected, true);
  assert.equal(transport.connected, true);
  assert.equal(mounts[2].closed, false);
});

scenario('a PC connection that is offline or too old reports the same states without mounting', async t => {
  const stale = { ...pc, updateRequired: true };
  const { transport, mounts } = fixture(t, { hosts: [cloud, { ...otherPc, status: 'offline' }, stale] });
  await transport.connect();
  const states = [];
  const off = transport.openConnection(otherPc.id, { onState: event => states.push(['off', event.state]) });
  const old = transport.openConnection(pc.id, { onState: event => states.push(['old', event.state]) });
  await until(() => states.some(([key, state]) => key === 'off' && state === 'host-offline')
    && states.some(([key, state]) => key === 'old' && state === 'update-required'));
  assert.equal(mounts.length, 1, 'only the base is mounted');
  assert.equal(off.connected, false);
  assert.equal(old.connected, false);
});

scenario('a PC connection whose protocol version differs stops with version-mismatch instead of reloading', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, otherPc] });
  await transport.connect();
  const states = [];
  const peer = transport.openConnection(otherPc.id, { onState: event => states.push(event) });
  await until(() => mounts.length === 2);
  const socket = await open(mounts[1]);
  socket.frame({ ...hostReady, protocolVersion: 99 });
  await until(() => states.some(event => event.state === 'version-mismatch'));
  assert.equal(states.find(event => event.state === 'version-mismatch').protocolVersion, 99);
  assert.equal(peer.connected, false);
});

scenario('the host list can be read again and listened to; windows share it with the base', async t => {
  let hosts = [cloud];
  const { transport } = fixture(t, { send({ path }) { if (path.startsWith('/session/hosts?')) return json({ hosts }); } });
  await transport.refreshHosts();
  assert.deepEqual(transport.hosts, [], 'nothing to read before the workspace is known');
  await transport.connect();
  const seen = [];
  const stop = transport.subscribeHosts(list => seen.push(list.map(host => host.id)));
  hosts = [cloud, otherPc];
  await transport.refreshHosts();
  assert.deepEqual(seen, [[cloud.id, otherPc.id]]);
  assert.deepEqual(transport.hosts.map(host => host.id), [cloud.id, otherPc.id]);
  assert.deepEqual(transport.status.hosts, transport.hosts, 'the status carries the list read again, without a change of state');
  hosts = [cloud, otherPc, pc];
  const win = openPcWindow(transport, pc.id);
  await until(() => seen.at(-1)?.length === 3);
  assert.equal(win.last().state, 'connecting');
  assert.deepEqual(seen.at(-1), [cloud.id, otherPc.id, pc.id], 'opening a window refreshes the shared list');
  stop();
  await transport.refreshHosts();
  assert.equal(seen.length, 2);
});

// ---- 一度も起動していないクラウド（Plus の一覧に無い）。Pleiad Agent はクラウドのホストにしか入っていないので、
// 起動できるアカウントには、止まっているクラウドとして見せる（PC があっても、土台はクラウド）
scenario('members never request billing and personal credit balance includes purchases without waking the cloud', async t => {
  const { transport, requests } = fixture(t, { hosts: [], account: { ...basicAccount, cloudEnabled: true },
    send({ path }) {
      if (path === '/session/billing/personal') return json({ credits: { remaining: 13_990_000, used: 1_000_000, creditsPerUsd: 2 } });
    } });
  await transport.connect();
  assert.equal(await transport.readCredits(team.id), null);
  assert.equal(await transport.readCredits(personal.id), null);
  assert.equal(requests.some(r => r.path.includes('/billing/')), false);
  await transport.connect({ tenantId: personal.id });
  assert.deepEqual(await transport.readCredits(personal.id), { remaining: 13_990_000, used: 1_000_000, creditsPerUsd: 2 });
  assert.equal(requests.some(r => r.path.startsWith('/v1/')), false);
  assert.equal(requests.some(r => r.path.endsWith('/wake')), false);
});

const freshCloud = 'cloud:new';

scenario('a never-started cloud is offered as stopped, without asking Plus for it, and waking it creates the real host', async t => {
  let woke = false;
  const { transport, requests } = fixture(t, { account: { ...basicAccount, cloudEnabled: true }, hosts: [],
    send({ path }) {
      if (path.startsWith('/session/hosts?')) return json({ hosts: woke ? [cloud] : [] });
      if (path.endsWith('/wake')) { woke = true; return json(cloudRunning); }
      if (path === '/session/cloud-host/team') return woke ? json(cloudRunning) : json({ error: { code: 'not_found' } }, 404);
    } });
  await transport.connect();
  assert.equal(transport.status.state, 'cloud-stopped');
  assert.equal(transport.status.host.id, freshCloud);
  assert.deepEqual(transport.status.host.workspaces, [{ tenantId: 'team', shared: false }]);
  assert.deepEqual(transport.status.hosts.map(host => [host.id, host.kind]), [[freshCloud, 'cloud']]);
  assert.deepEqual(transport.status.hosts[0].workspaces, [{ tenantId: 'team', shared: false }]);
  assert.equal(requests.some(request => request.path === '/session/cloud-host/team'), false);
  const ws = workspaceHostsFromPlus({ workspaceId: 'team', name: 'Team', hosts: transport.hosts, localId: transport.status.host.id });
  assert.equal(ws.localShared, true);
  assert.deepEqual(ws.hosts.map(host => host.id), [freshCloud]);
  const local = { id: transport.status.host.id, cloud: true, name: 'クラウド' };
  const list = pickerHosts({ local, workspace: ws, stateOf: () => 'cloud-stopped' });
  assert.equal(defaultMainHost(list, { localId: local.id, workspace: ws }), freshCloud);
  await transport.refreshHosts();
  assert.deepEqual(transport.hosts.map(host => host.id), [freshCloud], 'refreshHosts keeps the never-started cloud in the workspace list');
  assert.deepEqual(transport.hosts[0].workspaces, [{ tenantId: 'team', shared: false }]);
  const announced = [];
  const stop = transport.subscribeHosts(hosts => announced.push([transport.status.host.id, hosts.map(h => h.id)]));
  const waking = transport.wakeCloud();
  assert.equal(transport.status.host.id, freshCloud);
  await waking;
  stop();
  assert.deepEqual(announced, [[cloud.id, [cloud.id]]], 'host list and connection change together');
  assert.equal(transport.status.host.id, cloud.id, 'waking creates the cloud and connects to the real host');
  assert.deepEqual(transport.hosts.map(host => host.id), [cloud.id], 'real cloud replaces cloud:new without duplicating');
});

scenario('wakeCloud reports false when the cloud is still stopped afterwards, so callers do not wait for ready', async t => {
  const { transport } = fixture(t, { account: { ...basicAccount, cloudEnabled: true }, hosts: [],
    send({ path }) {
      if (path.endsWith('/wake')) return json({ state: 'stopped', reason: 'runtime_exited' });
      if (path === '/session/cloud-host/team') return json({ state: 'stopped', reason: 'runtime_exited' });
    } });
  await transport.connect();
  assert.equal(transport.status.state, 'cloud-stopped');
  assert.equal(await transport.wakeCloud(), false);
  assert.equal(transport.status.state, 'cloud-stopped');
});

scenario('with a PC the never-started cloud is still the base: stopped, and the PC is only listed', async t => {
  const { transport, mounts } = fixture(t, { account: { ...basicAccount, cloudEnabled: true }, hosts: [pc] });
  await transport.connect();
  assert.equal(transport.status.state, 'cloud-stopped');
  assert.equal(transport.status.host.id, freshCloud);
  assert.deepEqual(transport.status.hosts.map(host => host.id), [pc.id, freshCloud]);
  assert.equal(mounts.length, 0);
});

// ほかの人のもの（mine === false）のクラウドのホストは、一覧の先にあっても土台にしない
const othersCloud = { ...cloud, id: 'others-cloud', name: 'Others Cloud', mine: false, origin: 'https://others.example.test' };

scenario('a cloud host that is not mine is never the base: my own cloud wins even when listed later', async t => {
  const { transport, mounts } = fixture(t, { account: { ...basicAccount, cloudEnabled: true },
    hosts: [othersCloud, { ...cloud, mine: true }] });
  await transport.connect();
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].options.hostId, cloud.id);
  assert.equal(transport.status.host.name, cloud.name, 'the base row is my own cloud, not the other one');
});

scenario('with only a cloud host that is not mine, the base is my never-started cloud (or no host), never the other one', async t => {
  const canStart = fixture(t, { account: { ...basicAccount, cloudEnabled: true }, hosts: [othersCloud] });
  await canStart.transport.connect();
  assert.equal(canStart.transport.status.state, 'cloud-stopped');
  assert.equal(canStart.transport.status.host.id, freshCloud);
  assert.equal(canStart.mounts.length, 0);
  assert.equal(canStart.requests.some(request => request.path.includes(othersCloud.id)), false);
  const cannotStart = fixture(t, { send({ path }) { if (path.startsWith('/session/hosts?')) return json({ hosts: [othersCloud] }); } });
  await cannotStart.transport.connect();
  assert.equal(cannotStart.transport.status.state, 'no-host');
  assert.equal(cannotStart.mounts.length, 0);
});

// ---- ほかの人のクラウド（共有の行）は、PC と同じ自前の口で開く。起こす・つなぐは Plus の共有の道（/shared/{hostId}）を通る
const sharedPath = '/session/cloud-host/team/shared/' + othersCloud.id;
const othersRunning = { ...cloudRunning, relayHostId: othersCloud.id, origin: othersCloud.origin };

scenario('a shared cloud row opens as a stopped connection without waking; waking goes through the shared path and then mounts it', async t => {
  let awake = false;
  const { transport, mounts, requests } = fixture(t, { hosts: [cloud, { ...othersCloud, status: 'offline' }],
    send({ path, method }) {
      if (path === sharedPath + '/wake') { awake = true; return json(othersRunning); }
      if (path === sharedPath) return json(awake ? othersRunning : { state: 'stopped' });
    } });
  await transport.connect();
  assert.equal(mounts.length, 1, 'only my own cloud is mounted');
  const states = [];
  const peer = transport.openConnection(othersCloud.id, { onState: event => states.push(event) });
  await until(() => states.some(event => event.state === 'cloud-stopped'));
  assert.equal(states.at(-1).host.mine, false, 'the row keeps the not-mine mark');
  assert.equal(mounts.length, 1, 'opening a stopped shared cloud mounts nothing');
  assert.equal(requests.some(request => request.path.endsWith('/wake')), false, 'opening never wakes');
  assert.equal(requests.some(request => request.path.startsWith('/session/cloud-host/team/shared/') && request.method !== 'GET'), false);

  assert.equal(await peer.wake(), true);
  assert.equal(requests.filter(request => request.path === sharedPath + '/wake').length, 1);
  assert.equal(requests.some(request => request.path === '/session/cloud-host/team/wake'), false, 'my own cloud is not woken');
  assert.equal(mounts.length, 2);
  assert.equal(mounts[1].options.hostId, othersCloud.id);
  assert.equal(mounts[1].options.hostOrigin, othersCloud.origin);
  assert.equal('iframe' in mounts[1].options, false);
  await mounts[1].tickets();
  const socket = await open(mounts[1]);
  socket.frame(hostReady);
  await until(() => peer.connected);
  assert.equal(states.at(-1).state, 'ready');
  assert.equal(transport.status.host.id, cloud.id, 'the base is untouched');
});

scenario('a shared cloud row that is already running connects when opened, and one that stays stopped after a wake reports false', async t => {
  const running = fixture(t, { hosts: [cloud, othersCloud], send({ path }) { if (path === sharedPath) return json(othersRunning); } });
  await running.transport.connect();
  running.transport.openConnection(othersCloud.id, { onState() {} });
  await until(() => running.mounts.length === 2);
  assert.equal(running.mounts[1].options.hostId, othersCloud.id);
  assert.equal(running.requests.some(request => request.path.endsWith('/wake')), false);

  const stuck = fixture(t, { hosts: [cloud, { ...othersCloud, status: 'offline' }],
    send({ path }) { if (path.startsWith(sharedPath)) return json({ state: 'stopped', reason: 'runtime_exited' }); } });
  await stuck.transport.connect();
  const states = [];
  const peer = stuck.transport.openConnection(othersCloud.id, { onState: event => states.push(event.state) });
  await until(() => states.includes('cloud-stopped'));
  assert.equal(await peer.wake(), false);
  assert.equal(states.at(-1), 'cloud-stopped');
  assert.equal(stuck.mounts.length, 1);
});

// ---- 開いたままの画面で、ホストが（30 分の静けさなどで）止まった後。チケットの要求は 404 になる。
// 起こさずに見守り、別の人の投稿・ルーティンが起こしたらつなぎ直す。送信だけが起こす
function gate() {
  const waiting = [];
  return { waiting,
    wait: (_ms, signal) => {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        waiting.push(resolve);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    release() { waiting.splice(0).forEach(resolve => resolve()); } };
}
const gone = { error: { code: 'not_found' } };

scenario('an open screen whose cloud stopped shows stopped, never wakes it, and reconnects when someone else wakes it', async t => {
  let state = 'running';
  const timer = gate();
  const { transport, mounts, requests } = fixture(t, { wait: timer.wait,
    send({ path }) {
      if (path === '/session/cloud-host/team') return json(state === 'running' ? cloudRunning : { state: 'stopped' });
      if (path.endsWith('/challenge')) return state === 'running' ? undefined : json(gone, 404);
    } });
  await transport.connect();
  state = 'stopped';
  await mounts[0].tickets();
  mounts[0].report({ state: 'stopped', reason: 'ticket' });
  await until(() => transport.status.state === 'cloud-stopped' && timer.waiting.length === 1);
  assert.equal(transport.status.cloudState, 'stopped');
  assert.equal(mounts.length, 1);
  timer.release();
  await until(() => timer.waiting.length === 1);
  assert.equal(transport.status.state, 'cloud-stopped', 'it keeps watching while the host stays stopped');
  assert.equal(requests.some(request => request.path.endsWith('/wake')), false, 'watching never wakes the host');
  assert.equal(requests.some(request => request.path.startsWith('/session/cloud-host/') && request.method !== 'GET'), false);

  state = 'running';
  timer.release();
  await until(() => mounts.length === 2);
  assert.equal(mounts[1].options.hostId, cloud.id, 'the open screen mounts the host again');
  assert.equal(requests.some(request => request.path.endsWith('/wake')), false, 'reconnecting is not a wake');
  assert.equal(timer.waiting.length, 0, 'the watch ended');
});

scenario('a send after the stop still wakes the cloud through wakeCloud and ends the watch', async t => {
  let state = 'running';
  const timer = gate();
  const { transport, mounts, requests } = fixture(t, { wait: timer.wait, account: { ...basicAccount, cloudEnabled: true },
    send({ path }) {
      if (path === '/session/cloud-host/team/wake') { state = 'running'; return json(cloudRunning); }
      if (path === '/session/cloud-host/team') return json(state === 'running' ? cloudRunning : { state: 'stopped' });
      if (path.endsWith('/challenge')) return state === 'running' ? undefined : json(gone, 404);
    } });
  await transport.connect();
  state = 'stopped';
  await mounts[0].tickets();
  mounts[0].report({ state: 'stopped', reason: 'ticket' });
  await until(() => transport.status.state === 'cloud-stopped' && timer.waiting.length === 1);
  assert.equal(await transport.wakeCloud(), true);
  assert.equal(requests.filter(request => request.path.endsWith('/wake')).length, 1);
  assert.equal(mounts.length, 2);
  timer.release();
  await Promise.resolve();
  assert.equal(mounts.length, 2, 'the ended watch does not mount a second time');
});

scenario('a removed cloud still ends in access-denied while the screen watches it', async t => {
  let state = 'running';
  const timer = gate();
  const { transport, mounts } = fixture(t, { wait: timer.wait,
    send({ path }) {
      if (path === '/session/cloud-host/team') return state === 'running' ? json(cloudRunning) : json(gone, 404);
      if (path.endsWith('/challenge')) return state === 'running' ? undefined : json(gone, 404);
    } });
  await transport.connect();
  state = 'removed';
  await mounts[0].tickets();
  mounts[0].report({ state: 'stopped', reason: 'ticket' });
  await until(() => transport.status.state === 'access-denied');
  assert.equal(transport.status.httpStatus, 404);
});

scenario('a shared cloud screen left open watches the stopped host without waking it, and reconnects when it runs again', async t => {
  let state = 'running';
  const timer = gate();
  const { transport, mounts, requests } = fixture(t, { wait: timer.wait, hosts: [cloud, othersCloud],
    send({ path }) {
      if (path === sharedPath) return json(state === 'running' ? othersRunning : { state: 'stopped' });
      if (path.endsWith('/challenge') && path.includes(othersCloud.id)) return state === 'running' ? undefined : json(gone, 404);
    } });
  await transport.connect();
  const states = [];
  transport.openConnection(othersCloud.id, { onState: event => states.push(event.state) });
  await until(() => mounts.length === 2);
  state = 'stopped';
  await mounts[1].tickets();
  mounts[1].report({ state: 'stopped', reason: 'ticket' });
  await until(() => states.at(-1) === 'cloud-stopped' && timer.waiting.length === 1);
  assert.equal(requests.some(request => request.path.endsWith('/wake')), false);
  state = 'running';
  timer.release();
  await until(() => mounts.length === 3);
  assert.equal(mounts[2].options.hostId, othersCloud.id);
  assert.equal(requests.some(request => request.path.endsWith('/wake')), false);
});

scenario('a PC connection that gets a ticket 404 is not treated as a stopped cloud', async t => {
  const { transport, mounts } = fixture(t, { hosts: [cloud, pc], send({ path }) {
    if (path.endsWith('/challenge') && path.includes(pc.id)) return json(gone, 404);
  } });
  await transport.connect();
  const states = [];
  transport.openConnection(pc.id, { onState: event => states.push(event.state) });
  await until(() => mounts.length === 2);
  await mounts[1].tickets();
  mounts[1].report({ state: 'stopped', reason: 'ticket' });
  await until(() => states.includes('access-denied'));
  assert.equal(states.includes('cloud-stopped'), false);
});

scenario('a PC connection has no wake, and my own cloud row is never opened as a shared connection', async t => {
  const { transport } = fixture(t, { hosts: [cloud, otherPc] });
  await transport.connect();
  const states = [];
  const pcPeer = transport.openConnection(otherPc.id, { onState() {} });
  assert.equal(await pcPeer.wake(), false);
  const own = transport.openConnection(cloud.id, { onState: event => states.push(event) });
  await until(() => states.some(event => event.state === 'access-denied'));
  assert.equal(states.at(-1).reason, 'host_removed');
  assert.equal(await own.wake(), false);
});

for (const tenant of [personal, team]) {
  scenario(tenant.kind + ': approved online PCs never replace the cloud', async t => {
    const online = { ...pc, status: 'online' };
    const second = { ...otherPc, status: 'online' };
    const hostMemory = createHostMemory({ storage: null });
    for (const host of [online, second]) hostMemory.used(basicAccount.accountId, tenant.id, host);
    for (const [hosts, inspected, state, id] of [
      [[online, stoppedCloud], { state: 'stopped' }, 'cloud-stopped', cloud.id],
      [[online, second, stoppedCloud], { state: 'stopped', reason: 'capacity' }, 'cloud-stopped', cloud.id],
      [[online, cloud], { state: 'unavailable', reason: 'credit' }, 'cloud-unavailable', cloud.id],
      [[online], null, 'cloud-stopped', freshCloud],
      [[online, second], null, 'access-denied', undefined],
    ]) {
      const { transport, mounts, requests } = fixture(t, {
        hostMemory, hosts, account: { ...basicAccount, cloudEnabled: state !== 'access-denied' },
        send({ path }) { if (path === '/session/cloud-host/' + tenant.id) return json(inspected); },
      });
      await transport.connect({ tenantId: tenant.id });
      assert.equal(transport.hosts.find(host => host.id === online.id).approved, true);
      assert.equal(transport.status.state, state);
      assert.equal(transport.status.host?.id, id);
      if (id) assert.equal(transport.status.host.kind, 'cloud');
      assert.equal(mounts.length, 0);
      assert.equal(requests.some(r => r.path.endsWith('/wake')), false);
      if (!inspected) assert.equal(requests.some(r => r.path.startsWith('/session/cloud-host/')), false);
    }
  });
}

scenario('an account that cannot use the cloud keeps the screen shape: PCs are reachable through a notice state, no host is mounted', async t => {
  const empty = fixture(t, { send({ path }) { if (path.startsWith('/session/hosts?')) return json({ hosts: [] }); } });
  await empty.transport.connect();
  assert.equal(empty.transport.status.state, 'no-host');
  empty.transport.close();

  const withPc = fixture(t, { hosts: [pc] });
  await withPc.transport.connect();
  assert.equal(withPc.transport.status.state, 'access-denied');
  assert.equal(withPc.transport.status.reason, 'cloud_hosts_pending');
  assert.equal(withPc.transport.status.httpStatus, 403);
  assert.deepEqual(withPc.transport.status.hosts.map(host => host.id), [pc.id], 'the PC list is still there for the windows');
  assert.equal(withPc.mounts.length, 0);
  assert.equal(withPc.transport.status.cloudEnabled, false);
  withPc.transport.close();

  // 起動できないアカウントでも、止まっているクラウドが一覧にあれば、それが土台（止まっている案内）
  const stopped = fixture(t, { hosts: [stoppedCloud, otherPc],
    send({ path }) { if (/^\/session\/cloud-host\//.test(path)) return json({ state: 'stopped' }); } });
  await stopped.transport.connect();
  assert.equal(stopped.transport.status.state, 'cloud-stopped');
  assert.equal(stopped.transport.status.host.kind, 'cloud');
  assert.equal(stopped.mounts.length, 0);
  const win = openPcWindow(stopped.transport, otherPc.id);
  await until(() => stopped.mounts.length === 1);
  stopped.mounts[0].report({ state: 'stopped', reason: 'approval' });
  assert.equal(win.last().state, 'approval-required', 'the PC window still asks the PC for approval');
});

scenario('an organization whose only PC is too old for the browser gets an update notice', async t => {
  // 組織: Plus は古い版の PC を一覧から外し、名前だけを返す
  const organization = fixture(t, { send({ path }) { if (path.startsWith('/session/hosts?')) return json({ hosts: [], updatesRequired: ['Team PC'] }); } });
  await organization.transport.connect();
  assert.equal(organization.transport.status.state, 'update-required');
  assert.equal(organization.transport.status.name, 'Team PC');
  assert.equal(organization.mounts.length, 0);
});

scenario('host memory keeps approved PCs, the last PC and the open windows per account and workspace, and purges the old key', async () => {
  const data = new Map([['pleiad.plusHosts.v1', '{"a":{}}']]);
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const memory = createHostMemory({ storage });
  const empty = { last: undefined, approved: [], windows: undefined };
  assert.deepEqual(memory.read('a', 't'), empty);
  assert.equal(data.has('pleiad.plusHosts.v1'), false, 'the old key is purged');
  memory.used('a', 't', cloud);
  assert.deepEqual(memory.read('a', 't'), empty, 'the cloud is the base and is not remembered');
  memory.used('a', 't', pc);
  memory.used('a', 't', otherPc);
  assert.deepEqual(memory.read('a', 't'), { last: otherPc.id, approved: [pc.id, otherPc.id], windows: undefined });
  const windows = { v: 1, windows: [{ id: pc.id, x: 1, y: 2, w: 500, h: 400, min: false, max: false }], front: pc.id };
  memory.saveWindows('a', 't', windows);
  assert.deepEqual(memory.read('a', 't').windows, windows);
  assert.deepEqual(memory.read('b', 't'), empty, 'another account has its own');
  assert.deepEqual(memory.read('a', 'u'), empty, 'another workspace has its own');
  memory.forget('a', 't', otherPc.id);
  assert.deepEqual(memory.read('a', 't').approved, [pc.id]);
  assert.equal(memory.read('a', 't').last, undefined);
  memory.saveWindows('a', 't', { v: 1, windows: [], front: null });
  assert.equal(memory.read('a', 't').windows, undefined, 'no windows: nothing to restore');
  memory.clear();
  assert.equal(data.size, 0);
  const unsaved = createHostMemory({ storage: null });
  unsaved.used('a', 't', pc);
  assert.deepEqual(unsaved.read('a', 't').approved, [pc.id], 'without storage it remembers while the page is open');
});

scenario('a shared PC removed while open turns its 404 ticket failure into access-denied with host_removed', async t => {
  let removed = false;
  const hostMemory = createHostMemory({ storage: null });
  hostMemory.used(basicAccount.accountId, team.id, pc);
  const { transport, mounts, requests } = fixture(t, {
    hostMemory,
    hosts: [cloud, pc],
    send({ path }) {
      if (path.startsWith('/session/hosts?')) return json({ hosts: removed ? [cloud] : [cloud, pc] });
      if (removed && path.endsWith('/challenge')) return json({ error: { code: 'not_found' } }, 404);
    },
  });
  await transport.connect();
  await open(mounts[0]);
  const win = openPcWindow(transport, pc.id);
  await until(() => mounts.length === 2);
  mounts[1].report({ state: 'ready' });
  await until(() => win.last()?.state === 'ready');
  const hostLists = () => requests.filter(({ path }) => path.startsWith('/session/hosts?')).length;
  const before = hostLists();
  removed = true;
  await mounts[1].tickets();
  mounts[1].report({ state: 'stopped', reason: 'ticket' });
  await until(() => win.last()?.state === 'access-denied');
  assert.equal(win.last().reason, 'host_removed');
  assert.equal(win.last().httpStatus, 404);
  assert.equal(hostLists(), before + 1);
  assert.deepEqual(hostMemory.read(basicAccount.accountId, team.id), { last: undefined, approved: [], windows: undefined });
});
