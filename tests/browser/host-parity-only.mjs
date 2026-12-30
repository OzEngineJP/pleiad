import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { createShots } from '../../core/computer-use/shots.mjs';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startServer } from '../lib/server.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'pleiad-chat-hosts-'));
let desktop, fixture, browser;
try {
  desktop = await startDesktopHosts(root);
  const home = path.join(root, 'home');
  await mkdir(home);
  const docs = new Map();
  function start(config) {
    const data = openWorkspaceData(config.dataDir);
    try {
      const doc = data.createPage({ title: 'Test page' });
      data.editBlocks({ id: doc.id, ifRevision: doc.revision, edits: [{ type: 'insert', block: {
        type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: doc.id + ' page body' }],
      } }] });
      docs.set(config.dataDir, doc);
    } finally { data.close(); }
    return startServer(config);
  }
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, start },
    remoteOptions: [{ start, prefs: { rowsNoticeShown: ['relay'] }, join: desktop.join, env: { HOME: home, USERPROFILE: home } }] });
  const { local, remote, proxy } = fixture;
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  async function seed(host) {
    await page.setContent('<h1>Test capture ' + (host === local ? 'A' : 'B') + '</h1>');
    const shot = await createShots(host).save(null, await page.locator('h1').screenshot({ type: 'jpeg' }));
    const url = '/computer-shot/' + shot + '.jpg';
    const title = host.name + ' capture';
    const doc = docs.get(host.dataDir);
    const steps = [{ tool: 'mcp__pleiad_computer__screenshot', input: { title }, result: title,
      images: [{ url, shot, width: 1, height: 1 }], computer: { tool: 'screenshot', state: 'ok', title, shot } },
    { text: '[' + title + '](#pleiad/pages/' + doc.id + ')' }];
    const { sessionId } = await host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: 'steps:' + JSON.stringify({ steps }) });
    return { sessionId, url, doc };
  }
  const a = await seed(local), b = await seed(remote);
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  const folder = page.locator('#attachPop [data-key="folder"]');
  for (const [row, capture, calls] of [
    [`#groups .row[data-session="${a.sessionId}"]`, a, proxy.calls.httpLocal],
    [`[data-remote-session="${b.sessionId}"][data-host="${remote.hostId}"]`, b, proxy.calls.httpRemote],
  ]) {
    await page.locator(row).click();
    const thumb = page.locator('#thread .tc-shot img');
    await page.waitForFunction(() => document.querySelector('#thread .tc-shot img')?.naturalWidth);
    await thumb.click();
    await page.locator('.tc-shot-dlg img').evaluate(img => img.decode());
    assert.ok(calls.some(call => call.path.startsWith(capture.url)));
    await page.keyboard.press('Escape');
    if (capture === b) {
      await page.locator('#thread a[href*="' + b.doc.id + '"]').last().click();
      await page.locator('.present-preview-dialog').getByText(b.doc.id + ' page body').waitFor();
      await page.keyboard.press('Escape');
    }
    await page.locator('#attach').click();
    await page.locator('#attachPop [data-key="files"]').waitFor();
    assert.equal(await folder.count(), Number(capture === b));
    if (capture === a) await page.keyboard.press('Escape');
  }
  assert.ok(!proxy.calls.httpLocal.some(call => call.path.startsWith(b.url)));
  const dir = path.join(root, 'sample');
  await mkdir(dir);
  await writeFile(path.join(dir, 'note.txt'), 'example');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), folder.click()]);
  await picker.setFiles(dir);
  await page.locator('#attachPop .fu-go .btn-primary').click();
  await page.locator('#attachPop .fu-done').waitFor();
  const upload = proxy.calls.remote.find(c => c.command === 'uploadStart');
  assert.ok(proxy.calls.remote.some(c => c.command === 'setTurnSettings' && c.args.sessionId === b.sessionId && c.args.cwd === upload.args.dest));
  assert.equal(await readFile(path.join(upload.args.dest, 'note.txt'), 'utf8'), 'example');
  assert.ok(!proxy.calls.local.some(c => c.command.startsWith('upload')));
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
