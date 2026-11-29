// Run with node tests/browser/session-todo-flow-layout.mjs; set TODO_SCREENSHOTS to save the panels.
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
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-todo-flow-'));
const shots = process.env.TODO_SCREENSHOTS;
let host, client, browser;

async function seed(title, entries) {
  const { sessionId } = await client.cmd('newSession', { cwd: root, backend: 'fake' });
  await client.runTurn({ sessionId, prompt: 'echo:' + title });
  const response = await client.cmd('invoke', { op: 'todos.add', args: { sessionId, items: entries } });
  const result = response.result ?? response;
  assert.ok(result.items, result.error ?? 'todos.add returned no items');
  assert.equal(result.items.length, entries.length);
  return { sessionId, ids: result.items.map(item => item.id) };
}

const topics = ['要件を確認する', '対象のコードを読む', '試験を実行する', '差分を見直す', '文書を更新する', '画面を撮影する', '結果を整理する', '設定を確認する', '記録を確かめる', '手順をまとめる', '原因を切り分ける'];
const openNames = [
  'OpenAI の申し込み手続きを進め、請求先と上限を確認する',
  '公開版の依存ライブラリの更新案を確認する',
  '公開版の不安定な試験 2 件の再現条件を調べる',
  'Slack 通知の設定を見直し、本番への反映手順を確かめる',
  'クラウドのイメージを新しい版に差し替える',
  '公開前の確認項目を順に確かめる',
  'ログインの切れた接続を確認して入り直す',
  'サーバーの再起動後に API の応答を確認する',
  'サービスアカウントの権限と有効期限を見直す',
  '年末のリリース予定と担当を整理する',
  '公開リンクの一覧を確認し、不要なものを外す',
  '保管コピーの復元手順を試し、所要時間を記録する',
  '手元の環境を最新のベータ版に更新する',
  '夜間の保管コピーの結果と容量を確かめる',
  '接続のログ出力を見直し、切り分けやすくする',
  '自動切替の判定条件を API の仕様に合わせて直す',
  '結合試験の失敗 2 件の原因を調べる',
  '削除処理の試験ケースを追加して流す',
  '外部監視の読み取り回数を減らす改善を実装する',
  '一般提供の料金プラン案を比べ、決定事項をまとめる',
  '自動切替と自動の戻しの設計案をレビューへ出す',
  '自動切替の本番構成での試験計画を確認する',
];
const branches = [
  'API の応答時間と上限値を実測する', '認証トークンの更新時の挙動を確認する',
  '利用規約と案内文の改定案を確認する', '狭い画面での折り返しと操作領域を確かめる',
  'ダークテーマのコントラスト比を確認する', '再接続時のエラー表示と復旧手順を検証する',
  'キーボード操作と読み上げラベルを確かめる', '移行手順とロールバック手順を書き出す',
];
const finishedCount = 110;
const sources = [108, 105, 101];
const backlogEntries = [
  ...Array.from({ length: finishedCount }, (_, i) => ({
    ref: `done-${i}`, text: `${topics[i % topics.length]}（${Math.floor(i / topics.length) + 1}）`, status: 'done',
  })),
  ...openNames.map((text, i) => ({
    text, status: [3, 18, 19, 20].includes(i) ? 'doing' : 'todo',
    humanWaiting: [0, 3, 7, 12, 19].includes(i),
    ...(i >= 19 ? { after: [`done-${sources[i - 19]}`] } : {}),
  })),
];
const branchedEntries = [
  { ref: 'start', text: '対象画面の現状と問題点を洗い出す', status: 'doing' },
  ...branches.map((text, i) => ({ ref: `branch-${i}`, text, after: ['start'] })),
  { text: '全項目の検証結果をまとめて承認を仰ぐ', after: branches.map((_, i) => `branch-${i}`) },
];

const panel = page => page.locator('body > main > .todo-pop');
const card = (page, id) => panel(page).locator(`.td-item[data-id="${id}"]`);
const canvas = page => panel(page).locator('.td-canvas');
const stage = page => panel(page).locator('.td-body');
const edges = page => panel(page).locator('.td-edge:not(.out)');
const view = page => canvas(page).evaluate(el => {
  const transform = new DOMMatrixReadOnly(el.style.transform || undefined);
  return { x: transform.e, y: transform.f, zoom: transform.a };
});
const rects = (page, ids) => canvas(page).evaluate((el, ids) => {
  const items = new Map([...el.querySelectorAll('.td-item[data-id]')].map(card => [card.dataset.id, card._r]));
  return ids.map(id => items.get(id));
}, ids);

function assertGrid(cards, columns) {
  assert.ok(cards.every(card => card.o === 1));
  for (let i = 0; i < cards.length; i++) {
    const col = i % columns;
    assert.equal(cards[i].x, cards[col].x);
    if (i === 0) continue;
    if (col) {
      assert.equal(cards[i].y, cards[i - 1].y);
      assert.ok(cards[i].x > cards[i - 1].x);
    } else assert.ok(cards[i].y > cards[i - 1].y);
  }
}

async function openPanel(session, width, theme, expectedView) {
  const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(([theme, id]) => {
    localStorage.setItem('agent-host-side-tab', 'chats');
    localStorage.setItem('agent-host-view', JSON.stringify({ channelId: 'home', sessionId: id }));
    localStorage.setItem('agent-host-theme', theme);
  }, [theme, session.sessionId]);
  const page = await context.newPage();
  page.setDefaultTimeout(6_000);
  await page.goto(`http://127.0.0.1:${host.port}/?token=${host.token}&open=${session.sessionId}`);
  if (width === 360) {
    await page.locator('#sessionMore').click();
    await page.getByRole('menuitem', { name: /ToDo/ }).click();
  } else await page.locator('#todoEntry').click();
  await card(page, session.ids.at(-1)).waitFor({ state: 'attached' });
  assert.equal(await panel(page).getAttribute('data-view'), expectedView);
  return page;
}

async function capture(page, name) {
  if (shots) await panel(page).screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
}

async function checkBacklog(page, { ids }, width, theme) {
  const name = `backlog-${width}-${theme}`;
  await capture(page, `${name}-auto-list`);
  await panel(page).locator('.td-seg [data-v="flow"]').click();
  const done = ids.slice(0, finishedCount);
  const independent = ids.slice(finishedCount, -3);
  const linked = ids.slice(-3);
  const floatColumns = width === 360 ? 2 : 3;
  const maxColumns = width === 360 ? 2 : 4;
  for (const [size, columns] of [['float', floatColumns], ['max', maxColumns]]) {
    if (size === 'max') await panel(page).locator('.td-max').click();
    const stack = panel(page).getByRole('button', { name: /完了 110/ });
    assert.equal(await stack.getAttribute('aria-expanded'), 'false');
    assert.equal(await card(page, done[0]).evaluate(el => el.inert), true);
    assert.equal(await view(page).then(v => v.zoom), 1);
    assert.equal(await edges(page).count(), 3);
    const grid = await rects(page, independent);
    assertGrid(grid, columns);
    assert.ok((await rects(page, linked)).every(card => card.y + card.h < grid[0].y));
    await capture(page, `${name}-${size}`);
  }
  if (width === 1280) {
    assert.equal(await canvas(page).getAttribute('role'), 'list');
    const middle = card(page, linked[1]);
    assert.equal(await middle.getAttribute('role'), 'listitem');
    await middle.hover();
    await edges(page).locator('xpath=self::*[contains(@class, "highlight")]').waitFor({ state: 'attached' });
  }
  await panel(page).getByRole('button', { name: /完了 110/ }).press('Enter');
  const fold = panel(page).getByRole('button', { name: '完了をまとめる' });
  await fold.waitFor();
  assert.equal(await view(page).then(v => v.zoom), 1);
  assert.equal(await edges(page).count(), 3);
  assertGrid(await rects(page, done.filter((_, i) => !sources.includes(i)).concat(independent)), maxColumns);
  const bodyBox = await stage(page).boundingBox();
  const foldBox = await fold.boundingBox();
  assert.ok(bodyBox.y >= foldBox.y + foldBox.height);
  assert.equal(await view(page).then(v => v.y), 0);
  await capture(page, `${name}-max-expanded`);
  await fold.press('Enter');
  await panel(page).locator('.td-stack').waitFor();
  await panel(page).locator('.td-max').click();
  assert.equal(await view(page).then(v => v.zoom), 1);
  await panel(page).locator('.td-stack').press('Enter');
  await fold.waitFor();
  assertGrid(await rects(page, done.filter((_, i) => !sources.includes(i)).concat(independent)), floatColumns);
  await capture(page, `${name}-float-expanded`);
  await panel(page).locator('.z-fit').click();
  assert.ok(await view(page).then(v => v.zoom) < 1);
  await panel(page).locator('.td-max').click();
  assert.equal(await view(page).then(v => v.zoom), 1);
}

async function checkBranches(page, { ids }, width, theme) {
  for (const size of ['float', 'max']) {
    if (size === 'max') await panel(page).locator('.td-max').click();
    assert.equal(await view(page).then(v => v.zoom), 1);
    const [start, ...rest] = await rects(page, ids);
    const join = rest.pop();
    assert.ok(rest.every(card => card.y === rest[0].y));
    assert.ok(start.y < rest[0].y && rest[0].y < join.y);
    assert.equal(await edges(page).count(), 16);
    await capture(page, `branch-${width}-${theme}-${size}`);
  }
  const map = panel(page).locator('.td-map.on');
  await map.waitFor();
  assert.equal(await map.getAttribute('aria-hidden'), 'true');
  const box = await stage(page).boundingBox();
  const centerX = box.x + box.width / 2;
  await page.mouse.move(centerX, box.y + 120);
  const beforePan = await view(page);
  await page.mouse.down();
  await page.mouse.move(centerX + 75, box.y + 120, { steps: 5 });
  await page.mouse.up();
  assert.notEqual(await view(page).then(v => v.x), beforePan.x);
  await stage(page).dispatchEvent('wheel', { clientX: centerX, clientY: box.y + 120, deltaY: -75, bubbles: true, cancelable: true });
  assert.ok(await view(page).then(v => v.zoom) > 1);
  const beforeButton = await view(page);
  if (width === 360) await stage(page).press('-');
  else await panel(page).locator('.z-out').click();
  assert.ok(await view(page).then(v => v.zoom) < beforeButton.zoom);
  await stage(page).press('0');
  assert.ok(await view(page).then(v => v.zoom) < 1);
  await capture(page, `branch-${width}-${theme}-max-fit`);
}

try {
  host = await startServer({ dataDir: root, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: 'ja' } });
  client = await open({ ...host, autoAllow: true });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('onboardingSeen');
  const backlog = await seed('会話の ToDo の折り返しを確認する', backlogEntries);
  const branched = await seed('未完了の項目が枝分かれし合流する流れを確認する', branchedEntries);
  let executablePath = process.env.PW_CHROMIUM;
  if (!executablePath && process.platform === 'win32') {
    const cache = path.join(os.homedir(), 'AppData/Local/ms-playwright');
    const builds = (await fs.readdir(cache)).filter(n => n.startsWith('chromium_headless_shell-'));
    builds.sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)));
    if (builds[0]) executablePath = path.join(cache, builds[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  }
  browser = await chromium.launch({ executablePath });
  if (shots) await fs.mkdir(shots, { recursive: true });
  for (const width of [1280, 360]) {
    for (const theme of ['light', 'dark']) {
      const list = await openPanel(backlog, width, theme, 'list');
      await checkBacklog(list, backlog, width, theme);
      await list.context().close();
      const flow = await openPanel(branched, width, theme, 'flow');
      await checkBranches(flow, branched, width, theme);
      await flow.context().close();
      console.log(`Passed ${width}px / ${theme}: automatic view, grid, preserved branches, and navigation`);
    }
  }
} finally {
  await browser?.close();
  client?.close();
  await host?.stop();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await cleanupTestData();
}
