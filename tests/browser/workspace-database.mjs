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
    return { page: root.id, block: blockId, linkPage: linked.id, linkBlock, database: database.id, table, status, date, relation, formula };
  } finally { store.close(); }
}

const button = (container, name) => container.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const row = (page, name) => button(page, name + 'を開く');
const focus = locator => locator.evaluate(element => element === document.activeElement);
async function tableTitles(page) {
  return page.getByRole('table').locator('tbody .workspace-db-row-link').allTextContents();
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
let server, browser;
try {
  const fixture = seed(dir);
  const handle = makeWorkspaceDataHttp(dir, { authorize: req => req.socket.remoteAddress === '127.0.0.1', log: console.error });
  server = await createServer({
    configFile: false,
    clearScreen: false,
    cacheDir: path.join(dir, 'vite-cache'),
    optimizeDeps: { entries: ['tests/browser/fixtures/workspace-database.html'] },
    plugins: [react(), {
      name: 'workspace-database-browser-api',
      configureServer(vite) {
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
      await saveShot(page, `database-${viewport.width}-${theme}`);
      await row(page, first).click();
      await page.getByRole('heading', { name: first, exact: true }).waitFor();
      await page.getByText('公開前に新しい設定画面の画像へ差し替える。', { exact: true }).waitFor();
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
      }
      await page.keyboard.press('Escape');
      await button(page, '行を閉じる').waitFor({ state: 'detached' });
    } finally { await page.close(); }
  }
  for (const name of ['database-1280-light', 'database-1280-dark', 'database-360-light', 'database-360-dark',
    'database-a-row-1280-light', 'database-a-row-1280-dark', 'database-row-360-dark']) await compare(browser, name);
  console.log('Desktop and mobile row detail, both themes, screenshot pairs');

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
  await row(page, first).dragTo(done, { targetPosition: { x: 4, y: 120 } });
  await row(done, first).waitFor();
  await button(done, first + 'を別のグループへ移動').press('Enter');
  await button(done, '進行中へ移動').press('Enter');
  await row(page.getByRole('region', { name: '進行中', exact: true }), first).waitFor();
  await tab(page, 'リスト').click();
  await page.getByRole('list').waitFor();
  await tab(page, 'カレンダー').click();
  const dates = page.getByRole('list', { name: '日付別の行', exact: true }).locator('time');
  await dates.first().waitFor();
  assert.deepEqual(await dates.allTextContents(), ['11/30', '12/02', '12/04']);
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
  await page.getByRole('heading', { name: '進行中', exact: true }).waitFor();
  await tab(page, '表').click();
  await row(page, first).waitFor();
  console.log('Tab keyboard navigation, board drag and keyboard movement, list, calendar, new grouped view');

  await button(page, '絞り込み').click();
  panel = dialog(page, '絞り込み');
  await panel.getByRole('textbox', { name: '案件名' }).fill('更新');
  await button(panel, '適用').click();
  await row(page, second).waitFor({ state: 'detached' });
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
  await page.waitForFunction(name => document.querySelector('tbody .workspace-db-row-link')?.textContent === name, third);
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
  let title = page.getByRole('textbox', { name: '行の名前', exact: true });
  await title.waitFor();
  assert.equal(await focus(title), true);
  assert.equal(await title.inputValue(), '');
  assert.equal(await title.getAttribute('placeholder'), '無題');
  assert.deepEqual(await tableTitles(page), originalOrder);
  await title.fill('途中の案件');
  await title.press('Enter');
  await row(page, '途中の案件').waitFor();
  assert.equal(await focus(button(page, '新規')), true);
  assert.deepEqual(await tableTitles(page), originalOrder.flatMap(name => name === second ? ['途中の案件', name] : [name]));
  // 何も書かずに Escape で抜けても、空の行は「無題」として残る。末尾にも同じ流れで足せる。
  await button(page, '新規行を末尾に追加').click();
  title = page.getByRole('textbox', { name: '行の名前', exact: true });
  await title.waitFor();
  await title.press('Escape');
  await row(page, '無題').waitFor();
  assert.equal(await title.count(), 0);
  assert.deepEqual((await tableTitles(page)).at(-1), '無題');
  const width = button(page, '案件名の列幅 192 ピクセル');
  await width.press('ArrowRight');
  await button(page, '案件名の列幅 202 ピクセル').waitFor();
  console.log('Filter and sort persistence, hover insertion, keyboard column resize');

  await button(page, first + '、見積もり、設計、実装').click();
  panel = dialog(page, 'セルの内容');
  await panel.getByRole('checkbox', { name: '運用' }).check();
  await button(panel, '適用').click();
  await button(page, first + '、見積合計、740,000').waitFor();
  await button(page, first + '、税込見積、814,000').waitFor();
  await button(page, '税込見積のプロパティを編集').click();
  panel = dialog(page, 'プロパティの設定');
  await panel.getByRole('textbox', { name: '数式' }).fill('prop(');
  await button(panel, '保存').click();
  await panel.getByRole('alert').waitFor();
  await panel.getByRole('textbox', { name: '数式' }).fill('2 / 0');
  await button(panel, '保存').click();
  await button(page, first + '、税込見積、エラー').waitFor();
  await button(page, first + '、税込見積、エラー').click();
  panel = dialog(page, 'セルの内容');
  await panel.getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await focus(button(page, first + '、税込見積、エラー')), true);
  // 元の数式に戻す（戻さないと、後の Plus の画面の写しまで全行「数式エラー」になる）
  await button(page, '税込見積のプロパティを編集').click();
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

  // Plus につないだページ: 中継が持たない操作の入口は出さない（ホストの capabilities の印）。読み取り専用とは別
  const plusCapabilities = { propertyKinds: ['text', 'number', 'boolean', 'select', 'multi_select', 'date'],
    propertyEdit: false, columnWidths: false, groupBy: false, filterContains: ['text', 'multi_select'], transfer: false };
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
      let editor = dialog(plusPage, 'プロパティの設定');
      assert.deepEqual(await editor.getByLabel('種類').locator('option').allTextContents(),
        ['テキスト', '数値', '選択', '複数選択', '日付', 'チェック']);
      assert.equal(await editor.getByLabel('列幅（ピクセル）').count(), 0);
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
    } finally { await plusPage.close(); }
  }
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
  console.log('Plus-connected pages hide the entries the relay cannot save; a host without capabilities shows all');
} finally {
  await browser?.close();
  await server?.close();
  await fs.rm(dir, { recursive: true, force: true });
}
