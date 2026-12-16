// The page tree and the body stay in step, and the two drags (a body block onto another block's text, a tree row onto a row's edge) work with a real mouse.
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'ply-workspace-moves-'));
const text = (value, type = 'paragraph', attrs = {}) => ({
  type, attrs: { blockId: randomUUID(), ...attrs }, content: value ? [{ type: 'text', text: value }] : [],
});
let server;
let browser;
try {
  const data = openWorkspaceData(dataDir);
  const first = data.createPage({ title: '一番目' });
  const second = data.createPage({ title: '二番目' });
  const third = data.createPage({ title: '三番目' });
  const child = data.createPage({ title: '子ページ', parentId: first.id });
  data.editBlocks({ id: first.id, ifRevision: data.getPage({ id: first.id }).revision, edits: [
    { type: 'insert', block: text('先頭の段落') },
    { type: 'insert', block: text('二つ目の段落') },
    { type: 'insert', block: text('三つ目の段落') },
    { type: 'insert', block: { type: 'childPage', attrs: { blockId: randomUUID(), pageId: child.id } } },
  ] });
  // A body that drifted from the tree before the fix: the page is under the second page, but the first page's body still has its block
  const drifted = data.createPage({ title: '移動済みの子', parentId: second.id });
  const firstRevision = () => data.getPage({ id: first.id }).revision;
  data.editBlocks({ id: first.id, ifRevision: firstRevision(), edits: [
    { type: 'insert', block: { type: 'childPage', attrs: { blockId: randomUUID(), pageId: drifted.id } } },
  ] });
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
  await run(`http://127.0.0.1:${port}/tests/browser/fixtures/workspace-pages.html?page=${first.id}`);
} finally {
  await browser?.close();
  await server?.close();
  rmSync(dataDir, { recursive: true, force: true });
}

async function run(url) {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const tree = page.getByRole('tree', { name: 'ワークスペースのページ' });
  const body = page.locator('.wp-blocks');
  const row = name => tree.getByRole('treeitem', { name, exact: true }).locator(':scope > .wp-tree-row');
  const roots = () => tree.locator(':scope > li > .wp-tree-row .wp-tree-open').allTextContents();
  const paragraphs = () => body.locator('[data-wp-block] p').allTextContents();
  const links = () => body.locator('.wp-page-link').allTextContents();
  await body.getByText('先頭の段落').waitFor();

  // A body block dropped on the text of another block goes above it (upper half) or below it (lower half)
  const handleOf = text => body.locator('[data-wp-block]').filter({ hasText: text }).locator('.wp-block-handle');
  const block = text => body.locator('[data-wp-block]').filter({ hasText: text });
  await handleOf('三つ目の段落').dragTo(block('先頭の段落'), { targetPosition: { x: 80, y: 3 } });
  await page.waitForFunction(() => document.querySelector('.wp-blocks [data-wp-block] p')?.textContent === '三つ目の段落');
  assert.deepEqual((await paragraphs()).slice(0, 3), ['三つ目の段落', '先頭の段落', '二つ目の段落']);
  await handleOf('三つ目の段落').dragTo(block('先頭の段落'), { targetPosition: { x: 80, y: 20 } });
  await page.waitForFunction(() => document.querySelectorAll('.wp-blocks [data-wp-block] p')[1]?.textContent === '三つ目の段落');
  assert.deepEqual((await paragraphs()).slice(0, 3), ['先頭の段落', '三つ目の段落', '二つ目の段落']);

  // The block of a page that was moved elsewhere (before the fix) is not shown
  assert.deepEqual(await links(), ['子ページ']);

  // A tree row dropped on the top edge of a sibling goes before it, on the bottom edge after it
  assert.deepEqual(await roots(), ['一番目', '二番目', '三番目']);
  await row('三番目').dragTo(row('一番目'), { targetPosition: { x: 80, y: 2 } });
  await page.waitForFunction(() => document.querySelector('[role=tree] > li .wp-tree-open')?.textContent === '三番目');
  assert.deepEqual(await roots(), ['三番目', '一番目', '二番目']);
  const lastRow = await row('二番目').boundingBox();
  await row('三番目').dragTo(row('二番目'), { targetPosition: { x: 80, y: lastRow.height - 2 } });
  await page.waitForFunction(() => [...document.querySelectorAll('[role=tree] > li > .wp-tree-row .wp-tree-open')].at(-1)?.textContent === '三番目');
  assert.deepEqual(await roots(), ['一番目', '二番目', '三番目']);

  // A page moved to another parent leaves the old parent's body and is added to the new parent's
  await row('子ページ').dragTo(row('二番目'));
  await page.waitForFunction(() => ![...document.querySelectorAll('.wp-blocks .wp-page-link')].some(link => link.textContent.includes('子ページ')));
  assert.deepEqual(await links(), []);
  await row('二番目').locator('.wp-tree-open').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.wp-blocks .wp-page-link')].some(link => link.textContent.includes('子ページ')));
  assert.ok((await links()).some(label => label.includes('子ページ')));
  assert.deepEqual(errors, []);
  await page.close();
}
