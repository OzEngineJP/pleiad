// node tests/browser/remote-browser.mjs chromium firefox
// To check rollout compatibility, set PW_REMOTE_OLD_ROOT to a baseline checkout
// with dependencies and PW_REMOTE_OLD_SIDE to 'host' or 'shell'.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { createRelay } from '../../relay/server.mjs';
import { createIdTokenVerifier } from '../../core/plus/verify.mjs';
import { hostIdFor } from '../../core/remote/noise.mjs';
import { RELAY_PROTOCOL, LOADER_PATH } from '../../web/remote/browser-wire.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { ROOT, startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { writeSessions } from '../lib/data-store.mjs';
import { remoteOwnerId } from '../../core/remote/agent-protocol.mjs';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PW_CORE ?? (process.platform === 'win32'
  ? 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core' : 'playwright-core'));
const engines = process.argv.slice(2);
if (!engines.length) engines.push('chromium', 'firefox');
const oldRoot = process.env.PW_REMOTE_OLD_ROOT;
const oldSide = process.env.PW_REMOTE_OLD_SIDE;
if ((oldRoot || oldSide) && (!oldRoot || !['host', 'shell'].includes(oldSide))) {
  throw new Error('Set both PW_REMOTE_OLD_ROOT and PW_REMOTE_OLD_SIDE (host or shell)');
}
const shellRoot = oldSide === 'shell' ? path.resolve(oldRoot) : ROOT;
const hostRoot = oldSide === 'host' ? path.resolve(oldRoot) : ROOT;
const scratch = await mkdtemp(path.join(os.tmpdir(), 'pleiad-browser-remote-'));
const bytes = Buffer.from(Uint8Array.from({ length: 2 * 1024 * 1024 + 7 }, (_, i) => i % 251));
const uid = 'user-1';
const personalTenant = '07e2684e-5f8e-4a90-831a-2f63cc0d9823';
const organizationTenant = '1578ef5a-fc6c-4aee-bc55-c3eeb486f724';
const bundleCacheNames = () => caches.keys().then(names => names.filter(name => name.startsWith('pleiad-static-bundle-v1:')));
const bundleCacheKey = async (_, name) => (await (await caches.open(name)).match('/static-bundle'))?.headers.get('x-pleiad-bundle-key');
const taskLinks = new Map();
const stops = [];
const send = (res, body, type = 'text/html', headers = {}) =>
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers }).end(body);
const modules = new Map();
let shellOrigin;
let deliveryStopped = false;
const claimsOf = ticket => JSON.parse(Buffer.from(ticket.split('.')[1], 'base64url'));

async function listen(handler, hostname = '127.0.0.1') {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => res.writeHead(500).end());
  });
  server.listen(0, hostname);
  await once(server, 'listening');
  stops.push(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { server, origin: `http://${hostname}:${server.address().port}` };
}

async function asset(req, res, root) {
  const name = /^\/_pleiad-remote\/([\w-]+\.mjs)$/.exec(req.url)?.[1];
  if (!name) return res.writeHead(404).end();
  const file = path.join(root, 'web', 'remote', name);
  if (!modules.has(file)) modules.set(file, readFile(file));
  try { send(res, await modules.get(file), 'text/javascript', { 'service-worker-allowed': '/' }); }
  catch { res.writeHead(404).end(); }
}

async function until(fn, label) {
  for (let i = 0; i < 300; i++) {
    const result = await fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out: ' + label);
}

const allHosts = new Map();
const shell = await listen(async (req, res) => {
  if (req.url === '/') return send(res, `<!doctype html><title>Browser remote test</title>
    <style>iframe{width:98%;height:45vh}</style>
    <script type="importmap">{"imports":{"i18next":"/fixture/i18next.mjs"}}</script>`);
  const fixture = /^\/fixture\/((?:[\w-]+\/)*[\w-]+\.mjs)$/.exec(req.url)?.[1];
  if (fixture) return send(res, await readFile(fixture === 'i18next.mjs'
    ? new URL(import.meta.resolve('i18next')) : path.join(shellRoot, 'web', fixture)), 'text/javascript');
  return asset(req, res, shellRoot);
});
shellOrigin = shell.origin;

try {
  const plusVerifier = () => createIdTokenVerifier({ jwksUrl: plus.jwksUrl, projectId: () => 'test-project' });
  let verify;
  const authz = createPlusRelayAuthz({
    verify: token => (verify ??= plusVerifier()).verify(token),
    isBound: async (account, hostId) => plus.state.hosts[hostId]?.uid === account,
    keysUrl: () => plus.ticketKeysUrl,
  });
  // All browser engines share the fixture relay, including the remounts for each workspace.
  const relay = createRelay({ enrollSecret: randomBytes(32).toString('base64url'), trustProxy: false, authz, admitPerMinute: 10 * engines.length,
    logger: process.env.PW_REMOTE_DEBUG ? console.error : () => {} });
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  stops.push(() => relay.close());
  const plus = await startFakePlus({ relayUrl: 'http://127.0.0.1:' + relayPort,
    taskLink(path, account, headers, body) {
      const [, , , tenant, requestId, operation] = path.split('/');
      const link = taskLinks.get(requestId);
      if (tenant !== personalTenant || !link || link.hostId !== body.hostId) return { status: 404, body: {} };
      if (operation === 'ticket' && account === uid) return {
        status: 200, body: { agent: 'fake', openRef: link.updates.at(-1)?.openRef ?? null, token: link.token },
      };
      if (operation === 'state' && !account && headers['x-pleiad-task-link-ticket'] === link.token) {
        link.updates.push(body);
        return { status: 200, body: { accepted: true } };
      }
      return { status: 403, body: {} };
    },
  });
  plus.state.accounts[uid] = { uid, email: 'fixture@example.test', status: 'plus',
    plan: { id: 'plus', name: 'Plus' }, limits: { hosts: 4, devicesPerHost: 16 }, sync: { enabled: false } };
  stops.push(() => plus.close());

  // The production browser entry belongs to the shell service. This fixture
  // translates the browser upgrade to the reference relay's existing device route.
  const bridge = new WebSocketServer({ noServer: true, maxPayload: 65_535 });
  stops.push(() => new Promise(resolve => {
    for (const socket of bridge.clients) socket.terminate();
    bridge.close(resolve);
  }));
  shell.server.on('upgrade', (req, socket, head) => {
    const [protocol, ticket, extra] = String(req.headers['sec-websocket-protocol']).split(',').map(value => value.trim());
    let claims;
    try { claims = claimsOf(ticket); } catch {}
    if (req.headers.origin !== shellOrigin || req.url !== '/v1/device' || protocol !== RELAY_PROTOCOL || extra ||
        !allHosts.has(claims?.hostId) || claims.origin !== shellOrigin || claims.deviceKind !== 'browser' ||
        claims.exp <= Date.now() / 1000 || claims.exp - claims.iat !== 60) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = new WebSocket(`ws://127.0.0.1:${relayPort}/v1/device`, {
      headers: { 'x-pleiad-host': claims.hostId, 'x-pleiad-ticket': ticket },
    });
    const pending = [];
    const buffer = (data, binary) => pending.push([data, binary]);
    upstream.on('message', buffer);
    upstream.on('error', error => { if (process.env.PW_REMOTE_DEBUG) console.error(error.message); socket.destroy(); });
    socket.once('close', () => upstream.terminate());
    req.headers['sec-websocket-protocol'] = RELAY_PROTOCOL;
    upstream.once('open', () => bridge.handleUpgrade(req, socket, head, browser => {
      upstream.off('message', buffer);
      function pipe(from, to) {
        from.on('message', (data, binary) => { if (to.readyState === WebSocket.OPEN) to.send(data, { binary }); });
        from.on('close', (code, reason) => to.close(code === 1006 ? 1011 : code, reason));
        from.on('error', () => to.terminate());
      }
      pipe(browser, upstream);
      pipe(upstream, browser);
      for (const [data, binary] of pending) browser.send(data, { binary });
    }));
  });

  for (const name of ['desk', 'cloud']) {
    const directory = path.join(scratch, name);
    const folder = path.join(directory, 'files');
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, name + '.bin');
    await writeFile(file, bytes);
    const capture = path.join(directory, 'external.log');
    const dataDir = path.join(directory, 'data');
    const delegatedSession = `fake-${randomUUID()}`;
    writeSessions(dataDir, { [delegatedSession]: {
      backend: 'fake', cwd: folder, delegation: { parentSessionId: remoteOwnerId('fixture-device', 'fixture-parent') },
    } });
    const host = await startServer({ dataDir,
      entry: path.join(hostRoot, 'tests', 'lib', 'plus-main-port.mjs'),
      env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture,
        PLEIAD_REMOTE_BROWSER_ORIGIN: shellOrigin },
    });
    stops.push(() => host.stop());
    const pc = await open(host);
    stops.push(() => pc.ws.terminate());
    await pc.cmd('plusLogin');
    const login = await until(async () => (await readFile(capture, 'utf8').catch(() => '')).trim().split('\n').at(-1), 'sign-in URL');
    assert.ok((await fetch(login)).ok);
    await until(async () => (await pc.cmd('plusStatus')).signedIn, 'host sign-in');
    await pc.cmd('setRemoteSettings', { enabled: true, plusConnect: true, hostName: name });
    const status = await until(async () => {
      const value = await pc.cmd('remoteStatus');
      return value.links.plus.state === 'connected' && value;
    }, 'host relay ' + name);
    const { hostId } = status;
    const hostKey = plus.state.hosts[hostId].publicKey;
    if (name === 'desk') {
      plus.state.hosts[hostId].workspaces = [{ tenantId: organizationTenant, kind: 'organization', shared: true }];
    }
    await pc.cmd('authLogin', { backend: 'fake' });
    const { sessionId } = await pc.cmd('newSession', { backend: 'fake', cwd: folder });
    await pc.runTurn({ sessionId, prompt: 'echo:hello-' + name }, { ms: 20_000 });
    const loader = await listen((req, res) => {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (deliveryStopped && name === 'desk' && pathname === '/_pleiad-remote/browser-service-worker.mjs') {
        return send(res, `
          self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
          self.addEventListener('activate', event => event.waitUntil(self.registration.unregister()));
        `, 'text/javascript', { 'service-worker-allowed': '/' });
      }
      if (pathname === LOADER_PATH) return send(res, '<!doctype html><style>html,body{margin:0;height:100%}</style><p id="status"></p><iframe id="view" style="width:98%;height:90%"></iframe><script type="module" src="/_pleiad-remote/loader.mjs"></script>');
      if (pathname === '/_pleiad-remote/loader.mjs') return send(res,
        `import { startHostLoader } from './browser-loader.mjs';
const entry = new URL('/', location.origin);
const sessionId = new URLSearchParams(location.search).get('open');
if (sessionId) entry.searchParams.set('open', sessionId);
startHostLoader({
  shellOrigin: ${JSON.stringify(shellOrigin)}, entry,
  view: document.querySelector('#view'), status: document.querySelector('#status'),
});`, 'text/javascript');
      if (pathname === '/') return res.writeHead(403).end();
      return asset(req, res, hostRoot);
    }, 'localhost');
    allHosts.set(hostId, { name, pc, sessionId, delegatedSession, file, hostId, hostKey, hostOrigin: loader.origin,
      relayUrl: shellOrigin.replace('http:', 'ws:') + '/v1/device' });
  }

  async function ticketRequest(endpoint, body) {
    const result = await fetch(plus.url + '/v1/tickets' + endpoint, {
      method: 'POST', headers: { authorization: 'Bearer ' + plus.issueIdToken(uid), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(result.status, 200);
    return result.json();
  }

  for (const engine of engines) {
    const browser = await playwright[engine].launch({
      executablePath: process.env['PW_' + engine.toUpperCase()],
      args: engine === 'chromium' ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : [],
    });
    const scenarios = [];
    try {
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      if (process.env.PW_REMOTE_DEBUG) {
        page.on('pageerror', error => console.error(error));
        page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
        page.on('websocket', socket => { socket.on('socketerror', error => console.error(error)); });
        page.on('response', response => { if (response.url().includes('/local-file?')) console.error('File response:', response.status()); });
        page.on('requestfailed', request => { if (request.url().includes('/local-file?')) console.error('File request:', request.failure()); });
      }
      const response403 = [];
      page.on('response', response => { if (response.status() === 403 && response.url().includes('__pleiad_remote=')) response403.push(response.url()); });
      const issued = new Map();
      // While set, the shell cannot reconnect. This holds a host in reconnection.
      let ticketGate = null;
      await page.exposeFunction('challenge', (hostId, publicKey) =>
        ticketRequest('/challenge', { purpose: 'device', publicKey, hostId }));
      await page.exposeFunction('tickets', async (hostId, challengeId, proof, origin, wrongOrigin, tenantId) => {
        await ticketGate?.promise;
        assert.equal(origin, shellOrigin);
        const issuedTickets = await ticketRequest('', { challengeId, proof });
        const claims = claimsOf(issuedTickets.admission);
        const history = issued.get(hostId) ?? [];
        issued.set(hostId, [...history, claims]);
        const browserClaims = { deviceKind: 'browser', origin, exp: claims.iat + 60 };
        return {
          relay: plus.signTicket({ ...claimsOf(issuedTickets.relay), ...browserClaims }),
          admission: plus.signTicket({ ...claims, ...browserClaims, tenantId,
            workspaceKind: tenantId === personalTenant ? 'personal' : 'organization',
            origin: wrongOrigin ? 'https://wrong.example.test' : origin }),
        };
      });
      await page.goto(shellOrigin);
      await page.evaluate(async () => {
        const { mountBrowserHost, clearBrowserHostCache } = await import('/_pleiad-remote/browser-shell.mjs');
        window.clearHostCache = options => clearBrowserHostCache({ ...options, account: 'fixture' });
        window.events = {};
        window.mounts = {};
        window.connectHost = (options, iframe, onStatus, wrongOrigin = false) => mountBrowserHost({
          ...options, iframe, account: 'fixture', onStatus,
          getTickets: async ({ hostId, devicePub, origin, prove }) => {
            const challenge = await window.challenge(hostId, devicePub);
            return window.tickets(hostId, challenge.challengeId, await prove(challenge), origin, wrongOrigin, options.tenantId);
          },
        });
        window.mount = (options, wrongOrigin = false) => {
          const id = options.name + (wrongOrigin ? '-wrong' : '');
          const iframe = document.createElement('iframe');
          iframe.id = id;
          iframe.style.cssText = 'position:fixed;inset:0;width:960px;height:640px;border:0';
          document.body.append(iframe);
          const events = window.events[id] = [];
          window.mounts[id] = window.connectHost(options, iframe, status => events.push(status), wrongOrigin);
        };
        window.unmount = id => {
          window.mounts[id].close();
          delete window.mounts[id];
          document.getElementById(id).remove();
        };
      });
      const mounted = [...allHosts.values()];
      const options = ({ name, hostId, hostKey, hostOrigin, relayUrl }) => ({ name, hostId, hostKey, hostOrigin, relayUrl, tenantId: personalTenant });
      const state = async (name, value, count = 1) => {
        try {
          await page.waitForFunction(({ name, value, count }) =>
            window.events[name]?.filter(item => item.state === value).length >= count, { name, value, count }, { timeout: 20_000 });
        } catch (error) {
          const states = await page.evaluate(name => window.events[name]?.map(({ state, reason }) => ({ state, reason })), name);
          throw new Error(`Expected ${name} to reach ${value}. Received ${JSON.stringify(states)}.`, { cause: error });
        }
      };
      await page.evaluate(value => window.mount(value, true), options(mounted[0]));
      await state('desk-wrong', 'stopped');
      assert.equal(await page.evaluate(() => window.events['desk-wrong'].at(-1).reason), 'account');
      assert.equal((await mounted[0].pc.cmd('remoteStatus')).pairing.requests.length, 0);
      scenarios.push('reject mismatched origin');

      for (const host of mounted) await page.evaluate(value => window.mount(value), options(host));
      const views = [];
      for (const host of mounted) {
        await state(host.name, 'waiting');
        const code = await page.evaluate(name => window.events[name].find(item => item.state === 'waiting').code, host.name);
        const request = await until(async () => (await host.pc.cmd('remoteStatus')).pairing.requests[0], 'PC approval');
        assert.match(code, /^\d{6}$/);
        assert.equal(request.code, code);
        assert.equal(request.platform, 'browser');
        const device = await host.pc.cmd('remotePairingApprove', { id: request.id });
        assert.equal(device.platform, 'browser');
        host.deviceId = device.id;
        await state(host.name, 'ready');
        const frame = page.frameLocator('#' + host.name).frameLocator('#view');
        if (oldSide === 'host') {
          await frame.locator('html[data-remote-embedded]').waitFor({ timeout: 30_000 });
          assert.equal(await frame.locator('#sidebar').isHidden(), true);
        } else {
          await frame.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 });
          assert.equal(await frame.locator('html[data-remote-embedded]').count(), 0);
          await frame.locator(`#sidebar .row[data-session="${host.sessionId}"][aria-current="page"]`).waitFor({ state: 'visible', timeout: 30_000 });
          const listed = await host.pc.cmd('listSessions');
          assert.equal(listed.filter(row => row.id !== host.delegatedSession).length, 1, 'opening the host window should open the latest session without creating an empty one');
        }
        if (process.env.PW_REMOTE_SHOT && host === mounted[0]) await page.screenshot({ path: process.env.PW_REMOTE_SHOT });
        views.push(frame);
      }
      scenarios.push('PC approval code, sidebar session list and latest conversation on two hosts');
      assert.notEqual(issued.get(mounted[0].hostId).at(-1).devicePub, issued.get(mounted[1].hostId).at(-1).devicePub);
      for (let i = 0; i < views.length; i++) {
        const status = await views[i].locator('html').evaluate(async () => {
          const { createHostSocket } = await import('/remote/browser-view.mjs');
          const app = createHostSocket(new URL('/ws', location.href));
          return new Promise((resolve, reject) => {
            let voice, access;
            app.onmessage = ({ data }) => {
              const message = JSON.parse(data);
              if (message.kind === 'ready') {
                voice = message.voice;
                access = message.browserAccess;
                app.send(new TextEncoder().encode(JSON.stringify({
                  kind: 'command', id: 'preview', command: 'pageOpen', args: { kind: 'html' },
                })));
                return;
              }
              if (message.kind !== 'response' || message.id !== 'preview') return;
              app.close();
              resolve({ voice, access, preview: message.code, origin: location.origin });
            };
            app.onerror = reject;
          });
        }, undefined, { timeout: 15_000 });
        // 通話: 範囲が remote のブラウザーだけが通話に対応し（ready.voice）、/voice-ws の音声の口も同じ範囲だけが開く
        assert.equal(status.voice, status.access === 'remote' ? 1 : 0, JSON.stringify(status));
        const voiceOpened = await views[i].locator('html').evaluate(async () => {
          const { createHostSocket } = await import('/remote/browser-view.mjs');
          const voiceSocket = createHostSocket(new URL('/voice-ws', location.href));
          return new Promise(resolve => {
            // 仮想の口の close() は onclose を同期で呼ぶので、先に結果を決めてから閉じる
            voiceSocket.onopen = () => { resolve(true); voiceSocket.close(); };
            voiceSocket.onclose = () => resolve(false);
          });
        }, undefined, { timeout: 15_000 });
        assert.equal(voiceOpened, status.access === 'remote', 'voice socket should open only for the remote scope: ' + JSON.stringify(status));
        // 通話の入口（頭の通話ボタン）は、通話に対応した範囲の窓にだけ出る
        const callButton = views[i].locator('body > main > header.top .vc-call');
        if (status.access === 'remote') await callButton.first().waitFor({ state: 'visible', timeout: 15_000 });
        assert.equal(await callButton.count() > 0, status.access === 'remote', 'call button should show only for the remote scope');
        if (engine === 'chromium' && status.access === 'remote') {
          const recording = await views[i].locator('html').evaluate(async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            try {
              return stream.getAudioTracks().some(track => track.readyState === 'live');
            } finally {
              for (const track of stream.getTracks()) track.stop();
            }
          });
          assert.ok(recording, 'Plus の内側の画面でマイクを使える');
        }
        const shotDir = process.env.PW_REMOTE_VOICE_SHOTS;
        if (shotDir && status.access === 'remote') {
          await mkdir(shotDir, { recursive: true });
          const frameElement = page.locator('#' + mounted[i].name);
          // 撮る窓だけを全面に出す（別ホストの窓と最初のウェルカムの重なりは外す）
          const closeWelcome = views[i].locator('[aria-label="閉じる（Esc）"], [title="閉じる（Esc）"]').first();
          if (await closeWelcome.isVisible()) await closeWelcome.evaluate(el => el.click());
          await frameElement.evaluate(el => {
            for (const other of document.querySelectorAll('iframe')) if (other !== el) other.style.visibility = 'hidden';
            el.style.width = '100vw'; el.style.height = '100vh'; el.style.background = 'canvas';
          });
          for (const [width, height] of [[360, 780], [1280, 800]]) {
            for (const scheme of ['light', 'dark']) {
              await page.setViewportSize({ width, height });
              await page.emulateMedia({ colorScheme: scheme });
              await callButton.first().waitFor({ state: 'visible', timeout: 15_000 });
              await page.waitForTimeout(400);
              await page.screenshot({ path: path.join(shotDir, `remote-voice-${mounted[i].name}-${width}-${scheme}.png`) });
            }
          }
          await page.setViewportSize({ width: 1280, height: 720 });
          await page.emulateMedia({ colorScheme: null });
          await frameElement.evaluate(el => {
            for (const other of document.querySelectorAll('iframe')) other.style.visibility = '';
            el.style.width = '960px'; el.style.height = '640px'; el.style.background = '';
          });
        }
        assert.equal(status.preview, 'BROWSER_PREVIEW_UNAVAILABLE');
        assert.equal(status.origin, mounted[i].hostOrigin);
      }
      scenarios.push('host-scoped keys and virtual WebSocket');

      if (oldSide) {
        for (const frame of views) assert.deepEqual(await frame.locator('html').evaluate(bundleCacheNames), []);
        scenarios.push('mixed versions load individual resources without a bundle');
        if (oldSide === 'host') {
          assert.equal(await page.evaluate(value => window.clearHostCache(value), options(mounted[0])), false);
          assert.equal(await page.evaluate(() => window.mounts.cloud.close({ invalidate: true })), false);
          scenarios.push('old loader reports that bundle cleanup is unavailable');
        }
        assert.deepEqual(errors, []);
        console.log(engine + ' ' + browser.version() + ' PASS (old ' + oldSide + '): ' + scenarios.join(', '));
        continue;
      }

      async function assertTaskOpenDenied(name, openRef) {
        const message = await page.evaluate(async ({ name, openRef }) => {
          try {
            await window.mounts[name].taskLink({ action: 'open', openRef });
            return null;
          } catch (error) {
            return error.message;
          }
        }, { name, openRef });
        assert.equal(message, 'host denied task link');
      }

      const [desk, cloud] = mounted;
      const [view, second] = views;
      // Personal browser-remote window receives global events (new conversation & settings changes).
      await view.locator('html').evaluate(async () => {
        const { createHostSocket } = await import('/remote/browser-view.mjs');
        const probe = createHostSocket(new URL('/ws', location.href));
        window.globalEventProbe = { probe, events: [] };
        await new Promise((resolve, reject) => {
          probe.onerror = reject;
          probe.onmessage = ({ data }) => {
            const frame = JSON.parse(data);
            if (frame.kind === 'ready') resolve();
            if (frame.event) {
              window.globalEventProbe.events.push(frame.event);
              window.globalEventProbe.check?.();
            }
          };
        });
      });
      await desk.pc.cmd('invoke', { op: 'settings.set', args: { key: 'confirmAgentSites', value: true } });
      const { sessionId: liveAdded } = await desk.pc.cmd('newSession', { backend: 'fake', cwd: path.dirname(desk.file) });
      await view.locator(`#sidebar .row[data-session="${liveAdded}"]`).waitFor({ state: 'visible', timeout: 15_000 });
      const globalEvents = await view.locator('html').evaluate(async (_, addedId) => {
        const { probe, events } = window.globalEventProbe;
        const ready = () => events.some(e => e.type === 'settingsChanged') &&
          events.some(e => e.type === 'prefs') &&
          events.some(e => e.type === 'sessionsChanged' && e.sessionId === addedId);
        if (!ready()) await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for global events: ' + JSON.stringify(events.map(e => e.type)))), 15_000);
          window.globalEventProbe.check = () => { if (ready()) { clearTimeout(timer); resolve(); } };
        });
        probe.close();
        return events;
      }, liveAdded, { timeout: 20_000 });
      assert.ok(globalEvents.some(e => e.type === 'settingsChanged'), 'personal browser remote receives settingsChanged');
      assert.ok(globalEvents.some(e => e.type === 'prefs'), 'personal browser remote receives prefs');
      assert.ok(globalEvents.some(e => e.type === 'sessionsChanged' && e.sessionId === liveAdded), 'personal browser remote receives sessionsChanged');
      await desk.pc.cmd('deleteSession', { sessionId: liveAdded });
      await view.locator(`#sidebar .row[data-session="${liveAdded}"]`).waitFor({ state: 'detached', timeout: 15_000 });
      scenarios.push('global events (new session, delete session, settingsChanged) in personal host window');
      const deskCaches = await view.locator('html').evaluate(bundleCacheNames);
      const cloudCaches = await second.locator('html').evaluate(bundleCacheNames);
      assert.equal(deskCaches.length, 1);
      assert.equal(cloudCaches.length, 1);
      assert.notEqual(deskCaches[0], cloudCaches[0]);
      assert.match(await view.locator('html').evaluate(bundleCacheKey, deskCaches[0]), /^[a-f0-9]{64}$/);
      assert.match(await second.locator('html').evaluate(bundleCacheKey, cloudCaches[0]), /^[a-f0-9]{64}$/);
      const requestId = randomUUID();
      const link = { hostId: desk.hostId, token: randomUUID(), updates: [] };
      taskLinks.set(requestId, link);
      const [task, duplicate] = await page.evaluate(requestId => Promise.all([
        window.mounts.desk.taskLink({ action: 'start', requestId }),
        window.mounts.desk.taskLink({ action: 'start', requestId }),
      ]), requestId);
      assert.deepEqual(task, duplicate);
      assert.deepEqual(link.updates, [{ hostId: desk.hostId, openRef: task.sessionId, state: 'not_started', version: 1 }]);
      assert.deepEqual(await page.evaluate(openRef => window.mounts.desk.taskLink({ action: 'open', openRef }), task.sessionId), task);
      assert.deepEqual(await page.evaluate(requestId => window.mounts.desk.taskLink({ action: 'start', requestId }), requestId), task);
      await assertTaskOpenDenied('cloud', task.sessionId);
      await desk.pc.runTurn({ sessionId: task.sessionId, prompt: 'echo:private-test' }, { ms: 20_000 });
      await until(() => link.updates.at(-1)?.state === 'completed', 'task link completion');
      assert.equal(link.updates.at(-1).openRef, task.sessionId);
      assert.ok(link.updates.at(-1).version > 1);
      assert.ok(link.updates.every(update => Object.keys(update).sort().join(',') === 'hostId,openRef,state,version'));
      scenarios.push('task link request replay, host authorization and status from the fake backend');
      const oldMarker = await view.locator('html').evaluate(() => location.href);
      const reloaded = page.waitForEvent('framenavigated', { predicate: frame => frame.url().startsWith(desk.hostOrigin + '/?'), timeout: 20_000 });
      await view.locator('html').evaluate(() => { setTimeout(() => location.reload(), 0); });
      await reloaded;
      await view.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 });
      assert.equal(response403.length, 0);
      const unrelated = await context.newPage();
      assert.equal((await unrelated.goto(oldMarker)).status(), 403);
      await unrelated.close();
      scenarios.push('reload and denial in an unbound tab');

      const upload = (frame, sessionId) => frame.locator('html').evaluate(async (_, { sessionId, size }) => {
        const { createHostSocket } = await import('/remote/browser-view.mjs');
        const app = createHostSocket(new URL('/ws', location.href));
        const replies = new Map();
        let id = 0;
        await new Promise((resolve, reject) => {
          app.onerror = reject;
          app.onmessage = ({ data }) => {
            const value = JSON.parse(data);
            if (value.kind === 'ready') resolve();
            if (value.kind === 'response') replies.get(value.id)?.(value);
          };
        });
        async function cmd(command, args) {
          const requestId = String(++id);
          const value = await new Promise(resolve => {
            replies.set(requestId, resolve);
            app.send(JSON.stringify({ kind: 'command', id: requestId, command, args }));
          });
          replies.delete(requestId);
          if (!value.ok) throw new Error(command + ': ' + value.error);
          return value.result;
        }
        const { uploadId, chunkBytes } = await cmd('attachStart', { sessionId, name: 'upload.txt', mime: 'text/plain', size });
        for (let offset = 0; offset < size; offset += chunkBytes) {
          let raw = '';
          for (let i = offset; i < Math.min(offset + chunkBytes, size); i++) raw += String.fromCharCode(i % 251);
          await cmd('attachChunk', { uploadId, offset, data: btoa(raw) });
        }
        const result = await cmd('attachFinish', { uploadId });
        app.close();
        return result.path;
      }, { sessionId, size: bytes.length }, { timeout: 30_000 });
      const attachments = [];
      for (let i = 0; i < views.length; i++) {
        const file = await upload(views[i], mounted[i].sessionId);
        assert.deepEqual(await readFile(file), bytes);
        attachments.push(file);
      }
      scenarios.push('streamed file upload');

      for (let i = 0; i < views.length; i++) {
        await views[i].locator('html').evaluate(async (_, { file, sessionId, name }) => {
          const { fileDownloadUrl } = await import('/file-reference.mjs');
          const link = document.createElement('a');
          link.id = 'fixture-download';
          link.href = fileDownloadUrl(file, sessionId);
          link.download = name + '.bin';
          link.textContent = 'Download';
          document.body.prepend(link);
        }, { file: attachments[i], ...optionsForDownload(mounted[i]) });
        const downloading = page.waitForEvent('download', { timeout: 12_000 });
        const [, download] = await Promise.all([
          views[i].locator('#fixture-download').evaluate(anchor => anchor.click()), downloading,
        ]);
        assert.equal(download.suggestedFilename(), mounted[i].name + '.bin');
        assert.deepEqual(await readFile(await download.path()), bytes);
      }
      scenarios.push('download link on each host');

      {
        const loader = page.frameLocator('#desk').locator('html');
        deliveryStopped = true;
        // The stand-in worker unregisters itself as soon as it activates. Firefox settles update() in the same
        // millisecond as install and activation, so either order is possible: update() resolves, or it rejects
        // because the registration was already uninstalled. Both mean the stand-in ran. The wait below decides.
        await loader.evaluate(async () => {
          await (await navigator.serviceWorker.ready).update().catch(error => {
            if (!/registration has been uninstalled since the update was scheduled/.test(error.message)) throw error;
          });
        });
        await until(() => loader.evaluate(async () => !(await navigator.serviceWorker.getRegistration())), 'worker unregistered');
        deliveryStopped = false;
      }

      await page.evaluate(value => {
        window.unmount('desk');
        window.mount(value);
      }, { ...options(desk), name: 'desk-org', tenantId: organizationTenant });
      await state('desk-org', 'ready');
      await assertTaskOpenDenied('desk-org', task.sessionId);
      const organization = page.frameLocator('#desk-org').frameLocator('#view');
      await organization.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 }).catch(async error => {
        const loader = page.frameLocator('#desk-org');
        const status = await loader.locator('#status').textContent({ timeout: 2_000 }).catch(() => '');
        const content = await organization.locator('body').innerText({ timeout: 2_000 }).catch(() => '');
        throw new Error(`Organization host view did not load. Loader: ${status}. Frame: ${content.slice(0, 240)}`, { cause: error });
      });
      const registration = await page.frameLocator('#desk-org').locator('html').evaluate(async () => {
        const { scope, updateViaCache, active } = await navigator.serviceWorker.getRegistration();
        return { scope, updateViaCache, script: active.scriptURL };
      });
      assert.deepEqual(registration, { scope: desk.hostOrigin + '/', updateViaCache: 'none',
        script: desk.hostOrigin + '/_pleiad-remote/browser-service-worker.mjs' });
      scenarios.push('normal connection registers the worker again after delivery resumes');
      const execute = (frame, commands, initialSnapshot = false) => frame.locator('html').evaluate(async (_, { commands, initialSnapshot }) => {
        const { createHostSocket } = await import('/remote/browser-view.mjs');
        const app = createHostSocket(new URL('/ws', location.href));
        const responses = [];
        return new Promise((resolve, reject) => {
          app.onerror = reject;
          const sendNext = () => {
            const next = commands[responses.length];
            if (!next) { app.close(); return resolve(responses); }
            const [command, args] = next;
            app.send(JSON.stringify({ kind: 'command', id: String(responses.length), command, args }));
          };
          app.onmessage = ({ data }) => {
            const frame = JSON.parse(data);
            if (initialSnapshot) {
              if (frame.event?.type === 'waitingCards') { app.close(); resolve(frame.event); }
              return;
            }
            if (frame.kind === 'ready') return sendNext();
            if (frame.kind === 'response') { responses.push(frame); sendNext(); }
          };
        });
      }, { commands, initialSnapshot }, { timeout: 20_000 });
      assert.deepEqual((await execute(organization, [], true)).cards, []);
      const [empty, deniedOpen, deniedSend, created] = await execute(organization, [
        ['listSessions', {}], ['loadSession', { sessionId: desk.sessionId }],
        ['sendMessage', { sessionId: desk.sessionId, prompt: 'outside this workspace' }],
        ['newSession', { backend: 'fake', cwd: path.dirname(desk.file) }],
      ]);
      assert.equal(empty.ok, true);
      assert.doesNotMatch(JSON.stringify(empty.result), new RegExp(desk.sessionId));
      assert.equal(deniedOpen.code, 'SESSION_NOT_FOUND');
      assert.equal(deniedSend.code, 'SESSION_NOT_FOUND');
      assert.equal(created.ok, true, JSON.stringify(created));
      const { sessionId: orgSession } = created.result;
      const mark = desk.pc.mark();
      const [orgList, opened, sent] = await execute(organization, [
        ['listSessions', {}], ['loadSession', { sessionId: orgSession }],
        ['sendMessage', { sessionId: orgSession, messageId: 'test-org-message', prompt: 'Inside this workspace' }],
      ]);
      assert.ok(JSON.stringify(orgList.result).includes(orgSession));
      assert.equal(opened.ok, true, JSON.stringify(opened));
      assert.equal(sent.ok, true, JSON.stringify(sent));
      await desk.pc.waitFor(e => e.type === 'turnEnd' && e.sessionId === orgSession, { from: mark });
      // Organization conversation-scoped connection shows only organization sessions and drops host-wide events.
      await organization.locator(`#sidebar .row[data-session="${orgSession}"]`).waitFor({ state: 'visible', timeout: 15_000 });
      assert.equal(await organization.locator(`#sidebar .row[data-session="${desk.sessionId}"]`).count(), 0);
      await organization.locator('html').evaluate(async () => {
        const { createHostSocket } = await import('/remote/browser-view.mjs');
        const probe = createHostSocket(new URL('/ws', location.href));
        window.orgEventProbe = { probe, events: [] };
        await new Promise((resolve, reject) => {
          probe.onerror = reject;
          probe.onmessage = ({ data }) => {
            const frame = JSON.parse(data);
            if (frame.kind === 'ready') resolve();
            if (frame.event) {
              window.orgEventProbe.events.push(frame.event);
              window.orgEventProbe.check?.();
            }
          };
        });
      });
      await desk.pc.cmd('invoke', { op: 'settings.set', args: { key: 'confirmAgentSites', value: false } });
      const { sessionId: sentinelOrg } = await execute(organization, [['newSession', { backend: 'fake', cwd: path.dirname(desk.file) }]]).then(([r]) => r.result);
      const orgEvents = await organization.locator('html').evaluate(async (_, expectedId) => {
        const { probe, events } = window.orgEventProbe;
        const ready = () => events.some(e => e.type === 'sessionsChanged' && e.sessionId === expectedId);
        if (!ready()) await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for org sentinel event: ' + JSON.stringify(events.map(e => e.type)))), 15_000);
          window.orgEventProbe.check = () => { if (ready()) { clearTimeout(timer); resolve(); } };
        });
        probe.close();
        return events;
      }, sentinelOrg, { timeout: 20_000 });
      assert.ok(!orgEvents.some(e => e.type === 'settingsChanged' || e.type === 'prefs'), 'organization conversation connection must not receive host-wide settings events');
      await desk.pc.cmd('deleteSession', { sessionId: sentinelOrg });
      const sessions = [desk.sessionId, orgSession];
      const [secondOrg] = await execute(organization, [['newSession', { backend: 'fake', cwd: path.dirname(desk.file) }]]);
      assert.equal(secondOrg.ok, true);
      sessions.push(secondOrg.result.sessionId);
      const waitingMark = desk.pc.mark();
      const largeInput = 'waiting card '.repeat(6000) + 'END-OF-APPROVAL-INPUT';
      await desk.pc.cmd('runTurn', { sessionId: desk.sessionId, prompt: 'question' });
      for (const sessionId of sessions.slice(1)) {
        await desk.pc.cmd('runTurn', { sessionId, prompt: 'steps:' + JSON.stringify({
          steps: [{ tool: 'fake_shell', ask: true, input: { command: largeInput } }],
        }) });
      }
      const both = await desk.pc.waitFor(e => e.type === 'waitingCards' && sessions.every(sessionId => e.cards.some(c => c.sessionId === sessionId)), { from: waitingMark, ms: 15_000 });
      const [personalCard, orgCard, secondOrgCard] = sessions.map(sessionId => both.cards.find(c => c.sessionId === sessionId));
      const orgWaiting = await execute(organization, [], true);
      assert.deepEqual(orgWaiting.cards.map(c => c.id), [orgCard.id, secondOrgCard.id]);
      assert.ok(JSON.stringify(orgWaiting).length < 4000, 'waiting snapshot should contain two bounded previews');
      assert.ok(orgWaiting.cards.every(c => c.lazyInput && c.input === undefined));
      // The embedded view opens a conversation through the shell, which owns the session list.
      const orgReopened = page.waitForEvent('framenavigated', {
        predicate: frame => frame.url().startsWith(desk.hostOrigin + '/?') && frame.url().includes('open=' + orgSession),
        timeout: 20_000,
      });
      await page.evaluate(sessionId => {
        window.mounts['desk-org'].attachFrame(document.getElementById('desk-org'), sessionId);
      }, orgSession);
      await orgReopened;
      await organization.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 });
      const approval = organization.locator(`.mw[data-key="perm:${orgCard.id}"] .card > .card:not(.done)`);
      const approve = approval.locator('.card-actions .btn-primary');
      await approve.waitFor();
      assert.equal(await approve.isEnabled(), true);
      assert.ok(!(await approval.locator('code').textContent()).includes('END-OF-APPROVAL-INPUT'));
      await approval.locator('.approval-input-load').evaluate(button => button.click());
      await approval.locator('code', { hasText: 'END-OF-APPROVAL-INPUT' }).waitFor();
      assert.equal(JSON.parse(await approval.locator('code').textContent()).command, largeInput);
      const allowed = desk.pc.mark();
      await approve.evaluate(button => button.click());
      await desk.pc.waitFor(e => e.type === 'waitingCards' && !e.cards.some(c => c.id === orgCard.id), { from: allowed, ms: 15_000 });
      await desk.pc.cmd('resolvePermission', { id: secondOrgCard.id, allow: false });
      const [deniedAnswer] = await execute(organization, [['resolvePermission', { id: personalCard.id, allow: false }]]);
      assert.equal(deniedAnswer.ok, false);
      await page.evaluate(value => {
        window.unmount('desk-org');
        window.mount(value);
      }, options(desk));
      await state('desk', 'ready');
      await view.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 });
      const orgWorkspace = await page.evaluate(() => window.events['desk-org'].find(status => status.state === 'ready').workspace);
      assert.equal((await view.locator('html').evaluate(bundleCacheNames)).length, 2);
      await page.evaluate(options => window.clearHostCache(options), { ...options(desk), workspace: orgWorkspace });
      assert.deepEqual(await view.locator('html').evaluate(bundleCacheNames), deskCaches);
      const [personalList, personalOpen] = await execute(view, [
        ['listSessions', {}], ['loadSession', { sessionId: orgSession }],
      ]);
      assert.ok(JSON.stringify(personalList.result).includes(desk.sessionId));
      assert.ok(!JSON.stringify(personalList.result).includes(orgSession));
      assert.equal(personalOpen.code, 'SESSION_NOT_FOUND');
      const personalWaiting = await execute(view, [], true);
      assert.deepEqual(personalWaiting.cards.map(c => c.id), [personalCard.id]);
      const [allowedAnswer] = await execute(view, [['resolvePermission', { id: personalCard.id, allow: false }]]);
      assert.equal(allowedAnswer.ok, true, JSON.stringify(allowedAnswer));
      assert.deepEqual((await execute(view, [], true)).cards, []);
      const [delegatedOpen] = await execute(view, [['loadSession', { sessionId: desk.delegatedSession }]]);
      assert.equal(delegatedOpen.ok, true, 'the scoped browser can read the delegated conversation');
      await view.locator('html').evaluate(async () => {
        const { createHostSocket } = await import('/remote/browser-view.mjs');
        const probe = createHostSocket(new URL('/ws', location.href));
        window.permissionProbe = { probe, events: [] };
        await new Promise((resolve, reject) => {
          probe.onerror = reject;
          probe.onmessage = ({ data }) => {
            const { event } = JSON.parse(data);
            if (event) window.permissionProbe.events.push(event);
            if (event?.type === 'waitingCards') resolve();
            window.permissionProbe.check?.();
          };
        });
      });
      const noticeMark = desk.pc.mark();
      await desk.pc.cmd('runTurn', { sessionId: desk.delegatedSession, prompt: 'ask' });
      const hidden = await desk.pc.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.sessionId === desk.delegatedSession), { from: noticeMark, ms: 15_000 });
      const hiddenCard = hidden.cards.find(c => c.sessionId === desk.delegatedSession);
      assert.ok(hiddenCard.remoteOrigin);
      // An ordinary setting request on the same connection is the delivery sentinel.
      await desk.pc.cmd('setPref', { key: 'confirmAgentSites', value: true });
      await desk.pc.cmd('runTurn', { sessionId: desk.sessionId, prompt: 'control:' + JSON.stringify({
        name: 'set_setting', arguments: { key: 'confirmAgentSites', value: false, reason: 'notification-private-reason' },
      }) });
      const shown = await desk.pc.waitFor(e => e.type === 'waitingCards' && e.cards.some(c => c.sessionId === desk.sessionId && c.settingChange), { from: noticeMark, ms: 15_000 });
      const shownCard = shown.cards.find(c => c.sessionId === desk.sessionId && c.settingChange);
      const observed = await view.locator('html').evaluate(async (_, { revision, id }) => {
        const { probe, events } = window.permissionProbe;
        const ready = () => events.some(e => e.type === 'waitingCards' && e.revision === revision) &&
          events.some(e => e.type === 'permission' && e.id === id);
        if (!ready()) await new Promise(resolve => {
          window.permissionProbe.check = () => { if (ready()) resolve(); };
        });
        probe.close();
        return events;
      }, { revision: shown.revision, id: shownCard.id }, { timeout: 15_000 });
      assert.ok(!observed.some(e => e.type === 'permission' && e.id === hiddenCard.id));
      assert.ok(!observed.some(e => e.type === 'waitingCards' && e.cards.some(c => c.id === hiddenCard.id)));
      const visibleNotice = observed.find(e => e.type === 'permission' && e.id === shownCard.id);
      const { conversationTitle, ...noticeFields } = visibleNotice;
      assert.deepEqual(noticeFields, { type: 'permission', id: shownCard.id, sessionId: desk.sessionId, notifyReply: true });
      assert.ok(conversationTitle === undefined || typeof conversationTitle === 'string');
      await desk.pc.cmd('resolvePermission', { id: shownCard.id, allow: false, receipt: shownCard.settingChange.receipt });
      await desk.pc.cmd('resolvePermission', { id: hiddenCard.id, allow: false });
      // Switching the browser to the organization leaves the desktop in its personal workspace.
      const localIds = (await desk.pc.cmd('listSessions')).map(row => row.id);
      assert.ok(localIds.includes(desk.sessionId));
      assert.ok(!localIds.includes(orgSession));
      scenarios.push('workspace-specific listing, opening, sending, creation, and waiting cards');

      const claims = issued.get(desk.hostId).at(-1);
      authz.handle.closeTag('k:' + hostIdFor(Buffer.from(claims.devicePub, 'base64url')), 1013, 'try again');
      await state(desk.name, 'ready', 2);
      assert.equal(issued.get(desk.hostId).at(-1).devicePub, claims.devicePub);
      assert.notEqual(issued.get(desk.hostId).at(-1).jti, claims.jti);
      assert.equal((await desk.pc.cmd('remoteStatus')).pairing.requests.length, 0);
      scenarios.push('reconnect with a fresh ticket and the same key');

      // A deploy: the host connection drops, and the updated worker forgets the view's route while the
      // shell is still reconnecting. The view must not read the drop as a passing token check.
      const authCheck = () => view.locator('html').evaluate(async () => {
        try { return (await fetch('/auth-check', { method: 'HEAD', cache: 'no-store' })).status; } catch { return 0; }
      });
      const deskLoader = page.frameLocator('#desk').locator('html');
      const beforeDrop = await view.locator('html').evaluate(() => location.href);
      ticketGate = Promise.withResolvers();
      authz.handle.closeTag('k:' + hostIdFor(Buffer.from(claims.devicePub, 'base64url')), 1013, 'deploy');
      await until(async () => await authCheck() === 503, 'held route reports the host as away');
      // Keep the view's own socket retries from asking again after reconnection. The request made
      // while reconnecting must be enough. The view document, and this patch, end with the rebind.
      await view.locator('html').evaluate(() => {
        const post = ServiceWorker.prototype.postMessage;
        ServiceWorker.prototype.postMessage = function (data, ...rest) {
          if (data?.type !== 'ws') return post.call(this, data, ...rest);
        };
      });
      await deskLoader.evaluate(async () => {
        const worker = (await navigator.serviceWorker.ready).active;
        const streams = new MessageChannel();
        const reply = new MessageChannel();
        await new Promise(resolve => {
          reply.port1.onmessage = resolve;
          worker.postMessage({ type: 'bind', host: 'restarted-worker' }, [streams.port2, reply.port2]);
        });
      });
      assert.equal(await authCheck(), 503, 'a lost route reports the host as away and asks for recovery');
      ticketGate.resolve();
      ticketGate = null;
      await state(desk.name, 'ready', 3);
      await until(async () => await view.locator('html').evaluate(() => location.href).catch(() => beforeDrop) !== beforeDrop,
        'loader binds the view again after reconnection');
      await view.locator('#sidebar').waitFor({ state: 'visible', timeout: 30_000 });
      await until(async () => await authCheck() === 204, 'rebound view reaches the host');
      scenarios.push('recovery requested while reconnecting after the worker lost the route');

      const atRevocation = issued.get(desk.hostId).length;
      await desk.pc.cmd('remoteRevoke', { id: desk.deviceId });
      await state(desk.name, 'stopped');
      assert.equal(await page.evaluate(() => window.events.desk.at(-1).reason), 'revoked');
      assert.equal(issued.get(desk.hostId).length, atRevocation);
      const loaderFrame = page.frameLocator('#desk').locator('html');
      await until(async () => (await loaderFrame.evaluate(bundleCacheNames)).length === 0, 'revoked host cache removed');
      assert.ok([403, 502, 503].includes(await view.locator('html').evaluate(async () => (await fetch('/auth-check')).status)));
      assert.equal((await second.locator('html').evaluate(async () => (await fetch('/auth-check')).status)), 204);
      assert.deepEqual(await second.locator('html').evaluate(bundleCacheNames), cloudCaches);
      assert.ok((await desk.pc.cmd('remoteStatus')).revoked.some(device => device.key === claims.devicePub && device.platform === 'browser'));
      await page.evaluate(value => window.mount(value), { ...options(desk), name: 'desk-revoked' });
      await state('desk-revoked', 'stopped');
      assert.equal(await page.evaluate(() => window.events['desk-revoked'].at(-1).reason), 'revoked');
      assert.equal(issued.get(desk.hostId).length, atRevocation + 1);
      assert.equal(issued.get(desk.hostId).at(-1).devicePub, claims.devicePub);
      scenarios.push('revocation cuts one host without affecting the other');
      const removed = await page.evaluate(async hostOrigin => {
        const cleared = await window.mounts.cloud.close({ invalidate: true });
        const probe = document.createElement('iframe');
        probe.id = 'cloud-cache-probe';
        probe.src = hostOrigin + '/_pleiad-remote/loader';
        document.getElementById('cloud').replaceWith(probe);
        return cleared;
      }, cloud.hostOrigin);
      assert.equal(removed, true);
      const cleared = page.frameLocator('#cloud-cache-probe').locator('html');
      await until(async () => cleared.evaluate(async html => html.ownerDocument.location.protocol !== 'about:' &&
        (await caches.keys()).every(name => !name.startsWith('pleiad-static-bundle-v1:'))), 'logout cache removed');
      scenarios.push('scoped permission change and logout delete saved bundles');
      // The next browser uses the same hosts and checks for a settings change and the original conversations.
      await desk.pc.cmd('invoke', { op: 'settings.set', args: { key: 'confirmAgentSites', value: false } });
      for (const sessionId of [task.sessionId, orgSession, secondOrg.result.sessionId]) {
        await desk.pc.cmd('deleteSession', { sessionId });
      }
      assert.deepEqual(errors, []);
      console.log(engine + ' ' + browser.version() + ' PASS: ' + scenarios.length + ' scenarios (' + scenarios.join(', ') + ')');
    } finally { await browser.close(); }
  }
} finally {
  for (const stop of stops.reverse()) await stop();
  assert.deepEqual(await waitForTestHolders(), []);
  await rm(scratch, { recursive: true, force: true });
}

function optionsForDownload({ sessionId, name }) { return { sessionId, name }; }
