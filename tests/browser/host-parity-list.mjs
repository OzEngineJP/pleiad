import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'pleiad-sidebar-'));
const desktop = await startDesktopHosts(dir);
let fixture, browser;
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep, prefs: { rowsNoticeShown: ['relay'] } },
    remoteOptions: [{ join: desktop.join, prefs: { rowsNoticeShown: ['relay'] } }] });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  const rows = [];
  for (const side of ['local', 'remote']) {
    const { client, cwd } = fixture[side];
    const { sessionId } = await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:sample' });
    await client.cmd('setTitle', { sessionId, title: side });
    rows.push({ side, sessionId });
  }
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  for (const { side, sessionId } of rows) {
    const attr = side === 'local' ? 'data-session' : 'data-remote-session';
    const row = page.locator('#groups .row[' + attr + '="' + sessionId + '"]');
    await row.click({ button: 'right' });
    const item = name => page.locator('[role^=menuitem]').filter({ hasText: name });
    await item(/変更の記録/).waitFor();
    for (const label of [/会話を圧縮/, /自動圧縮/, /末尾から分岐/, /承認モード/, /モデル/, /エフォート/, /セッションを削除/]) {
      assert.equal(await item(label).count(), 1, side + ' ' + label);
    }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, side + '.png') });
    const mark = fixture.proxy.mark();
    await item(/変更の記録/).click();
    await page.getByRole('dialog').filter({ hasText: '変更の記録' }).waitFor();
    const calls = fixture.proxy.since(mark);
    for (const key of ['local', 'remote']) {
      assert.equal(calls[key].some(c => c.command === 'sessionChanges' && c.args.sessionId === sessionId), side === key);
    }
    await page.keyboard.press('Escape');
  }
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true });
}
