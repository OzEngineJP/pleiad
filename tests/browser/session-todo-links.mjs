// Run with node tests/browser/session-todo-links.mjs (Playwright and Chromium required).
// 会話の ToDo の「成果物」の一覧（項目の 🔗）で、リンクを押すと開くこと。ファイルは会話の中のファイルのリンクと同じ開き方
// （右のパネルの Pleiad のページ）、URL は外のブラウザー。
// Chats はグラフ（flow）・大きく表示・一覧（list）で、Channels のスレッドの ToDo は bot の会話の右のパネルで開くことまで確かめる。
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
const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-links-'));
// Pleiad のデータ置き場の中のファイルは開けない（会話のリンクも同じ）ので、成果物は置き場の外に置く
const dataDir = path.join(base, 'data');
const project = path.join(base, 'project');
const reportName = 'U-P-10-review-2.md';
const reportPath = path.join(project, 'stage2-reports', reportName);
const externalUrl = 'https://example.com/todo-link-open';
let host, client, browser;
try {
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(reportPath, '# 成果物の確認用ファイル\n\nToDo の成果物から開いた本文です。\n');
  host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const call = async (op, args) => {
    const response = await client.cmd('invoke', { op, args });
    return response.result ?? response;
  };
  const links = [{ kind: 'file', path: reportPath }, { kind: 'url', url: externalUrl, title: '外の資料' }];
  /** 項目「調査する」（成果物 2 件）とそれを待つ「結果をまとめる」を足す。返すのは「調査する」の id */
  async function addItems(sessionId) {
    const added = await call('todos.add', { sessionId, items: [{ text: '調査する', links }, { text: '結果をまとめる' }] });
    const [first, second] = added.items.map(item => item.id);
    await call('todos.update', { sessionId, items: [{ id: second, after: [first] }] });
    return first;
  }

  let executablePath = process.env.PW_CHROMIUM;
  if (!executablePath && process.platform === 'win32') {
    const cache = path.join(os.homedir(), 'AppData/Local/ms-playwright');
    const builds = (await fs.readdir(cache)).filter(n => n.startsWith('chromium_headless_shell-'));
    builds.sort((x, y) => Number(y.split('-').at(-1)) - Number(x.split('-').at(-1)));
    if (builds[0]) executablePath = path.join(cache, builds[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  }
  browser = await chromium.launch({ executablePath });
  const url = `http://127.0.0.1:${host.port}/?token=${host.token}`;
  async function newPage(init) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    if (init) await context.addInitScript(init.script, init.arg);
    // 外のサイトへは出ない（開いた先の URL だけ確かめる）
    await context.route(`${externalUrl}**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    if (process.env.TODO_DEBUG) { page.on('console', m => console.log('console:', m.type(), m.text())); page.on('pageerror', e => console.log('pageerror:', e.message)); }
    return { page, context };
  }
  /** 成果物の一覧を開いて、押す前の状態（2 件・開いたページは無い）にする */
  async function openLinks(page, panel, itemId) {
    await panel.locator(`.td-item[data-id="${itemId}"] .td-badge`).click();
    const popup = panel.locator('.td-menu.td-links');
    await popup.locator('.td-link').first().waitFor();
    assert.equal(await popup.locator('.td-link').count(), 2);
    assert.equal(await page.getByRole('tab', { name: reportName }).count(), 0, '押す前は、成果物のページは開いていない');
    return popup;
  }
  async function pressFile(page, popup, label) {
    await popup.locator('.td-link').filter({ hasText: reportName }).click();
    await popup.waitFor({ state: 'detached' });
    // 会話の中のファイルのリンクと同じに、右のパネルのページのタブで開く。押したあとにそのタブが画面に見えている
    const tab = page.getByRole('tab', { name: reportName });
    await tab.waitFor({ state: 'visible' });
    assert.equal(await tab.isVisible(), true, `${label}: ファイルのリンクでページのタブが開く`);
  }
  async function pressUrl(context, popup, label) {
    const opened = context.waitForEvent('page');
    await popup.locator('.td-link').filter({ hasText: '外の資料' }).click();
    const external = await opened;
    await external.waitForURL(`${externalUrl}**`);
    assert.ok(external.url().startsWith(externalUrl), `${label}: URL のリンクは新しいタブで開く (${external.url()})`);
  }

  // ---- Chats の会話の ToDo
  const { sessionId } = await client.cmd('newSession', { cwd: project, backend: 'fake' });
  await client.runTurn({ sessionId, prompt: 'echo:成果物のリンクの画面試験' });
  const chatItem = await addItems(sessionId);
  const chatInit = { script: id => {
    localStorage.setItem('pleiad-side-tab', 'chats');
    localStorage.setItem('pleiad-view', JSON.stringify({ channelId: 'home', sessionId: id }));
  }, arg: sessionId };
  async function showChatTodo(view, max) {
    const { page, context } = await newPage(chatInit);
    await page.goto(`${url}&open=${sessionId}`);
    await page.locator('#todoEntry').click();
    const panel = page.locator('body > main > .todo-pop');
    await panel.locator('.td-item[data-id]').first().waitFor({ state: 'attached' });
    await panel.locator(`.td-seg [data-v="${view}"]`).click();
    if (max) await panel.locator('.td-max').click();
    return { page, context, panel };
  }
  for (const [view, max] of [['flow', false], ['flow', true], ['list', false]]) {
    const label = `Chats ${view}${max ? '（大きく表示）' : ''}`;
    {
      const { page, context, panel } = await showChatTodo(view, max);
      await pressFile(page, await openLinks(page, panel, chatItem), label);
      await context.close();
    }
    {
      const { page, context, panel } = await showChatTodo(view, max);
      await pressUrl(context, await openLinks(page, panel, chatItem), label);
      await context.close();
    }
    console.log(`ToDo のリンクを押すと開く: ${label}`);
  }

  // ---- Channels のスレッドの ToDo（bot の会話の ToDo。開く先はスレッドの会話の右のパネル）
  await call('settings.set', { key: 'botEnabled', value: true });
  const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await call('channels.create', { name: 'todo-links', purpose: 'ToDo の成果物の確認', members: [bot.id] });
  const post = await call('channels.post', { channelId: channel.id, text: '@Owl 成果物を確認したい' });
  const threadSession = async () => (await call('channels.read', { channelId: channel.id, threadId: post.id }))
    .threads.find(thread => thread.threadId === post.id)?.sessions?.[bot.id] ?? null;
  const until = async (read, label) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const value = await read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const threadSessionId = await until(threadSession, 'スレッドの bot の会話');
  await until(async () => (await call('channels.read', { channelId: channel.id, threadId: post.id }))
    .posts.some(entry => entry.turn && entry.state === 'done'), 'bot の返事');
  const threadItem = await addItems(threadSessionId);
  async function showThreadTodo() {
    const { page, context } = await newPage();
    await page.goto(`${url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(post.id)}`);
    await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await page.locator('#chThread #thTodoEntry').waitFor({ state: 'visible' });
    await page.locator('#chThread #thTodoEntry').click();
    const panel = page.locator('#chThread > .todo-pop');
    await panel.locator('.td-item[data-id]').first().waitFor({ state: 'attached' });
    return { page, context, panel };
  }
  {
    const { page, context, panel } = await showThreadTodo();
    await pressFile(page, await openLinks(page, panel, threadItem), 'Channels のスレッド');
    await context.close();
  }
  {
    const { page, context, panel } = await showThreadTodo();
    await pressUrl(context, await openLinks(page, panel, threadItem), 'Channels のスレッド');
    await context.close();
  }
  console.log('ToDo のリンクを押すと開く: Channels のスレッド');
  console.log('ToDo links passed');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await cleanupTestData();
}
