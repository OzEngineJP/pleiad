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
  await page.addInitScript(multiHostInitScript(fixture) + `
    window.notices = [];
    window.plyDesktop.notifyCompletion = notice => { window.notices.push(notice); };
    window.plyDesktop.onNotificationClick = listener => { window.clickNotice = listener; };
  `);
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

  // 同じ番号の会話を手元で見ている。別の PC の出来事だけが一度ずつ届く。
  const events = [
    { type: 'completionReady', completedAt: 10 },
    { type: 'permission', id: 'ask', notifyReply: true },
    { type: 'completionReady', completedAt: 20, outcome: 'error' },
    { type: 'loginExpired', login: { backend: 'claude', account: 'one', stopped: 1, at: 30 } },
  ];
  for (const event of events) {
    if (event.type !== 'loginExpired') fixture.proxy.emitEvent('local', { ...event, sessionId: sharedId });
    for (let i = 0; i < 2; i++) fixture.proxy.emitEvent(remote.hostId, { ...event, sessionId: event.type === 'loginExpired' ? null : sharedId });
  }
  await page.waitForFunction(() => window.notices.length >= 4);
  const notices = await page.evaluate(() => window.notices);
  assert.deepEqual(notices.map(n => [n.hostId, n.kind ?? 'done', n.sessionId]), [
    [remote.hostId, 'done', sharedId], [remote.hostId, 'reply', sharedId], [remote.hostId, 'failed', sharedId],
    [remote.hostId, 'failed', 'settings:conn:claude:one'],
  ]);
  for (const notice of notices.slice(0, 3)) {
    assert.ok(notice.body.includes(remote.name));
    await page.evaluate(n => window.clickNotice(n.sessionId, n.hostId), notice);
    await expectHost(remote);
    await first.click();
    await expectHost(local);
  }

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
  await page.evaluate(n => window.clickNotice(n.sessionId, n.hostId), notices[3]);
  await page.locator('.settings-host.away').getByText(remote.name, { exact: false }).first().waitFor();
  assert.ok(page.url().endsWith('/host/' + remote.hostId + '/connections/agents/claude/account/one'));
  await page.evaluate(id => window.clickNotice('settings:remote', id), remote.hostId);
  await page.locator('.settings-lane [data-page="remote"]').waitFor({ state: 'attached' });
  assert.ok(page.url().endsWith('/host/' + remote.hostId + '/remote/allow'));
  await page.evaluate(() => window.clickNotice('settings:conn:claude:one'));
  await page.locator('.nlist').waitFor();
  assert.equal(await page.evaluate(() => window.notices.length), 4);
  const { items } = await remote.client.cmd('invoke', { op: 'notifications.list', args: {} });
  const device = items.find(n => n.target?.settings === 'remote');
  await page.locator(`.nlist [data-n="${device.id}"]`).click();
  await page.locator('.settings-lane [data-page="remote"]').waitFor({ state: 'attached' });
  assert.ok(page.url().endsWith('/host/' + remote.hostId + '/remote/allow'));
  await page.goBack();
  await page.locator('.nlist').waitFor();
  const inbox = page.url();
  await page.evaluate(n => {
    window.revokeHost(n.hostId);
    window.clickNotice(n.sessionId, n.hostId);
  }, notices[3]);
  await page.locator('.file-toast-text').filter({ hasText: '通知の行き先を開けませんでした' }).waitFor();
  assert.equal(page.url(), inbox);
  console.log('通知から会話を開く・同じ番号の会話に戻る／進む OK');
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
