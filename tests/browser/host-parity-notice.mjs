import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-notice-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({
    localOptions: { join: desktop.keep },
    remoteOptions: [{ join: desktop.join, prefs: { rowsNoticeShown: ['relay'] } }],
  });
  const { local, remote, sharedId } = fixture;
  for (const host of [local, remote]) {
    await host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: 'echo:notice-' + host.name });
  }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.setDefaultTimeout(20000); // wait: 2 台の起動・一覧と履歴の読み込み
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  await page.locator('#faceChats').click();
  const first = page.locator(`#groups .row[data-session="${sharedId}"]`);
  const second = page.locator(`[data-remote-session="${sharedId}"][data-host="${remote.hostId}"]`);
  const expectHost = host => page.locator('#thread').getByText(host.name + ' shared conversation').first().waitFor();
  await second.waitFor();
  await first.click();
  await expectHost(local);
  await second.click();
  await expectHost(remote);
  await first.click();
  await expectHost(local);
  await page.goBack();
  await expectHost(remote);
  await page.goForward();
  await expectHost(local);

  await page.locator('#faceNotifications').click();
  await page.locator('.nlist').waitFor();
  for (const host of [local, remote]) {
    const { items } = await host.client.cmd('invoke', { op: 'notifications.list', args: {} });
    const { id } = items.find(n => n.kind === 'done');
    const row = page.locator(`.nlist [data-n="${id}"]`);
    await row.waitFor();
    assert.equal((await row.locator('.pl').innerText()).startsWith(remote.name + ' / '), host === remote);
    await row.click();
    await page.locator('#thread').getByText('notice-' + host.name).first().waitFor();
    if (process.env.PLEIAD_NOTICE_SHOTS) await page.screenshot({ path: path.join(process.env.PLEIAD_NOTICE_SHOTS, host.name + '.png') });
  }
  console.log('通知から会話を開く・同じ番号の会話に戻る／進む OK');
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
