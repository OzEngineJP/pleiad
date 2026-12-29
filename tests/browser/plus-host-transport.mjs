import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { startPlusBrowser } from '../lib/plus-browser-fixture.mjs';

test('the Plus browser base connects to a cloud host and opens a real PC as a peer', { timeout: 120_000 }, async t => {
  const { app, browser, cloud, pc, tenant, sessionId, until } = await startPlusBrowser(t);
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
