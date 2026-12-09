// node tests/browser/bot-memory-todo.mjs
// BOT_MEMORY_TODO_SHOTS を指定した場合は比較用の画像も保存する。
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createBotService } from '../../core/bots/service.mjs';
import { followUpTable } from '../../core/brain/follow-ups.mjs';
import { openData } from '../../core/data-schema.mjs';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-bot-memory-todo-'));
const shots = process.env.BOT_MEMORY_TODO_SHOTS;
const botName = 'マイケル';
const wakeText = 'ダウンロードの結果を確認する';
const firedText = 'echo:定刻の確認を終えました';
const botWakeText = '全体の確認結果を振り返る';
const clockFile = path.join(dataDir, 'clock');
const setClock = at => fs.writeFile(clockFile, String(at));
let host, client, browser;

async function until(read, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out: ' + label);
}

try {
  const now = Date.parse('2026-12-03T12:08:00+09:00');
  await setClock(now);
  const bots = createBotService({ dataDir });
  await bots.start();
  const { id: botId } = await bots.create({ name: botName, backend: 'fake' });
  // 会話の情報が無く、bot の一覧に保存された予約をサーバーの起動前に用意する。
  const data = openData(dataDir);
  try {
    followUpTable(data.db, () => now).put('bot-wide-wake', botId, 'pending', now + 86_400_000, { note: botWakeText });
  } finally { data.release(); }
  host = await startServer({ dataDir, env: {
    PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja',
    PLEIAD_RUNTIME_ROOT: path.join(dataDir, 'runtime'),
    TEST_ROUTINES_CLOCK: clockFile,
    NODE_OPTIONS: `--loader="${new URL('../lib/routines-clock-loader.mjs', import.meta.url).href}"`,
  } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const call = (op, args) => client.cmd('invoke', { op, args });
  await call('settings.set', { key: 'botEnabled', value: true });
  const bot = (await call('bots.list')).bots.find(row => row.id === botId);
  const wakes = async () => (await call('brain.wakeList', { botId })).wakes;
  await call('todos.add', { botId, items: [
    { text: '公開前の確認項目をまとめる' },
    { text: '報告への返事を待つ', humanWaiting: true },
    { text: '再現手順を調べてもらう', taskId: 'ply-task-40000000-0000-4000-8000-000000000001' },
  ] });
  await call('memory.write', { layer: botId, kind: 'decision', text: '課金の集計は利用開始日でそろえる' });

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const base = `http://127.0.0.1:${host.port}/?token=${host.token}#pleiad/channels/`;
  const context = await browser.newContext({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  let withoutDm = true, sawBotWithoutDm = false;
  await page.routeWebSocket(url => url.pathname === '/ws', browserSocket => {
    const serverSocket = browserSocket.connectToServer();
    serverSocket.onMessage(raw => {
      if (!withoutDm) { browserSocket.send(raw); return; }
      const frame = JSON.parse(String(raw));
      const result = frame.result?.result ?? frame.result;
      const shown = [result, ...(result?.bots ?? []), frame.event?.bot].find(row => row?.id === botId);
      if (!shown || !Object.hasOwn(shown, 'dmChannelId')) { browserSocket.send(raw); return; }
      // 作成直後にダイレクトメッセージが用意できなかった bot の情報を画面へ渡す。
      shown.dmChannelId = '';
      shown.dmSessionId = null;
      sawBotWithoutDm = true;
      browserSocket.send(JSON.stringify(frame));
    });
  });
  let dialogs = 0;
  page.on('dialog', dialog => { dialogs++; void dialog.dismiss(); });
  const screenshot = (name, target = page) => shots && target.screenshot({
    path: path.join(shots, `impl-${name}.png`), animations: 'disabled',
  });
  const screenshotTodos = async (name, panel) => {
    if (!shots) return;
    const surface = await panel.elementHandle();
    await page.waitForFunction(root => {
      const rows = [...root.querySelectorAll('.td-canvas > .td-item')];
      return rows.length > 0 && rows.every(row => getComputedStyle(row).opacity === '1');
    }, surface);
    await screenshot(name);
  };
  await page.goto(base + `bot/${botId}`);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  await later.click({ timeout: 2000 }).catch(() => {});
  const memory = page.locator('#botView .bp-memory');
  const folders = memory.locator('.mem-folder-toggle');
  const decision = memory.locator('[data-folder=decision]');
  await decision.waitFor();
  assert.equal(await decision.getAttribute('aria-expanded'), 'true');
  assert.equal(await folders.count(), 1);
  console.log('記憶は「決めたこと」を初めに開き、空のフォルダーを隠す');

  const settingsEntry = page.getByRole('button', { name: 'ToDo を見る', exact: true });
  assert.ok(sawBotWithoutDm);
  await settingsEntry.press('Enter');
  const settingsPanel = page.locator('#channelsView > .todo-pop:visible');
  await settingsPanel.getByText('公開前の確認項目をまとめる', { exact: true }).waitFor();
  assert.deepEqual(await settingsPanel.getByRole('tab').allTextContents(), [botName]);
  const savedBot = (await call('bots.list')).bots.find(row => row.id === botId);
  assert.equal(savedBot.dmSessionId, null);
  assert.equal(savedBot.dmChannelId, bot.dmChannelId);
  assert.ok(page.url().endsWith(`bot/${botId}`));
  await page.keyboard.press('Escape');
  await settingsPanel.waitFor({ state: 'hidden' });
  assert.ok(await settingsEntry.evaluate(button => button === document.activeElement));
  withoutDm = false;
  console.log('ダイレクトメッセージの会話が無くても、設定画面で bot の ToDo を開ける');

  const channel = await call('channels.create', { name: '開発', members: [botId] });
  const command = { name: 'call_op', arguments: { op: 'brain.wakeAdd', args: { inMin: 120, note: wakeText } } };
  const post = await call('channels.post', { channelId: channel.id, text: `@${botName} control:${JSON.stringify(command)}` });
  const thread = { channelId: channel.id, threadId: post.id };
  const wake = await until(async () => (await wakes()).find(item => item.note === wakeText), 'wake reservation');
  await call('channels.edit', { channelId: channel.id, postId: post.id, text: `@${botName} ダウンロードを後で見直してください` });
  const sessionId = await until(async () => (await call('channels.read', thread)).threads[0]?.sessions?.[botId], 'thread session');
  await call('todos.add', { sessionId, items: [{ text: '公開前の使用量を確かめる', status: 'doing' }] });
  for (const [kind, text] of [
    ['pref', '短い回答を先に書く'], ['share', '障害時は担当者と分担する'],
    ['note', 'ダウンロードのブラウザー別検証メモ'], ['stop', '古い手順での手動集計をやめる'],
  ]) await call('memory.write', { layer: botId, kind, text });

  const pathOf = `channel/${channel.id}/${post.id}`;
  for (const [width, colorScheme] of [[1280, 'light'], [360, 'light'], [1280, 'dark'], [360, 'dark']]) {
    const suffix = `${width}-${colorScheme}`;
    await page.setViewportSize({ width, height: width === 360 ? 760 : 900 });
    await page.emulateMedia({ colorScheme, reducedMotion: width === 360 ? 'reduce' : 'no-preference' });
    await page.goto(base + `bot/${botId}`);
    await memory.getByText('課金の集計は利用開始日でそろえる', { exact: true }).waitFor();
    // 最初の束（decision）が出た直後は、ほかの束がまだ描かれていないことがある。5 つ揃うまで待ってから並びを見る
    await until(async () => (await folders.count()) === 5, 'all five memory folders');
    assert.deepEqual(await folders.evaluateAll(nodes => nodes.map(node => node.dataset.folder)), ['decision', 'pref', 'share', 'note', 'stop']);
    assert.equal(await memory.getByText(wakeText, { exact: true }).count(), 0);
    const pref = memory.locator('[data-folder=pref]');
    await pref.hover();
    await pref.press('Space');
    assert.equal(await pref.getAttribute('aria-expanded'), 'true');
    await pref.press('Space');
    assert.equal(await pref.getAttribute('aria-expanded'), 'false');
    await screenshot(`memory-${suffix}`, memory);

    await page.goto(base + pathOf);
    const view = page.locator('#chThread');
    if (width === 360) {
      await view.locator('#thMore').click();
      await page.locator('.pop.menu:not([hidden]) .li').filter({ hasText: 'ToDo' }).first().click();
    } else await view.locator('#thTodoEntry').click();
    const panel = view.locator('.todo-pop:visible');
    const row = panel.locator('.td-canvas > .td-item').filter({ hasText: wakeText });
    await row.waitFor();
    assert.match(await row.locator('.td-wake time').innerText(), /\d{4}.*\d{2}:\d{2}/);
    const date = new Date(wake.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
    assert.ok((await row.locator('.td-wake').innerText()).includes(date));
    assert.deepEqual(await panel.getByRole('tab').allTextContents(), ['この会話', botName]);
    await screenshotTodos(`thread-todo-${suffix}`, panel);
    const actions = row.getByRole('button', { name: '予約の操作', exact: true });
    const request = row.getByRole('button', { name: '予約を取り消す', exact: true });
    await actions.hover();
    await actions.press('Enter');
    await request.press('Enter');
    const back = row.getByRole('button', { name: '戻る', exact: true });
    await back.waitFor();
    assert.ok(await back.evaluate(button => button === document.activeElement));
    await screenshot(`cancel-${suffix}`, panel);
    await back.press('Enter');
    assert.ok(await request.evaluate(button => button === document.activeElement));
    assert.ok((await wakes()).some(item => item.id === wake.id));
    const botTab = panel.getByRole('tab', { name: botName, exact: true });
    await botTab.press('Enter');
    // 自分の番は行の下の字、人の返事待ち（◆）と子の作業待ちは右の小さな印
    await panel.locator('.td-canvas > .td-item .td-meta > :visible').getByText('自分の番', { exact: true }).waitFor();
    for (const status of ['人の返事待ち（会話で答える）', '子の作業待ち']) {
      await panel.locator('.td-canvas > .td-item .td-icons').getByRole('button', { name: status, exact: true }).waitFor();
    }
    await panel.locator('.td-canvas > .td-item').filter({ hasText: botWakeText }).getByText(/^時刻待ち/).waitFor();
    assert.equal(await panel.getByText(wakeText, { exact: true }).count(), 0);
    await screenshotTodos(`bot-todo-${suffix}`, panel);
    await panel.getByRole('tab', { name: 'この会話', exact: true }).press('Enter');
    await row.waitFor();
    if (suffix === '360-dark') {
      await actions.click();
      await request.click();
      await row.getByRole('button', { name: '取り消す', exact: true }).click();
      await row.getByText('予約を取り消しました', { exact: true }).waitFor();
      assert.ok(!(await wakes()).some(item => item.id === wake.id));
      await screenshot(`cancelled-${suffix}`, panel);
      command.arguments.args = { inMin: 1, note: firedText };
      await call('channels.post', { ...thread, text: `@${botName} control:${JSON.stringify(command)}` });
      const next = await until(async () => (await wakes()).find(item => item.note === firedText), 'second reservation');
      const firedRow = panel.locator('.td-canvas > .td-item').filter({ hasText: firedText });
      await firedRow.getByRole('button', { name: '予約の操作', exact: true }).click();
      await firedRow.getByRole('button', { name: '予約を取り消す', exact: true }).click();
      await firedRow.getByRole('button', { name: '取り消す', exact: true }).waitFor();
      await setClock(next.at + 5_000);
      await firedRow.getByText(/に実行済み$/).waitFor();
      assert.equal(await firedRow.getByRole('button', { name: '取り消す', exact: true }).count(), 0);
      await screenshot(`fired-${suffix}`, panel);
    }
    assert.equal(dialogs, 0);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    console.log(`${suffix}: 記憶の開閉、予約、会話と bot のタブを確認`);
  }
} finally {
  try {
    await browser?.close();
  } finally {
    client?.close();
    if (host) {
      await host.stop();
      const holders = await waitForTestHolders();
      const reachable = await fetch(`http://127.0.0.1:${host.port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
      assert.equal(reachable, false, 'fake server port closed');
      assert.deepEqual(holders, []);
      console.log('fake サーバーを停止し、ポートが閉じたことを確認');
    }
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
    await cleanupTestData();
  }
}
