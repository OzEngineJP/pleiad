import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { createIdTokenVerifier } from '../../core/plus/verify.mjs';
import { createRelay } from '../../relay/server.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { ROOT, startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const webDir = process.env.PLEIAD_APP_WEB_DIR;
const plusRoot = process.env.PLEIAD_PLUS_ROOT;
const runBrowser = webDir && plusRoot && process.env.PLEIAD_APP_WORKSPACE_E2E === '1';
const runUI = process.env.PLEIAD_PLUS_CHAT_UI_E2E === '1';
const uid = 'user-1';
const tenant = { id: '10000000-0000-0000-0000-000000000001', kind: 'personal', own: true, name: 'Personal', role: 'owner', pcAllowed: true };
const importPlus = file => import(pathToFileURL(path.join(plusRoot, 'services', file)).href);

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function until(read, label) {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

test('a Plus fixed release exchanges chat commands with a real OSS PC', {
  skip: runBrowser ? false : 'Set PLEIAD_APP_WORKSPACE_E2E=1, PLEIAD_APP_WEB_DIR, and PLEIAD_PLUS_ROOT',
  timeout: 120_000,
}, async t => {
  const [
    { createServer }, { loadBrowserConfig }, { ticketSignerFor }, { createAuthz },
    { closeHttpServer, fakeVerifyIdToken, makeConfig, openMemory, silentLog, stubPayment }, { stubFirebase },
  ] = await Promise.all([
    importPlus('api/src/server.mjs'), importPlus('api/src/browser-config.mjs'), importPlus('api/src/tickets.mjs'),
    importPlus('relay/authz/account-authz.mjs'), importPlus('api/test/helpers.mjs'), importPlus('api/test/browser/shell-fixture/harness.mjs'),
  ]);
  const scratch = path.join(ROOT, 'temporary', 'plus-ux', 'impl');
  await mkdir(scratch, { recursive: true });
  const fixture = await mkdtemp(path.join(scratch, 'host-transport-e2e-'));
  const stops = [];
  t.after(async () => {
    try {
      for (const stop of stops.reverse()) await stop();
    } finally {
      if (path.dirname(fixture) !== scratch) throw new Error('Unexpected fixture directory');
      await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  const probe = httpServer();
  const port = await listen(probe);
  await closeHttpServer(probe);
  const app = 'http://app.localhost:' + port;
  const account = 'http://account.localhost:' + port;
  const releases = path.join(fixture, 'releases');
  const idToken = 'fixture.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 1800 })).toString('base64url') + '.fixture';
  const { store } = openMemory();
  await store.set('accounts/' + uid, { uid, email: 'remote@example.test', status: 'plus' });
  let pcHost, pcPlus, verifier;
  const grants = new Map();
  const canUsePc = scope => scope.uid === uid && scope.tenantId === tenant.id && scope.hostId === pcHost?.id;
  store.tenants = {
    register() {},
    list(identity) { return identity.uid === uid ? [tenant] : []; },
    canUsePc,
    issueBrowserRelayGrant(grant) {
      if (!canUsePc(grant)) return false;
      grants.set(grant.jti, grant);
      return tenant.kind;
    },
    consumeBrowserRelayGrant({ jti, uid, hostId, now }) {
      const grant = grants.get(jti);
      if (!grant || !canUsePc(grant) || grant.uid !== uid || grant.hostId !== hostId || grant.exp * 1000 <= now) return false;
      grants.delete(jti);
      return true;
    },
  };
  const config = makeConfig({
    accountBaseUrl: account, browserOrigins: [app],
    browser: loadBrowserConfig({
      BROWSER_APP_ORIGIN: app, BROWSER_HOST_ORIGIN_TEMPLATE: 'http://{hostId}.hosts.localhost:' + port,
      BROWSER_APP_RELEASE_DIRECTORY: releases,
    }, account, ''),
  });
  const apiDeps = { config, store, verifyIdToken: fakeVerifyIdToken({ [idToken]: { uid, email: 'remote@example.test' } }),
    paymentProvider: stubPayment(), log: silentLog() };
  const internal = createServer({ ...apiDeps, scope: 'internal' });
  const internalPort = await listen(internal);
  stops.push(() => closeHttpServer(internal));
  const { browserUpgrade } = createAuthz({ env: {
    AUTH_MODE: 'emulator', PLUS_FIREBASE_PROJECT_ID: config.tokenProjectId, PLUS_BROWSER_ORIGINS: app,
    PLUS_API_INTERNAL_URL: 'http://127.0.0.1:' + internalPort, RELAY_ADMIN_TOKEN: config.relayAdminToken,
  } });
  const hostAuthz = createPlusRelayAuthz({
    verify: token => (verifier ??= createIdTokenVerifier({ jwksUrl: pcPlus.jwksUrl, projectId: () => config.tokenProjectId })).verify(token),
    isBound: (owner, id) => pcPlus.state.hosts[id]?.uid === owner,
    keysUrl: () => pcPlus.ticketKeysUrl,
  });
  const relay = createRelay({ enrollSecret: randomBytes(32).toString('base64url'), trustProxy: false,
    authz: { ...hostAuthz, browserUpgrade }, logger() {} });
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  stops.push(() => relay.close());
  config.publicRelayUrl = 'ws://127.0.0.1:' + relayPort;
  const api = createServer({ ...apiDeps, scope: 'public',
    browserHosts: { list: identity => identity.uid === uid && pcHost ? [pcHost] : [] } });
  await listen(api, port);
  stops.push(() => closeHttpServer(api));

  pcPlus = await startFakePlus({ relayUrl: 'http://127.0.0.1:' + relayPort });
  stops.push(() => pcPlus.close());
  // The desktop fixture issues host tickets. Trust the real browser API's
  // public signing key there as well, so the OSS host can verify admission.
  const { keys } = await fetch(pcPlus.ticketKeysUrl).then(response => response.json());
  keys.push(...ticketSignerFor(config).keysDocument().keys);
  pcPlus.route('GET', '/.well-known/pleiad-keys', (_req, res) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys })));
  pcPlus.state.accounts[uid] = { uid, status: 'plus', plan: { id: 'plus' },
    limits: { hosts: 4, devicesPerHost: 16 }, sync: { enabled: false } };
  const capture = path.join(fixture, 'external.log');
  const folder = path.join(fixture, 'work');
  await mkdir(folder);
  const host = await startServer({ dataDir: path.join(fixture, 'data'),
    entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
    // The PC language decides the screen language (the entry reloads when the PC reports a language other than
    // the one it rendered). The page below pins 'en' on every load, so pin the PC to 'en' too instead of the OS locale.
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'en', PLEIAD_PLUS_API: pcPlus.url, PLUS_EXTERNAL_CAPTURE: capture,
      PLEIAD_REMOTE_BROWSER_ORIGIN: app },
  });
  stops.push(() => host.stop());
  const pc = await open(host);
  stops.push(() => pc.close());
  await pc.cmd('plusLogin');
  const login = await until(async () => (await readFile(capture, 'utf8').catch(() => '')).trim(), 'desktop sign-in URL');
  assert.ok((await fetch(login)).ok);
  await until(async () => (await pc.cmd('plusStatus')).signedIn, 'desktop sign-in');
  await pc.cmd('setRemoteSettings', { enabled: true, plusConnect: true, hostName: 'Fixture PC' });
  const { hostId } = await until(async () => {
    const status = await pc.cmd('remoteStatus');
    return status.links.plus.state === 'connected' && status;
  }, 'PC relay connection');
  pcHost = { id: hostId, publicKey: pcPlus.state.hosts[hostId].publicKey, name: 'Fixture PC', kind: 'pc', status: 'ready' };
  await pc.cmd('authLogin', { backend: 'fake' });
  await pc.cmd('completeSetup', { backend: 'fake' });
  const { sessionId } = await pc.cmd('newSession', { backend: 'fake', cwd: folder });

  const run = async (...args) => (await promisify(execFile)(process.execPath, [
    path.join(plusRoot, 'services', 'api', 'scripts', 'app-release.mjs'), ...args,
  ])).stdout.trim();
  const bundled = path.join(fixture, 'web');
  const settings = path.join(fixture, 'settings.json');
  await cp(path.resolve(webDir), bundled, { recursive: true });
  await promisify(execFile)(process.execPath, [path.join(plusRoot, 'services', 'api', 'scripts', 'settings-bundle.mjs'), bundled, settings]);
  const release = await run('build', bundled, releases, 'c'.repeat(40), settings);
  const policy = path.join(fixture, 'policy.json');
  await writeFile(policy, JSON.stringify({ schema: 1, release, userIds: [uid], workspaceIds: [] }));
  await run('rollout', releases, policy);

  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  stops.push(() => browser.close());
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => localStorage.setItem('pleiad-lang', 'en'));
  await stubFirebase(context, idToken, undefined, true);
  const page = await context.newPage();
  const appUrl = app + '/?workspace=' + tenant.id;
  const metadata = 'meta[name="pleiad-plus-startup"]';
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(appUrl);
  await page.locator(metadata).waitFor({ state: 'attached' });
  await page.evaluate(async metadata => {
    const startup = new URL(document.querySelector(metadata).content, location.href);
    const { createClientTransport } = await import(new URL('./transport.mjs', startup));
    const { plusBrowser, plusHost, requestHost } = createClientTransport({ protocolVersion: 4, message: key => key });
    window.fixture = { plusHost, requestHost };
    // 画面と同じく、入口（web/plus-entrance.mjs）がログインを確かめてから通常の読み込みを始める
    await plusBrowser.loadSession({ quiet: true });
    plusBrowser.admitSession();
    void plusHost.connect();
  }, metadata);
  const waitForState = async state => {
    try {
      await page.waitForFunction(state => window.fixture.plusHost.status.state === state, state);
    } catch (error) {
      const status = await page.evaluate(() => {
        const { state, reason, httpStatus } = window.fixture.plusHost.status;
        return { state, reason, httpStatus };
      });
      throw new Error('Expected ' + state + ', received ' + JSON.stringify(status), { cause: error });
    }
  };
  await waitForState('approval-required');
  await page.evaluate(() => window.fixture.plusHost.approve());
  await waitForState('approval-waiting');
  const pairing = await until(async () => (await pc.cmd('remoteStatus')).pairing.requests[0], 'PC approval');
  assert.equal(pairing.code, await page.evaluate(() => window.fixture.plusHost.status.code));
  await pc.cmd('remotePairingApprove', { id: pairing.id });
  await waitForState('ready');

  assert.equal(await page.evaluate(() => {
    const { plusHost } = window.fixture;
    try { plusHost.openChatVoiceSocket(); return false; } catch { return !plusHost.chatVoiceSignal; }
  }), true, 'PC fallback does not grant cloud voice');

  const command = (name, args, options) => page.evaluate(({ name, args, options }) =>
    window.fixture.requestHost(name, args, { timeoutMs: 20_000, ...options }), { name, args, options });
  const listed = await command('listSessions', {});
  assert.ok(listed.some(row => row.id === sessionId), 'PC conversation appears in the browser');
  const history = await command('loadSession', { sessionId }, { bulk: true });
  assert.deepEqual(history, await pc.cmd('loadSession', { sessionId }), 'Browser reads conversation history from the PC');
  const prompt = 'Message sent from the fixed Plus release';
  await command('sendMessage', { sessionId, messageId: randomUUID(), prompt });
  await until(async () => JSON.stringify(await command('loadSession', { sessionId }, { bulk: true })).includes(prompt),
    'browser message in host history');
  assert.deepEqual(await page.evaluate(() => window.fixture.plusHost.clearHostCaches()), []);
  assert.deepEqual(errors, []);

  await t.test('Chats opens the existing conversation and sends from the integrated UI', {
    skip: runUI ? false : 'Enable PLEIAD_PLUS_CHAT_UI_E2E=1 after wiring the React entry',
  }, async () => {
    await page.goto(appUrl);
    await page.locator('#faceChats').click();
    assert.equal(new URL(page.url()).pathname, '/');
    await page.locator(`#groups [data-session="${sessionId}"]`).click();
    // The fake backend echoes every prompt as the assistant reply, so each text appears twice in the thread.
    // Pin the user's own message so the locator stays unambiguous (strict mode).
    await page.locator('#thread .m.user').getByText(prompt, { exact: true }).waitFor();
    const reply = 'Message sent through the integrated chat composer';
    await page.locator('#prompt').fill(reply);
    await page.locator('#send').click();
    await page.locator('#thread .m.user').getByText(reply, { exact: true }).waitFor();
    await until(async () => JSON.stringify(await pc.cmd('loadSession', { sessionId })).includes(reply), 'composer message saved on PC');
    assert.equal(new URL(page.url()).pathname, '/');
    assert.deepEqual(errors, []);
  });
});
