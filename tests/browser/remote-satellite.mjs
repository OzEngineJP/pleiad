// npm run build:web && node tests/browser/remote-satellite.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture } from '../lib/multi-host-screen.mjs';
import { open } from '../lib/ws-client.mjs';
import { scrubInheritedEnv } from '../lib/inherited-env.mjs';

scrubInheritedEnv();
const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
const shell = params => 'shell:' + JSON.stringify(params);
const forever = { name: 'start', arguments: { command: `${node} -e "setInterval(() => {}, 1000)"` } };

// 個人の一覧に出るのは今の保存先の行だけなので、手元とほかの PC の保存先を、保存先のある本物の中継にする
const desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-remote-satellite-'));
const desktop = await startDesktopHosts(desktopDir);
const fixture = await startMultiHostScreenFixture({ localOptions: { join: desktop.keep }, remoteOptions: [{ prefs: { rowsNoticeShown: ['relay'] }, join: desktop.join }] });
const { server, cwd: work, hostId } = fixture.remote;
let client, browser;
try {
  client = await open({ ...server, autoAllow: true });
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const jobs = async sessionId => (await client.cmd('running')).background.filter(x => x.sessionId === sessionId).flatMap(x => x.tasks);
  const until = async (fn, label) => {
    const end = Date.now() + 30_000;
    while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 200)); }
    throw new Error(`timeout: ${label}`);
  };

  // (b) チャットの会話: pleiad_shell の裏のジョブだけが残る
  const chat = await client.runTurn({ backend: 'fake', cwd: work, prompt: shell(forever) });
  const chatId = chat.sessionId;
  const chatJob = await until(async () => (await jobs(chatId))[0], 'chat shell job listed');
  assert.equal(chatJob.kind, 'shell');
  assert.equal(chatJob.waitable, true, 'pleiad_shell のジョブは waitable で出る');

  // (a) bot のスレッド: 同じく pleiad_shell の裏のジョブだけが残る
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'sat', cwd: work, members: [bot.id] });
  const post = await invoke('channels.post', { channelId: channel.id, text: shell(forever), to: bot.id });
  const threadSession = await until(async () => (await client.cmd('listSessions')).find(r => r.bot?.threadId === post.id), 'bot thread session');
  const botJob = await until(async () => (await jobs(threadSession.id))[0], 'bot shell job listed');
  assert.equal(botJob.waitable, true);

  // (c) bot の DM: 同じく pleiad_shell の裏のジョブだけが残る（Bots の bot の行に出る）
  await invoke('channels.post', { channelId: bot.dmChannelId, text: shell(forever), to: bot.id });
  const dmSession = await until(async () => (await client.cmd('listSessions')).find(r => r.bot?.botId === bot.id && r.bot.channelId === bot.dmChannelId), 'bot DM session');
  const dmJob = await until(async () => (await jobs(dmSession.id))[0], 'bot DM shell job listed');
  assert.equal(dmJob.waitable, true);

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  // コンテキストの更新ボタンを出すため、変更の有無だけを試験用に固定する。
  await page.routeWebSocket(/[/]ws/, socket => {
    const upstream = socket.connectToServer();
    const requests = new Set();
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.command === 'sessionContext') requests.add(frame.id);
      upstream.send(raw);
    });
    upstream.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.kind === 'response' && requests.delete(frame.id) && frame.result?.report) {
        frame.result.changed = { differs: true, paths: ['AGENTS.md'] };
        socket.send(JSON.stringify(frame));
      } else socket.send(raw);
    });
  });
  await desktop.attach(page);
  // 接続に失敗しても試験用の認証情報をログへ出さない。
  await page.goto(fixture.url).catch(error => {
    throw new Error(error.message.split(fixture.url).join(fixture.proxy.origin));
  });
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  const satellite = async selector => {
    await page.locator(selector + ' .run.sat').first().waitFor({ timeout: 15000 });
    console.log('PASS', selector);
  };
  const chatRow = `[data-remote-session="${chatId}"][data-host="${hostId}"]`;
  await satellite(chatRow);
  await client.cmd('stopBackground', { sessionId: chatId, taskId: chatJob.id });
  await page.locator(chatRow + ' .run.sat').waitFor({ state: 'detached', timeout: 10000 });
  assert.ok(await page.locator(chatRow).isVisible());
  await page.locator('#faceChannels').click();
  // チャンネルと bot はホストに属さない 1 つの一覧（保存先の物）なので、行の鍵にホストは付かない
  const channelRow = `[data-key="c:${channel.id}"]`, botRow = `[data-key="b:${bot.id}"]`;
  await satellite(channelRow);
  await satellite(botRow);
  await page.locator(channelRow).click();
  const summary = `#chFeed .post[data-post-id="${post.id}"] .thread-summary`;
  await satellite(summary);
  await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
  await satellite(`.bd-host .bd-card[data-thread="${post.id}"]`);
  await page.locator('#channelsView .top .ch-view-seg [data-view=posts]').click();
  await page.locator(summary).click();
  await satellite('#chThread .th-top');
  await page.locator('#thWorkEntryButton').click();
  await page.locator('#workDialog[open] #workList .bg-row').first().waitFor();
  await page.keyboard.press('Escape');
  await client.cmd('stopBackground', { sessionId: threadSession.id, taskId: botJob.id });
  for (const selector of [channelRow, summary, '#chThread .th-top']) {
    await page.locator(selector + ' .run.sat').waitFor({ state: 'detached' });
  }
  await satellite(botRow);
  // 開く前から走っていたターン。手元に同じ会話の開始イベントがなくても中断とコンテキストの判定は一致する。
  await client.cmd('runTurn', { sessionId: chatId, prompt: 'slow' });
  await page.locator('#faceChats').click();
  await page.locator(chatRow + ' .run:not(.sat)').waitFor();
  await page.locator(chatRow).click();
  await page.locator('#abort:enabled').waitFor({ timeout: 10000 });
  await page.setViewportSize({ width: 700, height: 900 });
  await page.locator('#sessionMore').click();
  await page.getByRole('menuitem', { name: /プラグイン/ }).click();
  await page.locator('.scx-notice .btn-primary:disabled[title]').waitFor({ timeout: 10000 });
  await client.cmd('abort', { sessionId: chatId });
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  try {
    for (const row of (await client?.cmd('running'))?.background ?? []) {
      for (const task of row.tasks) await client.cmd('stopBackground', { sessionId: row.sessionId, taskId: task.id });
    }
  } finally {
    client?.close();
    await fixture.close();
    await desktop.close();
    await fs.rm(desktopDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
