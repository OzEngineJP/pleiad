import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { chromium } from 'playwright-core';
import { dh, generateKeyPair, hkdfLabel, hostIdFor } from '../../core/remote/noise.mjs';
import { createJtiStore, createTicketVerifier, TicketError } from '../../core/plus/tickets.mjs';
import { createRelay } from '../../relay/server.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { ROOT, startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const uid = 'user-1';
const tenant = { id: '10000000-0000-0000-0000-000000000001', kind: 'personal', own: true, name: 'Personal', role: 'owner', pcAllowed: true };
const release = 'c'.repeat(64);
const RELAY_PROTOCOL = 'pleiad-browser-v1';
const b64url = bytes => Buffer.from(bytes).toString('base64url');
const unb64url = text => Buffer.from(String(text), 'base64url');

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function until(read, label, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (last) return last;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label + (last ? ': ' + JSON.stringify(last).slice(0, 500) : ''));
}

function fixtureServer({ app, relayWs, plus, hosts, challenges, web }) {
  const server = httpServer(async (req, res) => {
    const url = new URL(req.url, app);
    const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    const body = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return JSON.parse((Buffer.concat(chunks).toString('utf8') || '{}'));
    };
    const csrfOk = req.headers['x-csrf-token'] === 'csrf-test';
    try {
      if (url.pathname === `/_app/releases/${release}/startup.json` && req.method === 'GET') {
        return json(200, { release, api: { browser: 1 } });
      }
      if (url.pathname === '/session' && req.method === 'GET') {
        return json(200, {
          uid, accountId: uid, email: 'remote@example.test', csrf: 'csrf-test', appApi: { browser: 1 },
          accountUrl: app + '/account', relayUrl: relayWs, cloudEnabled: true, pagesEnabled: false,
          preferredTenant: tenant.id, tenants: [tenant], personalAccess: { mode: 'active' },
        });
      }
      if (url.pathname === '/session/hosts' && req.method === 'GET') {
        return json(200, { hosts: hosts.rows(), updatesRequired: [] });
      }
      if (url.pathname === `/session/cloud-host/${tenant.id}` && req.method === 'GET') {
        const cloud = hosts.cloud;
        return cloud ? json(200, { state: 'running', relayHostId: cloud.id, relayHostKey: cloud.publicKey,
          origin: cloud.origin, relayUrl: relayWs, generation: 1 }) : json(404, { error: { code: 'not_found' } });
      }
      const ticket = /^\/v1\/tenants\/([^/]+)\/hosts\/([^/]+)\/ticket(\/challenge)?$/.exec(url.pathname);
      if (ticket && req.method === 'POST') {
        if (!csrfOk) return json(403, { error: { code: 'forbidden', message: 'csrf' } });
        const [, tenantId, hostId, challenge] = ticket;
        if (tenantId !== tenant.id || !hosts.has(hostId)) return json(404, { error: { code: 'not_found' } });
        const input = await body();
        if (challenge) {
          if (typeof input.publicKey !== 'string') return json(400, { error: { code: 'bad_request' } });
          const pair = generateKeyPair();
          const row = { nonce: randomBytes(32), serverPrivateKey: pair.privateKey, publicKey: unb64url(input.publicKey), hostId, expiresAt: Date.now() + 30_000 };
          const challengeId = randomUUID();
          challenges.set(challengeId, row);
          return json(200, { challengeId, nonce: b64url(row.nonce), serverPublicKey: b64url(pair.publicKey), expiresAt: new Date(row.expiresAt).toISOString() });
        }
        const row = challenges.get(input.challengeId);
        challenges.delete(input.challengeId);
        if (!row || row.hostId !== hostId || row.expiresAt <= Date.now()) return json(422, { error: { code: 'bad_proof' } });
        const key = hkdfLabel(dh(row.serverPrivateKey, row.publicKey), 'pleiad host proof v1');
        const expected = Buffer.alloc(row.nonce.length + Buffer.byteLength(hostId + 'device'));
        expected.set(row.nonce, 0);
        expected.set(Buffer.from(hostId + 'device'), row.nonce.length);
        const proof = createHmac('sha256', key).update(expected).digest();
        if (unb64url(input.proof).length !== proof.length || !timingSafeEqual(unb64url(input.proof), proof)) {
          return json(422, { error: { code: 'bad_proof' } });
        }
        const now = Math.floor(Date.now() / 1000);
        const jti = () => randomBytes(16).toString('base64url');
        const devicePub = b64url(row.publicKey);
        const sub = hostIdFor(row.publicKey);
        const base = { iss: 'pleiad-tickets', uid, iat: now, jti: jti() };
        const relayTicket = plus.signTicket({ ...base, aud: 'relay', exp: now + 300, role: 'device', sub, hostId, lim: {} });
        const admission = plus.signTicket({ ...base, aud: 'pleiad-host', exp: now + 55, jti: jti(), hostId, devicePub,
          deviceKind: 'browser', origin: app, tenantId: tenant.id, workspaceKind: tenant.kind,
          ...(hosts.get(hostId)?.kind === 'cloud' ? { cloudGeneration: 1 } : {}) });
        return json(200, { relay: relayTicket, admission, actorProof: plus.actorProof({ uid, tenantId: tenant.id, hostId }) });
      }
      if (/^\/session\/(rows|items)\//.test(url.pathname)) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        const payload = Buffer.from(JSON.stringify({ sub: uid })).toString('base64url');
        const upstream = await fetch(plus.url + url.pathname.replace(/^\/session\//, '/v1/') + url.search, {
          method: req.method, redirect: 'manual',
          headers: { authorization: `Bearer x.${payload}.x`, ...(req.headers.accept ? { accept: req.headers.accept } : {}),
            ...(raw.length ? { 'content-type': req.headers['content-type'] ?? 'application/json' } : {}) },
          ...(raw.length ? { body: raw } : {}),
        });
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' });
        if (!upstream.body) return res.end();
        const stream = Readable.fromWeb(upstream.body);
        stream.on('error', () => res.destroy());
        stream.pipe(res);
        return;
      }
      if (url.pathname === `/session/billing/${tenant.id}` && req.method === 'GET') return json(200, { credits: null });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(404, { error: { code: 'not_found' } });
      // Plus serves this small integration module outside the OSS web tree. In this fixture there are no
      // legacy framed-host bundles, so the empty clearAll result is the production-shaped outcome.
      if (url.pathname === '/lib/host-cache.mjs') {
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
        return res.end('export function createHostCaches() { return { async clearAll() { return []; } }; }\n');
      }
      if (url.pathname === '/_pleiad-remote/loader') {
        res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
        return res.end('<!doctype html><script type="module" src="/_pleiad-remote/browser-loader.mjs"></script>');
      }
      const upstream = web.current;
      if (!upstream) return json(503, { error: { code: 'web_upstream_not_ready' } });
      const remoteModule = /^\/_pleiad-remote\/([\w-]+\.mjs)$/.exec(url.pathname)?.[1];
      const target = new URL((remoteModule ? `/remote/${remoteModule}` : url.pathname) + url.search, upstream.origin);
      target.searchParams.set('token', upstream.token);
      const response = await fetch(target, { method: req.method, redirect: 'manual' });
      const headers = {};
      for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      if (remoteModule) headers['service-worker-allowed'] = '/';
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const html = await response.text();
        res.writeHead(response.status, headers);
        return res.end(html.replace('</head>', `<meta name="pleiad-plus-startup" content="/_app/releases/${release}/startup.json"></head>`));
      }
      res.writeHead(response.status, headers);
      if (!response.body) return res.end();
      const stream = Readable.fromWeb(response.body);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (error) {
      json(500, { error: { code: 'fixture_error', message: error.message } });
    }
  });
  return server;
}

test('the Plus browser base connects to a cloud host and opens a real PC as a peer', { timeout: 120_000 }, async t => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'pleiad-plus-host-transport-'));
  const stops = [];
  t.after(async () => {
    for (const stop of stops.reverse()) {
      // A stuck browser or server must not keep the test process (or CI) alive after a failure.
      let timer;
      const bounded = new Promise(resolve => { timer = setTimeout(resolve, 8_000); timer.unref?.(); });
      await Promise.race([Promise.resolve().then(() => stop()).catch(() => {}), bounded]);
      clearTimeout(timer);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  let plus;
  const hostAuthz = createPlusRelayAuthz({
    verify: async token => {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      return { uid: payload.sub };
    },
    isBound: async (owner, id) => plus?.state.hosts[id]?.uid === owner,
    keysUrl: () => plus.ticketKeysUrl,
  });
  const ticketVerifier = createTicketVerifier({ keysUrl: () => plus.ticketKeysUrl });
  const browserJtis = createJtiStore();
  const relay = createRelay({ enrollSecret: randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {},
    authz: { ...hostAuthz, browserUpgrade({ route, headers }) {
      // The relay treats any returned thenable as opting into the browser-upgrade path.
      // Return null synchronously for ordinary host/device upgrades so PC hosts keep using header auth.
      if (route !== '/v1/device') return null;
      const offered = String(headers['sec-websocket-protocol'] ?? '').split(',').map(x => x.trim()).filter(Boolean);
      if (!offered.includes(RELAY_PROTOCOL)) return null;
      const token = offered.find(x => x !== RELAY_PROTOCOL && x.split('.').length === 3);
      if (!token) return { status: 403 };
      return (async () => {
        let payload;
        try { payload = await ticketVerifier.verify(token, { aud: 'relay' }); }
        catch (error) { if (error instanceof TicketError && error.reason === 'unavailable') throw error; return { status: 403 }; }
        if (payload.role !== 'device' || !browserJtis.consume(payload.jti, payload.exp)) return { status: 403 };
        return { protocol: RELAY_PROTOCOL, hostId: payload.hostId, tags: [`u:${payload.uid}`, `h:${payload.hostId}`, `k:${payload.sub}`] };
      })();
    } } });
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  stops.push(() => relay.close());
  const relayWs = `ws://127.0.0.1:${relayPort}/v1/device`;
  // PC hosts append their route to this base URL. Browser tickets carry the complete device WebSocket URL.
  plus = await startFakePlus({ relayUrl: `http://127.0.0.1:${relayPort}` });
  stops.push(() => plus.close());
  const place = installPlusPlace(plus, path.join(scratch, 'plus-place'));
  stops.push(() => place.close());
  plus.state.accounts[uid] = { uid, status: 'plus', plan: { id: 'plus' }, limits: { hosts: 4, devicesPerHost: 16 }, sync: { enabled: false } };
  // The personal cloud host opens the owner's Plus place. The row endpoints tell it that the tenant is personal.
  const cloudHostId = randomUUID();
  plus.state.cloudHosts[tenant.id] = { uid, cloudHostId, generation: 1 };
  for (const name of ['check', 'put', 'remove']) {
    plus.route('POST', `/v1/rows/${name}`, (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(name === 'check' ? { need: [], reads: [] } : { skipped: [] }));
    });
  }
  await place.put(uid, [
    { kind: 'bot', id: 'b_plusbot', base: 0, data: { ...SAMPLES.bot, name: 'PlusOwl', run: { ...SAMPLES.bot.run, backend: 'pleiad-agent' }, pulse: { on: false } } },
    { kind: 'channel', id: 'c_plusroom', base: 0, data: { ...SAMPLES.channel, name: 'plus-room', members: ['b_plusbot'] } },
  ]);

  const challenges = new Map();
  const hostRows = {
    cloud: null, pc: null,
    rows() {
      return [this.cloud, this.pc].filter(Boolean).map(row => ({ id: row.id, publicKey: row.publicKey, name: row.name,
        kind: row.kind, status: 'ready', origin: row.origin, mine: true }));
    },
    get(id) { return this.cloud?.id === id ? this.cloud : this.pc?.id === id ? this.pc : null; },
    has(id) { return this.get(id) !== null; },
  };
  // Choose the port first so the fixture can sign browser tickets for its exact origin.
  const probe = httpServer();
  const fixturePort = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const app = `http://app.localhost:${fixturePort}`;
  const webUpstream = { current: null };
  const appServer = fixtureServer({ app, relayWs, plus, hosts: hostRows, challenges, web: webUpstream });
  await listen(appServer, fixturePort);
  stops.push(() => new Promise(resolve => { appServer.close(resolve); appServer.closeAllConnections?.(); }));

  async function startHost(label, kind) {
    const capture = path.join(scratch, `${label}-external.log`);
    const host = await startServer({ dataDir: path.join(scratch, `${label}-data`), entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'en', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture,
        PLEIAD_REMOTE_BROWSER_ORIGIN: app, ...(kind === 'cloud' ? { PLEIAD_KIND: 'cloud',
          PLEIAD_CLOUD_TENANT_ID: tenant.id, PLEIAD_CLOUD_HOST_ID: cloudHostId, PLEIAD_CLOUD_GENERATION: '1',
          PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: uid,
          PLUS_SERVER_ENTRY: pathToFileURL(path.join(ROOT, 'tests', 'lib', 'cloud-host-main.mjs')).href } : {}) } });
    stops.push(() => host.stop());
    const client = await open(host);
    stops.push(() => client.terminate());
    await client.cmd('plusLogin');
    const login = await until(async () => (await readFile(capture, 'utf8').catch(() => '')).trim().split(/\n/).at(-1), label + ' sign-in URL');
    assert.ok((await fetch(login)).ok);
    await until(async () => (await client.cmd('plusStatus')).signedIn, label + ' sign-in');
    await client.cmd('setRemoteSettings', { enabled: true, plusConnect: true, hostName: label });
    const status = await until(async () => {
      const value = await client.cmd('remoteStatus');
      return value.links.plus.state === 'connected' && value;
    }, label + ' relay connection');
    const row = { id: status.hostId, publicKey: plus.state.hosts[status.hostId].publicKey, name: label, kind };
    row.origin = `http://${row.id}.hosts.localhost:${fixturePort}`;
    const backend = kind === 'cloud' ? 'pleiad-agent' : 'fake';
    await client.cmd('authLogin', { backend });
    await client.cmd('completeSetup', { backend });
    return { ...row, client, web: { origin: `http://127.0.0.1:${host.port}`, token: host.token } };
  }

  const [cloud, pc] = await Promise.all([startHost('Cloud Host', 'cloud'), startHost('Fixture PC', 'pc')]);
  hostRows.cloud = cloud;
  hostRows.pc = pc;
  webUpstream.current = cloud.web;
  const work = path.join(scratch, 'work');
  await mkdir(work);
  const { sessionId } = await pc.client.cmd('newSession', { backend: 'fake', cwd: work });

  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  stops.push(() => browser.close());
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    localStorage.setItem('pleiad-lang', 'en');
    localStorage.setItem('pleiad-lang-source', 'explicit');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(app + '/?workspace=' + tenant.id);
  await page.locator('meta[name="pleiad-plus-startup"]').waitFor({ state: 'attached' });
  await page.evaluate(async () => {
    const startup = document.querySelector('meta[name="pleiad-plus-startup"]').content;
    const { createClientTransport } = await import('/transport.mjs');
    const { plusBrowser, plusHost, requestHost } = createClientTransport({ protocolVersion: 4, message: key => key });
    window.fixture = { plusBrowser, plusHost, requestHost };
    await plusBrowser.loadSession({ quiet: true });
    plusBrowser.admitSession();
    void plusHost.connect();
  });
  const waitState = async state => {
    try {
      await page.waitForFunction(state => window.fixture.plusHost.status.state === state, state, { timeout: 20_000 });
    } catch (error) {
      throw new Error('Expected ' + state + ', received ' + await page.evaluate(() => JSON.stringify(window.fixture.plusHost.status)), { cause: error });
    }
  };
  // PLEIAD_KIND=cloud gives the fixture cloud host the cloud runtime's automatic browser admission.
  await waitState('ready');
  assert.equal(await page.evaluate(() => window.fixture.plusHost.status.host.id), cloud.id, 'the browser base is the cloud host');

  const peerEvaluation = page.evaluate(hostId => new Promise(resolve => {
    const states = [];
    const peer = window.fixture.plusHost.openConnection(hostId, { onState(state) {
      states.push({ state: state.state, code: state.code });
      window.fixture.peerStates = states;
      if (state.state === 'ready') resolve({ states });
      if (['access-denied', 'sign-in-required', 'update-required', 'error'].includes(state.state)) resolve({ states, failed: state });
    } });
    window.fixture.peer = peer;
  }), pc.id);
  const waitPeerState = async state => {
    try {
      await page.waitForFunction(state => window.fixture.peerStates?.at(-1)?.state === state, state, { timeout: 20_000 });
    } catch (error) {
      throw new Error('Expected peer ' + state + ', received ' + await page.evaluate(() => JSON.stringify(window.fixture.peerStates)), { cause: error });
    }
  };
  await waitPeerState('approval-required');
  await page.evaluate(() => window.fixture.peer.approve());
  await waitPeerState('approval-waiting');
  const pcCode = await page.evaluate(() => window.fixture.peerStates.at(-1).code);
  const pcRequest = await until(async () => (await pc.client.cmd('remoteStatus')).pairing.requests[0], 'PC browser approval');
  assert.equal(pcRequest.code, pcCode);
  const pcDevice = await pc.client.cmd('remotePairingApprove', { id: pcRequest.id });
  assert.equal(pcDevice.platform, 'browser');
  const peerState = await peerEvaluation;
  assert.equal(peerState.failed, undefined, JSON.stringify(peerState.states));
  assert.equal(peerState.states.at(-1).state, 'ready');

  const command = (name, args, options) => page.evaluate(({ name, args, options }) =>
    window.fixture.peer.request(name, args, { timeoutMs: 20_000, ...options }), { name, args, options });
  const listed = await command('listSessions', {});
  assert.ok(listed.some(row => row.id === sessionId), 'PC conversation appears through the browser peer connection');
  const history = await command('loadSession', { sessionId }, { bulk: true });
  assert.deepEqual(history, await pc.client.cmd('loadSession', { sessionId }), 'browser reads conversation history from the PC');
  const prompt = 'Message sent from the Plus browser peer connection';
  await command('sendMessage', { sessionId, messageId: randomUUID(), prompt });
  await until(async () => JSON.stringify(await pc.client.cmd('loadSession', { sessionId })).includes(prompt), 'browser message in host history');

  // Start a thread on the personal cloud from the browser screen: the channel and the bot come from the owner's Plus place.
  const base = (op, args) => page.evaluate(({ op, args }) => window.fixture.requestHost('invoke', { op, args }), { op, args });
  await until(async () => (await base('channels.list', {})).channels.some(c => c.id === 'c_plusroom'), 'the Plus channel on the cloud host');
  await base('settings.set', { key: 'botEnabled', value: true });
  await base('bots.setHost', { botId: 'b_plusbot', main: true });
  const root = await base('channels.post', { channelId: 'c_plusroom', text: '@PlusOwl echo:answered on the cloud' });
  await until(async () => (await base('channels.read', { channelId: 'c_plusroom', threadId: root.id }))
    .posts.some(p => p.turn?.botId === 'b_plusbot' && p.state === 'done'), 'the bot reply on the cloud host', 60000);
  const onPc = await pc.client.cmd('invoke', { op: 'channels.list', args: {} });
  assert.ok(onPc.channels.some(c => c.id === 'c_plusroom'), 'the PC has the same channel to merge the cloud thread into');
  assert.deepEqual(await page.evaluate(() => window.fixture.plusHost.clearHostCaches()), []);
  assert.deepEqual(errors, []);
});
