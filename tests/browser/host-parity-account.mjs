// 同じ入力欄とメニューを 2 台で操作し、別の登録名・使用率と次のターンの保存先を確かめる。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { claudeAccountServerEnv, seedClaudeAccount } from '../lib/claude-account-seed.mjs';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'pleiad-parity-account-'));
const shots = process.env.PLEIAD_PARITY_SHOTS;
async function options(join, usedPercent) {
  const file = path.join(temp, String(usedPercent));
  await writeFile(file, JSON.stringify({ windows: [{ label: 'Week', usedPercent, minutes: 10080 }] }));
  return { join, prefs: { rowsNoticeShown: ['relay'] }, env: {
    ...await claudeAccountServerEnv(file + '-cli'), PLEIAD_FAKE_QUOTA: file,
  } };
}

let desktop, fixture, browser, page;
try {
  desktop = await startDesktopHosts(temp);
  fixture = await startMultiHostScreenFixture({
    localOptions: await options(desktop.keep, 23), remoteOptions: [await options(desktop.join, 76)],
  });
  const pairs = [];
  for (const [host, side, percent] of [[fixture.local, 'A', '23%'], [fixture.remote, 'B', '76%']]) {
    const name = '登録 ' + side;
    const id = await seedClaudeAccount(host.dataDir, name);
    const { sessionId } = await host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: 'echo:chat ' + side });
    pairs.push({ host, name, id, side, percent, sessionId });
  }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const wide = { width: 1280, height: 800 };
  page = await browser.newPage({ viewport: wide, locale: 'ja-JP' });
  page.setDefaultTimeout(10000); // wait: 2 台の読み込みと描画の上限
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' }); };
  const menu = text => page.locator('[role^=menuitem]:visible').filter({ hasText: text });
  const escape = () => page.keyboard.press('Escape');
  async function picker(at, suffix) {
    await page.locator('#usageChip').filter({ hasText: at.percent }).waitFor();
    await page.locator('#modelChip').click();
    await page.locator('#modelPop [data-key="nav:conn"]').click();
    const pop = page.locator('#modelPop');
    const choice = pop.getByText(at.name, { exact: true }).first();
    await choice.waitFor();
    assert.ok(!(await pop.innerText()).includes(pairs.find(p => p !== at).name));
    await shot(at.side + suffix);
    return choice;
  }
  for (const at of pairs) {
    const { host, side, sessionId, id, name, percent } = at;
    const row = page.locator(side === 'A' ? '#groups .row[data-session="' + sessionId + '"]'
      : '[data-remote-session="' + sessionId + '"][data-host="' + host.hostId + '"]').first();
    await row.click();
    await page.locator('#thread').getByText('chat ' + side).first().waitFor();
    await page.locator('#usageChip').filter({ hasText: percent }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#sessionMore').click();
    await menu('使用量').click();
    await page.locator('.usage-sheet').filter({ hasText: percent }).waitFor();
    await shot(side + '-usage');
    await escape();
    await page.setViewportSize(wide);
    await (await picker(at, '-picker')).click();
    const verify = async expected => {
      const end = Date.now() + 10000; // wait: 次のターンの予約がサーバーに届くまで
      do {
        const rows = await host.client.cmd('listSessions');
        if ((rows.find(s => s.id === sessionId)?.nextSettings?.account ?? '') === expected) return;
        await new Promise(resolve => setTimeout(resolve, 100)); // wait: 保存の反映を確認する間隔
      } while (Date.now() < end);
      assert.fail(side + ' の予約が違う');
    };
    await verify(id);
    await page.locator('#modelChip').filter({ hasText: name }).waitFor();
    await escape();
    await row.click({ button: 'right' });
    await menu('接続先').hover();
    await page.getByRole('menuitemradio', { name }).and(page.locator('[aria-checked="true"]')).waitFor();
    await shot(side + '-menu');
    await page.getByRole('menuitemradio', { name: 'CLI のログイン' }).click();
    await verify('');
  }
  await page.locator('#groups .row[data-session="' + pairs[0].sessionId + '"]').click();
  await page.locator('#thread').getByText('chat A').first().waitFor();
  await page.locator('#newSession').click();
  for (const at of pairs) {
    if (at.side === 'B') {
      await page.locator('#cwdChip').click();
      await page.locator('#cwdPop .host-picker-summary').click();
      await page.locator('#cwdPop .host-picker-option input[value="' + at.host.hostId + '"]').check();
      await escape();
      if (await page.locator('#cwdPop').isVisible()) await page.locator('#cwdChip').click();
    }
    await (await picker(at, '-draft')).click();
    await escape();
    await page.locator('#modelChip').filter({ hasText: at.name }).waitFor();
    if (at.side === 'B') {
      await page.locator('#prompt').fill('echo:draft B');
      await page.locator('#send').click();
      await page.locator('#thread').getByText('draft B', { exact: true }).waitFor();
      const rows = await at.host.client.cmd('listSessions');
      assert.ok(rows.some(row => row.id !== at.sessionId && row.claudeAccount === at.id));
    }
  }
  assert.deepEqual(errors, []);
  console.log('ok 47 接続先と使用量');
} catch (error) {
  if (shots && page) await page.screenshot({ path: path.join(shots, 'failure.png') });
  throw error;
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
