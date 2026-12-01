// Run with node tests/browser/session-todo-many.mjs (Playwright and Chromium required).
// 完了が数百件ある会話の ToDo: 200 件を超えて足せ、パネルは完了を畳んで見える行の分だけ要素を作る。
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
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-many-'));
const shots = process.env.TODO_SCREENSHOTS;
const DONE = 300;
let host, client, browser;
try {
  host = await startServer({ dataDir: root, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja' } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const { sessionId } = await client.cmd('newSession', { cwd: root, backend: 'fake' });
  await client.runTurn({ sessionId, prompt: 'echo:完了の多い ToDo の画面試験' });
  const invoke = async (op, args) => {
    const response = await client.cmd('invoke', { op, args: { sessionId, ...args } });
    return response.result ?? response;
  };
  // 200 件を超えて 2 回に分けて足す（上限が無いこと）
  for (const from of [0, 150]) {
    await invoke('todos.add', { items: Array.from({ length: 150 }, (_, i) => ({ text: `終えた手順 ${from + i + 1} を確かめる`, status: 'done' })) });
  }
  const added = await invoke('todos.add', { items: [{ text: '結果をまとめる', status: 'doing' }, { text: '画面を撮って確かめる' }, { text: 'オーナーに報告する' }] });
  assert.equal(added.items.length, DONE + 3, '画面（人）の書き込みは全件を返す');
  assert.equal(added.returned, 'all');
  assert.equal(added.counts.done, DONE);
  const [doing, next] = added.items.slice(DONE).map(item => item.id);

  let executablePath = process.env.PW_CHROMIUM;
  if (!executablePath && process.platform === 'win32') {
    const cache = path.join(os.homedir(), 'AppData/Local/ms-playwright');
    const builds = (await fs.readdir(cache)).filter(n => n.startsWith('chromium_headless_shell-'));
    builds.sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)));
    if (builds[0]) executablePath = path.join(cache, builds[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  }
  browser = await chromium.launch({ executablePath });
  if (shots) await fs.mkdir(shots, { recursive: true });
  const capture = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const panel = page => page.locator('body > main > .todo-pop');
  const rows = page => panel(page).locator('.td-item[data-id]');
  const stack = page => panel(page).locator('.td-stack');
  const mode = (page, view) => panel(page).locator(`.td-seg [data-v="${view}"]`).click();
  const rowsAre = (page, n) => page.waitForFunction(n => document.querySelectorAll('body > main > .todo-pop .td-item[data-id]').length === n, n);
  async function openPanel(width, theme) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(([theme, id]) => {
      localStorage.setItem('agent-host-side-tab', 'chats');
      localStorage.setItem('agent-host-view', JSON.stringify({ channelId: 'home', sessionId: id }));
      localStorage.setItem('agent-host-theme', theme);
    }, [theme, sessionId]);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}&open=${sessionId}`);
    if (width === 360) {
      await page.locator('#sessionMore').click();
      await page.getByRole('menuitem', { name: /ToDo/ }).click();
    } else await page.locator('#todoEntry').click();
    await panel(page).locator(`.td-item[data-id="${doing}"]`).waitFor({ state: 'attached' });
    return page;
  }

  for (const [width, theme] of [[1280, 'light'], [1280, 'dark'], [360, 'light'], [360, 'dark']]) {
    const page = await openPanel(width, theme);
    assert.equal(await panel(page).locator('.td-head').textContent().then(text => text.includes(`${DONE}/${DONE + 3}`)), true, '見出しは全件の数');
    for (const view of ['list', 'flow']) {
      await mode(page, view);
      await stack(page).filter({ hasText: `完了 ${DONE}` }).waitFor();
      await rowsAre(page, 3);
      assert.equal(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth), true);
      await capture(page, `${theme}-${width}-${view}-${DONE}-done`);
    }
    await page.context().close();
  }

  // 開くと全件、畳むと見える行の分だけに戻る。AI の書き込みはパネルに映る
  const page = await openPanel(1280, 'light');
  await mode(page, 'list');
  await stack(page).click();
  await rowsAre(page, DONE + 3);
  await panel(page).locator('.td-fold').click();
  await stack(page).waitFor();
  await rowsAre(page, 3);
  await invoke('todos.update', { items: [{ id: doing, status: 'done' }, { id: next, status: 'doing' }] });
  await stack(page).filter({ hasText: `完了 ${DONE + 1}` }).waitFor();
  await rowsAre(page, 2);
  assert.equal(await rows(page).first().getAttribute('data-id'), next);
  await capture(page, `light-1280-list-${DONE + 1}-done-after-update`);
  console.log(`ToDo panel with ${DONE} done items: folded in list and flow (3 rows built), expand/fold, live update passed`);
} finally {
  await browser?.close();
  client?.close?.();
  await host?.stop?.();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await cleanupTestData();
}
