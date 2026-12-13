// Run with node tests/browser/session-todo-improvements.mjs (Playwright and Chromium required).
import '../lib/source-read-guard.cjs';
import { cleanupTestData } from '../lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || (process.platform === 'win32'
  ? 'C:/Program Files/nodejs/node_modules/@playwright/cli/node_modules/playwright-core' : 'playwright-core'));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-improvements-'));
const shots = process.env.TODO_SCREENSHOTS;
const long = '画面を切り替えずに、会話の ToDo の全文を確認します。'.repeat(8);
let host, client, browser;
try {
  host = await startServer({ dataDir: root, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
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
    name: 'pleiad_delegate', arguments: { backend: 'fake', kind: 'mechanical', title, task: 'echo:子の会話の開き先を確認する' },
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
      localStorage.setItem('pleiad-side-tab', 'chats');
      localStorage.setItem('pleiad-view', JSON.stringify({ channelId: 'home', sessionId: id }));
      localStorage.setItem('pleiad-theme', theme);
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
  const titleOf = (page, id) => row(page, id).locator('.td-title');
  const opener = (page, id) => row(page, id).locator('.td-open');
  const sheet = page => page.locator('dialog.todo-page');
  const nameBox = page => sheet(page).getByRole('textbox', { name: '名前', exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const mode = (page, view) => panel(page).locator(`.td-seg [data-v="${view}"]`).click();
  const widthOf = page => panel(page).evaluate(el => el.offsetWidth);
  const listed = async id => (await invoke('todos.list', {})).items.find(item => item.id === id);
  // 題の無い項目は、本文の最初の「。」の手前を題として見せる
  const derived = long.split('。')[0];
  const answerLabel = '人の返事待ち（会話で答える）';

  const desktop = await openPanel(1280, 'light');
  await mode(desktop, 'list');
  // 行は題だけ。右の小さな印: ◆（人の返事待ち）と担当
  await titleOf(desktop, d).waitFor();
  assert.equal(await titleOf(desktop, d).textContent(), derived);
  assert.equal(await row(desktop, d).locator('.td-owner').getAttribute('aria-label'), '担当: 山田');
  const ask = row(desktop, d).getByRole('button', { name: answerLabel, exact: true });
  assert.equal(await ask.isEnabled(), true);
  assert.equal(await row(desktop, a).getByRole('button', { name: answerLabel, exact: true }).count(), 0);
  assert.ok((await row(desktop, d).boundingBox()).x > (await row(desktop, c).boundingBox()).x);
  assert.equal((await row(desktop, f).boundingBox()).x, (await row(desktop, c).boundingBox()).x);
  await capture(desktop, 'light-1280-list');
  // 題を押すとページが開く。題は名前の欄、本文は全文
  await opener(desktop, d).click();
  await sheet(desktop).waitFor();
  assert.equal(await sheet(desktop).getAttribute('aria-label'), derived);
  assert.equal(await nameBox(desktop).inputValue(), derived);
  assert.equal((await sheet(desktop).locator('.tdp-body').innerText()).trim(), long);
  assert.equal(await sheet(desktop).getByRole('button', { name: '◆ 会話で答える ↗', exact: true }).isEnabled(), true);
  assert.equal(await opener(desktop, d).getAttribute('aria-expanded'), 'true');
  await capture(desktop, 'light-1280-page');
  await desktop.keyboard.press('Escape');
  await sheet(desktop).waitFor({ state: 'detached' });
  assert.equal(await panel(desktop).isVisible(), true);
  assert.ok(await focused(opener(desktop, d)));
  // 題はページで直す（Esc で戻す、Enter で保存）。本文はそのまま
  await opener(desktop, a).click();
  await nameBox(desktop).fill('一時的な名前');
  await nameBox(desktop).press('Escape');
  assert.equal(await nameBox(desktop).inputValue(), names[0]);
  assert.equal(await sheet(desktop).isVisible(), true);
  await nameBox(desktop).fill('要件を確かめる');
  await nameBox(desktop).press('Enter');
  await titleOf(desktop, a).filter({ hasText: '要件を確かめる' }).waitFor();
  const renamed = await listed(a);
  assert.deepEqual([renamed.title, renamed.text], ['要件を確かめる', names[0]]);
  // 次の作業を押すと、同じページにその項目が出る。本文の無い項目は「本文を書く」から書き、Esc で保存して戻る
  await sheet(desktop).locator('.tdp-cell').filter({ hasText: names[1] }).click();
  const writeBody = sheet(desktop).getByRole('button', { name: '本文を書く', exact: true });
  await writeBody.waitFor();
  assert.equal(await nameBox(desktop).inputValue(), names[1]);
  await writeBody.click();
  const source = sheet(desktop).getByRole('textbox', { name: '本文', exact: true });
  await source.fill('画面と保存の 2 つに分ける。');
  await source.press('Escape');
  await sheet(desktop).locator('.tdp-body').getByText('画面と保存の 2 つに分ける。', { exact: true }).waitFor();
  const written = await listed(b);
  assert.deepEqual([written.title, written.text], [names[1], '画面と保存の 2 つに分ける。']);
  assert.equal(await titleOf(desktop, b).textContent(), names[1]);
  await capture(desktop, 'light-1280-page-body');
  // 状態の欄は 3 つから 1 つを選ぶメニュー。Esc はメニューだけを閉じる
  await sheet(desktop).getByRole('button', { name: '状態: 完了', exact: true }).click();
  const radios = desktop.getByRole('menuitemradio');
  assert.deepEqual(await radios.locator('.lbl').allTextContents(), ['未着手', '進行中', '完了']);
  assert.equal(await radios.filter({ hasText: '完了' }).getAttribute('aria-checked'), 'true');
  await desktop.keyboard.press('Escape');
  await radios.first().waitFor({ state: 'hidden' });
  assert.equal(await sheet(desktop).isVisible(), true);
  await desktop.keyboard.press('Escape');
  await sheet(desktop).waitFor({ state: 'detached' });
  assert.equal((await listed(b)).status, 'done');
  const resize = panel(desktop).locator('.td-resize-width');
  const defaultWidth = await widthOf(desktop);
  await resize.press('ArrowLeft');
  assert.equal(await widthOf(desktop), defaultWidth + 16);
  await mode(desktop, 'flow');
  // フローは箱の地の無い題だけの並びなので、窓は 480px
  assert.equal(await widthOf(desktop), 480);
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
  // ◆ は会話の入力欄で答える。パネルは閉じ、入力欄に入力の位置が来る
  await showPanel(desktop, 1280);
  await row(desktop, d).getByRole('button', { name: answerLabel, exact: true }).click();
  await panel(desktop).waitFor({ state: 'hidden' });
  await desktop.waitForFunction(() => document.activeElement?.id === 'prompt');
  // 題には字数の上限が無い。ページの題は折り返して高さが伸び、欄の中で切れずに全部見える（ここから先の d は長い題で撮る）
  const longTitle = '古い手順で作った項目では本文の最初の文がそのまま題になるので、題がとても長くなることがあり、その場合でもページの題は折り返して全部が見えるようにする';
  await invoke('todos.update', { items: [{ id: d, title: longTitle }] });
  const titleFits = page => nameBox(page).evaluate(el => ({
    whole: el.scrollHeight <= el.clientHeight + 1,
    lines: el.clientHeight / (parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2),
  }));
  await showPanel(desktop, 1280);
  await titleOf(desktop, d).filter({ hasText: longTitle }).waitFor();
  await opener(desktop, d).click();
  await sheet(desktop).waitFor();
  assert.equal(await nameBox(desktop).inputValue(), longTitle);
  const fitDesktop = await titleFits(desktop);
  assert.ok(fitDesktop.whole && fitDesktop.lines >= 1.8, JSON.stringify(fitDesktop));
  await capture(desktop, 'light-1280-page-long-title');
  await desktop.keyboard.press('Escape');
  await sheet(desktop).waitFor({ state: 'detached' });

  const dark = await openPanel(1280, 'dark');
  await mode(dark, 'flow');
  await panel(dark).locator('.td-stack').waitFor();
  assert.equal(await panel(dark).locator('.td-stack').count(), 1);
  // フローでも題を押すとページが開く。箱の並びは動かない
  const sibling = await row(dark, e).evaluate(el => el.style.transform);
  await opener(dark, d).click();
  await sheet(dark).waitFor();
  assert.equal(await row(dark, e).evaluate(el => el.style.transform), sibling);
  assert.ok((await titleFits(dark)).whole);
  await capture(dark, 'dark-1280-flow-page');
  await dark.keyboard.press('Escape');
  await sheet(dark).waitFor({ state: 'detached' });
  // 見るだけの状態では、印を押しても状態は変わらず、ページも開かない
  const viewMark = row(dark, d).locator('.td-mark');
  assert.equal(await viewMark.getAttribute('aria-disabled'), 'true');
  await viewMark.click({ force: true });
  assert.equal(await sheet(dark).count(), 0);
  assert.equal((await listed(d)).status, 'todo');
  await invoke('todos.update', { items: [{ id: e, taskId }] });
  const child = row(dark, e).getByRole('button', { name: '子の会話', exact: true });
  await child.waitFor();
  await capture(dark, 'dark-1280-linked-task');
  // ページの「子の会話」の欄から、子の会話を開く（ページは閉じる）
  await opener(dark, e).click();
  await sheet(dark).getByRole('button', { name: '会話を開く ↗', exact: true }).click();
  await sheet(dark).waitFor({ state: 'detached' });
  await dark.locator('#workDialog').getByText(title, { exact: true }).first().waitFor();
  await invoke('todos.update', { items: [{ id: e, taskId: null, status: 'todo' }] });
  await dark.keyboard.press('Escape');
  await showPanel(dark, 1280);
  await mode(dark, 'flow');

  const mobile = await openPanel(360, 'light');
  await mode(mobile, 'list');
  assert.equal(await panel(mobile).locator('.td-resize-width').isVisible(), false);
  await capture(mobile, 'light-360-list');
  // 幅の狭い画面では、ページは全幅で開き、「戻る」に入力の位置が来る
  await opener(mobile, d).click();
  const back = sheet(mobile).getByRole('button', { name: '戻る', exact: true });
  await back.waitFor();
  assert.ok(await focused(back));
  assert.equal(await sheet(mobile).evaluate(el => el.offsetWidth), 360);
  // 狭い幅では題がもっと多くの行に折り返す
  const fitMobile = await titleFits(mobile);
  assert.ok(fitMobile.whole && fitMobile.lines > fitDesktop.lines, JSON.stringify([fitMobile, fitDesktop]));
  await capture(mobile, 'light-360-page');
  await back.click();
  await sheet(mobile).waitFor({ state: 'detached' });
  assert.ok(await focused(opener(mobile, d)));
  const mobileDark = await openPanel(360, 'dark');
  await mode(mobileDark, 'flow');
  await capture(mobileDark, 'dark-360-flow');
  // 狭い幅のフローでも、題を押すと全幅のページが開く
  await opener(mobileDark, d).click();
  const darkBack = sheet(mobileDark).getByRole('button', { name: '戻る', exact: true });
  await darkBack.waitFor();
  assert.ok((await titleFits(mobileDark)).whole);
  await capture(mobileDark, 'dark-360-page');
  await darkBack.click();
  await sheet(mobileDark).waitFor({ state: 'detached' });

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
  console.log('ToDo titles, page, metadata, branches, resizing, and 10/15/30-item flows passed');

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
  console.log('360px dark ToDo header', await panel(mobileDark).locator('.td-head').evaluate(el => ({ width: el.clientWidth, scrollWidth: el.scrollWidth, closeRight: el.querySelector('.td-close').getBoundingClientRect().right })));
  assert.equal(await panel(mobileDark).locator('.td-head').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  // 題は畳むか全部見せるかのどちらか（途中で切れた「T」にしない）
  const headTitleFits = () => panel(mobileDark).locator('.td-ttl').evaluate(el => !el.offsetParent || el.scrollWidth <= el.clientWidth + 1);
  assert.equal(await headTitleFits(), true);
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
  assert.equal(await headTitleFits(), true);
  await capture(mobileDark, 'dark-360-independent-flow');

  await mode(mobileDark, 'list');
  const mobileBack = sheet(mobileDark).getByRole('button', { name: '戻る', exact: true });
  await first.locator('.td-open').click();
  await nameBox(mobileDark).fill('一時的な名前');
  await nameBox(mobileDark).press('Escape');
  assert.equal(await nameBox(mobileDark).inputValue(), firstText);
  assert.equal((await invoke('todos.list', {})).items[0].title, firstText);
  await nameBox(mobileDark).fill(`${firstText}（更新）`);
  await nameBox(mobileDark).press('Enter');
  await first.getByText(`${firstText}（更新）`, { exact: true }).waitFor();
  await mobileBack.click();
  await sheet(mobileDark).waitFor({ state: 'detached' });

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
    saved = (await invoke('todos.list', {})).items[0].title;
    if (saved === secondText) break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(saved, secondText);
  // つかんで動かした時はページを開かない
  assert.equal(await sheet(mobileDark).count(), 0);
  console.log('ToDo renaming, Escape cancellation, and pointer reordering at 360px passed');

  // 削除はページの「その他の操作」から。消すとページも閉じる
  const removeFromPage = async item => {
    await item.locator('.td-open').click();
    await sheet(mobileDark).getByRole('button', { name: 'その他の操作', exact: true }).click();
    await mobileDark.getByRole('menuitem', { name: '削除' }).click();
    await sheet(mobileDark).waitFor({ state: 'detached' });
  };
  await removeFromPage(first);
  await first.waitFor({ state: 'detached' });
  await mode(mobileDark, 'flow');
  await removeFromPage(second);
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
