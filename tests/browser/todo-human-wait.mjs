// Run with node tests/browser/todo-human-wait.mjs (Playwright and Chromium required; npm run build:web first).
// ToDo の人の返事待ち（項目の humanWaiting）を画面に出す所を確かめる:
//   - 走っていない会話に返事待ちの項目があると、脇の行が「回答待ち」になり、頭の ToDo の入口に ◆ が付く
//   - 通知の一覧（ベル）の「あなた待ち」に項目の題の行が出て、押すとその会話の ToDo を開いて項目を光らせる
//   - 返事待ちを外すと、脇の字と ◆ が消え、通知の行は「回答済み」になる
//   - bot の ToDo では、ほかのスレッドが足した項目に「スレッド名 ↗」が付き、押すとそのスレッドへ移る（今のスレッドの項目には付かない）
// TODO_SCREENSHOTS=<フォルダー> を付けると、ライト・ダーク・幅 360 の画像も撮る。
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || (process.platform === 'win32'
  ? 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core' : 'playwright-core'));
const shots = process.env.TODO_SCREENSHOTS;
const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-wait-'));
const dataDir = path.join(base, 'data');
const project = path.join(base, 'project');
const waitTitle = '公開してよいか確かめる';
const botWaitTitle = '方針を決めてもらう';
let host, client, browser;
try {
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  if (shots) await fs.mkdir(shots, { recursive: true });
  host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const call = async (op, args) => {
    const response = await client.cmd('invoke', { op, args });
    return response.result ?? response;
  };
  const until = async (read, label) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const value = await read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out: ${label}`);
  };

  let executablePath = process.env.PW_CHROMIUM;
  if (!executablePath && process.platform === 'win32') {
    const cache = path.join(os.homedir(), 'AppData/Local/ms-playwright');
    const builds = (await fs.readdir(cache)).filter(n => n.startsWith('chromium_headless_shell-'));
    builds.sort((x, y) => Number(y.split('-').at(-1)) - Number(x.split('-').at(-1)));
    if (builds[0]) executablePath = path.join(cache, builds[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  }
  browser = await chromium.launch({ executablePath });
  const url = `http://127.0.0.1:${host.port}/?token=${host.token}`;
  async function newPage({ sessionId = null, width = 1280, colorScheme = 'light' } = {}) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 760 : 900 }, colorScheme, reducedMotion: 'reduce' });
    if (sessionId) await context.addInitScript(id => {
      localStorage.setItem('pleiad-side-tab', 'chats');
      localStorage.setItem('pleiad-view', JSON.stringify({ channelId: 'home', sessionId: id }));
    }, sessionId);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    if (process.env.TODO_DEBUG) { page.on('console', m => console.log('console:', m.type(), m.text())); page.on('pageerror', e => console.log('pageerror:', e.message)); }
    return { page, context };
  }
  const capture = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const rowText = (page, sessionId) => page.locator(`.row[data-session="${sessionId}"]`).first().textContent();
  const waitRowText = (page, sessionId, has) => page.waitForFunction(([id, word, want]) =>
    (document.querySelector(`.row[data-session="${id}"]`)?.textContent.includes(word) ?? false) === want, [sessionId, '回答待ち', has]);

  // ---- Chats: 返事待ちの項目がある会話（A）と、ほかの会話（B）
  const { sessionId: waitSession } = await client.cmd('newSession', { cwd: project, backend: 'fake' });
  await client.runTurn({ sessionId: waitSession, prompt: 'echo:公開の準備' });
  const { sessionId: otherSession } = await client.cmd('newSession', { cwd: project, backend: 'fake' });
  await client.runTurn({ sessionId: otherSession, prompt: 'echo:別の作業' });
  const added = await call('todos.add', { sessionId: waitSession, items: [{ text: '下書きを作る', status: 'done' }, { text: waitTitle, humanWaiting: true }] });
  const waitItem = added.items.find(item => item.title === waitTitle || item.text === waitTitle).id;

  {
    const { page, context } = await newPage({ sessionId: otherSession });
    await page.goto(`${url}&open=${otherSession}`);
    await waitRowText(page, waitSession, true);
    assert.equal((await rowText(page, waitSession)).includes('承認待ち'), false, '返事待ちの項目だけの会話は「承認待ち」と言わない');
    assert.equal((await rowText(page, otherSession)).includes('回答待ち'), false, '返事待ちの無い会話の行はそのまま');
    assert.equal(await page.locator('#todoEntry .entry-mark').count(), 0, '返事待ちの無い会話の頭には ◆ を出さない');
    await capture(page, 'light-1280-sidebar');

    // ベル: あなた待ちに項目の題の行。押すとその会話の ToDo を開いて項目を光らせる
    await openNotifications(page);
    const row = page.locator('.nlist .row[data-n]', { hasText: waitTitle });
    await row.waitFor();
    await page.locator('.nseg button', { hasText: 'あなた待ち' }).click();
    await row.waitFor();
    assert.match(await row.textContent(), /チャット/, '行の場所は Chats の会話');
    await capture(page, 'light-1280-bell');
    await row.click();
    const panel = page.locator('body > main > .todo-pop');
    await panel.locator(`.td-item.flash[data-id="${waitItem}"]`).waitFor();
    assert.equal(await panel.getAttribute('data-view'), 'list', '通知から開くとリストで見せる');
    await page.locator('#todoEntry .entry-mark').waitFor();
    console.log('ToDo の返事待ち: 脇の「回答待ち」・通知の行から項目へ・頭の ◆');
    await capture(page, 'light-1280-revealed');

    // 返事待ちを外すと、字と ◆ が消え、通知の行は回答済みになる
    await call('todos.update', { sessionId: waitSession, items: [{ id: waitItem, humanWaiting: false }] });
    await page.locator('#todoEntry .entry-mark').waitFor({ state: 'detached' });
    await waitRowText(page, waitSession, false);
    await page.keyboard.press('Escape');
    await openNotifications(page);
    await page.locator('.nlist .row[data-n]', { hasText: waitTitle }).filter({ hasText: '回答済み' }).waitFor();
    console.log('ToDo の返事待ちを外す: 脇の字と ◆ が消え、通知の行は回答済み');
    await context.close();
  }

  // 画像: ダーク・幅 360 の脇（360 は引き出し。ToDo の入口は ⋮ の中なので頭の ◆ は広い幅だけ）とベル
  if (shots) {
    await call('todos.update', { sessionId: waitSession, items: [{ id: waitItem, humanWaiting: true }] });
    for (const [width, colorScheme] of [[1280, 'dark'], [360, 'light'], [360, 'dark']]) {
      const { page, context } = await newPage({ sessionId: waitSession, width, colorScheme });
      await page.goto(`${url}&open=${waitSession}`);
      await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 2_000 }).catch(() => {});
      if (width === 360) await page.locator('#openSidebar').click();
      else await page.locator('#todoEntry .entry-mark').waitFor();
      await waitRowText(page, waitSession, true);
      await capture(page, `${colorScheme}-${width}-sidebar`);
      await openNotifications(page);
      await page.locator('.nlist .row[data-n]', { hasText: waitTitle }).first().waitFor();
      await capture(page, `${colorScheme}-${width}-bell`);
      await context.close();
    }
    await call('todos.update', { sessionId: waitSession, items: [{ id: waitItem, humanWaiting: false }] });
  }

  // ---- bot の ToDo: スレッド A の bot が足した項目を、スレッド B の bot のタブで見る
  await call('settings.set', { key: 'botEnabled', value: true });
  const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await call('channels.create', { name: 'todo-wait', purpose: 'ToDo の返事待ちの確認', members: [bot.id] });
  async function startThread(text) {
    const post = await call('channels.post', { channelId: channel.id, text });
    const read = () => call('channels.read', { channelId: channel.id, threadId: post.id });
    const sessionId = await until(async () => (await read()).threads.find(th => th.threadId === post.id)?.sessions?.[bot.id] ?? null, 'スレッドの bot の会話');
    await until(async () => (await read()).posts.filter(entry => entry.turn && entry.state === 'done').length >= 1, 'bot の返事');
    return { post, sessionId, read };
  }
  const threadA = await startThread('@Owl 公開の方針を調べて');
  const command = { name: 'call_op', arguments: { op: 'todos.add', args: { botId: 'self', items: [{ text: botWaitTitle, humanWaiting: true }] } } };
  await call('channels.post', { channelId: channel.id, threadId: threadA.post.id, text: `@Owl control:${JSON.stringify(command)}` });
  const botItem = await until(async () => (await call('todos.list', { botId: bot.id })).items.find(item => (item.title ?? item.text) === botWaitTitle), 'bot の ToDo の項目');
  assert.equal(botItem.origin?.sessionId, threadA.sessionId, '足したスレッドの会話を origin に残す');
  const threadB = await startThread('@Owl 別の件を見て');

  async function showBotTodo(threadId, { width = 1280, colorScheme = 'light' } = {}) {
    const { page, context } = await newPage({ width, colorScheme });
    await page.goto(`${url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(threadId)}`);
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 2_000 }).catch(() => {});
    const view = page.locator('#chThread');
    // スレッドの頭はチャットと同じ部品（ConversationHeader）。入口は専用の id（thTodoEntry・thMore）
    if (width === 360) {
      await view.locator('#thMore').click();
      await page.locator('.pop.menu:not([hidden]) .li').filter({ hasText: 'ToDo' }).first().click();
    } else {
      await view.locator('#thTodoEntry').waitFor({ state: 'visible' });
      await view.locator('#thTodoEntry').click();
    }
    const panel = view.locator('.todo-pop:visible');
    await panel.getByRole('tab', { name: 'Owl', exact: true }).click();
    const row = panel.locator('.td-canvas > .td-item').filter({ hasText: botWaitTitle });
    await row.waitFor();
    return { page, context, panel, row };
  }
  {
    const { page, context, row } = await showBotTodo(threadB.post.id);
    const origin = row.locator('.td-origin').filter({ hasText: '公開の方針を調べて' });
    await origin.waitFor();
    const label = await origin.textContent();
    assert.match(label, /.+ ↗$/, 'ほかのスレッドが足した項目に「スレッド名 ↗」');
    await capture(page, 'light-1280-bot-origin');
    await origin.click();
    await page.waitForFunction(id => decodeURIComponent(location.hash).includes(id), threadA.post.id);
    console.log(`bot の ToDo: ほかのスレッドの項目に「${label}」、押すとそのスレッドへ`);
    await context.close();
  }
  {
    const { context, row } = await showBotTodo(threadA.post.id);
    assert.equal(await row.locator('.td-origin').isVisible(), false, '今のスレッドが足した項目には出さない');
    await context.close();
  }
  if (shots) {
    for (const [width, colorScheme] of [[1280, 'dark'], [360, 'light'], [360, 'dark']]) {
      const { page, context } = await showBotTodo(threadB.post.id, { width, colorScheme });
      await capture(page, `${colorScheme}-${width}-bot-origin`);
      await context.close();
    }
  }
  console.log('ToDo human waits passed');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await cleanupTestData();
}

// 通知の画面（レールの 🔔）を開く。すでに開いていれば何もしない（レールの同じタブを押し直さない）
async function openNotifications(page) {
  if (await page.locator('.nlist').count()) return;
  await page.locator('#faceNotifications').click();
  await page.locator('.nlist').waitFor();
}
