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
  const invoke = (at, op, args) => at.client.cmd('invoke', { op, args });
  const { local, remote, sharedId } = fixture;
  const list = at => at.client.cmd('listSessions', {});
  const shared = async at => (await list(at)).find(row => row.id === sharedId);
  const items = name => page.locator('[role^=menuitem]').filter({ hasText: name });
  const rowB = page.locator('#groups [data-remote-session="' + sharedId + '"]');
  const eventually = async (label, check) => {
    for (let i = 0; i < 80; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(label);
  };
  const records = {};
  for (const at of [local, remote]) {
    await at.client.runTurn({ sessionId: sharedId, prompt: 'echo:sample' });
    const bot = await invoke(at, 'bots.create', { name: at.name + 'Owl', icon: '🦉', backend: 'fake', persona: 'sample' });
    const channel = await invoke(at, 'channels.create', { name: at.name + '-demo', members: [] });
    records[at.name] = { bot, channel };
  }
  for (const side of ['local', 'remote']) {
    const { client, cwd } = fixture[side];
    const { sessionId } = await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:sample' });
    await client.cmd('setTitle', { sessionId, title: side });
    rows.push({ side, sessionId });
  }
  // B の初回の一覧読み取りを失敗させ、再試行の返事を止めたまま右クリックする。
  await page.addInitScript(remoteToken => {
    let failed = false;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && new URL(this.url).searchParams.get('token') === remoteToken) {
        const frame = JSON.parse(data);
        const list = frame.command === 'listSessions' && frame.args.listed && !window.listReleased;
        if (list && failed) {
          window.releaseList = () => { window.listReleased = true; send.call(this, data); };
          return;
        }
        if (list || (frame.command === 'setStatus' && data.includes('reject-status'))) {
          if (list) failed = true;
          setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
            kind: 'response', id: frame.id, ok: false, error: list ? 'test-list-failed' : 'test-status-denied', code: 'DENIED',
          }) })), list ? 0 : 800);
          return;
        }
      }
      return send.call(this, data);
    };
  }, remote.server.token);
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  for (const { side, sessionId } of rows) {
    const attr = side === 'local' ? 'data-session' : 'data-remote-session';
    const row = page.locator('#groups .row[' + attr + '="' + sessionId + '"]');
    await row.click({ button: 'right' });
    if (side === 'remote') {
      await items(/^開く$/).waitFor();
      assert.equal(await items(/変更の記録/).count(), 0);
      await page.waitForFunction(() => window.releaseList != null);
      await page.evaluate(() => window.releaseList());
    }
    await items(/変更の記録/).waitFor();
    for (const label of [/会話を圧縮/, /自動圧縮/, /末尾から分岐/, /承認モード/, /モデル/, /エフォート/, /セッションを削除/]) {
      assert.equal(await items(label).count(), 1, side + ' ' + label);
    }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, side + '.png') });
    const mark = fixture.proxy.mark();
    await items(/変更の記録/).click();
    await page.getByRole('dialog').filter({ hasText: '変更の記録' }).waitFor();
    const calls = fixture.proxy.since(mark);
    for (const key of ['local', 'remote']) {
      assert.equal(calls[key].some(c => c.command === 'sessionChanges' && c.args.sessionId === sessionId), side === key);
    }
    await page.keyboard.press('Escape');
  }
  const before = await shared(local);
  const mark = fixture.proxy.mark();
  const choose = async (name, sub) => {
    await rowB.click({ button: 'right' });
    await items(name).click();
    if (sub) await items(sub).click();
  };
  const setStatus = async status => {
    await choose(/状態を変更/);
    const input = page.locator('[role=menu] input:visible').first();
    await input.fill(status);
    await input.press('Enter');
  };
  await choose(/承認モード/, /plan/);
  await eventually('mode', async () => (await shared(remote)).mode === 'plan');
  await choose(/モデル/, /Fast 2.1/);
  await eventually('model', async () => { const s = await shared(remote); return (s.nextSettings?.model ?? s.model) === 'fast'; });
  await setStatus('review');
  await eventually('status', async () => (await shared(remote)).status === 'review');
  const statusRow = status => page.locator('#groups section.grp').filter({ has: page.locator('.status-head .grp-name', { hasText: status }) })
    .locator('[data-remote-session="' + sharedId + '"]');
  await setStatus('reject-status');
  await statusRow('reject-status').waitFor();
  await page.getByText(/test-status-denied/).first().waitFor();
  await statusRow('review').waitFor();
  assert.equal((await shared(remote)).status, 'review');
  await choose(/状態を変更/, /状態なしにする/);
  await eventually('clear', async () => !(await shared(remote)).status);
  await choose(/会話を圧縮/);
  const compact = async at => (await at.client.cmd('loadSession', { sessionId: sharedId })).compactions;
  await eventually('compact', async () => (await compact(remote)).some(c => c.phase === 'complete'));
  assert.equal((await compact(local)).length, 0);
  await choose(/末尾から分岐/);
  const branch = async at => (await list(at)).find(row => row.parent?.sessionId === sharedId);
  await eventually('fork', () => branch(remote));
  await page.locator('#groups .fam-root[data-remote-session="' + sharedId + '"]').waitFor();
  await choose(/グループを解除/);
  await eventually('ungroup', async () => (await branch(remote)).ungrouped);
  await choose(/枝をまとめる/);
  await eventually('group', async () => !(await branch(remote)).ungrouped);
  await choose(/セッションを削除/, /削除する/);
  await eventually('delete', async () => !await shared(remote));
  assert.deepEqual(await shared(local), before);
  assert.equal(await branch(local), undefined);
  await page.locator('#faceChannels').click();
  const { channel, bot } = records[remote.name];
  const manage = async (name, action, remove = false) => {
    const row = page.locator('#groups').getByText(name, { exact: true }).first();
    await row.click({ button: 'right' });
    await items(action).click();
    if (remove) await page.getByRole('button', { name: '削除する', exact: true }).click();
  };
  await manage(channel.name, /^アーカイブ/);
  const getChannel = () => invoke(remote, 'channels.get', { channelId: channel.id });
  await eventually('archive', async () => (await getChannel()).archivedAt);
  await manage(channel.name, /チャンネルを削除/, true);
  await manage(bot.name, /bot を削除/, true);
  const channelOn = async at => (await invoke(at, 'channels.list', {})).channels.find(c => c.id === records[at.name].channel.id);
  const botOn = async at => (await invoke(at, 'bots.list', {})).bots.find(b => b.id === records[at.name].bot.id);
  await eventually('channel deleted', async () => !await channelOn(remote));
  await eventually('bot deleted', async () => !await botOn(remote));
  const untouched = await channelOn(local);
  assert.ok(untouched && !untouched.archivedAt);
  assert.ok(await botOn(local));
  assert.ok(!fixture.proxy.since(mark).local.some(c =>
    ['setMode', 'setTurnSettings', 'compactConversation', 'fork', 'setStatus', 'setGrouped', 'deleteSession'].includes(c.command)));
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop.close();
  await rm(dir, { recursive: true, force: true });
}
