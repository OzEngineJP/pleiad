// PAGES_SHOTS enables screenshots. PAGES_APPROVED_SHOTS optionally adds comparison images.
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';

const output = process.env.PAGES_SHOTS;
const approvedDir = process.env.PAGES_APPROVED_SHOTS;
if (output) mkdirSync(output, { recursive: true });
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'ply-workspace-pages-'));
const text = (value, type = 'paragraph', attrs = {}) => ({
  type, attrs: { blockId: randomUUID(), ...attrs }, content: value ? [{ type: 'text', text: value }] : [],
});
const opening = text('12月3日の公開に向けて、案内と確認項目をまとめます。');
let server;
let browser;
try {
  const data = openWorkspaceData(dataDir);
  const root = data.createPage({ title: '公開準備' });
  const child = data.createPage({ title: '公開チェックリスト', parentId: root.id });
  data.createDatabase({ title: '案件管理', views: [{ id: randomUUID(), name: 'テーブル', kind: 'table' }] });
  const weekly = data.createPage({ title: '週次レビュー' });
  const listEnter = data.createPage({ title: '箇条書きEnter' });
  const listBackspace = data.createPage({ title: '箇条書きBackspace' });
  // more pages than the page lists show at once (6): the last one is only found by typing a part of its name
  for (const title of ['メモ甲', 'メモ乙', '最後の議事録']) data.createPage({ title });
  for (const page of [listEnter, listBackspace]) {
    data.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', block: text('') }] });
  }
  const link = (label, href) => ({ type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] });
  const plain = value => ({ type: 'text', text: value });
  const links = { type: 'paragraph', attrs: { blockId: randomUUID() }, content: [plain('関連: '), link('週次レビュー', `#pleiad/pages/${weekly.id}`),
    plain(' / '), link('外部のサイト', 'https://example.com/'), plain(' / '), link('メール', 'mailto:team@example.com')] };
  const blocks = [
    opening,
    text('公開前にやること', 'heading', { level: 2 }),
    { type: 'bulletList', attrs: { blockId: randomUUID() }, content: ['ヘルプの画像を更新', 'スマートフォンで初回ログインを確認']
      .map(value => ({ type: 'listItem', content: [text(value)] })) },
    { type: 'childPage', attrs: { blockId: randomUUID(), pageId: child.id } },
    { type: 'markdownTable', attrs: { blockId: randomUUID(), header: ['項目', '担当', '期限'],
      rows: [['掲載文', '佐倉 美咲', '12/1'], ['画面の確認', '田中 翔', '12/2']], align: [null, null, null] } },
    text(''),
    { type: 'blockquote', attrs: { blockId: randomUUID() }, content: [text('公開当日の連絡はリリースチャンネルにまとめる。')] },
    text('pnpm run preview', 'codeBlock', { language: 'sh' }),
    { type: 'horizontalRule', attrs: { blockId: randomUUID() } },
    text('flowchart TD\n  A[原稿を確認] --> B[画像を更新]\n  B --> C[公開]', 'codeBlock', { language: 'mermaid' }),
    links,
  ];
  data.editBlocks({ id: root.id, ifRevision: root.revision, edits: blocks.map(block => ({ type: 'insert', block })) });
  const blockId = opening.attrs.blockId;
  data.addComment({ pageId: root.id, author: '田中 翔', body: '公開日の表記を案内ページと揃えました。',
    range: { start: { blockId, leaf: 0, offset: 0 }, end: { blockId, leaf: 0, offset: '12月3日の公開'.length } } });
  data.close();

  const api = makeWorkspaceDataHttp(dataDir, { authorize: () => true, log: message => console.error(message) });
  server = await createServer({ configFile: false, cacheDir: path.join(dataDir, 'vite-cache'), plugins: [react(), {
    name: 'test-workspace-data',
    // Plus provides this module in production. These pages use the local workspace API.
    resolveId(id) {
      if (id === '/lib/host-cache.mjs') return '\0workspace-pages-host-cache';
    },
    load(id) {
      if (id === '\0workspace-pages-host-cache') return 'export {};';
    },
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/workspace-data/')) void api(req, res, req.url);
        else next();
      });
    },
  }], optimizeDeps: { entries: ['tests/browser/fixtures/workspace-pages.html'] },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, clearScreen: false });
  await server.listen();
  const { port } = server.httpServer.address();
  const url = `http://127.0.0.1:${port}/tests/browser/fixtures/workspace-pages.html?page=${root.id}`;
  if (process.env.PAGES_FIXTURE_ONLY === '1') {
    const minutes = fixtureStopMinutes();
    console.log(url);
    console.error(`PAGES_FIXTURE_ONLY: exiting after ${minutes} minute(s)`);
    await waitForFixtureStop(minutes);
  } else await runBrowser(url, blockId, { listEnter: listEnter.id, listBackspace: listBackspace.id });
} finally {
  await browser?.close();
  await server?.close();
  rmSync(dataDir, { recursive: true, force: true });
}

function fixtureStopMinutes() {
  const minutes = Number(process.env.PAGES_FIXTURE_MINUTES ?? 15);
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('PAGES_FIXTURE_MINUTES must be a positive number of minutes');
  return minutes;
}

function waitForFixtureStop(minutes) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, minutes * 60_000);
    function finish() {
      clearTimeout(timer);
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      resolve();
    }
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
  });
}

async function runBrowser(url, blockId, listPages) {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const errors = [];

  for (const [width, height] of [[1280, 900], [360, 800]]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: width === 360, reducedMotion: 'reduce' });
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url + '&theme=' + theme);
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      await page.getByRole('button', { name: 'コメント 1 件' }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await page.locator('.wp-top').evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
      await capture(page, `editor-markdown-${width}-${theme}.png`, width, height);
      const empty = page.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ });
      await empty.focus();
      await page.keyboard.insertText('/');
      await page.getByRole('listbox', { name: 'ブロックを追加' }).waitFor();
      await capture(page, `editor-${width}-${theme}.png`, width, height);
      await page.keyboard.press('Backspace');
      await empty.waitFor();
      await page.locator('.wp-meta [role=status]').filter({ hasText: '保存済み' }).waitFor();
      await page.close();
    }
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const tree = page.getByRole('tree', { name: 'ワークスペースのページ' });
  const parent = tree.getByRole('treeitem', { name: '公開準備', exact: true });
  await parent.focus();
  await parent.press('ArrowLeft');
  assert.equal(await parent.getAttribute('aria-expanded'), 'false');
  await parent.press('ArrowRight');
  assert.equal(await parent.getAttribute('aria-expanded'), 'true');
  await parent.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '公開チェックリスト');
  assert.match(await tree.ariaSnapshot(), /treeitem "公開準備"[^\n]*\[expanded\]/);
  const review = tree.getByRole('treeitem', { name: '週次レビュー', exact: true });
  await review.locator(':scope > .wp-tree-row').dragTo(parent.locator(':scope > .wp-tree-row'));
  await parent.getByRole('treeitem', { name: '週次レビュー' }).waitFor();
  // ツリーの上の検索欄は、探す窓（Ctrl+K と同じ）を開く。閉じたら押した欄にフォーカスが戻る
  const entry = page.locator('.wp-search-entry');
  await entry.click();
  const palette = page.getByRole('dialog', { name: 'ページを検索' });
  const search = palette.getByRole('searchbox');
  await search.fill('週次レビュー');
  await palette.getByRole('option', { name: /^週次レビュー/ }).waitFor();
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('wp-search-entry')), true);

  await page.getByRole('button', { name: '新規ページを追加' }).click();
  const title = page.getByRole('textbox', { name: 'ページの題' });
  assert.equal(await title.inputValue(), '');
  assert.equal(await title.evaluate(input => input === document.activeElement), true);
  await tree.getByRole('treeitem', { name: '新規ページ', exact: true }).waitFor();
  await title.fill('操作の試験');
  await title.press('Enter');
  await tree.getByRole('treeitem', { name: '操作の試験', exact: true }).waitFor();
  const body = page.locator('.wp-blocks');
  const field = body.getByRole('textbox', { name: 'テキスト', exact: true });
  await field.waitFor();
  const options = page.getByRole('listbox', { name: 'ブロックを追加' });
  // 貼り付け: 住所だけを貼るとリンクになる（文字はそのまま）。`/` を含んでいてもブロックのメニューは開かない。`/` は行頭か空白の後に打ったときだけ開く
  const paste = (value, from, to) => field.evaluate((element, [value, from, to]) => {
    element.focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const place = (offset, set) => {
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (offset <= node.length) return set(node, offset);
        offset -= node.length;
      }
      set(element, element.childNodes.length);
    };
    walker.currentNode = element; place(from, (node, at) => range.setStart(node, at));
    walker.currentNode = element; place(to, (node, at) => range.setEnd(node, at));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, [value, from, to]);
  await paste('https://example.com/', 0, 0);
  await field.locator('a[href="https://example.com/"]').waitFor();
  assert.equal(await field.textContent(), 'https://example.com/');
  assert.equal(await options.count(), 0);
  await field.fill('');
  await paste('https://example.com/docs', 0, 0);
  await field.locator('a[href="https://example.com/docs"]').waitFor();
  assert.equal(await field.textContent(), 'https://example.com/docs');
  assert.equal(await options.count(), 0);
  await field.fill('リンクにする文字');
  await paste('https://example.com/a', 0, 8);
  await field.locator('a[href="https://example.com/a"]').filter({ hasText: /^リンクにする文字$/ }).waitFor();
  assert.equal(await field.textContent(), 'リンクにする文字');
  await field.fill('途中の https://example.com/a/b と文');
  await field.pressSequentially('a/b');
  assert.equal(await options.count(), 0);
  await field.fill('');
  await field.pressSequentially('文 /見出し');
  await options.getByRole('option', { name: /見出し/ }).first().waitFor();
  await field.fill('');
  await field.pressSequentially('/見出し');
  await options.getByRole('option', { name: /見出し/ }).first().waitFor();
  assert.equal(await options.getByRole('option', { selected: true }).count(), 1);
  await page.keyboard.press('Enter');
  await body.getByRole('heading').waitFor();
  const headingField = body.getByRole('textbox');
  await headingField.fill('確認メモ');
  assert.equal(await headingField.evaluate(element => getComputedStyle(element).outlineStyle), 'none');
  await page.keyboard.insertText(' /引用');
  await options.getByRole('option', { name: /引用/, selected: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.insertText(' /zzz');
  await options.getByRole('status').waitFor();
  await page.keyboard.press('Tab');
  await options.waitFor({ state: 'detached' });
  await headingField.fill('確認メモ');

  // 取っ手の左の「＋」: そのブロックの下に空の行を足して、スラッシュメニューを開く（ブロックの間の「＋」は無い）
  assert.equal(await body.getByRole('button', { name: 'ここにブロックを挿入' }).count(), 0);
  const add = body.locator('[data-wp-block]').first().locator('.wp-block-add');
  await add.focus();
  await add.press('Enter');
  await options.waitFor();
  await page.keyboard.insertText('引用');
  await page.keyboard.press('Enter');
  await body.locator('blockquote').waitFor();
  assert.equal(await body.locator('[data-wp-block]').nth(1).locator('blockquote').count(), 1);

  // the "+" at the end of the page opens the block menu with its own search; a leading "/" is not part of the search
  await page.locator('.wp-end-add').click();
  const blockSearch = page.getByRole('combobox', { name: 'ブロックを検索' });
  await blockSearch.fill('/データベース');
  const blockOptions = page.getByRole('listbox', { name: 'ブロックを追加' }).getByRole('option');
  await blockOptions.first().waitFor();
  const firstChoice = await blockOptions.first().textContent();
  assert.ok(firstChoice?.startsWith('データベース'), 'first choice is the database block: ' + firstChoice);
  await page.keyboard.press('Escape');
  await page.getByRole('listbox', { name: 'ブロックを追加' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '公開準備', exact: true }).click();

  await page.getByRole('button', { name: '表の 2 行目の前に行を挿入' }).press('Enter');
  await page.getByRole('textbox', { name: '3 行 1 列', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '2 行 1 列' }).evaluate(input => input === document.activeElement), true);
  await runDocs(page, body);
  const paragraph = page.locator(`[data-wp-block="${blockId}"] .wp-editable`);
  await paragraph.evaluate(element => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.getByRole('toolbar', { name: '書式' }).getByRole('button', { name: 'コメント' }).click();
  const composer = page.getByRole('dialog', { name: 'コメントを追加' });
  await composer.getByRole('textbox', { name: 'コメント' }).fill('公開日の確認をお願いします。');
  await composer.getByRole('button', { name: '投稿' }).click();
  const thread = page.getByRole('dialog', { name: 'コメントのスレッド' });
  await thread.getByText('公開日の確認をお願いします。').waitFor();
  await thread.getByRole('button', { name: '解決' }).click();
  const reopen = thread.getByRole('button', { name: '再開' });
  await reopen.waitFor();
  assert.equal(await reopen.evaluate(button => button === document.activeElement), true);
  await page.keyboard.press('Escape');
  await thread.waitFor({ state: 'hidden' });
  // コメントの印はパネル（本文を押し縮めて右に出る）を開き、そのスレッドを示す。Esc で閉じる
  await page.getByRole('button', { name: 'コメント 1 件' }).click();
  const panel = page.getByRole('complementary', { name: 'すべてのコメント' });
  await panel.getByText('公開日の表記を案内ページと揃えました。').waitFor();
  await panel.getByText('解決済み').waitFor();
  const editorBefore = (await page.locator('.wp-right-pane-main').boundingBox()).width;
  const shellWidth = (await page.locator('.wp-right-pane-shell').boundingBox()).width;
  const panelWidth = (await panel.boundingBox()).width;
  assert.ok(Math.abs(editorBefore + panelWidth - shellWidth) < 2, 'the panel pushes the body, it does not overlap it');
  // 左端のつかみ: ← で広がり、幅を pleiad-pane-width:comments に覚える。Home / End は下限・上限
  const grip = panel.getByRole('separator', { name: 'パネルの幅' });
  await grip.focus();
  const before = Number(await grip.getAttribute('aria-valuenow'));
  await grip.press('ArrowLeft');
  assert.equal(Number(await grip.getAttribute('aria-valuenow')), before + 16);
  assert.equal(await page.evaluate(() => localStorage.getItem('pleiad-pane-width:comments')), String(before + 16));
  await grip.press('Home');
  assert.equal(await grip.getAttribute('aria-valuenow'), await grip.getAttribute('aria-valuemin'));
  await grip.press('End');
  assert.equal(await grip.getAttribute('aria-valuenow'), await grip.getAttribute('aria-valuemax'));
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'コメント', exact: true }).click();
  await panel.getByText('解決済み').waitFor();
  assert.equal(Number(await panel.getByRole('separator', { name: 'パネルの幅' }).getAttribute('aria-valuenow')),
    Number(await page.evaluate(() => localStorage.getItem('pleiad-pane-width:comments'))), 'the width is remembered');
  // 本文の余白を押しても閉じる
  await page.locator('.wp-right-pane-main').click({ position: { x: 6, y: 400 } });
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await page.close();

  // 本文のリンク: 押せば開く。文字を選んでいる最中（ドラッグの終わり）は開かない。mailto には href が付く
  const reader = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  reader.setDefaultTimeout(7000);
  reader.on('pageerror', error => errors.push(error.message));
  await reader.context().route('https://example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>example</title>' }));
  await reader.goto(url);
  const pageTitle = reader.getByRole('textbox', { name: 'ページの題' });
  await pageTitle.waitFor();
  const inBody = reader.locator('.wp-blocks');
  const weeklyLink = inBody.getByRole('link', { name: '週次レビュー' });
  const siteLink = inBody.getByRole('link', { name: '外部のサイト' });
  const mailLink = inBody.getByRole('link', { name: 'メール' });
  assert.equal(await mailLink.getAttribute('href'), 'mailto:team@example.com');
  const drag = async link => {
    await link.scrollIntoViewIfNeeded();
    const box = await link.boundingBox();
    await reader.mouse.move(box.x + 2, box.y + box.height / 2);
    await reader.mouse.down();
    await reader.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 4 });
    await reader.mouse.up();
  };
  let popups = 0;
  reader.on('popup', () => { popups++; });
  await drag(siteLink);
  assert.equal(await reader.evaluate(() => window.getSelection().toString()), '外部のサイト');
  await reader.waitForTimeout(300);
  assert.equal(await pageTitle.inputValue(), '公開準備');
  assert.equal(popups, 0);
  await drag(weeklyLink);
  assert.equal(await reader.evaluate(() => window.getSelection().toString()), '週次レビュー');
  await reader.waitForTimeout(300);
  assert.equal(await pageTitle.inputValue(), '公開準備');
  await siteLink.click();
  const opened = await reader.waitForEvent('popup');
  await opened.waitForLoadState();
  assert.equal(opened.url(), 'https://example.com/');
  await opened.close();
  assert.equal(await pageTitle.inputValue(), '公開準備');
  await weeklyLink.click();
  await reader.waitForFunction(() => document.querySelector('[aria-label="ページの題"]')?.value === '週次レビュー');
  await mailLink.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await reader.close();

  const openListPage = async pageId => {
    const listPage = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    listPage.setDefaultTimeout(7000);
    listPage.on('pageerror', error => errors.push(error.message));
    await listPage.goto(url.replace(/page=[^&]+/, 'page=' + pageId));
    const listBody = listPage.locator('.wp-blocks');
    const empty = listBody.getByRole('textbox', { name: 'テキスト', exact: true });
    await empty.waitFor();
    await empty.click();
    await listPage.keyboard.insertText('/箇条書き');
    await listPage.keyboard.press('Enter');
    await listBody.locator('li').first().waitFor();
    await listPage.waitForFunction(() => document.activeElement?.closest('li') && !document.activeElement.textContent);
    return { listPage, listBody };
  };
  const waitEmptyItem = listPage => listPage.waitForFunction(() =>
    document.activeElement?.closest('li') && !document.activeElement.textContent);
  const enterList = await openListPage(listPages.listEnter);
  for (const [index, label] of ['一', '二', '三'].entries()) {
    await enterList.listPage.keyboard.insertText(label);
    await enterList.listPage.keyboard.press('Enter');
    await enterList.listBody.locator('li').nth(index + 1).waitFor();
    await waitEmptyItem(enterList.listPage);
  }
  await enterList.listPage.keyboard.press('Enter');
  await enterList.listPage.waitForFunction(() =>
    [...document.querySelectorAll('.wp-blocks li')].map(item => item.textContent).join('/') === '一/二/三' && document.querySelectorAll('.wp-blocks [data-wp-block]').length === 4);
  assert.deepEqual(await enterList.listBody.locator('li').allTextContents(), ['一', '二', '三']);
  assert.equal(await enterList.listBody.locator('.wp-block > p .wp-editable').count(), 1);
  await enterList.listPage.keyboard.press('Backspace');
  await enterList.listPage.waitForFunction(() =>
    [...document.querySelectorAll('.wp-blocks li')].map(item => item.textContent).join('/') === '一/二/三' && document.querySelectorAll('.wp-blocks [data-wp-block]').length === 3
      && document.activeElement?.textContent === '三');
  await enterList.listPage.close();

  const backspaceList = await openListPage(listPages.listBackspace);
  await backspaceList.listPage.keyboard.insertText('一');
  await backspaceList.listPage.keyboard.press('Enter');
  await backspaceList.listBody.locator('li').nth(1).waitFor();
  await waitEmptyItem(backspaceList.listPage);
  await backspaceList.listPage.keyboard.press('Backspace');
  await backspaceList.listPage.waitForFunction(() =>
    [...document.querySelectorAll('.wp-blocks li')].map(item => item.textContent).join('/') === '一' && document.querySelectorAll('.wp-blocks [data-wp-block]').length === 2
      && document.querySelectorAll('.wp-blocks .wp-block > p').length === 1);
  assert.deepEqual(await backspaceList.listBody.locator('li').allTextContents(), ['一']);
  await backspaceList.listPage.keyboard.press('Backspace');
  await backspaceList.listPage.waitForFunction(() =>
    [...document.querySelectorAll('.wp-blocks li')].map(item => item.textContent).join('/') === '一' && document.querySelectorAll('.wp-blocks [data-wp-block]').length === 1
      && document.activeElement?.textContent === '一');
  await backspaceList.listPage.close();
  assert.deepEqual(errors, []);

  const mobile = await browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  await mobile.goto(url);
  await mobile.getByRole('button', { name: 'ページの一覧を切り替える' }).tap();
  await mobile.getByRole('button', { name: '公開準備の子ページを閉じる' }).tap();
  await mobile.getByRole('button', { name: '公開準備の子ページを開く' }).waitFor();
  await mobile.getByRole('button', { name: '公開準備に子ページを追加' }).tap();
  await mobile.getByRole('textbox', { name: 'ページの題' }).waitFor();
  assert.equal(await mobile.getByRole('textbox', { name: 'ページの題' }).inputValue(), '');
  assert.equal(await mobile.getByRole('textbox', { name: 'ページの題' }).evaluate(input => input === document.activeElement), true);
  console.log('PASS Pages tree, immediate creation, insertion, comments, keyboard, accessibility tree and touch');
}

async function capture(page, name, width, height) {
  if (!output) return;
  const current = await page.screenshot({ path: path.join(output, name) });
  if (approvedDir) {
    const approved = readFileSync(path.join(approvedDir, name));
    const comparison = await browser.newPage({ viewport: { width: width * 2, height } });
    await comparison.setContent(`<body style="margin:0;display:flex"><img alt="承認モック" src="data:image/png;base64,${approved.toString('base64')}"><img alt="React 実装" src="data:image/png;base64,${current.toString('base64')}"></body>`);
    await comparison.screenshot({ path: path.join(output, 'compare-' + name) });
    await comparison.close();
  }
  console.log('Captured', name);
}

// 文書の書き心地（リンク・ページの参照・Markdown の記号・スラッシュメニュー・取っ手のメニュー）
async function runDocs(page, body) {
  const empty = body.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ }).first();
  const blockOf = await empty.evaluate(element => element.closest('[data-wp-block]').dataset.wpBlock);
  const mine = page.locator(`[data-wp-block="${blockOf}"]`);
  const field = mine.locator('.wp-editable').first();
  // Backspace in an empty paragraph removes the paragraph, so an empty one is left as it is
  const clear = async () => {
    await field.focus();
    if (!await field.textContent()) return;
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
  };
  const headings = () => body.locator('h2').count();

  // Markdown の記号は打ったその場で効き、すぐ Ctrl+Z で打った文字に戻る
  const before = await headings();
  await field.focus();
  await page.keyboard.type('## ');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks h2').length === count + 1, before);
  await page.keyboard.press('Control+Z');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks h2').length === count, before);
  assert.equal(await mine.locator('.wp-editable').first().textContent(), '## ');
  // Ctrl+Shift+Z converts it again, and Ctrl+Z gives the typed characters back once more
  await page.keyboard.press('Control+Shift+Z');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks h2').length === count + 1, before);
  await page.keyboard.press('Control+Z');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks h2').length === count, before);
  await clear();
  await page.keyboard.type('**太字**');
  await mine.locator('strong').waitFor();
  await page.keyboard.press('Control+Z');
  await mine.locator('strong').waitFor({ state: 'detached' });
  await page.waitForFunction(id => document.querySelector(`[data-wp-block="${id}"] .wp-editable`)?.textContent === '**太字**', blockOf);
  await page.keyboard.press('Control+Shift+Z');
  await mine.locator('strong').waitFor();
  assert.equal(await mine.locator('strong').textContent(), '太字');
  await page.keyboard.press('Control+Z');
  await mine.locator('strong').waitFor({ state: 'detached' });

  // リンク: 選んだ文字に Ctrl+K で小さな窓、URL でリンクが付く。付いたリンクは「URL を開く」「リンクを外す」。選んでいない Ctrl+K はここでは何もしない
  await clear();
  await page.keyboard.type('参照先');
  await page.keyboard.press('Control+K');
  assert.equal(await page.getByRole('dialog', { name: 'リンク', exact: true }).count(), 0);
  // 選んでいない Ctrl+K は、ページを探す窓が開く。閉じるとフォーカスは本文に戻る
  const palette = page.getByRole('dialog', { name: 'ページを検索', exact: true });
  await palette.waitFor();
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+K');
  const dialog = page.getByRole('dialog', { name: 'リンク', exact: true });
  await dialog.waitFor();
  await dialog.getByRole('textbox', { name: 'リンク' }).fill('https://example.com/docs');
  await page.keyboard.press('Enter');
  await mine.locator('a.wp-link[href="https://example.com/docs"]').waitFor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+K');
  await dialog.getByRole('button', { name: 'URL を開く' }).waitFor();
  // リンクの窓が開いているとき、ページを探す窓は重ならない
  assert.equal(await palette.count(), 0);
  await dialog.getByRole('button', { name: 'リンクを外す' }).click();
  await mine.locator('a.wp-link').waitFor({ state: 'detached' });

  // 入力欄が空のときもページの候補が出る。データベースも候補で、右に場所（親があれば親まで）を弱い色で出す
  await clear();
  await page.keyboard.type('参照先');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+K');
  await dialog.getByPlaceholder('リンクを貼るか、ページを検索').waitFor();
  // 窓の入力欄にフォーカスがあっても、リンクを付ける文字は選択の色のまま（見た目だけ。本文は変えない）。窓を閉じたら消える
  const targetText = () => page.evaluate(() => [...(CSS.highlights.get('wp-link-target') ?? [])].map(range => range.toString()).join('|'));
  assert.equal(await targetText(), '参照先');
  assert.equal(await mine.locator('mark, [style*="background"]').count(), 0);
  await dialog.getByRole('textbox', { name: 'リンク' }).fill('案件');
  await dialog.getByRole('button', { name: /案件管理/ }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /案件管理/ }).locator('svg').count(), 1);
  assert.equal(await dialog.getByRole('button', { name: /案件管理/ }).locator('.wp-pick-where').count(), 0);
  await dialog.getByRole('textbox', { name: 'リンク' }).fill('公開チェック');
  assert.match(await dialog.getByRole('button', { name: /公開チェックリスト/ }).locator('.wp-pick-where').textContent(), /^公開準備$/u);
  assert.equal(await targetText(), '参照先');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await targetText(), '');

  // ページの参照: [[ で候補を出して差し込む
  await clear();
  await page.keyboard.type('[[公開');
  const picker = page.getByRole('listbox', { name: 'ページ', exact: true });
  await picker.waitFor();
  assert.match(await picker.getByRole('option', { name: /公開チェックリスト/ }).locator('.wp-pick-where').textContent(), /^公開準備$/u);
  await picker.getByRole('option', { name: /公開チェックリスト/ }).click();
  await mine.locator('.wp-page-ref[data-wp-page]').waitFor();
  // ページの参照を選んで Ctrl+K: 「リンクを外す」で参照が文字に戻る
  await field.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+K');
  await dialog.getByRole('button', { name: 'リンクを外す' }).click();
  await mine.locator('.wp-page-ref').waitFor({ state: 'detached' });

  // スラッシュメニュー: 語の頭だけに合わせる。「/リンク」がある
  await clear();
  await page.keyboard.type('/リ');
  const menu = page.getByRole('listbox', { name: 'ブロックを追加' });
  await menu.getByRole('option', { name: /ページへのリンク/ }).waitFor();
  // 行の高さは 1 行 30px
  assert.equal(Math.round((await menu.getByRole('option').first().boundingBox()).height), 30);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('ンク');
  await page.waitForFunction(() => !document.querySelector('[role=listbox] [role=option]'));
  await clear();

  // 「ページへのリンク」: 候補は先頭の 6 件だけだが、続けて打った文字で絞り込め、後ろのページも選べる
  const pageLink = async () => {
    await clear();
    await page.keyboard.type('/リ');
    await menu.getByRole('option', { name: /ページへのリンク/ }).click();
    await picker.waitFor();
  };
  await pageLink();
  assert.equal(await picker.getByRole('option', { name: '最後の議事録' }).count(), 0);
  await page.keyboard.type('議事録');
  await picker.getByRole('option', { name: '最後の議事録' }).waitFor();
  assert.equal(await picker.getByRole('option').count(), 1);
  await page.keyboard.press('Enter');
  await mine.locator('.wp-page-ref[data-wp-page]').filter({ hasText: '最後の議事録' }).waitFor();
  // Esc で閉じたときは、打った文字がそのまま残る
  await pageLink();
  await page.keyboard.type('メモ');
  await picker.getByRole('option', { name: 'メモ甲' }).waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'detached' });
  assert.equal(await field.textContent(), 'メモ');
  await clear();

  // --- は区切り線になり、下に空の段落が足されてそこにカーソルが置かれる。取り消しは 1 歩
  const rules = await body.locator('hr').count();
  await page.keyboard.type('---');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks hr').length === count + 1, rules);
  await page.keyboard.type('続き');
  await page.waitForFunction(() => document.activeElement?.textContent === '続き' && !document.activeElement.closest('hr'));
  await page.keyboard.press('Control+Z');
  await page.keyboard.press('Control+Z');
  await page.waitForFunction(count => document.querySelectorAll('.wp-blocks hr').length === count, rules);
  assert.equal(await field.textContent(), '---');
  await clear();

  // 取っ手のメニューの並び。「種類を変える」の子のメニューは、置くか → で開く
  await field.focus();
  await page.keyboard.type('見出しにする');
  await mine.hover();
  await mine.locator('.wp-block-handle').click();
  const actions = page.getByRole('dialog', { name: 'ブロックの操作' });
  // コメントは Plus のページにだけある（この試験のページは Plus）
  assert.deepEqual(await actions.locator('.wp-menu-label').allInnerTexts(), ['種類を変える', '複製', 'コメントを追加', '上へ移動', '下へ移動', '削除']);
  assert.equal(await actions.getByRole('button').evaluateAll(buttons => buttons.every(button => button.querySelector('svg'))), true);
  assert.equal(await actions.locator('.wp-menu-current').textContent(), 'テキスト');
  assert.equal(await actions.getByRole('button', { name: '削除' }).evaluate(button => getComputedStyle(button).color !== getComputedStyle(button.parentElement).color), true);
  await capture(page, 'handle-menu-1280-light.png', 1280, 900);
  // 置いただけでは小さな窓の最初の項目にキーボードは移らない。→ で開いたときだけ移る
  const kinds = page.getByRole('dialog', { name: '種類を変える' });
  await actions.getByRole('button', { name: '種類を変える' }).hover();
  await kinds.waitFor();
  assert.equal(await kinds.evaluate(element => element.contains(document.activeElement)), false);
  await actions.getByRole('button', { name: '種類を変える' }).press('ArrowRight');
  await page.waitForFunction(() => document.activeElement?.textContent === 'テキスト');
  await kinds.getByRole('button', { name: '見出し 1' }).click();
  await mine.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await mine.getByRole('heading', { level: 1 }).textContent(), '見出しにする');
  // 種類を変えるのも 1 歩の取り消し・やり直し
  await page.keyboard.press('Control+Z');
  await mine.getByRole('heading', { level: 1 }).waitFor({ state: 'detached' });
  assert.equal(await mine.locator('.wp-editable').first().textContent(), '見出しにする');
  await page.keyboard.press('Control+Shift+Z');
  await mine.getByRole('heading', { level: 1 }).waitFor();
}
