import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { createPlusWorkspacePages } from '../../core/plus/workspace-pages.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const output = process.env.WORKSPACE_DB_SHOTS;
const mockups = process.env.WORKSPACE_DB_MOCKS;
const first = 'ヘルプの更新';
const second = 'オンボーディング改善';
const third = '公開チェック';

function seed(dir) {
  const store = openWorkspaceData(dir);
  try {
    const root = store.createPage({ title: '案件管理' });
    const linked = store.createPage({ title: '週次レビュー' });
    const amount = id();
    const estimates = store.createDatabase({ title: '見積もり', properties: [{ id: amount, name: '金額', kind: 'number' }] }).database;
    const refs = [['設計', 240000], ['実装', 420000], ['運用', 80000]].map(([title, value]) =>
      store.createRow({ databaseId: estimates.id, title, cells: { [amount]: value } }).id);
    const status = id(), person = id(), date = id(), relation = id(), rollup = id(), formula = id();
    const options = ['未着手', '進行中', '完了'].map(label => ({ id: id(), label }));
    const table = id(), board = id(), list = id(), calendar = id();
    const result = store.createDatabase({
      title: '案件', parentId: root.id, inline: true, properties: [
        { id: status, name: '状態', kind: 'select', options },
        { id: person, name: '担当', kind: 'person' },
        { id: date, name: '期限', kind: 'date' },
        { id: relation, name: '見積もり', kind: 'relation', databaseId: estimates.id, multiple: true },
        { id: rollup, name: '見積合計', kind: 'rollup', relationId: relation, propertyId: amount, operation: 'sum' },
      ],
      views: [
        { id: table, kind: 'table', name: '表', settings: { titleName: '案件名', columnWidths: {
          title: 192, [status]: 106, [person]: 106, [date]: 88, [relation]: 132, [rollup]: 120,
        } } },
        { id: board, kind: 'board', name: 'ボード', settings: { propertyId: status } },
        { id: list, kind: 'list', name: 'リスト' },
        { id: calendar, kind: 'calendar', name: 'カレンダー', settings: { propertyId: date } },
      ],
    });
    const { database, blockId } = result;
    const calculation = store.parseFormula({ databaseId: database.id, source: 'round(prop("見積合計") * 1.10, 0)' });
    store.saveDatabase({ id: database.id, ifRevision: database.revision,
      properties: [...database.properties, { id: formula, name: '税込見積', kind: 'formula', formula: calculation }],
      views: database.views });
    const { results: [linkBlock] } = store.editBlocks({ id: linked.id, ifRevision: linked.revision, edits: [
      { type: 'insert', block: { type: 'databaseView', attrs: { databaseId: database.id, viewId: board, display: 'linked' } } },
    ] });
    const entries = [
      [first, 1, '佐藤 美咲', '2026-12-02', [refs[0], refs[1]], '公開前に新しい設定画面の画像へ差し替える。'],
      [second, 0, '田中 翔', '2026-12-04', [refs[1]], '初回ログインから新規チャット開始までを確認する。'],
      [third, 2, '鈴木 彩', '2026-11-30', [refs[2]], 'ライトとダークの表示を確認した。'],
    ];
    for (const [title, stage, owner, day, related, body] of entries) {
      const row = store.createRow({ databaseId: database.id, title,
        cells: { [status]: options[stage].id, [person]: owner, [date]: { date: day }, [relation]: related } });
      store.editBlocks({ id: row.id, ifRevision: row.revision, edits: [
        { type: 'insert', block: { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '内容' }] } },
        { type: 'insert', block: { type: 'paragraph', content: [{ type: 'text', text: body }] } },
      ] });
    }
    return { page: root.id, block: blockId, design: refs[0], linkPage: linked.id, linkBlock, database: database.id, table, status, date, relation, formula };
  } finally { store.close(); }
}

function seedPlus(store) {
  const page = store.createPage({ title: '案件管理' });
  const person = id(), status = id(), parent = id();
  const todo = id();
  const { database, blockId } = store.createDatabase({
    title: '案件', parentId: page.id, inline: true,
    properties: [
      { id: person, name: '担当', kind: 'person' },
      { id: status, name: '状態', kind: 'select', options: [{ id: todo, label: '未着手' }] },
    ],
    views: [{ id: id(), kind: 'table', name: '表' }],
  });
  store.saveDatabase({ id: database.id, ifRevision: database.revision,
    properties: [...database.properties, { id: parent, name: '親アイテム', kind: 'relation', databaseId: database.id, multiple: false }],
    views: [
      { ...database.views[0], settings: { subItems: parent } },
      { id: id(), kind: 'board', name: 'ボード', settings: { propertyId: status } },
    ],
  });
  store.createRow({ databaseId: database.id, title: first, cells: { [person]: '佐藤 美咲' } });
  store.createRow({ databaseId: database.id, title: second });
  return { page: page.id, block: blockId, database: database.id };
}

const button = (container, name) => container.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
// 列の見出し → メニュー →「プロパティの設定」で、設定のダイアログを開く
const openPropertySettings = async (page, name) => {
  await button(page, name + 'のプロパティを編集').click();
  await page.getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: 'プロパティの設定', exact: true }).click();
};
const row = (page, name) => button(page, name + 'を開く');
// A board card is one box: pressing it (or Enter on it) opens the row
const card = (container, name) => container.getByRole('group', { name, exact: true });
const focus = locator => locator.evaluate(element => element === document.activeElement);
async function tableTitles(page) {
  return page.getByRole('table').locator('tbody .workspace-db-title-cell input').evaluateAll(inputs => inputs.map(input => input.value));
}
async function saveShot(page, name) {
  if (output) await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
}
async function compare(browser, name) {
  if (!output || !mockups) return;
  const [approved, actual] = await Promise.all([
    fs.readFile(path.join(mockups, name + '.png')),
    fs.readFile(path.join(output, name + '.png')),
  ]);
  const width = name.includes('360') ? 360 : 1280;
  const page = await browser.newPage({ viewport: { width: width * 2, height: width === 360 ? 832 : 932 } });
  try {
    await page.setContent('<style>body{margin:0;display:flex;font:14px sans-serif;background:#fff}figure{margin:0}figcaption{line-height:32px;padding-inline:12px}img{display:block}</style>' +
      [[approved, '承認済みモック'], [actual, 'React 実装']].map(([bytes, title]) =>
        '<figure><figcaption>' + title + '</figcaption><img width="' + width + '" src="data:image/png;base64,' +
        bytes.toString('base64') + '"></figure>').join(''));
    await page.screenshot({ path: path.join(output, 'compare-' + name + '.png'), fullPage: true });
  } finally { await page.close(); }
}

const worktreeTemporary = fileURLToPath(new URL('../../temporary/', import.meta.url));
await fs.mkdir(worktreeTemporary, { recursive: true });
const dir = await fs.mkdtemp(path.join(worktreeTemporary, 'workspace-database-browser-'));
let server, browser, plus, fake;
try {
  const fixture = seed(dir);
  plus = await startFakePlus();
  const legacyWorkspaceData = process.env.TEST_PLUS_LEGACY_WORKSPACE_DATA === '1';
  fake = installFakePlusWorkspace(plus, { dir: path.join(dir, 'plus'), legacyWorkspaceData });
  const organization = fake.addWorkspace({ name: '制作チーム', dir: path.join(dir, 'organization') });
  const plusFixture = fake.withStore(seedPlus, organization);
  const client = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const relay = createPlusWorkspacePages({ session: { client,
    status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }) } });
  await relay.run('selectWorkspace', { id: organization.tenantId });
  const authorize = req => req.socket.remoteAddress === '127.0.0.1';
  const handle = makeWorkspaceDataHttp(dir, { authorize, log: console.error });
  const handlePlus = makeWorkspaceDataHttp(dir, { authorize, log: console.error, backend: relay });
  server = await createServer({
    configFile: false,
    clearScreen: false,
    cacheDir: path.join(dir, 'vite-cache'),
    optimizeDeps: { entries: ['tests/browser/fixtures/workspace-database.html'] },
    plugins: [react(), {
      name: 'workspace-database-browser-api',
      // Plus provides this module in production; the fixture uses the local workspace API.
      resolveId(id) { if (id === '/lib/host-cache.mjs') return '\0workspace-database-host-cache'; },
      load(id) { if (id === '\0workspace-database-host-cache') return 'export {};'; },
      configureServer(vite) {
        vite.middlewares.use('/fixture-plus', (req, res) => void handlePlus(req, res, '/workspace-data' + req.url));
        vite.middlewares.use((req, res, next) => req.url?.startsWith('/workspace-data/')
          ? void handle(req, res, req.url) : next());
      },
    }],
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  });
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM, downloadsPath: path.join(dir, 'downloads') });
  if (output) await fs.mkdir(output, { recursive: true });
  const base = 'http://127.0.0.1:' + server.httpServer.address().port + '/tests/browser/fixtures/workspace-database.html?';
  const url = (theme, linked = false) => base + new URLSearchParams({ ids: JSON.stringify(fixture), theme, linked: String(linked) });

  const sizes = [{ width: 1280, height: 900 }, { width: 360, height: 800 }];
  for (const viewport of sizes) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    try {
      await page.goto(url(theme));
      await row(page, first).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
      const checkRelation = async area => assert.equal(
        await area.getByRole('link', { name: '設計', exact: true }).getAttribute('href'), '#pleiad/pages/' + fixture.design);
      await checkRelation(page.getByRole('table'));
      await saveShot(page, `database-${viewport.width}-${theme}`);
      const title = page.getByRole('textbox', { name: 'データベース名', exact: true });
      assert.equal(await title.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
      await title.fill('公開案件');
      await saveShot(page, `database-title-edit-${viewport.width}-${theme}`);
      await title.press('Escape');
      assert.equal(await title.inputValue(), '案件');
      await row(page, first).click();
      await page.getByRole('heading', { name: first, exact: true }).waitFor();
      await page.getByText('公開前に新しい設定画面の画像へ差し替える。', { exact: true }).waitFor();
      await checkRelation(page.locator('.wp-right-pane-row'));
      if (viewport.width === 360) {
        const detail = dialog(page, first);
        assert.equal((await detail.boundingBox()).width, 360);
        assert.equal((await detail.boundingBox()).height, viewport.height);
        assert.equal(await detail.getAttribute('aria-modal'), 'true');
        if (theme === 'dark') await saveShot(page, 'database-row-360-dark');
      } else {
        const detail = page.getByRole('complementary', { name: first, exact: true });
        const table = page.getByRole('region', { name: '表を横にスクロール', exact: true });
        assert.ok((await detail.boundingBox()).x >= (await table.boundingBox()).x + (await table.boundingBox()).width);
        await saveShot(page, `database-a-row-1280-${theme}`);
        // Give the fixture the same page boundary as the app, beside the navigation.
        const main = page.getByRole('main');
        await main.evaluate(element => { element.id = 'appAreaBodies'; element.style.height = '100dvh'; });
        await button(page, '行を全面で開く').click();
        assert.deepEqual(await dialog(page, first).boundingBox(), await page.locator('.wp-right-pane-shell').boundingBox());
        await button(page, '右側に戻す').click();
        await main.evaluate(element => { element.removeAttribute('id'); element.style.height = ''; });
      }
      await page.keyboard.press('Escape');
      await button(page, '行を閉じる').waitFor({ state: 'detached' });
      // A narrow screen folds the view tabs into one "name ▾" button
      if (viewport.width < 530) {
        await button(page, 'ビュー').click();
        await page.getByRole('menuitem', { name: 'ボード', exact: true }).click();
      } else await tab(page, 'ボード').click();
      const stage = page.getByRole('region', { name: '進行中', exact: true });
      await checkRelation(stage);
      await button(stage, '「進行中」の操作').click();
      const menu = page.getByRole('menu', { name: '「進行中」の操作', exact: true });
      await menu.getByRole('menuitem', { name: 'アイコン', exact: true }).waitFor();
      await saveShot(page, `database-board-menu-${viewport.width}-${theme}`);
      await page.keyboard.press('Escape');
      await button(page, '＋ ステータス').click();
      const addStatus = dialog(page, '＋ ステータス');
      await addStatus.getByLabel('新しい選択肢').fill('公開待ち');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
      await saveShot(page, `database-board-add-${viewport.width}-${theme}`);
    } finally { await page.close(); }
  }
  for (const name of ['database-1280-light', 'database-1280-dark', 'database-360-light', 'database-360-dark',
    'database-a-row-1280-light', 'database-a-row-1280-dark', 'database-row-360-dark']) await compare(browser, name);
  console.log('Desktop and mobile row detail, both themes, screenshot pairs');

  // ボードのカードの落とす線・条件のチップ・キーボードの印を、1280 と 800 の窓でライトとダークの両方で撮る
  for (const width of [1280, 800]) for (const theme of ['light', 'dark']) {
    const shot = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    try {
      await shot.goto(url(theme));
      await row(shot, first).waitFor();
      // 800 の窓は本文が 530px 以下になり、ビューのタブは「表 ▾」の 1 つのボタンに畳まれる
      const showView = async name => {
        if (width < 900) {
          await button(shot, 'ビュー').click();
          await shot.getByRole('menuitem', { name, exact: true }).click();
        } else await tab(shot, name).click();
      };
      await showView('ボード');
      const doing = shot.getByRole('region', { name: '進行中', exact: true });
      const todo = shot.getByRole('region', { name: '未着手', exact: true });
      // Tab で入ったカードの印
      await card(doing, first).focus();
      await shot.keyboard.press('Shift+Tab');
      await shot.keyboard.press('Tab');
      assert.equal(await focus(card(doing, first)), true);
      assert.equal(await shot.evaluate(() => document.documentElement.scrollWidth), width);
      await saveShot(shot, `board-card-focus-${width}-${theme}`);
      const from = await card(doing, first).boundingBox();
      const to = await card(todo, second).boundingBox();
      await shot.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await shot.mouse.down();
      await shot.mouse.move(to.x + to.width / 2, to.y + to.height / 4, { steps: 6 });
      await shot.waitForFunction(() => document.querySelector('.workspace-db-card[data-drop-before]'));
      await saveShot(shot, `board-drop-before-${width}-${theme}`);
      await shot.mouse.move(to.x + to.width / 2, to.y + to.height * 3 / 4, { steps: 6 });
      await shot.waitForFunction(() => document.querySelector('.workspace-db-card[data-drop-after]'));
      await saveShot(shot, `board-drop-end-${width}-${theme}`);
      await shot.mouse.up();
      // 元の列へ戻す（次の窓も同じ画面から始める）
      await card(todo, first).waitFor();
      await button(todo, first + 'を別のグループへ移動').press('Enter');
      await button(todo, '進行中へ移動').press('Enter');
      await card(doing, first).waitFor();
      await showView('表');
      await button(shot, '絞り込み').click();
      const filter = dialog(shot, '絞り込み');
      await filter.getByRole('textbox', { name: '案件名' }).fill('更新');
      await button(filter, '適用').click();
      const chip = shot.getByRole('button', { name: '条件を編集 案件名 含む 更新', exact: true });
      await chip.waitFor();
      await chip.focus();
      await shot.keyboard.press('Shift+Tab');
      await shot.keyboard.press('Tab');
      assert.equal(await focus(chip), true);
      await saveShot(shot, `condition-chip-${width}-${theme}`);
      await shot.keyboard.press('Enter');
      await dialog(shot, '絞り込み').waitFor();
      await saveShot(shot, `condition-chip-open-${width}-${theme}`);
      await shot.keyboard.press('Escape');
      await dialog(shot, '絞り込み').waitFor({ state: 'detached' });
      assert.equal(await focus(chip), true);
      // 条件を外して元に戻す
      await button(shot, '絞り込み').click();
      await button(dialog(shot, '絞り込み'), '条件を削除 案件名 含む 更新').click();
      await button(dialog(shot, '絞り込み'), '適用').click();
      await row(shot, second).waitFor();
    } catch (error) {
      await saveShot(shot, `FAILED-${width}-${theme}`);
      throw error;
    } finally { await shot.close(); }
  }
  console.log('Board drop line, condition chip and keyboard focus at 1280 and 800, both themes');

  const page = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce', acceptDownloads: true });
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  await page.goto(url('light'));
  await row(page, first).waitFor();
  await tab(page, '表').focus();
  await page.keyboard.press('ArrowRight');
  const done = page.getByRole('region', { name: '完了', exact: true });
  await done.waitFor();
  assert.equal(await focus(tab(page, 'ボード')), true);
  // カードの上に落とすとそのカードの前へ並べ替わる。列の余白（最後のカードのすぐ下）へ落とし、並びを変えずに移す
  const doneBox = await done.boundingBox();
  const lastCard = await done.locator('.workspace-db-card').last().boundingBox();
  await card(page, first).dragTo(done, { targetPosition: { x: 4, y: lastCard.y + lastCard.height + 4 - doneBox.y } });
  await card(done, first).waitFor();
  await button(done, first + 'を別のグループへ移動').press('Enter');
  await button(done, '進行中へ移動').press('Enter');
  await card(page.getByRole('region', { name: '進行中', exact: true }), first).waitFor();
  // ボードの見出し: その場で改名し、右端から追加し、削除は件数を確かめてから「未設定」へ戻す
  let doing = page.getByRole('region', { name: '進行中', exact: true });
  await button(doing, '名前を変更').click();
  let groupName = page.getByRole('textbox', { name: '選択肢の名前', exact: true });
  await groupName.fill('作業中');
  await groupName.press('Enter');
  doing = page.getByRole('region', { name: '作業中', exact: true });
  await doing.waitFor();
  await button(page, '＋ ステータス').click();
  let addStatus = dialog(page, '＋ ステータス');
  await addStatus.getByLabel('新しい選択肢').fill('レビュー');
  await button(addStatus, '追加').click();
  const review = page.getByRole('region', { name: 'レビュー', exact: true });
  await review.waitFor();
  await button(doing, first + 'を別のグループへ移動').click();
  await button(doing, 'レビューへ移動').click();
  await card(review, first).waitFor();
  await button(review, '「レビュー」の操作').click();
  await page.getByRole('menu', { name: '「レビュー」の操作', exact: true }).getByRole('menuitem', { name: '削除', exact: true }).click();
  const removal = dialog(page, '削除する');
  await removal.getByRole('heading', { name: '「状態」の選択肢「レビュー」を削除します', exact: true }).waitFor();
  await removal.getByText('「状態」の値 1 件が消えます。', { exact: true }).waitFor();
  await button(removal, '削除する').click();
  await review.waitFor({ state: 'detached' });
  const unset = page.getByRole('region', { name: '未設定', exact: true });
  await card(unset, first).waitFor();
  assert.equal(await button(unset, '名前を変更').count(), 0);
  await button(unset, first + 'を別のグループへ移動').click();
  await button(unset, '作業中へ移動').click();
  await card(doing, first).waitFor();
  await button(doing, '「作業中」の操作').click();
  await page.getByRole('menu', { name: '「作業中」の操作', exact: true }).getByRole('menuitemradio', { name: 'グリーン', exact: true }).click();
  await doing.locator('[data-color="green"]').waitFor();
  await saveShot(page, 'database-board-manage-1280-light');
  await button(doing, '「作業中」の操作').click();
  await page.getByRole('menu', { name: '「作業中」の操作', exact: true }).getByRole('menuitemradio', { name: 'デフォルト', exact: true }).click();
  await doing.locator('[data-color="default"]').waitFor();
  await button(doing, '名前を変更').click();
  groupName = page.getByRole('textbox', { name: '選択肢の名前', exact: true });
  await groupName.fill('進行中');
  await groupName.press('Enter');
  await page.getByRole('region', { name: '進行中', exact: true }).waitFor();
  await tab(page, 'リスト').click();
  await page.getByRole('list').waitFor();
  await tab(page, 'カレンダー').click();
  await page.locator('.workspace-db-month').waitFor();
  assert.equal(await page.locator('.workspace-db-weekday').count(), 7);
  await tab(page, '表').click();
  await row(page, first).waitFor();
  await button(page, 'ビューを追加').click();
  let panel = dialog(page, 'ビューを追加');
  await panel.getByLabel('ビューの種類').selectOption('list');
  await panel.getByLabel('ビュー名').fill('優先案件');
  await button(panel, 'ビューを追加').click();
  await tab(page, '優先案件').waitFor();
  await page.waitForFunction(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent === '優先案件');
  await button(page, '表示プロパティとグループ').click();
  panel = dialog(page, '表示プロパティとグループ');
  await panel.getByLabel('グループ化').selectOption(fixture.status);
  await panel.getByRole('checkbox', { name: '担当', exact: true }).uncheck();
  await button(panel, '適用').click();
  await page.getByRole('heading', { name: /^進行中/ }).waitFor();
  await tab(page, '表').click();
  await row(page, first).waitFor();
  console.log('Tab keyboard navigation, board drag and keyboard movement, list, calendar, new grouped view');

  // ボードのカード: 押すと右のパネルが開き、Tab で入って Enter でも開く。ドラッグ中は落とす位置に線が出て、最後のカードの下にも出る
  await tab(page, 'ボード').click();
  const doingColumn = page.getByRole('region', { name: '進行中', exact: true });
  await card(doingColumn, first).click();
  await page.getByRole('complementary', { name: first, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await button(page, '行を閉じる').waitFor({ state: 'detached' });
  await card(doingColumn, first).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('complementary', { name: first, exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await button(page, '行を閉じる').waitFor({ state: 'detached' });
  assert.equal(await focus(card(doingColumn, first)), true);
  {
    const todoColumn = page.getByRole('region', { name: '未着手', exact: true });
    const source = card(doingColumn, first);
    const target = card(todoColumn, second);
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 4, { steps: 6 });
    await page.waitForFunction(() => document.querySelector('.workspace-db-card[data-drop-before]'));
    await saveShot(page, 'board-drop-line-before');
    await page.mouse.move(to.x + to.width / 2, to.y + to.height * 3 / 4, { steps: 6 });
    await page.waitForFunction(() => document.querySelector('.workspace-db-card[data-drop-after]'));
    assert.equal(await target.evaluate(element => getComputedStyle(element, '::after').height), '2px');
    await saveShot(page, 'board-drop-line-end');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.workspace-db-card[data-drop-before], .workspace-db-card[data-drop-after]'));
    // 元の列へ戻す
    await card(todoColumn, first).waitFor();
    await button(todoColumn, first + 'を別のグループへ移動').press('Enter');
    await button(todoColumn, '進行中へ移動').press('Enter');
    await card(doingColumn, first).waitFor();
  }
  await tab(page, '表').click();
  await row(page, first).waitFor();

  await button(page, '絞り込み').click();
  panel = dialog(page, '絞り込み');
  await panel.getByRole('textbox', { name: '案件名' }).fill('更新');
  await button(panel, '適用').click();
  await row(page, second).waitFor({ state: 'detached' });
  {
    // 条件のチップ: 絞り込みの値は太字で、押すと編集が開き、Escape で閉じる
    const chip = page.getByRole('button', { name: '条件を編集 案件名 含む 更新', exact: true });
    assert.equal(await chip.locator('b').textContent(), '更新');
    assert.equal(await chip.locator('b').evaluate(element => getComputedStyle(element).fontWeight), '600');
    // 値の色は --ink-blue（共通のボタンの字の色に負けない）
    assert.equal(await chip.locator('b').evaluate(element => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--ink-blue)';
      element.parentElement.append(probe);
      const blue = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(element).color === blue;
    }), true);
    await saveShot(page, 'condition-chip-filter');
    await chip.focus();
    await page.keyboard.press('Enter');
    await dialog(page, '絞り込み').waitFor();
    await page.keyboard.press('Escape');
    await dialog(page, '絞り込み').waitFor({ state: 'detached' });
    assert.equal(await focus(chip), true);
  }
  assert.deepEqual(await tableTitles(page), [first]);
  await button(page, '絞り込み').click();
  panel = dialog(page, '絞り込み');
  await button(panel, '条件を削除 案件名 含む 更新').click();
  await button(panel, '適用').click();
  await row(page, second).waitFor();
  const originalOrder = await tableTitles(page);
  await button(page, '並べ替え').click();
  panel = dialog(page, '並べ替え');
  await button(panel, '並べ替えを追加').click();
  await panel.getByRole('combobox', { name: '並べ替え 1 のプロパティ' }).selectOption(fixture.date);
  await panel.getByRole('combobox', { name: '並べ替え 1 の順序' }).selectOption('asc');
  await button(panel, '適用').click();
  await page.waitForFunction(name => document.querySelector('tbody .workspace-db-title-cell input')?.value === name, third);
  assert.deepEqual(await tableTitles(page), [third, first, second]);
  await button(page, '並べ替え').click();
  panel = dialog(page, '並べ替え');
  await button(panel, '並べ替え 1 を削除').click();
  await button(panel, '適用').click();
  await panel.waitFor({ state: 'detached' });
  const insert = button(page, second + 'の前に行を挿入');
  // 挿入のボタンはホバーするまで pointer-events: none。直前のマウス位置に頼らず、行の境目へマウスを置いて出す
  const seam = await page.locator('tr.workspace-db-insert', { has: insert }).boundingBox();
  await page.mouse.move(seam.x + seam.width / 2, seam.y + seam.height / 2);
  await insert.hover();
  assert.equal(await insert.evaluate(element => getComputedStyle(element).opacity), '1');
  await insert.click();
  // 行の追加は名前を聞かない。空の行をすぐ作り、題名のセルにカーソルを置く。
  assert.equal(await page.getByRole('dialog', { name: '新規行', exact: true }).count(), 0);
  let title = page.locator('.workspace-db-title-cell input:focus');
  await title.waitFor();
  assert.equal(await focus(title), true);
  assert.equal(await title.inputValue(), '');
  assert.equal(await title.getAttribute('placeholder'), '無題');
  assert.deepEqual((await tableTitles(page)).filter(Boolean), originalOrder);
  await title.fill('途中の案件');
  await title.press('Enter');
  await row(page, '途中の案件').waitFor();
  assert.equal(await focus(button(page, '新規')), true);
  assert.deepEqual(await tableTitles(page), originalOrder.flatMap(name => name === second ? ['途中の案件', name] : [name]));
  // 何も書かずに Escape で抜けても、空の行は「無題」として残る。末尾にも同じ流れで足せる。
  await button(page, '新規行を末尾に追加').click();
  title = page.locator('.workspace-db-title-cell input:focus');
  await title.waitFor();
  await title.press('Escape');
  await row(page, '無題').waitFor();
  assert.deepEqual((await tableTitles(page)).at(-1), '');
  const width = button(page, '案件名の列幅 192 ピクセル');
  await width.press('ArrowRight');
  await button(page, '案件名の列幅 202 ピクセル').waitFor();
  console.log('Filter and sort persistence, hover insertion, keyboard column resize');

  await button(page, first + '、見積もり、設計、実装').click();
  panel = dialog(page, 'セルの内容');
  // 選ぶたびにその場で保存される（「適用」は無い）。複数の関連は、選んだあとも一覧は開いたまま
  await panel.getByRole('checkbox', { name: '運用' }).check();
  assert.equal(await button(panel, '適用').count(), 0);
  // 「すべて外す」は複数の関連の一覧に出る（選ぶたびに保存されるので、外すのも 1 回）
  assert.equal(await button(panel, 'すべて外す').count(), 1);
  assert.equal(await button(panel, 'すべて外す').isDisabled(), false);
  await button(page, first + '、見積合計、740,000').waitFor();
  await page.keyboard.press('Escape');
  await button(page, first + '、税込見積、814,000').waitFor();
  await openPropertySettings(page, '税込見積');
  panel = dialog(page, 'プロパティの設定');
  for (const [formula, diagnostic] of [['prop(量)', '6 文字目'], ['"a" * 2', '「*」']]) {
    await panel.getByRole('textbox', { name: '数式' }).fill(formula);
    await button(panel, '保存').click();
    await panel.getByRole('alert').filter({ hasText: diagnostic }).waitFor();
  }
  await panel.getByRole('textbox', { name: '数式' }).fill('2 / 0');
  await button(panel, '保存').click();
  await button(page, first + '、税込見積、エラー').waitFor();
  await button(page, first + '、税込見積、エラー').click();
  panel = dialog(page, 'セルの内容');
  await panel.getByRole('alert').filter({ hasText: '0 で割っていないか' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await focus(button(page, first + '、税込見積、エラー')), true);
  // 元の数式に戻す（戻さないと、後の Plus の画面の写しまで全行「数式エラー」になる）
  await openPropertySettings(page, '税込見積');
  panel = dialog(page, 'プロパティの設定');
  await panel.getByRole('textbox', { name: '数式' }).fill('round(prop("見積合計") * 1.10, 0)');
  await button(panel, '保存').click();
  await button(page, first + '、税込見積、814,000').waitFor();
  console.log('Relation changes propagate to rollup and formula, syntax and calculation errors are shown');

  await button(page, 'データベースの操作').click();
  await button(dialog(page, 'データベースの操作'), '取り込み').click();
  panel = dialog(page, '取り込み');
  await panel.getByLabel('内容を貼り付け').fill('案件名\r\nCSV の案件\r\n');
  await button(panel, 'プレビュー').click();
  await panel.getByLabel('案件名の取り込み先').waitFor();
  await button(panel, 'プレビュー').click();
  await panel.getByRole('heading', { name: '取り込み内容の確認' }).waitFor();
  assert.equal(await panel.getByLabel('案件名の取り込み先').isVisible(), false);
  await button(panel, '戻る').click();
  await panel.getByLabel('案件名の取り込み先').waitFor();
  await button(panel, 'プレビュー').click();
  await button(panel, '取り込む').click();
  await row(page, 'CSV の案件').waitFor();
  let exported;
  for (const format of ['csv', 'markdown', 'json']) {
    await button(page, 'データベースの操作').click();
    await button(dialog(page, 'データベースの操作'), '書き出し').click();
    panel = dialog(page, '書き出し');
    await panel.getByLabel('形式').selectOption(format);
    const pending = page.waitForEvent('download');
    await button(panel, '書き出す').click();
    const download = await pending;
    const content = await fs.readFile(await download.path(), 'utf8');
    if (format === 'json') {
      exported = content;
      assert.ok(JSON.parse(content).pages.some(entry => entry.title === 'CSV の案件'));
    } else assert.match(content, /CSV の案件/);
  }
  for (const [format, content] of [['markdown', '# 手順\n\n説明'], ['json', exported]]) {
    await button(page, 'データベースの操作').click();
    await button(dialog(page, 'データベースの操作'), '取り込み').click();
    panel = dialog(page, '取り込み');
    await panel.getByLabel('形式').selectOption(format);
    await panel.getByLabel('内容を貼り付け').fill(content);
    await button(panel, 'プレビュー').click();
    await button(panel, '取り込む').click();
    await panel.waitFor({ state: 'detached' });
  }
  await button(page, '全面で開く').click();
  await page.getByRole('heading', { level: 1, name: '案件' }).waitFor();
  await button(page, '前のページへ戻る').click();
  await page.getByRole('link', { name: '週次レビュー' }).click();
  await tab(page, 'ボード').waitFor();
  await tab(page, '表').click();
  await row(page, 'CSV の案件').waitFor();
  assert.deepEqual(runtimeErrors, []);
  console.log('CSV, Markdown and JSON import/export, full-page navigation and linked data');

  // 表の行・列は 6 点のつまみから動かせ、保存後も残る。Esc でのドラッグ取消しは順を変えない
  const reorderErrors = [];
  const reorderPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  reorderPage.on('pageerror', error => reorderErrors.push(error.message));
  try {
    await reorderPage.goto(url('light'));
    await row(reorderPage, first).first().waitFor();
    const moveA = '並替甲', moveB = '並替乙';
    for (const name of [moveA, moveB]) {
      await button(reorderPage, '新規行を末尾に追加').click();
      const rowName = reorderPage.locator('.workspace-db-title-cell input:focus');
      await rowName.fill(name);
      await rowName.press('Enter');
      await row(reorderPage, name).waitFor();
    }
    const rowTitles = async () => (await tableTitles(reorderPage)).filter(text => [moveA, moveB].includes(text));
    const rowHandle = name => button(reorderPage, name + ' を並べ替え');
    await rowHandle(moveA).click();
    await reorderPage.getByRole('menuitem', { name: '下へ移動', exact: true }).click();
    await reorderPage.waitForFunction(async titles => {
      const order = [...document.querySelectorAll('tbody .workspace-db-title-cell input')].map(input => input.value);
      return order.indexOf(titles[1]) < order.indexOf(titles[0]);
    }, [moveA, moveB]);
    await reorderPage.reload();
    await row(reorderPage, moveB).first().waitFor();
    assert.deepEqual(await rowTitles(), [moveB, moveA]);
    await rowHandle(moveA).click();
    await reorderPage.getByRole('menuitem', { name: '上へ移動', exact: true }).click();
    await reorderPage.waitForFunction(async titles => {
      const order = [...document.querySelectorAll('tbody .workspace-db-title-cell input')].map(input => input.value);
      return order.indexOf(titles[0]) < order.indexOf(titles[1]);
    }, [moveA, moveB]);

    const columnOrder = () => reorderPage.locator('thead th[scope="col"]').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('aria-label')).filter(Boolean));
    assert.deepEqual((await columnOrder()).slice(0, 3), ['案件名', '状態', '担当']);
    await button(reorderPage, '状態 を並べ替え').click();
    await reorderPage.getByRole('menuitem', { name: '列を右へ', exact: true }).click();
    await reorderPage.waitForFunction(() => [...document.querySelectorAll('thead th[scope="col"]')]
      .map(node => node.getAttribute('aria-label')).filter(Boolean).slice(1, 3).join('/') === '担当/状態');
    await reorderPage.reload();
    await row(reorderPage, first).first().waitFor();
    assert.deepEqual((await columnOrder()).slice(0, 3), ['案件名', '担当', '状態']);
    await button(reorderPage, '状態 を並べ替え').click();
    await reorderPage.getByRole('menuitem', { name: '列を左へ', exact: true }).click();
    await reorderPage.waitForFunction(() => [...document.querySelectorAll('thead th[scope="col"]')]
      .map(node => node.getAttribute('aria-label')).filter(Boolean).slice(1, 3).join('/') === '状態/担当');

    const handle = rowHandle(moveA);
    const box = await handle.boundingBox();
    await reorderPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await reorderPage.mouse.down();
    await reorderPage.mouse.move(box.x + 20, box.y + 52, { steps: 4 });
    await reorderPage.locator('.workspace-db-reorder-ghost').waitFor();
    await saveShot(reorderPage, 'database-reorder-dragging-1280-light');
    await reorderPage.keyboard.press('Escape');
    await reorderPage.mouse.up();
    assert.deepEqual(await rowTitles(), [moveA, moveB]);
    assert.deepEqual(reorderErrors, []);
  } finally { await reorderPage.close(); }
  console.log('Table rows and columns reorder from their grips, persist, and Escape cancels a drag');

  // ユーザー型: 同じデータベースに入っている名前を候補に出し、自由入力も残す
  const userPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  try {
    await userPage.goto(url('light'));
    await row(userPage, first).first().waitFor();
    await userPage.getByRole('button', { name: new RegExp('^' + first + '、担当、') }).first().click();
    let personPanel = dialog(userPage, 'セルの内容');
    await personPanel.getByLabel('ユーザー名').fill('田');
    await personPanel.getByRole('option', { name: /田中 翔/ }).click();
    await saveShot(userPage, 'database-user-picker-1280-light');
    await button(personPanel, '適用').click();
    await button(userPage, first + '、担当、田中 翔').waitFor();
    await userPage.getByRole('button', { name: new RegExp('^' + first + '、担当、') }).first().click();
    personPanel = dialog(userPage, 'セルの内容');
    await personPanel.getByLabel('ユーザー名').fill('佐藤 美咲');
    await button(personPanel, '適用').click();
    await button(userPage, first + '、担当、佐藤 美咲').waitFor();
  } finally { await userPage.close(); }
  console.log('User cells suggest names already used in the database and still accept free input');

  // 月のカレンダー: 月曜始まり、前月・次月・今日、選んだ日の一覧と日付なしの折りたたみ
  const calendarPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  try {
    await calendarPage.goto(url('light'));
    await row(calendarPage, first).first().waitFor();
    await tab(calendarPage, 'カレンダー').click();
    await calendarPage.locator('.workspace-db-month').waitFor();
    assert.equal(await calendarPage.locator('.workspace-db-weekday').count(), 7);
    const delta = await calendarPage.evaluate(() => {
      const now = new Date();
      return (2026 - now.getFullYear()) * 12 + (11 - now.getMonth());
    });
    for (let n = 0; n < Math.abs(delta); n++) await button(calendarPage, delta > 0 ? '次の月' : '前の月').click();
    await button(calendarPage, '12/2、1 件').click();
    await calendarPage.locator('.workspace-db-agenda').getByText(first, { exact: true }).waitFor();
    await calendarPage.locator('details', { hasText: '日付なし' }).waitFor();
    await saveShot(calendarPage, 'database-calendar-1280-light');
  } finally { await calendarPage.close(); }
  console.log('The month calendar starts on Monday, navigates months, lists the selected day and folds undated rows');

  // 編集できる操作が限られたホストでも、許可される操作は使える。
  const plusCapabilities = { propertyKinds: ['text', 'number', 'boolean', 'select', 'multi_select', 'date'],
    propertyEdit: false, columnWidths: false, groupBy: false, filterContains: ['text', 'multi_select'], transfer: false, rowReorderEnd: false };
  const plusUrl = (theme, extra = {}) => url(theme) + '&' + new URLSearchParams({ capabilities: JSON.stringify(plusCapabilities), ...extra });
  const plusErrors = [];
  for (const viewport of sizes) for (const theme of ['light', 'dark']) {
    const plusPage = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    plusPage.on('pageerror', error => plusErrors.push(error.message));
    try {
      await plusPage.goto(plusUrl(theme));
      await row(plusPage, first).waitFor();
      for (const name of ['案件名', '状態', '担当', '期限']) {
        await plusPage.getByRole('columnheader', { name, exact: true }).waitFor();
      }
      assert.equal(await plusPage.getByRole('button', { name: /のプロパティを編集$/ }).count(), 0);
      assert.equal(await plusPage.getByRole('button', { name: /の列幅 \d+ ピクセル$/ }).count(), 0);
      await button(plusPage, 'プロパティを追加').waitFor();
      assert.equal(await plusPage.evaluate(() => document.documentElement.scrollWidth), viewport.width);
      await saveShot(plusPage, `database-plus-${viewport.width}-${theme}`);
      await button(plusPage, 'プロパティを追加').click();
      // 「＋」は種類のメニューを開く。このホストが許す種類だけが並ぶ
      const kindMenu = plusPage.getByRole('menu', { name: 'プロパティを追加', exact: true });
      await kindMenu.waitFor();
      assert.deepEqual(await kindMenu.getByRole('menuitem').allTextContents(),
        ['テキスト', '数値', '選択', '複数選択', '日付', 'チェック']);
      let editor;
      await saveShot(plusPage, `database-plus-kinds-${viewport.width}-${theme}`);
      await plusPage.keyboard.press('Escape');
      await button(plusPage, '表示プロパティとグループ').click();
      editor = dialog(plusPage, '表示プロパティとグループ');
      assert.equal(await editor.getByLabel('グループ化').count(), 0);
      assert.equal(await editor.getByRole('checkbox', { name: '担当', exact: true }).count(), 1);
      await saveShot(plusPage, `database-plus-options-${viewport.width}-${theme}`);
      await plusPage.keyboard.press('Escape');
      await button(plusPage, '絞り込み').click();
      editor = dialog(plusPage, '絞り込み');
      const conditions = () => editor.getByLabel('条件').locator('option').allTextContents();
      assert.ok((await conditions()).includes('含む'));
      await editor.locator('select').first().selectOption({ label: '担当' });
      assert.ok(!(await conditions()).includes('含む'));
      assert.ok((await conditions()).length > 0);
      await saveShot(plusPage, `database-plus-filter-${viewport.width}-${theme}`);
      await plusPage.keyboard.press('Escape');
      // データベースの操作: 取り込み・書き出しは中継が持たないので出さない。名前の変更・プロパティの追加は残る
      await button(plusPage, 'データベースの操作').click();
      const menu = dialog(plusPage, 'データベースの操作');
      await button(menu, 'プロパティを追加').waitFor();
      assert.equal(await button(menu, '取り込み').count(), 0);
      assert.equal(await button(menu, '書き出し').count(), 0);
      await saveShot(plusPage, `database-plus-menu-${viewport.width}-${theme}`);
      if (viewport.width === 1280 && theme === 'light') {
        await plusPage.keyboard.press('Escape');
        await button(plusPage, first + ' を並べ替え').click();
        assert.equal(await plusPage.getByRole('menuitem', { name: '最後へ', exact: true }).count(), 0);
        await plusPage.keyboard.press('Escape');
        await plusPage.getByRole('button', { name: new RegExp('^' + first + '、担当、') }).first().click();
        const personEditor = dialog(plusPage, 'セルの内容');
        assert.equal(await personEditor.locator('.workspace-db-person-options').count(), 0);
        await personEditor.locator('input').first().waitFor();
        await plusPage.keyboard.press('Escape');
      }
    } finally { await plusPage.close(); }
  }
  // 偽の Plus とデスクトップの中継を通し、表示名と保存する識別子を別々に確かめる。
  for (const viewport of sizes) for (const theme of ['light', 'dark']) {
    const personPage = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    personPage.on('pageerror', error => plusErrors.push(error.message));
    try {
      await personPage.goto(base + new URLSearchParams({ ids: JSON.stringify(plusFixture), theme, plus: 'true' }));
      const personColumn = viewport === sizes[0] && theme === 'light' ? '担当' : '担当者';
      const legacy = button(personPage, first + '、' + personColumn + '、佐藤 美咲').first();
      await legacy.click();
      const panel = dialog(personPage, 'セルの内容');
      await panel.getByText(/候補にない今の値/).waitFor();
      await panel.getByRole('option', { name: 'Hanako Yamada' }).waitFor();
      const calls = fake.state.operations.length;
      await button(panel, '適用').click();
      await panel.waitFor({ state: 'hidden' });
      assert.ok(!fake.state.operations.slice(calls).some(({ operation }) => operation === 'updateRow'));
      const name = '確認者';
      if (viewport === sizes[0] && theme === 'light') {
        // 名前は見出しのメニューの名前の欄で直す（種類の無いユーザー列でも、設定のダイアログは要らない）
        await button(personPage, '担当のプロパティを編集').click();
        const personMenu = personPage.getByRole('menu', { name: '担当', exact: true });
        assert.equal(await personMenu.getByRole('menuitem', { name: '削除', exact: true }).count(), 0);   // 列を消せないホストでは、値を戻せない削除を出さない
        const renamed = personMenu.getByRole('textbox', { name: 'プロパティ名' });
        await renamed.fill('担当者');
        const writes = fake.state.operations.length;
        await renamed.press('Enter');
        await personPage.getByRole('columnheader', { name: '担当者', exact: true }).waitFor();
        const saves = fake.state.operations.slice(writes).filter(({ operation }) => operation === 'saveDefinition');
        assert.equal(saves.length, 1);
        assert.ok(saves[0].body.properties.some(({ name }) => name === '担当者'));

        // 「＋」で種類を選ぶと、その場で列ができ、名前を付けるメニューが開く
        await button(personPage, 'プロパティを追加').click();
        await personPage.getByRole('menu', { name: 'プロパティを追加', exact: true }).getByRole('menuitem', { name: 'ユーザー', exact: true }).click();
        const rename = personPage.getByRole('textbox', { name: 'プロパティ名' });
        await rename.fill(name);
        await rename.press('Enter');
        await personPage.getByRole('columnheader', { name, exact: true }).waitFor({ timeout: 5000 });
      }
      const empty = button(personPage, first + '、' + name + '、空欄').first();
      await empty.click();
      await panel.getByRole('option', { name: 'Hanako Yamada' }).waitFor();
      if (process.env.PLUS_PERSON_PICKER_SHOTS) {
        await personPage.screenshot({ path: path.join(process.env.PLUS_PERSON_PICKER_SHOTS,
          `plus-person-picker-${viewport.width}-${theme}.png`), animations: 'disabled' });
      }
      await panel.getByRole('searchbox', { name: 'ユーザーの候補' }).fill('Hanako');
      assert.equal(await panel.getByRole('option').count(), 1);
      await panel.getByRole('option', { name: 'Hanako Yamada' }).click();
      await button(panel, '適用').click();
      const selected = button(personPage, first + '、' + name + '、Hanako Yamada').first();
      await selected.waitFor();
      const saved = fake.state.operations.findLast(({ operation }) => operation === 'updateRow');
      assert.deepEqual(Object.values(saved.body.cells), ['user-1']);
      assert.ok(fake.state.operations.some(({ operation, body }) => operation === 'listPeople'
        && body.databaseId === plusFixture.database && body.rowId === saved.body.id));
      await selected.click();
      await button(panel, '空にする').click();
      await empty.waitFor();
      assert.deepEqual(Object.values(fake.state.operations.findLast(({ operation }) => operation === 'updateRow').body.cells), [null]);
    } finally { await personPage.close(); }
  }
  console.log('Plus person columns preserve legacy text and save or clear candidate identifiers');

  const shared = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  shared.on('pageerror', error => plusErrors.push(error.message));
  try {
    const sharedUrl = base + new URLSearchParams({ ids: JSON.stringify(plusFixture), plus: 'true' });
    await shared.goto(sharedUrl);
    await row(shared, first).click();
    const detail = shared.getByRole('complementary', { name: first, exact: true });
    await button(detail, first + ' にサブアイテムを追加').click();
    const child = shared.getByRole('textbox', { name: 'サブアイテムの名前', exact: true });
    await child.fill('確認手順');
    await child.press('Enter');
    await row(shared.getByRole('region', { name: 'サブアイテム', exact: true }), '確認手順').waitFor();
    const created = fake.state.operations.findLast(({ operation }) => operation === 'createRow');
    assert.equal(created.body.title, '確認手順');
    assert.equal(Object.values(created.body.cells)[0].length, 1);
    const paths = fake.state.workspaceDataPaths.length;
    await shared.goto(sharedUrl);
    await tab(shared, 'ボード').click();
    await button(shared, '＋ ステータス').click();
    const status = dialog(shared, '＋ ステータス');
    await status.getByLabel('新しい選択肢').fill('レビュー');
    await button(status, '追加').click();
    const review = shared.getByRole('region', { name: 'レビュー', exact: true });
    await review.waitFor();
    const unset = shared.getByRole('region', { name: '未設定', exact: true });
    await button(unset, first + 'を別のグループへ移動').click();
    await button(unset, 'レビューへ移動').click();
    await card(review, first).waitFor();
    await button(shared, 'ビューを追加').click();
    const view = dialog(shared, 'ビューを追加');
    await view.getByLabel('ビューの種類').selectOption('list');
    await view.getByLabel('ビュー名').fill('優先案件');
    await button(view, 'ビューを追加').click();
    await tab(shared, '優先案件').waitFor();
    assert.equal(fake.state.workspaceDataPaths.slice(paths).filter(url => url.endsWith('/saveDefinition')).length, 2);
    assert.ok(fake.state.workspaceDataPaths.every(url => url.startsWith('/v1/workspace-data-v2/')));
    await shared.goto(sharedUrl);
    await tab(shared, '優先案件').waitFor();
    await tab(shared, 'ボード').click();
    await card(review, first).waitFor();
  } finally { await shared.close(); }
  console.log('Plus browser database: column, options, views, board, sub-items and people passed (legacy API ' +
    (legacyWorkspaceData ? 'available' : 'retired') + ')');

  // ホストが capabilities を持たない（古いホスト: NOT_FOUND）なら、入口は全部出る。読み取り専用の版は印を問い合わせない
  const unknownHost = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  unknownHost.on('pageerror', error => plusErrors.push(error.message));
  try {
    await unknownHost.route('**/workspace-data/capabilities', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"code":"NOT_FOUND"}' }));
    await unknownHost.goto(url('light'));
    await row(unknownHost, first).waitFor();
    await button(unknownHost, '案件名のプロパティを編集').waitFor();
    await unknownHost.getByRole('button', { name: /^案件名の列幅 \d+ ピクセル$/ }).waitFor();
  } finally { await unknownHost.close(); }
  assert.deepEqual(plusErrors, []);
  console.log('Host capability restrictions and the default capabilities are reflected in the UI');

  // 選択肢の編集と値を空にする（Notion と同じ）。ここより前の取り込みで同じ名前の行が増えているので、行は最初の 1 つを使う
  const editErrors = [];
  const cellOf = (target, name, property) => target.getByRole('button', { name: new RegExp('^' + name + '、' + property + '、') }).first();
  const optionMenu = (target, name) => target.getByRole('menu', { name: '「' + name + '」の操作', exact: true });
  for (const viewport of sizes) for (const theme of ['light', 'dark']) {
    const shot = await browser.newPage({ viewport, reducedMotion: 'reduce' });
    shot.on('pageerror', error => editErrors.push(error.message));
    try {
      await shot.goto(url(theme));
      await row(shot, first).first().waitFor();
      await cellOf(shot, first, '状態').click();
      let editor = dialog(shot, 'セルの内容');
      const search = editor.getByRole('searchbox', { name: '状態の選択肢を検索・作成', exact: true });
      await search.fill('レビュー');
      await button(editor, '「レビュー」を作成').waitFor();
      await saveShot(shot, `database-cell-create-${viewport.width}-${theme}`);
      await search.fill('');
      await button(editor, '「進行中」の操作').click();
      await optionMenu(shot, '進行中').getByRole('menuitemradio', { name: 'グリーン', exact: true }).waitFor();
      await saveShot(shot, `database-option-menu-${viewport.width}-${theme}`);
      await optionMenu(shot, '進行中').getByRole('menuitem', { name: '削除', exact: true }).click();
      await editor.getByRole('heading', { name: '「状態」の選択肢「進行中」を削除します', exact: true }).waitFor();
      await editor.getByText(/^「状態」の値 \d+ 件が消えます。$/).waitFor();
      await saveShot(shot, `database-option-remove-${viewport.width}-${theme}`);
      await button(editor, '戻る').click();
      await editor.getByRole('option', { name: '進行中', exact: true }).waitFor();
      await shot.keyboard.press('Escape');
      await editor.waitFor({ state: 'detached' });
      await openPropertySettings(shot, '状態');
      editor = dialog(shot, 'プロパティの設定');
      await editor.getByRole('group', { name: '選択肢', exact: true }).waitFor();
      assert.equal(await shot.evaluate(() => document.documentElement.scrollWidth), viewport.width);
      await saveShot(shot, `database-column-options-${viewport.width}-${theme}`);
    } finally { await shot.close(); }
  }

  const editPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  editPage.on('pageerror', error => editErrors.push(error.message));
  try {
    await editPage.goto(url('light'));
    await row(editPage, first).first().waitFor();
    // セルで新しい値を打つと選択肢ができて、そのセルに入る
    await cellOf(editPage, first, '状態').press('Enter');
    panel = dialog(editPage, 'セルの内容');
    assert.equal(await panel.evaluate(element => getComputedStyle(element).outlineStyle), 'none');
    await editPage.keyboard.press('Tab');
    assert.equal(await panel.locator(':focus-visible').evaluate(element => getComputedStyle(element).outlineStyle), 'solid');
    const search = panel.getByRole('searchbox', { name: '状態の選択肢を検索・作成', exact: true });
    await search.fill('保留');
    await search.press('Enter');
    // 選択は 1 回で決まる: 作った値がそのセルに入り、一覧は閉じる
    await panel.waitFor({ state: 'detached' });
    await button(editPage, first + '、状態、保留').first().waitFor();
    await cellOf(editPage, first, '状態').click();
    panel = dialog(editPage, 'セルの内容');
    await panel.getByRole('option', { name: '保留', exact: true }).waitFor();
    assert.equal(await panel.getByRole('option', { name: '保留', exact: true }).getAttribute('aria-selected'), 'true');
    // モック 02: 見出しも「未選択」のラジオも無く、選択肢は色の pill の行（listbox / option）。「空にする」は一番下に置く
    assert.equal(await panel.getByRole('listbox', { name: '状態', exact: true }).count(), 1);
    assert.equal(await panel.getByRole('radio').count(), 0);
    assert.equal(await panel.locator('strong').count(), 0);
    assert.equal(await panel.getByText('未選択', { exact: true }).count(), 0);
    assert.equal(await panel.getByRole('searchbox').getAttribute('placeholder'), '検索、または新しい選択肢を入力');
    // 矢印キーで行の強調が動き、Enter で選ぶ（フォーカスは検索欄のまま）
    const cellSearch = panel.getByRole('searchbox');
    await cellSearch.focus();
    const active = async () => cellSearch.evaluate(input => document.getElementById(input.getAttribute('aria-activedescendant'))?.textContent?.trim());
    assert.equal(await active(), '✓保留');
    await cellSearch.press('ArrowUp');
    assert.notEqual(await active(), '✓保留');
    await cellSearch.press('ArrowDown');
    assert.equal(await active(), '✓保留');
    // 「…」は、触れている・フォーカスのある行だけに出る
    const moreOf = name => panel.locator('.workspace-db-option', { has: editPage.getByRole('option', { name, exact: true }) }).locator('> :not(:first-child)').first();
    await editPage.mouse.move(0, 0);
    await panel.getByRole('searchbox').focus();
    assert.equal(await moreOf('保留').evaluate(element => getComputedStyle(element).opacity), '0');
    await panel.getByRole('option', { name: '保留', exact: true }).hover();
    assert.equal(await moreOf('保留').evaluate(element => getComputedStyle(element).opacity), '1');
    // マウスとキーボードは同じ 1 つの強調を動かす: 乗せた行が強調され、そこから ↓ で次の行へ進む（強調はいつも 1 行）
    const rows = panel.getByRole('option');
    assert.ok(await rows.count() >= 3);
    await rows.nth(0).hover();
    assert.equal(await active(), (await rows.nth(0).textContent()).trim());
    assert.equal(await panel.locator('[data-active]').count(), 1);
    await cellSearch.press('ArrowDown');
    assert.equal(await active(), (await rows.nth(1).textContent()).trim());
    assert.equal(await panel.locator('[data-active]').count(), 1);
    await rows.nth(2).hover();
    assert.equal(await active(), (await rows.nth(2).textContent()).trim());
    assert.equal(await panel.locator('[data-active]').count(), 1);
    await editPage.mouse.move(0, 0);
    // 「…」の共通のメニューで、色・名前・並びを変える（その場で列に保存する）
    // 初期色はランダム。選択中の色には「✓」が付くので、必ず別の色からグリーンに変える。
    const pending = panel.getByRole('option', { name: '保留' });
    if (await pending.locator('[data-color="green"]').count()) {
      await button(panel, '「保留」の操作').click();
      await optionMenu(editPage, '保留').getByRole('menuitemradio', { name: 'ブルー', exact: true }).click();
      await pending.locator('[data-color="blue"]').waitFor();
    }
    await button(panel, '「保留」の操作').click();
    await optionMenu(editPage, '保留').getByRole('menuitemradio', { name: 'グリーン', exact: true }).click();
    await pending.locator('[data-color="green"]').waitFor();
    await button(panel, '「保留」の操作').click();
    const optionName = optionMenu(editPage, '保留').getByRole('textbox', { name: '選択肢の名前', exact: true });
    await optionName.fill('保留中');
    await optionName.press('Enter');
    await panel.getByRole('option', { name: '保留中', exact: true }).waitFor();
    await button(panel, '「保留中」の操作').click();
    await optionMenu(editPage, '保留中').getByRole('menuitem', { name: '上へ移動', exact: true }).click();
    const choices = panel.getByRole('listbox', { name: '状態', exact: true }).getByRole('option');
    for (let tries = 0; ; tries++) {
      const labels = (await choices.allTextContents()).slice(-2).map(text => text.replace('✓', ''));
      if (labels.join('/') === '保留中/完了') break;
      if (tries > 50) assert.deepEqual(labels, ['保留中', '完了']);
      await editPage.waitForTimeout(100);
    }
    // 既定のステータス選択肢（未着手・進行中・完了）に決め打ちのアイコンが付いていないこと
    assert.equal(await panel.locator('.workspace-db-option-icon').count(), 0);
    // ⋮ のメニューの「アイコン」から既存の絵文字ピッカーでアイコンを付けられ、「アイコンなし」で外せる
    await button(panel, '「進行中」の操作').click();
    await optionMenu(editPage, '進行中').getByRole('menuitem', { name: 'アイコン', exact: true }).click();
    const iconPicker = editPage.locator('#iconPop');
    await iconPicker.locator('.egrid button').first().waitFor();
    const pickedEmoji = await iconPicker.locator('.egrid button').first().getAttribute('data-e');
    await iconPicker.locator('.egrid button').first().click();
    await iconPicker.waitFor({ state: 'hidden' });
    await panel.getByRole('option', { name: '進行中' }).locator('.workspace-db-option-icon', { hasText: pickedEmoji }).waitFor();
    // セルのパネルは閉じずに残っており、そのままアイコンを外すこともできる
    await button(panel, '「進行中」の操作').click();
    await optionMenu(editPage, '進行中').getByRole('menuitem', { name: 'アイコン', exact: true }).click();
    await iconPicker.getByRole('button', { name: 'アイコンなし', exact: true }).click();
    await iconPicker.waitFor({ state: 'hidden' });
    await panel.getByRole('option', { name: '進行中' }).locator('.workspace-db-option-icon').waitFor({ state: 'detached' });
    // もう一度アイコンを付けて適用し、表・ボードにも反映されて再読み込み後も残ることを確かめる
    await button(panel, '「進行中」の操作').click();
    await optionMenu(editPage, '進行中').getByRole('menuitem', { name: 'アイコン', exact: true }).click();
    await iconPicker.locator('.egrid button').first().waitFor();
    await iconPicker.locator('.egrid button').first().click();
    await iconPicker.waitFor({ state: 'hidden' });
    await panel.getByRole('option', { name: '進行中' }).locator('.workspace-db-option-icon', { hasText: pickedEmoji }).waitFor();
    await editPage.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    // 進行中を使う行を作り、表のセルにもアイコンが出ることを確かめる
    await cellOf(editPage, third, '状態').click();
    await dialog(editPage, 'セルの内容').getByRole('option', { name: '進行中', exact: true }).click();
    await editPage.locator('tbody .workspace-db-option-icon', { hasText: pickedEmoji }).first().waitFor();
    await saveShot(editPage, 'database-status-icon-picked-1280-light');
    await button(editPage, first + '、状態、保留中').first().waitFor();
    // 選んだ値を空に戻す
    await cellOf(editPage, first, '状態').click();
    await button(dialog(editPage, 'セルの内容'), '空にする').click();
    await button(editPage, first + '、状態、空欄').first().waitFor();
    // 使っている選択肢を消すと、件数を見せて確かめてから、その値を使っていた行から外す
    await cellOf(editPage, first, '状態').click();
    panel = dialog(editPage, 'セルの内容');
    await panel.getByRole('option', { name: '保留中', exact: true }).click();
    await button(editPage, first + '、状態、保留中').first().waitFor();
    await cellOf(editPage, third, '状態').click();
    panel = dialog(editPage, 'セルの内容');
    await button(panel, '「保留中」の操作').click();
    await optionMenu(editPage, '保留中').getByRole('menuitem', { name: '削除', exact: true }).click();
    await panel.getByText('「状態」の値 1 件が消えます。', { exact: true }).waitFor();
    await button(panel, '削除する').click();
    // 「完了」は削除前からある。削除した値が行から外れ、選択肢が更新されるまで待つ。
    await button(editPage, first + '、状態、空欄').first().waitFor();
    await panel.getByRole('option', { name: '完了', exact: true }).waitFor();
    assert.equal(await panel.getByRole('option', { name: '保留中', exact: true }).count(), 0);
    await editPage.keyboard.press('Escape');
    await button(editPage, first + '、状態、空欄').first().waitFor();
    // 日付も空に戻せる
    await cellOf(editPage, first, '期限').click();
    await button(dialog(editPage, 'セルの内容'), '空にする').click();
    await button(editPage, first + '、期限、空欄').first().waitFor();
    // 列の設定から足す・消す（使っている選択肢を消すときは確かめる）
    await openPropertySettings(editPage, '状態');
    panel = dialog(editPage, 'プロパティの設定');
    let optionList = panel.getByRole('group', { name: '選択肢', exact: true });
    await optionList.getByRole('textbox', { name: '新しい選択肢', exact: true }).fill('レビュー中');
    await optionList.getByRole('textbox', { name: '新しい選択肢', exact: true }).press('Enter');
    await optionList.getByText('レビュー中', { exact: true }).waitFor();
    await button(optionList, '「未着手」の操作').click();
    await optionMenu(editPage, '未着手').getByRole('menuitem', { name: '削除', exact: true }).click();
    await button(panel, '保存').press('Enter');
    await panel.getByRole('heading', { name: '「状態」の選択肢 1 個を削除します', exact: true }).waitFor();
    assert.equal(await panel.locator(':focus').evaluate(element => getComputedStyle(element).outlineStyle), 'none');
    await panel.getByText(/^「状態」の値 \d+ 件が消えます。$/).waitFor();
    await button(panel, '変更する').click();
    await panel.waitFor({ state: 'detached' });
    await button(editPage, second + '、状態、空欄').first().waitFor();
    // 複数選択は全部外せる（外しきったら空欄）
    await button(editPage, 'プロパティを追加').click();
    await editPage.getByRole('menu', { name: 'プロパティを追加', exact: true }).getByRole('menuitem', { name: '複数選択', exact: true }).click();
    // 列はすぐできて、名前を付けるメニューが開く。選択肢は「プロパティの設定」で足す
    const tagName = editPage.getByRole('textbox', { name: 'プロパティ名', exact: true });
    await tagName.fill('タグ');
    await tagName.press('Enter');
    await editPage.getByRole('columnheader', { name: 'タグ', exact: true }).waitFor();
    await openPropertySettings(editPage, 'タグ');
    panel = dialog(editPage, 'プロパティの設定');
    optionList = panel.getByRole('group', { name: '選択肢', exact: true });
    for (const label of ['急ぎ', '確認待ち']) {
      await optionList.getByRole('textbox', { name: '新しい選択肢', exact: true }).fill(label);
      await optionList.getByRole('textbox', { name: '新しい選択肢', exact: true }).press('Enter');
    }
    await button(panel, '保存').click();
    await panel.waitFor({ state: 'detached' });
    await cellOf(editPage, first, 'タグ').click();
    panel = dialog(editPage, 'セルの内容');
    // 複数選択の選択肢にも同じ「アイコン」の入口がある
    await button(panel, '「急ぎ」の操作').click();
    await optionMenu(editPage, '急ぎ').getByRole('menuitem', { name: 'アイコン', exact: true }).click();
    const multiPicker = editPage.locator('#iconPop');
    await multiPicker.locator('.egrid button').nth(1).waitFor();
    const tagEmoji = await multiPicker.locator('.egrid button').nth(1).getAttribute('data-e');
    await multiPicker.locator('.egrid button').nth(1).click();
    await multiPicker.waitFor({ state: 'hidden' });
    await panel.getByRole('option', { name: '急ぎ' }).locator('.workspace-db-option-icon', { hasText: tagEmoji }).waitFor();
    await panel.getByRole('option', { name: '急ぎ', exact: true }).click();
    await panel.getByRole('option', { name: '確認待ち', exact: true }).click();
    await button(editPage, first + '、タグ、急ぎ、確認待ち').first().waitFor();
    await editPage.keyboard.press('Escape');
    await editPage.locator('tbody .workspace-db-option-icon', { hasText: tagEmoji }).first().waitFor();
    await cellOf(editPage, first, 'タグ').click();
    panel = dialog(editPage, 'セルの内容');
    // 検索欄で絞っても「すべて外す」は同じ位置にあり、何も選んでいなければ押せない
    const tagSearch = panel.getByRole('searchbox');
    assert.equal(await tagSearch.count(), 1);
    const clearAll = button(panel, 'すべて外す');
    const clearTop = async () => Math.round((await clearAll.boundingBox()).y);
    const clearAt = await clearTop();
    assert.equal(await clearAll.isEnabled(), true);
    await tagSearch.fill('確認');
    await panel.getByRole('option', { name: '急ぎ', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await panel.getByRole('option', { name: '確認待ち', exact: true }).count(), 1);
    assert.equal(await clearTop(), clearAt);
    await tagSearch.fill('');
    await clearAll.click();
    assert.equal(await panel.getByRole('option', { selected: true }).count(), 0);
    assert.equal(await clearAll.isDisabled(), true);
    assert.equal(await clearTop(), clearAt);
    await button(editPage, first + '、タグ、空欄').first().waitFor();
    await editPage.keyboard.press('Escape');
    // 日本語の名前は、数字を数として並べる（第1回・第2回・第10回）
    for (const name of ['第10回 確認', '第2回 確認', '第1回 確認']) {
      await button(editPage, '新規行を末尾に追加').click();
      const rowName = editPage.locator('.workspace-db-title-cell input:focus');
      await rowName.fill(name);
      await rowName.press('Enter');
      await row(editPage, name).waitFor();
    }
    await button(editPage, '並べ替え').click();
    panel = dialog(editPage, '並べ替え');
    await button(panel, '並べ替えを追加').click();
    await panel.getByRole('combobox', { name: '並べ替え 1 のプロパティ' }).selectOption({ label: '案件名' });
    await panel.getByRole('combobox', { name: '並べ替え 1 の順序' }).selectOption('asc');
    await button(panel, '適用').click();
    await panel.waitFor({ state: 'detached' });
    await editPage.waitForFunction(() => [...document.querySelectorAll('tbody .workspace-db-title-cell input')]
      .map(input => input.value).filter(text => text?.startsWith('第')).join('/') === '第1回 確認/第2回 確認/第10回 確認');
    // 写し: 空に戻した値・消した選択肢・足した選択肢・日本語の並び
    await editPage.reload();
    await row(editPage, first).first().waitFor();
    await button(editPage, first + '、状態、空欄').first().waitFor();
    await button(editPage, first + '、期限、空欄').first().waitFor();
    await saveShot(editPage, 'database-cleared-1280-light');
    await button(editPage, '並べ替え').click();
    panel = dialog(editPage, '並べ替え');
    await button(panel, '並べ替え 1 を削除').click();
    await button(panel, '適用').click();
    await panel.waitFor({ state: 'detached' });
  } finally { await editPage.close(); }
  assert.deepEqual(editErrors, []);

  // 表の編集（セル・列・行）。チェックは 1 回、文字はセルの中、列はメニューから、消した列は Ctrl+Z で戻る
  const gridPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'reduce' });
  const gridErrors = [];
  gridPage.on('pageerror', error => gridErrors.push(error.message));
  try {
    await gridPage.goto(url('light'));
    await row(gridPage, first).first().waitFor();
    // 列を足すのは 1 手: 種類を選ぶとその場で列ができ、名前を付けるメニューが開く
    const addColumn = async (kind, name) => {
      await button(gridPage, 'プロパティを追加').click();
      await gridPage.getByRole('menu', { name: 'プロパティを追加', exact: true }).getByRole('menuitem', { name: kind, exact: true }).click();
      const field = gridPage.getByRole('textbox', { name: 'プロパティ名', exact: true });
      await field.fill(name);
      await field.press('Enter');
      await gridPage.getByRole('columnheader', { name, exact: true }).waitFor();
    };
    await addColumn('チェック', '確認済み');
    await addColumn('テキスト', 'メモ');
    // チェックは 1 回で切り替わる（パネルは開かない）
    const check = button(gridPage, first + '、確認済み、空欄').or(gridPage.getByRole('checkbox', { name: new RegExp('^' + first + '、確認済み') }));
    await check.first().click();
    await gridPage.getByRole('checkbox', { name: new RegExp('^' + first + '、確認済み'), checked: true }).waitFor();
    assert.equal(await gridPage.getByRole('dialog').count(), 0);
    // 文字はセルの中で打つ（Enter で確定、Esc で取り消し）
    await cellOf(gridPage, first, 'メモ').click();
    const memo = gridPage.locator('input.workspace-db-cell-input');
    await memo.fill('確認します');
    await memo.press('Enter');
    await button(gridPage, first + '、メモ、確認します').waitFor();
    assert.equal(await gridPage.getByRole('dialog').count(), 0);
    await cellOf(gridPage, first, 'メモ').click();
    await gridPage.locator('input.workspace-db-cell-input').fill('消える');
    await gridPage.keyboard.press('Escape');
    await button(gridPage, first + '、メモ、確認します').waitFor();
    // 名前のセルは押すとその場で直せる（行は「開く」だけで開く）
    const names = await tableTitles(gridPage);
    const target = gridPage.locator('tbody .workspace-db-title-cell input').first();
    await target.click();
    assert.equal(await gridPage.locator('.workspace-db-detail').count(), 0);
    await target.fill('ヘルプを更新');
    await target.press('Enter');
    // 欄の value は打った時点で「ヘルプを更新」になっているので、それでは保存を待てない。保存して読み直した行の「開く」の名前で待つ
    await row(gridPage, 'ヘルプを更新').first().waitFor();
    const firstTitle = gridPage.locator('tbody .workspace-db-title-cell input').first();
    await firstTitle.fill(first);
    await firstTitle.press('Enter');
    await gridPage.locator('.workspace-db-title-cell input[value="' + first + '"]').waitFor();
    assert.deepEqual(await tableTitles(gridPage), names);
    // 最後の行のメモで Enter を押すと行が増える
    const lastName = names.at(-1);
    await cellOf(gridPage, lastName, 'メモ').click();
    await gridPage.locator('input.workspace-db-cell-input').press('Enter');
    await gridPage.waitForFunction(count => document.querySelectorAll('tbody .workspace-db-title-cell').length === count, names.length + 1);
    await gridPage.keyboard.press('Escape');
    // 上の「新規」は先頭に、下の「＋ 新規ページ」は末尾に行を足す
    const before = (await tableTitles(gridPage)).length;
    await button(gridPage, '新規').click();
    await gridPage.waitForFunction(count => document.querySelectorAll('tbody .workspace-db-title-cell').length === count, before + 1);
    assert.equal(await gridPage.locator('tbody tr.workspace-db-table-row').first().locator('.workspace-db-title-cell input:focus').count(), 1);
    await gridPage.keyboard.press('Escape');
    // タイトルの列は横にスクロールしても左に残る
    await gridPage.setViewportSize({ width: 700, height: 900 });
    const scroller = gridPage.locator('.workspace-db-scroll').first();
    const titleLeft = () => gridPage.getByRole('columnheader', { name: '案件名', exact: true }).evaluate(element => Math.round(element.getBoundingClientRect().left));
    const left = await titleLeft();
    // 「＋ 新規ページ」もタイトルの列と一緒に左に残る
    const footerButton = button(gridPage, '新規行を末尾に追加').last();
    const footerLeft = () => footerButton.evaluate(element => Math.round(element.getBoundingClientRect().left));
    const footerAt = await footerLeft();
    await scroller.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    assert.ok(await scroller.evaluate(element => element.scrollLeft) > 0);
    assert.equal(await titleLeft(), left);
    assert.equal(await footerLeft(), footerAt);
    await gridPage.setViewportSize(sizes[0]);
    await scroller.evaluate(element => { element.scrollLeft = 0; });
    // 幅をドラッグしている間は、表の高さいっぱいに青い線が出る（離すと消える）
    const sizer = gridPage.getByRole('button', { name: /^案件名の列幅 \d+ ピクセル$/ });
    const sizerBox = await sizer.boundingBox();
    const sizerX = sizerBox.x + sizerBox.width / 2, sizerY = sizerBox.y + sizerBox.height / 2;
    const dragLine = () => sizer.evaluate(button => {
      const line = getComputedStyle(button.querySelector('span'));
      return { height: button.querySelector('span').getBoundingClientRect().height, table: button.closest('table').getBoundingClientRect().height, color: line.outlineColor, width: line.outlineWidth, active: button.dataset.active ?? null };
    });
    await gridPage.mouse.move(sizerX, sizerY);
    await gridPage.mouse.down();
    await gridPage.mouse.move(sizerX + 40, sizerY, { steps: 4 });
    const during = await dragLine();
    if (output) await gridPage.screenshot({ path: path.join(output, 'grid-width-drag.png'), animations: 'disabled' });
    await gridPage.mouse.up();
    await gridPage.mouse.move(0, 0);
    const after = await dragLine();
    assert.equal(during.active, 'true');
    assert.ok(Math.abs(during.height - during.table) <= 2, `line ${during.height}, table ${during.table}`);
    assert.notEqual(during.color, 'rgba(0, 0, 0, 0)');
    assert.equal(after.active, null);
    assert.equal(after.color, 'rgba(0, 0, 0, 0)');
    await gridPage.mouse.move(0, 0);
    if (output) await gridPage.screenshot({ path: path.join(output, 'grid-edited.png'), animations: 'disabled' });
    // 列の見出しのメニューから、右に列を足す・並べ替える・隠す・消す。消した列は Ctrl+Z で戻る
    await button(gridPage, 'メモのプロパティを編集').click();
    const menu = gridPage.getByRole('menu', { name: 'メモ', exact: true });
    if (output) await gridPage.screenshot({ path: path.join(output, 'grid-column-menu.png'), animations: 'disabled' });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['種類テキスト▸', '昇順', '降順', '絞り込み', '左に挿入', '右に挿入', '非表示', '削除']);
    assert.equal(await menu.getByRole('textbox', { name: 'プロパティ名' }).count(), 1);
    assert.equal(await menu.getByText('列幅', { exact: false }).count(), 0);
    await menu.getByRole('menuitem', { name: '右に挿入', exact: true }).click();
    const inserted = gridPage.getByRole('textbox', { name: 'プロパティ名', exact: true });
    await inserted.fill('右の列');
    await inserted.press('Enter');
    await gridPage.getByRole('columnheader', { name: '右の列', exact: true }).waitFor();
    assert.deepEqual((await gridPage.getByRole('columnheader').allTextContents()).slice(-3).map(text => text.trim()).filter(Boolean).slice(0, 2), ['メモ', '右の列']);
    await button(gridPage, '右の列のプロパティを編集').click();
    await gridPage.getByRole('menu', { name: '右の列', exact: true }).getByRole('menuitem', { name: '削除', exact: true }).click();
    await gridPage.getByRole('columnheader', { name: '右の列', exact: true }).waitFor({ state: 'detached' });
    await gridPage.keyboard.press('Control+z');
    await gridPage.getByRole('columnheader', { name: '右の列', exact: true }).waitFor();
    await button(gridPage, 'メモのプロパティを編集').click();
    await gridPage.getByRole('menu', { name: 'メモ', exact: true }).getByRole('menuitem', { name: '非表示', exact: true }).click();
    await gridPage.getByRole('columnheader', { name: 'メモ', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await gridPage.getByRole('dialog').count(), 0);
  } finally { await gridPage.close(); }
  assert.deepEqual(gridErrors, []);

  // 動き: 消した列は幅を 0 まで縮め、戻すときは逆に広げる（行は workspace-delete の試験）。動きを減らす設定では上の gridPage のように、すぐ消える
  const motionPage = await browser.newPage({ viewport: sizes[0], reducedMotion: 'no-preference' });
  const motionErrors = [];
  motionPage.on('pageerror', error => motionErrors.push(error.message));
  try {
    await motionPage.goto(url('light'));
    await row(motionPage, first).first().waitFor();
    await button(motionPage, 'プロパティを追加').click();
    await motionPage.getByRole('menu', { name: 'プロパティを追加', exact: true }).getByRole('menuitem', { name: 'テキスト', exact: true }).click();
    const motionName = motionPage.getByRole('textbox', { name: 'プロパティ名', exact: true });
    await motionName.fill('動きの確認');
    await motionName.press('Enter');
    await motionPage.getByRole('columnheader', { name: '動きの確認', exact: true }).waitFor();
    // 1 フレームごとに、縮んでいる最中の見出し・行の大きさを記録する
    const sample = (selector, side) => motionPage.evaluate(([css, key]) => {
      window.__samples = [];
      const tick = () => {
        const element = document.querySelector(css);
        if (element) window.__samples.push(Math.round(element.getBoundingClientRect()[key]));
        window.__frame = requestAnimationFrame(tick);
      };
      tick();
    }, [selector, side]);
    const samples = async () => { const list = await motionPage.evaluate(() => { cancelAnimationFrame(window.__frame); return window.__samples; }); return list; };
    await sample('th[data-motion="leaving"]', 'width');
    await button(motionPage, '動きの確認のプロパティを編集').click();
    await motionPage.getByRole('menu', { name: '動きの確認', exact: true }).getByRole('menuitem', { name: '削除', exact: true }).click();
    await motionPage.locator('[data-motion="leaving"]').first().waitFor({ state: 'attached', timeout: 2000 });
    await motionPage.locator('[data-motion="leaving"]').first().waitFor({ state: 'detached', timeout: 2000 });
    let widths = await samples();
    assert.ok(widths.length >= 3 && widths[0] > widths.at(-1) && widths.at(-1) <= 16, `column collapse ${widths}`);
    await motionPage.getByRole('columnheader', { name: '動きの確認', exact: true }).waitFor({ state: 'detached' });
    await sample('th[data-motion="entering"]', 'width');
    await motionPage.keyboard.press('Control+z');
    await motionPage.getByRole('columnheader', { name: '動きの確認', exact: true }).waitFor();
    await motionPage.locator('[data-motion="entering"]').first().waitFor({ state: 'attached', timeout: 2000 });
    await motionPage.locator('[data-motion="entering"]').first().waitFor({ state: 'detached', timeout: 2000 });
    widths = await samples();
    assert.ok(widths.length >= 3 && widths[0] < widths.at(-1), `column expand ${widths}`);
    await motionPage.mouse.move(0, 0);
  } finally { await motionPage.close(); }
  assert.deepEqual(motionErrors, []);

  // 写し（WORKSPACE_DB_SHOTS があるときだけ）: 1280 と 800、ライトとダークで、セルの編集・見出しのメニュー・幅のドラッグ・列を消した後
  if (output) for (const width of [1280, 800]) for (const theme of ['light', 'dark']) {
    const scene = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const sceneErrors = [];
    scene.on('pageerror', error => sceneErrors.push(error.message));
    const shotName = label => `scene-${label}-${width}-${theme}`;
    try {
      await scene.goto(url(theme) + '&toast=true');
      await row(scene, first).first().waitFor();
      // 文字: セルの中で打っている
      await cellOf(scene, first, '右の列').click();
      await scene.locator('input.workspace-db-cell-input').fill('確認します');
      await saveShot(scene, shotName('cell-text'));
      await scene.keyboard.press('Enter');
      // チェック: 1 回で入る
      await scene.getByRole('checkbox', { name: new RegExp('^' + first + '、確認済み') }).first().click();
      await scene.mouse.move(0, 0);
      await saveShot(scene, shotName('cell-check'));
      // 選択: 検索欄つきの一覧
      await cellOf(scene, first, '状態').click();
      let picker = dialog(scene, 'セルの内容');
      // 一覧（✓・触れている行の「…」・空にする）。値を 1 つ選んでから開き直す
      await picker.getByRole('option').nth(1).click();
      await picker.waitFor({ state: 'detached' });
      await cellOf(scene, first, '状態').click();
      picker = dialog(scene, 'セルの内容');
      await picker.getByRole('option').nth(0).hover();
      await saveShot(scene, shotName('cell-select'));
      await picker.getByRole('searchbox').fill('進');
      await saveShot(scene, shotName('cell-select-search'));
      await scene.keyboard.press('Escape');
      // 関係
      await cellOf(scene, first, '見積もり').click();
      await dialog(scene, 'セルの内容').waitFor();
      await saveShot(scene, shotName('cell-relation'));
      await scene.keyboard.press('Escape');
      // 見出しのメニュー
      await button(scene, '状態のプロパティを編集').click();
      await scene.getByRole('menu', { name: '状態', exact: true }).waitFor();
      await saveShot(scene, shotName('header-menu'));
      await scene.keyboard.press('Escape');
      // 幅のドラッグ中
      const handle = scene.getByRole('button', { name: /^案件名の列幅 \d+ ピクセル$/ });
      const at = await handle.boundingBox();
      await scene.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await scene.mouse.down();
      await scene.mouse.move(at.x + at.width / 2 + 40, at.y + at.height / 2, { steps: 4 });
      await saveShot(scene, shotName('width-drag'));
      await scene.mouse.up();
      await scene.mouse.move(0, 0);
      // 列を消した後の知らせ（右の端の列なので、先に右端までスクロールする）
      await scene.locator('.workspace-db-scroll').first().evaluate(element => { element.scrollLeft = element.scrollWidth; });
      await button(scene, '動きの確認のプロパティを編集').click();
      await scene.getByRole('menu', { name: '動きの確認', exact: true }).getByRole('menuitem', { name: '削除', exact: true }).click();
      await scene.getByRole('columnheader', { name: '動きの確認', exact: true }).waitFor({ state: 'detached' });
      await scene.locator('.file-toast-text').filter({ hasText: '列「動きの確認」を削除しました' }).waitFor();
      await saveShot(scene, shotName('column-deleted'));
      await scene.keyboard.press('Control+z');
      await scene.getByRole('columnheader', { name: '動きの確認', exact: true }).waitFor();
    } finally { await scene.close(); }
    assert.deepEqual(sceneErrors, []);
  }
  console.log('Table editing: one-click checkbox, typing in the cell, Enter on the last row, name edited in place, column menu, sticky title, column delete restored by Ctrl+Z');
  console.log('Options created in a cell and in the column settings, renamed, recoloured, moved and deleted with confirmation; select, date and multi-select cleared; natural Japanese order');
} finally {
  await browser?.close();
  await server?.close();
  fake?.close();
  await plus?.close();
  await fs.rm(dir, { recursive: true, force: true });
}
