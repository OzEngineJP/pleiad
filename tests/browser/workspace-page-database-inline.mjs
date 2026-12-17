// ページの本文で「/」から「データベース」を選ぶと、その行が表に置き換わり、その場に埋め込まれて名前の欄にカーソルが入る（データベースのモック 06）。
// Ctrl+Z で作る前（「/データベース」と打った行）へ戻ることを、名前の欄にフォーカスが残ったままの実機と同じ条件でも確かめる。
// 本文に埋め込んだ表で行を消した直後の Ctrl+Z で、全面表示と同じく行が戻ることも確かめる。INLINE_DB_SHOTS で写真を保存する。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';

const output = process.env.INLINE_DB_SHOTS;
// 遅い環境（CI）で打った文字の保存が間に合わない競合を手元で再現する: PW_CPU_THROTTLE=CPU を遅くする倍率、PW_DATA_DELAY_MS=保存・読み込みの返事を遅らせる時間
const throttle = Number(process.env.PW_CPU_THROTTLE || 1);
const dataDelay = Number(process.env.PW_DATA_DELAY_MS || 0);
if (output) mkdirSync(output, { recursive: true });
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'ply-inline-db-'));
const text = value => ({ type: 'paragraph', attrs: { blockId: randomUUID() }, content: value ? [{ type: 'text', text: value }] : [] });
let server;
let browser;
try {
  const data = openWorkspaceData(dataDir);
  // 窓ごとに別のページ（作った表が次の窓へ残らない）
  const roots = [];
  const dbRoots = [];
  for (let index = 0; index < 8; index++) {
    const root = data.createPage({ title: '公開準備' });
    data.editBlocks({ id: root.id, ifRevision: root.revision, edits: [text('前の段落'), text(''), text('後ろの段落')].map(block => ({ type: 'insert', block })) });
    roots.push(root.id);
    if (index < 4) {
      // 本文に表を埋め込んだページ（行を消して Ctrl+Z で戻す試験用）
      const page = data.createPage({ title: '案件一覧' });
      data.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', block: text('表の前の段落') }] });
      const created = data.createDatabase({ title: '案件', parentId: page.id, inline: true });
      data.createRow({ databaseId: created.database.id, title: '消す行' });
      dbRoots.push(page.id);
    }
  }
  data.close();
  const api = makeWorkspaceDataHttp(dataDir, { authorize: () => true, log: message => console.error(message) });
  server = await createServer({ configFile: false, cacheDir: path.join(dataDir, 'vite-cache'), plugins: [react(), {
    name: 'test-workspace-data',
    resolveId(id) { if (id === '/lib/host-cache.mjs') return '\0workspace-pages-host-cache'; },
    load(id) { if (id === '\0workspace-pages-host-cache') return 'export {};'; },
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
  const base = id => `http://127.0.0.1:${port}/tests/browser/fixtures/workspace-pages.html?database=1&page=${id}`;
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const errors = [];
  const report = [];
  let variant = 0;
  for (const [width, height] of [[1280, 900], [800, 900]]) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    const stateTimeout = throttle > 1 || dataDelay ? 60000 : 5000;
    page.setDefaultTimeout(throttle > 1 || dataDelay ? 60000 : 10000);
    if (throttle > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
    if (dataDelay) await page.route('**/workspace-data/**', async route => { await new Promise(resolve => setTimeout(resolve, dataDelay)); await route.continue(); });
    page.on('pageerror', error => errors.push(error.message));
    const slot = variant++;
    // 前の窓で作った表が残らないよう、毎回このページの本文を元に戻す
    await page.goto(base(roots[slot]) + '&theme=' + theme);
    const body = page.locator('.wp-blocks');
    await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
    const fields = body.getByRole('textbox', { name: 'テキスト', exact: true });
    const emptyField = fields.filter({ hasText: /^$/ });
    if (await emptyField.count() === 0) { await page.close(); continue; }
    const before = await fields.allTextContents();
    await emptyField.first().focus();
    await page.keyboard.insertText('/');
    const options = page.getByRole('listbox', { name: 'ブロックを追加' });
    await options.waitFor();
    await page.keyboard.insertText('データベース');
    await options.getByRole('option', { name: /データベース/ }).first().waitFor();
    if (output) await page.screenshot({ path: path.join(output, `inline-db-menu-${width}-${theme}.png`), animations: 'disabled' });
    await page.keyboard.press('Enter');
    const db = body.locator('.workspace-db');
    await db.first().waitFor().catch(async error => {
      if (output) await page.screenshot({ path: path.join(output, `FAILED-${width}-${theme}.png`) });
      console.error(await body.innerHTML());
      throw error;
    });
    const nameBox = db.first().getByRole('textbox', { name: 'データベース名' });
    await nameBox.waitFor();
    // その場に埋め込まれ（ページの題・前後の段落はそのまま）、名前の欄にカーソルがある
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'データベース名');
    assert.equal(await page.getByRole('textbox', { name: 'ページの題' }).inputValue(), '公開準備');
    const order = await body.locator('[data-wp-block]').evaluateAll(items => items.map(item =>
      item.querySelector('.workspace-db') ? 'db' : item.textContent.trim()));
    // 空の行は残らない
    assert.deepEqual(order, ['前の段落', 'db', '後ろの段落'], 'replaced in place: ' + order.join(' | '));
    assert.equal(await db.first().getAttribute('data-display'), 'inline');
    assert.equal(await nameBox.evaluate(input => input.value), '');
    if (output) await page.screenshot({ path: path.join(output, `inline-db-created-${width}-${theme}.png`), animations: 'disabled' });
    await page.keyboard.insertText('案件');
    assert.equal(await nameBox.inputValue(), '案件');
    // 名前の欄に打った文字がある間の Ctrl+Z は、ブラウザー自身の取り消し（表は消えない）
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelector('[aria-label="データベース名"]')?.value === '');
    assert.equal(await db.count(), 1);
    await page.keyboard.insertText('案件');
    assert.equal(await nameBox.inputValue(), '案件');
    // 本文へ移してから押すとページの取り消し
    await body.getByText('前の段落', { exact: true }).click();
    await page.keyboard.press('Control+z');
    // 固定の時間ではなく、表が消えて行が戻った状態を待つ（遅い環境でも保存の返事を待てる）
    await page.waitForFunction(() => {
      const order = [...document.querySelectorAll('.wp-blocks [data-wp-block]')].map(item =>
        item.querySelector('.workspace-db') ? 'db' : item.textContent.trim());
      return JSON.stringify(order) === JSON.stringify(['前の段落', '/データベース', '後ろの段落']);
    }, null, { timeout: stateTimeout });
    const afterUndo = await body.locator('[data-wp-block]').evaluateAll(items => items.map(item =>
      item.querySelector('.workspace-db') ? 'db' : item.textContent.trim()));
    // 作る前（「/データベース」を打って選ぶ前の行）へ戻り、作った表は消える
    assert.deepEqual(afterUndo, ['前の段落', '/データベース', '後ろの段落']);
    assert.equal(await db.count(), 0);
    // やり直し（Ctrl+Shift+Z）で同じ位置に表が戻る
    await page.keyboard.press('Control+Shift+z');
    await db.first().waitFor();
    const afterRedo = await body.locator('[data-wp-block]').evaluateAll(items => items.map(item =>
      item.querySelector('.workspace-db') ? 'db' : item.textContent.trim()));
    assert.deepEqual(afterRedo, ['前の段落', 'db', '後ろの段落']);
    report.push({ width, theme, afterUndo, afterRedo, before });
    if (output) await page.screenshot({ path: path.join(output, `inline-db-after-undo-${width}-${theme}.png`), animations: 'disabled' });

    // 本文に埋め込んだ表で行を消した直後の Ctrl+Z（全面表示のデータベースと同じく、消した行が戻る）
    await page.goto(base(dbRoots[slot]) + '&theme=' + theme);
    const inlineDb = page.locator('.wp-blocks .workspace-db[data-display=inline]');
    await inlineDb.waitFor();
    const rowButton = name => inlineDb.getByRole('button', { name: `${name}を開く`, exact: true });
    await rowButton('消す行').waitFor();
    await inlineDb.getByRole('button', { name: '消す行 を並べ替え', exact: true }).click();
    const rowMenu = page.getByRole('menu', { name: '消す行の操作', exact: true });
    await rowMenu.waitFor();
    await rowMenu.getByRole('menuitem', { name: '削除', exact: true }).click();
    await rowButton('消す行').waitFor({ state: 'detached' });
    // 行を消した後、フォーカスは表の「新規」ボタンにある（実機と同じ）
    await page.waitForFunction(() => document.activeElement?.classList.contains('workspace-db-primary'));
    await page.keyboard.press('Control+z');
    await rowButton('消す行').waitFor();
    const afterRowUndo = await rowButton('消す行').count();
    assert.equal(afterRowUndo, 1);

    // 実機と同じ条件: 表を入れた直後、名前の欄にフォーカスが残ったまま Ctrl+Z を押す（本文へ移さない）
    await page.goto(base(roots[4 + slot]) + '&theme=' + theme);
    const freshBody = page.locator('.wp-blocks');
    await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
    const freshEmpty = freshBody.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ });
    await freshEmpty.first().waitFor();
    await freshEmpty.first().focus();
    await page.keyboard.insertText('/');
    const freshOptions = page.getByRole('listbox', { name: 'ブロックを追加' });
    await freshOptions.waitFor();
    await page.keyboard.insertText('データベース');
    await freshOptions.getByRole('option', { name: /データベース/ }).first().waitFor();
    await page.keyboard.press('Enter');
    const freshDb = freshBody.locator('.workspace-db');
    await freshDb.first().waitFor();
    const freshName = freshDb.first().getByRole('textbox', { name: 'データベース名' });
    await freshName.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'データベース名');
    assert.equal(await freshName.evaluate(input => input.value), '');
    const freshOrder = () => freshBody.locator('[data-wp-block]').evaluateAll(items => items.map(item =>
      item.querySelector('.workspace-db') ? 'db' : item.textContent.trim()));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => {
      const order = [...document.querySelectorAll('.wp-blocks [data-wp-block]')].map(item =>
        item.querySelector('.workspace-db') ? 'db' : item.textContent.trim());
      return JSON.stringify(order) === JSON.stringify(['前の段落', '/データベース', '後ろの段落']);
    }, null, { timeout: stateTimeout });
    const freshAfterUndo = await freshOrder();
    assert.deepEqual(freshAfterUndo, ['前の段落', '/データベース', '後ろの段落']);
    assert.equal(await freshDb.count(), 0);
    await page.keyboard.press('Control+Shift+z');
    await freshDb.first().waitFor();
    const freshAfterRedo = await freshOrder();
    assert.deepEqual(freshAfterRedo, ['前の段落', 'db', '後ろの段落']);
    report.push({ width, theme, afterRowUndo, freshAfterUndo, freshAfterRedo });
    await page.close();
  }
  console.log(JSON.stringify(report));
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
