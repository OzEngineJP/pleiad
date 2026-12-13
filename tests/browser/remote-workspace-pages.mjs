import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { createRelay } from '../../relay/server.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-remote-workspace-pages-'));
const shots = process.env.PLEIAD_TEST_REMOTE_WORKSPACE_SHOTS;
const enrollSecret = randomBytes(32).toString('base64url');
const relay = createRelay({ enrollSecret, trustProxy: false, logger: () => {} });
const jsonPost = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
let server, admin, browser;
const devices = [];
try {
  const { port } = await relay.listen(0, '127.0.0.1');
  server = await startPlusHost({ dataDir: path.join(dir, 'host'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'en' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(dir, 'plus') });
  const title = 'Remote release notes';
  const body = 'Pages are available on the paired phone.';
  plus.withStore(store => {
    const page = store.createPage({ title });
    store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', block: {
      type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: body }],
    } }] });
  });
  admin = await open(server);
  await admin.cmd('authLogin', { backend: 'fake' });
  await admin.cmd('completeSetup', { backend: 'fake', cwd: dir });
  const mark = admin.mark();
  await admin.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true, hostName: 'PC' });
  await admin.waitFor(event => event.type === 'remoteStatus' && event.status.connection.state === 'connected', { from: mark, ms: 10000 });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await mkdir(shots, { recursive: true });
  for (const platform of ['android', 'ios']) {
    const device = createRemoteDevice({ dir: path.join(dir, platform), platform, name: platform });
    devices.push(device);
    const offer = await admin.cmd('remotePairingStart');
    const from = admin.mark();
    const pairing = device.pair(offer.payload);
    pairing.catch(() => {});
    const request = await admin.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from, ms: 10000 });
    await admin.cmd('remotePairingApprove', { id: request.request.id });
    const { hostId } = await pairing;
    const proxy = await device.open(hostId);
    const api = new URL(proxy.url);
    api.pathname = '/workspace-data/listPages';
    assert.equal((await fetch(api, jsonPost)).status, 401, 'query token cannot authorize workspace writes');
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, locale: 'en-US' });
    try {
      await context.addInitScript(hostId => {
        window.plyRemote = { hostId, shell: 'mobile', hostName: 'PC' };
        localStorage.setItem('pleiad-lang', 'en');
      }, hostId);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(proxy.url);
      await page.locator('html.remote-mobile').waitFor({ state: 'attached' });
      await page.locator('#facePages').waitFor({ state: 'attached' });
      const probe = await page.evaluate(async init => (await fetch('/workspace-data/listPages', init)).status, jsonPost);
      assert.equal(probe, 200, platform + ' page list');
      const workspaces = await page.evaluate(async init => await (await fetch('/workspace-data/workspaces', init)).json(), jsonPost);
      assert.equal(workspaces.current, plus.state.tenantId, platform + ' current workspace');
      assert.ok(workspaces.items?.length >= 1, platform + ' workspace list');
      assert.equal((await context.request.fetch(new URL('/workspace-data/listPages', api).href, {
        ...jsonPost, headers: { ...jsonPost.headers, origin: 'https://other.example' }, data: '{}',
      })).status(), 403, 'foreign origin cannot use the paired cookie for writes');
      assert.equal(await page.evaluate(async init => (await fetch('/', init)).status, jsonPost), 405);
      await page.locator('#openSidebar').click();
      await page.locator('.workspace-trigger').waitFor();
      await page.locator('#facePages').click();
      await page.getByRole('treeitem', { name: title, exact: true }).locator('> .wp-tree-row').click();
      await page.locator('.wp-blocks').getByText(body, { exact: true }).waitFor();
      if (shots) await page.screenshot({ path: path.join(shots, platform + '-360.png'), animations: 'disabled' });
      console.log(platform + ': Pages rail, list and body at 360px');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  for (const device of devices) await device.closeAll();
  admin?.close();
  await server?.stop();
  await relay.close();
  await rm(dir, { recursive: true, force: true });
}
