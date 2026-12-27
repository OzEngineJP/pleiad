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

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.otf': 'font/otf', '.bcmap': 'application/octet-stream',
};

function fixtureServer({ app, relayWs, plus, hosts, challenges }) {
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
      if (url.pathname === '/vendor/i18next.mjs') {
        const body = await readFile(path.join(ROOT, 'node_modules', 'i18next', 'dist', 'esm', 'i18next.js')).catch(() => null);
        if (!body) return json(404, { error: { code: 'not_found' } });
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
        return res.end(body);
      }
      // Plus serves this small integration module outside the OSS web tree. In this fixture there are no
      // legacy framed-host bundles, so the empty clearAll result is the production-shaped outcome.
      if (url.pathname === '/lib/host-cache.mjs') {
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
        return res.end('export function createHostCaches() { return { async clearAll() { return []; } }; }\n');
      }
      const remoteModule = /^\/_pleiad-remote\/([\w-]+\.mjs)$/.exec(url.pathname)?.[1];
      if (remoteModule) {
        const body = await readFile(path.join(ROOT, 'web', 'remote', remoteModule)).catch(() => null);
        if (!body) return json(404, { error: { code: 'not_found' } });
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
        return res.end(body);
      }
      if (url.pathname === '/_pleiad-remote/loader') {
        res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
        return res.end('<!doctype html><script type="module" src="/_pleiad-remote/browser-loader.mjs"></script>');
      }
      const file = path.normalize(path.join(ROOT, 'web', decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname)));
      if (!file.startsWith(path.join(ROOT, 'web') + path.sep)) return json(403, { error: { code: 'forbidden' } });
      let data = await readFile(file).catch(() => null);
      if (!data) return json(404, { error: { code: 'not_found' } });
      if (file.endsWith('index.html')) {
        const styles = await readFile(path.join(ROOT, 'web', 'generated', 'styles.links'), 'utf8');
        const preloads = await readFile(path.join(ROOT, 'web', 'generated', 'startup.links'), 'utf8').catch(() => '');
        data = Buffer.from(String(data)
          .replace('<meta name="pleiad-build" content="">', `<meta name="pleiad-build" content="0.0.0+test"><meta name="pleiad-plus-startup" content="/_app/releases/${release}/startup.json">`)
          .replace('<!-- pleiad-react-styles -->', styles)
          .replace('</head>', (preloads ? preloads + '\n' : '') + '</head>'));
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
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
      if (debug) console.error('[cleanup] begin', stop.stopName ?? 'stop');
      // A stuck browser or server must not keep the test process (or CI) alive after a failure.
      let timer;
      const bounded = new Promise(resolve => { timer = setTimeout(resolve, 8_000); timer.unref?.(); });
      await Promise.race([Promise.resolve().then(() => stop()).catch(() => {}), bounded]);
      clearTimeout(timer);
      if (debug) console.error('[cleanup] end', stop.stopName ?? 'stop');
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
  const debug = process.env.PHT_DEBUG === '1';
  const relay = createRelay({ enrollSecret: randomBytes(32).toString('base64url'), trustProxy: false, logger: debug ? console.error : () => {},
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
  stops.push(Object.assign(() => relay.close(), { stopName: 'relay' }));
  const relayWs = `ws://127.0.0.1:${relayPort}/v1/device`;
  // PC hosts append their route to this base URL. Browser tickets carry the complete device WebSocket URL.
  plus = await startFakePlus({ relayUrl: `http://127.0.0.1:${relayPort}` });
  stops.push(Object.assign(() => plus.close(), { stopName: 'fake-plus' }));
  const place = installPlusPlace(plus, path.join(scratch, 'plus-place'));
  stops.push(Object.assign(() => place.close(), { stopName: 'plus-place' }));
  plus.state.accounts[uid] = { uid, status: 'plus', plan: { id: 'plus' }, limits: { hosts: 4, devicesPerHost: 16 }, sync: { enabled: false } };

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
  const appServer = fixtureServer({ app, relayWs, plus, hosts: hostRows, challenges });
  await listen(appServer, fixturePort);
  stops.push(Object.assign(() => new Promise(resolve => { appServer.close(resolve); appServer.closeAllConnections?.(); }), { stopName: 'fixture-http' }));

  async function startHost(label, kind) {
    const capture = path.join(scratch, `${label}-external.log`);
    const host = await startServer({ dataDir: path.join(scratch, `${label}-data`), entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'en', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture,
        PLEIAD_REMOTE_BROWSER_ORIGIN: app, ...(kind === 'cloud' ? { PLEIAD_KIND: 'cloud',
          PLUS_SERVER_ENTRY: pathToFileURL(path.join(ROOT, 'tests', 'lib', 'cloud-host-main.mjs')).href } : {}) } });
    stops.push(Object.assign(() => host.stop(), { stopName: label + '-server' }));
    if (debug) {
      host.child.stdout.on('data', chunk => process.stderr.write(`[${label} out] ${chunk}`));
      host.child.stderr.on('data', chunk => process.stderr.write(`[${label} err] ${chunk}`));
    }
    const client = await open(host);
    stops.push(Object.assign(() => client.terminate(), { stopName: label + '-client' }));
    if (debug) console.error(`[fixture] ${label} plusLogin`);
    await client.cmd('plusLogin');
    const login = await until(async () => (await readFile(capture, 'utf8').catch(() => '')).trim().split(/\n/).at(-1), label + ' sign-in URL');
    assert.ok((await fetch(login)).ok);
    await until(async () => (await client.cmd('plusStatus')).signedIn, label + ' sign-in');
    if (debug) console.error(`[fixture] ${label} signed in`);
    await client.cmd('setRemoteSettings', { enabled: true, plusConnect: true, hostName: label });
    if (debug) console.error(`[fixture] ${label} remote settings`);
    const status = await until(async () => {
      const value = await client.cmd('remoteStatus');
      return value.links.plus.state === 'connected' && value;
    }, label + ' relay connection');
    if (debug) console.error(`[fixture] ${label} relay connected`, status.hostId);
    const row = { id: status.hostId, publicKey: plus.state.hosts[status.hostId].publicKey, name: label, kind };
    row.origin = `http://${row.id}.hosts.localhost:${fixturePort}`;
    const backend = kind === 'cloud' ? 'pleiad-agent' : 'fake';
    await client.cmd('authLogin', { backend });
    await client.cmd('completeSetup', { backend });
    return { ...row, client };
  }

  const [cloud, pc] = await Promise.all([startHost('Cloud Host', 'cloud'), startHost('Fixture PC', 'pc')]);
  hostRows.cloud = cloud;
  hostRows.pc = pc;
  const work = path.join(scratch, 'work');
  await mkdir(work);
  const { sessionId } = await pc.client.cmd('newSession', { backend: 'fake', cwd: work });

  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  stops.push(Object.assign(() => browser.close(), { stopName: 'browser' }));
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    localStorage.setItem('pleiad-lang', 'en');
    localStorage.setItem('pleiad-lang-source', 'explicit');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (debug) {
    page.on('pageerror', error => console.error('[pageerror]', error));
    page.on('console', message => { if (message.type() === 'error') console.error('[console]', message.text()); });
    page.on('requestfailed', request => console.error('[requestfailed]', request.url(), request.failure()?.errorText));
    page.on('response', response => { if (response.status() >= 400) console.error('[response]', response.status(), response.url()); });
  }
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

  const command = async (name, args, options) => {
    try {
      return await page.evaluate(({ name, args, options }) =>
        window.fixture.peer.request(name, args, { timeoutMs: 20_000, ...options }), { name, args, options });
    } catch (error) {
      if (debug) console.error(`[fixture] peer command ${name} failed`, error);
      throw error;
    }
  };
  if (debug) console.error('[fixture] peer states', peerState.states);
  const listed = await command('listSessions', {});
  if (debug) console.error('[fixture] listed type', Array.isArray(listed) ? 'array' : typeof listed, listed && Object.keys(listed).slice(0, 10), 'length', listed?.length ?? listed?.sessions?.length);
  assert.ok(listed.some(row => row.id === sessionId), 'PC conversation appears through the browser peer connection');
  if (debug) console.error('[fixture] list assertion passed');
  const history = await command('loadSession', { sessionId }, { bulk: true });
  if (debug) console.error('[fixture] history loaded', history && Object.keys(history).slice(0, 10));
  assert.deepEqual(history, await pc.client.cmd('loadSession', { sessionId }), 'browser reads conversation history from the PC');
  if (debug) console.error('[fixture] history assertion passed');
  const prompt = 'Message sent from the Plus browser peer connection';
  await command('sendMessage', { sessionId, messageId: randomUUID(), prompt });
  if (debug) console.error('[fixture] send command returned');
  await until(async () => JSON.stringify(await pc.client.cmd('loadSession', { sessionId })).includes(prompt), 'browser message in host history');
  if (debug) console.error('[fixture] message visible in host history');
  assert.deepEqual(await page.evaluate(() => window.fixture.plusHost.clearHostCaches()), []);
  if (debug) console.error('[fixture] page errors', errors);
  assert.deepEqual(errors, []);
});
