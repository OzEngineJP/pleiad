// Run with node tests/browser/session-todo-improvements.mjs (Playwright and Chromium required).
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { TODO_TEXT_MAX } from '../../core/todos.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || (process.platform === 'win32'
  ? 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core' : 'playwright-core'));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-improvements-'));
const shots = process.env.TODO_SCREENSHOTS;
const long = '画面を切り替えずに、会話の ToDo の全文を確認します。'.repeat(8).slice(0, TODO_TEXT_MAX);
let host, client, browser;
try {
  host = await startServer({ dataDir: root, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja' } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const { sessionId } = await client.cmd('newSession', { cwd: root, backend: 'fake' });
  await client.runTurn({ sessionId, prompt: 'echo:会話の ToDo の画面試験' });
  const invoke = async (op, args) => {
    const response = await client.cmd('invoke', { op, args: { sessionId, ...args } });
    return response.result ?? response;
  };
  const from = client.mark();
  const title = '別の画面を担当する子の会話';
  await client.cmd('runTurn', { sessionId, prompt: 'ply:' + JSON.stringify({
    name: 'ply_delegate', arguments: { backend: 'fake', kind: 'mechanical', title, task: 'echo:子の会話の開き先を確認する' },
  }) });
  const delegated = await client.waitFor(e => e.sessionId === sessionId && e.type === 'tool.result', { from });
  const { taskId } = JSON.parse(delegated.text);
  await client.waitFor(e => e.sessionId === sessionId && e.type === 'turnEnd', { from });
  const names = ['要件を確認する', '実装の範囲を決める', '作業の準備をする', '画面の表示を確認する', '保存処理を確認する', '確認結果をまとめる'];
  const added = await invoke('todos.add', { items: names.map((text, i) => ({
    text: i === 3 ? long : text,
    ...(i < 3 ? { status: 'done' } : {}),
    ...(i === 3 ? { assignee: '山田', humanWaiting: true } : {}),
    ...(i === 4 ? { assignee: 'Codex' } : {}),
  })) });
  const [a, b, c, d, e, f] = added.items.map(item => item.id);
  await invoke('todos.update', { items: [
    { id: b, after: [a] }, { id: c, after: [b] }, { id: d, after: [c] },
    { id: e, after: [c] }, { id: f, after: [d, e] },
  ] });

  let executablePath = process.env.PW_CHROMIUM;
  if (!executablePath && process.platform === 'win32') {
    const cache = path.join(os.homedir(), 'AppData/Local/ms-playwright');
    const builds = (await fs.readdir(cache)).filter(n => n.startsWith('chromium_headless_shell-'));
    builds.sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)));
    if (builds[0]) executablePath = path.join(cache, builds[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  }
  browser = await chromium.launch({ executablePath });
  if (shots) await fs.mkdir(shots, { recursive: true });
  async function capture(page, name) {
    if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
  }
  async function openPanel(width, theme) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(([theme, id]) => {
      localStorage.setItem('agent-host-side-tab', 'chats');
      localStorage.setItem('agent-host-view', JSON.stringify({ channelId: 'home', sessionId: id }));
      localStorage.setItem('agent-host-theme', theme);
    }, [theme, sessionId]);
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}&open=${sessionId}`);
    await showPanel(page, width);
    return page;
  }
  async function showPanel(page, width) {
    if (width === 360) {
      await page.locator('#sessionMore').click();
      await page.getByRole('menuitem', { name: /ToDo/ }).click();
    } else await page.locator('#todoEntry').click();
    // d は後半で完了になり畳まれる（畳んだ項目には要素を作らない）。読み込めたことは行か束で見る
    await panel(page).locator('.td-item[data-id], .td-stack').first().waitFor({ state: 'attached' });
  }
  const panel = page => page.locator('body > main > .todo-pop');
  const row = (page, id) => panel(page).locator(`.td-item[data-id="${id}"]`);
  const read = page => row(page, d).locator('.td-text');
  const mode = (page, view) => panel(page).locator(`.td-seg [data-v="${view}"]`).click();
  const widthOf = page => panel(page).evaluate(el => el.offsetWidth);

  const desktop = await openPanel(1280, 'light');
  await mode(desktop, 'list');
  await read(desktop).locator('xpath=self::*[@aria-expanded="false"]').waitFor();
  assert.equal(await read(desktop).textContent(), long);
  assert.equal(await row(desktop, d).locator('.td-owner').textContent(), '山田');
  assert.equal(await row(desktop, d).locator('.td-human').isVisible(), true);
  assert.equal(await row(desktop, a).locator('.td-text').getAttribute('role'), null);
  assert.ok((await row(desktop, d).boundingBox()).x > (await row(desktop, c).boundingBox()).x);
  assert.equal((await row(desktop, f).boundingBox()).x, (await row(desktop, c).boundingBox()).x);
  await capture(desktop, 'light-1280-list');
  const collapsed = await read(desktop).boundingBox();
  await read(desktop).press('Enter');
  assert.equal(await read(desktop).getAttribute('aria-expanded'), 'true');
  assert.ok((await read(desktop).boundingBox()).height > collapsed.height);
  await capture(desktop, 'light-1280-keyboard-expanded');
  await read(desktop).press('Space');
  assert.equal(await read(desktop).getAttribute('aria-expanded'), 'false');
  const resize = panel(desktop).locator('.td-resize-width');
  const defaultWidth = await widthOf(desktop);
  await resize.press('ArrowLeft');
  assert.equal(await widthOf(desktop), defaultWidth + 16);
  await mode(desktop, 'flow');
  assert.equal(await widthOf(desktop), 640);
  await mode(desktop, 'list');
  assert.equal(await widthOf(desktop), defaultWidth + 16);
  await desktop.reload();
  await showPanel(desktop, 1280);
  await mode(desktop, 'list');
  assert.equal(await widthOf(desktop), defaultWidth + 16);
  await resize.press('Home');
  assert.equal(await widthOf(desktop), defaultWidth);
  const corner = panel(desktop).locator('.td-resize-both');
  const { x, y, width, height } = await corner.boundingBox();
  const defaultHeight = await panel(desktop).evaluate(el => el.offsetHeight);
  await desktop.mouse.move(x + width / 2, y + height / 2);
  await desktop.mouse.down();
  await desktop.mouse.move(x + width / 2 - 50, y + height / 2 + 30, { steps: 4 });
  await desktop.mouse.up();
  assert.equal(await widthOf(desktop), defaultWidth + 50);
  assert.equal(await panel(desktop).evaluate(el => el.offsetHeight), defaultHeight + 30);
  await capture(desktop, 'light-1280-resized');
  await corner.dblclick();
  assert.equal(await widthOf(desktop), defaultWidth);
  await panel(desktop).locator('.td-max').click();
  assert.equal(await resize.isVisible(), false);
  await panel(desktop).locator('.td-max').click();
  await desktop.keyboard.press('Escape');
  await panel(desktop).waitFor({ state: 'hidden' });
  await showPanel(desktop, 1280);
  const floating = await panel(desktop).boundingBox();
  await desktop.mouse.click(floating.x - 24, floating.y + 100);
  await panel(desktop).waitFor({ state: 'hidden' });

  const dark = await openPanel(1280, 'dark');
  await mode(dark, 'flow');
  await panel(dark).locator('.td-stack').waitFor();
  assert.equal(await panel(dark).locator('.td-stack').count(), 1);
  const sibling = await row(dark, e).evaluate(el => el.style.transform);
  await read(dark).click();
  assert.equal(await read(dark).getAttribute('aria-expanded'), 'true');
  assert.equal(await row(dark, e).evaluate(el => el.style.transform), sibling);
  await capture(dark, 'dark-1280-flow-expanded');
  await read(dark).press('Space');
  assert.equal(await read(dark).getAttribute('aria-expanded'), 'false');
  const status = await invoke('todos.list', {});
  assert.equal(status.items.find(item => item.id === d).status, 'todo');
  await invoke('todos.update', { items: [{ id: e, taskId }] });
  const child = row(dark, e).getByRole('button', { name: '子の会話 ↗' });
  await child.waitFor();
  await capture(dark, 'dark-1280-linked-task');
  await child.click();
  await dark.locator('#workDialog').getByText(title, { exact: true }).first().waitFor();
  await invoke('todos.update', { items: [{ id: e, taskId: null, status: 'todo' }] });
  await dark.keyboard.press('Escape');
  await showPanel(dark, 1280);
  await mode(dark, 'flow');

  const mobile = await openPanel(360, 'light');
  await mode(mobile, 'list');
  assert.equal(await panel(mobile).locator('.td-resize-width').isVisible(), false);
  await capture(mobile, 'light-360-list');
  await read(mobile).click();
  assert.equal(await read(mobile).getAttribute('aria-expanded'), 'true');
  await capture(mobile, 'light-360-list-expanded');
  const mobileDark = await openPanel(360, 'dark');
  await mode(mobileDark, 'flow');
  await capture(mobileDark, 'dark-360-flow');

  let count = 6;
  let previous = f;
  for (const target of [10, 15, 30]) {
    const entries = [];
    const ends = [];
    for (let i = 0; i < target - count - 1; i++) {
      const lane = i % 3;
      const ref = `lane-${i}`;
      entries.push({ ref, text: `${['表示', '操作', '保存'][lane]}を確認する ${count + i + 1}`, after: [ends[lane] ?? previous] });
      ends[lane] = ref;
    }
    entries.push({ text: `確認結果をまとめる ${target}`, after: ends });
    const { items } = await invoke('todos.add', { items: entries });
    if (target === 10) {
      await invoke('todos.update', { items: [d, e, f].map(id => ({ id, status: 'done' })) });
    }
    previous = items.at(-1).id;
    count = target;
    for (const [page, size] of [[dark, 1280], [mobileDark, 360]]) {
      await panel(page).locator('.td-close').click();
      await panel(page).waitFor({ state: 'hidden' });
      await showPanel(page, size);
      assert.equal(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth), true);
      // 畳んだ完了 6 件には要素を作らない（見える行の分だけ）
      await page.waitForFunction(n => document.querySelectorAll('body > main > .todo-pop .td-item[data-id]').length === n, count - 6);
      const stack = panel(page).locator('.td-stack');
      await stack.filter({ hasText: '完了 6' }).waitFor();
      assert.equal(await stack.count(), 1);
      assert.equal(await stack.evaluate(el => el.offsetWidth), 112);
      assert.equal(await stack.evaluate(el => el.offsetHeight), size === 360 ? 36 : 28);
      assert.equal(await panel(page).locator('.td-item.gone').count(), 0);
      assert.equal(await panel(page).locator('.td-edge.pend').count() > 0, true);
      if (target === 10) {
        await stack.click();
        await stack.waitFor({ state: 'hidden' });
        assert.equal(await panel(page).locator('.td-item[data-id]:not(.gone)').count(), count);
        await panel(page).locator('.td-fold').click();
        await stack.waitFor();
        await page.waitForFunction(n => document.querySelectorAll('body > main > .todo-pop .td-item[data-id]').length === n, count - 6);
        // リストも同じ完了 6 件を 1 行に畳み、開く・畳むができる
        await mode(page, 'list');
        await stack.filter({ hasText: '完了 6' }).waitFor();
        assert.equal(await panel(page).locator('.td-item[data-id]:not(.gone)').count(), count - 6);
        assert.equal(await panel(page).locator('.td-fold').isVisible(), false);
        await capture(page, `dark-${size}-list-folded`);
        await stack.click();
        await stack.waitFor({ state: 'hidden' });
        assert.equal(await panel(page).locator('.td-item[data-id]:not(.gone)').count(), count);
        await panel(page).locator('.td-fold').click();
        await stack.waitFor();
        await mode(page, 'flow');
        await stack.waitFor();
      }
      await capture(page, `dark-${size}-flow-${count}`);
      await panel(page).locator('.td-zoom button').last().click();
      if (count === 30) await capture(page, `dark-${size}-flow-${count}-overview`);
    }
  }
  console.log('ToDo text, metadata, branches, resizing, and 10/15/30-item flows passed');

  const { items: existing } = await invoke('todos.list', {});
  await invoke('todos.remove', { ids: existing.map(item => item.id) });
  const empty = panel(mobileDark).getByText('ToDo はありません', { exact: true });
  const switcher = panel(mobileDark).locator('.td-seg');
  const firstText = '下書きを確認する';
  const secondText = '下書きを送る';
  const addInput = mobileDark.getByRole('textbox', { name: 'ToDo を追加' });
  await empty.waitFor();
  assert.equal(await switcher.isVisible(), false);
  await capture(mobileDark, 'dark-360-empty');
  await mobileDark.getByRole('button', { name: 'ToDo を追加' }).click();
  assert.equal(await addInput.evaluate(el => document.activeElement === el), true);
  await addInput.fill(firstText);
  await addInput.press('Enter');
  await switcher.waitFor();
  assert.equal(await empty.isVisible(), false);
  assert.equal(await panel(mobileDark).getAttribute('data-view'), 'list');
  assert.equal(await switcher.locator('[data-v="list"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await panel(mobileDark).locator('.td-head').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await capture(mobileDark, 'dark-360-first-item-edit');
  await mode(mobileDark, 'flow');
  assert.equal(await panel(mobileDark).getAttribute('data-view'), 'flow');
  await addInput.fill(secondText);
  await addInput.press('Enter');
  const first = mobileDark.locator('.td-item[data-id]').filter({ hasText: firstText });
  const second = mobileDark.locator('.td-item[data-id]').filter({ hasText: secondText });
  await second.waitFor();
  assert.equal(await panel(mobileDark).getAttribute('data-view'), 'flow');
  const firstBox = await first.boundingBox();
  const secondBox = await second.boundingBox();
  assert.equal(firstBox.y, secondBox.y);
  assert.ok(firstBox.x < secondBox.x);
  assert.equal(await panel(mobileDark).locator('.td-edge').count(), 0);
  const { items: independent } = await invoke('todos.list', {});
  assert.deepEqual(independent.map(item => item.after), [[], []]);
  await capture(mobileDark, 'dark-360-independent-flow');

  await mode(mobileDark, 'list');
  await first.locator('.td-text').click();
  const rename = panel(mobileDark).locator('.td-rename');
  await rename.fill('一時的な名前');
  await rename.press('Escape');
  await rename.waitFor({ state: 'detached' });
  assert.equal((await invoke('todos.list', {})).items[0].text, firstText);
  await first.locator('.td-text').click();
  await rename.fill(`${firstText}（更新）`);
  await rename.press('Enter');
  await first.getByText(`${firstText}（更新）`, { exact: true }).waitFor();

  const grip = await first.locator('.td-grip').boundingBox();
  const below = await second.boundingBox();
  const dragX = grip.x + grip.width / 2;
  await mobileDark.mouse.move(dragX, grip.y + grip.height / 2);
  await mobileDark.mouse.down();
  await mobileDark.mouse.move(dragX, below.y + below.height, { steps: 8 });
  await mobileDark.mouse.up();
  await mobileDark.waitForFunction(() => !document.querySelector('.td-item.drag'));
  const deadline = Date.now() + 3_000;
  let saved;
  do {
    saved = (await invoke('todos.list', {})).items[0].text;
    if (saved === secondText) break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(saved, secondText);
  console.log('ToDo renaming, Escape cancellation, and pointer reordering at 360px passed');

  await first.locator('.td-more').click();
  await mobileDark.getByRole('menuitem', { name: '削除' }).click();
  await first.waitFor({ state: 'detached' });
  await mode(mobileDark, 'flow');
  await second.locator('.td-more').click();
  await mobileDark.getByRole('menuitem', { name: '削除' }).click();
  await empty.waitFor();
  assert.equal(await switcher.isVisible(), false);
  assert.equal(await panel(mobileDark).getAttribute('data-view'), 'list');
  await addInput.fill(firstText);
  await addInput.press('Enter');
  await switcher.waitFor();
  assert.equal(await panel(mobileDark).getAttribute('data-view'), 'list');
  console.log('ToDo empty state, first addition, flow without dependencies, and last deletion passed');
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await cleanupTestData();
}
