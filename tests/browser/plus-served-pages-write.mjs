// Plus が配るブラウザー版（アカウントのログイン・クッキー・CSRF・配布された画面）で、ページを書く操作を確かめる。
// 本物の Plus の API（services/api）がログイン・配布・GET /session を受け持ち、ページの中身（workspace-data・page-sync・添付）は
// 偽の Plus（tests/lib/fake-plus-workspace.mjs）が持つ。ブラウザーから出る /session/... の書き込みは、本物の API の /session で
// クッキーと CSRF を確かめてから偽の Plus へ渡す（本物のページのストア・コラボは使わない）。共同編集の WebSocket
// （wss://collab.pleiad.dev/collab）も偽の Plus の /collab へ渡し、本番の collab へはつながない。
// 動かす条件: PLEIAD_APP_WORKSPACE_E2E=1・PLEIAD_APP_WEB_DIR（PLEIAD_WEB_OUTPUT=<dir> npm run build:web の出力）・
// PLEIAD_PLUS_ROOT（Plus のワークツリー）。足りなければ何もせず終わる。
// PLEIAD_TEST_PLUS_SERVED_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import { blocksOf, createPageDocument } from '../../core/workspace-data/document.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

const webDir = process.env.PLEIAD_APP_WEB_DIR;
const plusRoot = process.env.PLEIAD_PLUS_ROOT;
const shots = process.env.PLEIAD_TEST_PLUS_SERVED_SHOTS;
if (!(webDir && plusRoot && process.env.PLEIAD_APP_WORKSPACE_E2E === '1')) {
  console.log('SKIP plus-served-pages-write: set PLEIAD_APP_WORKSPACE_E2E=1, PLEIAD_APP_WEB_DIR and PLEIAD_PLUS_ROOT');
  process.exit(0);
}
const importPlus = file => import(pathToFileURL(path.join(plusRoot, 'services', file)).href);
const { startShellFixture, stubFirebase, personal } = await importPlus('api/test/browser/shell-fixture/harness.mjs');

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-served-write-'));
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: [{ type: 'text', text: value }] });

// 偽の Plus の個人のワークスペースに、最初のページ・子ページ・データベースを置く
function seed(store) {
  const top = store.createPage({ title: '公開準備' });
  const child = store.createPage({ title: '議事録', parentId: top.id });
  const weekly = store.createPage({ title: '週次の振り返り' });
  store.editBlocks({ id: top.id, ifRevision: top.revision, edits: [
    { type: 'insert', block: text('12月3日の公開に向けて、案内と確認項目をまとめます。') },
    { type: 'insert', block: { type: 'childPage', attrs: { blockId: id(), pageId: child.id } } },
  ] });
  store.editBlocks({ id: weekly.id, ifRevision: weekly.revision, edits: [{ type: 'insert', block: text('今週の振り返りです。') }] });
  const status = id();
  const options = ['未着手', '進行中', '完了'].map(label => ({ id: id(), label }));
  const { database } = store.createDatabase({ title: '案件', properties: [{ id: status, name: '状態', kind: 'select', options }],
    views: [{ id: id(), kind: 'table', name: '表', settings: { titleName: '案件名' } }] });
  store.createRow({ databaseId: database.id, title: 'ヘルプの更新', cells: { [status]: options[1].id } });
  return { top: top.id, child: child.id, weekly: weekly.id, database: database.id };
}

// ブラウザーが /session/... に出す、ページの中身の口（web/transport.mjs・web/ui/data/plus-workspace.mjs が使う全部）
const forwarded = /^\/session\/(?:workspace-data(?:-v2)?\/[A-Za-z]+|workspace-page-sync\/(?:authorize|exchange)|tenants\/[^/]+\/workspace|tenants\/[^/]+\/storage\/(?:usage|restore)|tenants\/[^/]+\/workspaces\/[^/]+\/databases\/[^/]+\/connection-ticket|tenants\/[^/]+\/workspaces\/[^/]+\/pages\/[^/]+\/(?:sharing\/attachments(?:\/[^/]+\/release)?|attachments\/[^/]+))$/;

// ws が送れる閉じの番号（1005・1006 などは送れない）。それ以外は理由を付けずに閉じる
const sendableClose = code => code === 1000 || (code >= 3000 && code < 5000) ? code : undefined;

// ブラウザー版が開く共同編集（web/ui/data/plus-workspace.mjs の wss://collab.pleiad.dev/collab）を、偽の Plus の /collab へ渡す。
// Plus が配る頁は CSP の connect-src が collab.pleiad.dev しか許さないので、頁の中で行き先を書き換えず、Playwright で受けて
// Node の ws でつなぐ（CSP を通らない）。開く前に頁が送ったものは溜めて、開いてから渡す
async function bridgeCollab(context, plus) {
  const target = plus.url.replace(/^http/, 'ws') + '/collab';
  await context.routeWebSocket('wss://collab.pleiad.dev/collab', route => {
    const upstream = new WebSocket(target, { perMessageDeflate: false });
    const pending = [];
    route.onMessage(message => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
      else if (upstream.readyState === WebSocket.CONNECTING) pending.push(message);
    });
    route.onClose((code, reason) => {
      if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
      else if (upstream.readyState === WebSocket.OPEN) upstream.close(sendableClose(code), sendableClose(code) ? reason : undefined);
    });
    upstream.on('open', () => { for (const message of pending.splice(0)) upstream.send(message); });
    upstream.on('message', (data, binary) => { try { route.send(binary ? data : data.toString()); } catch {} });
    upstream.on('close', (code, reason) => {
      const sendable = sendableClose(code);
      route.close(sendable ? { code: sendable, reason: reason.toString() } : {}).catch(() => {});
    });
    upstream.on('error', () => {});
  });
}

let shell, fake, browser;
try {
  const releases = path.join(work, 'releases');
  await fs.mkdir(releases);
  shell = await startShellFixture({ enablePages: true, releaseDirectory: releases });
  const plus = await startFakePlus();
  fake = installFakePlusWorkspace(plus, { dir: path.join(work, 'plus'), tenantId: personal });
  const fixture = fake.withStore(seed);
  try {
    // 画面の配布: ビルドした画面を 1 つの版として置き、この利用者だけに配る
    const run = async (...args) => (await promisify(execFile)(process.execPath, [
      path.join(plusRoot, 'services', 'api', 'scripts', 'app-release.mjs'), ...args])).stdout.trim();
    const bundled = path.join(work, 'web');
    const settings = path.join(work, 'settings.json');
    await fs.cp(path.resolve(webDir), bundled, { recursive: true });
    await promisify(execFile)(process.execPath, [path.join(plusRoot, 'services', 'api', 'scripts', 'settings-bundle.mjs'), bundled, settings]);
    const release = await run('build', bundled, releases, 'c'.repeat(40), settings);
    const policy = path.join(work, 'policy.json');
    await fs.writeFile(policy, JSON.stringify({ schema: 1, release, userIds: [shell.uid], workspaceIds: [] }));
    await run('rollout', releases, policy);

    browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
    if (shots) await fs.mkdir(shots, { recursive: true });

    for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
      fake.state.operations.length = 0;
      const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 700 }, colorScheme: theme,
        locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
      await bridgeCollab(context, plus);
      await context.addInitScript(() => localStorage.setItem('pleiad-lang', 'ja'));
      await stubFirebase(context, shell.idToken, undefined, true);

      // 書き込みの口は、本物の API の /session でクッキーと CSRF を確かめてから偽の Plus へ渡す
      const checked = { forwarded: 0, rejected: 0 };
      await context.route(url => url.origin === shell.app && forwarded.test(url.pathname), async route => {
        const request = route.request();
        const headers = await request.allHeaders();
        const real = await shell.call(shell.app, 'GET', '/session', { headers: { cookie: headers.cookie ?? '' } });
        const write = !['GET', 'HEAD'].includes(request.method());
        if (real.status !== 200 || !real.json?.csrf || (write && headers['x-csrf-token'] !== real.json.csrf) || headers.authorization !== undefined) {
          checked.rejected += 1;
          return route.fulfill({ status: 403, contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'FORBIDDEN', message: 'csrf' } }) });
        }
        checked.forwarded += 1;
        const upstream = await fetch(plus.url + new URL(request.url()).pathname, { method: request.method(), body: request.postDataBuffer() ?? undefined,
          headers: { cookie: fake.state.session.cookie, 'x-csrf-token': fake.state.session.csrf, 'content-type': headers['content-type'] ?? 'application/json' } });
        return route.fulfill({ status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json',
          'cache-control': 'no-store' }, body: Buffer.from(await upstream.arrayBuffer()) });
      });

      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      const dialogs = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
      const shot = async (name, keepMouse = false) => {
        if (!shots) return;
        if (!keepMouse) await page.mouse.move(0, 0);
        await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
      };
      const toast = page.locator('.file-toast');
      const toastText = page.locator('.file-toast-text');
      const undo = page.locator('.file-toast-action');
      const list = () => page.locator('.wp-list');
      const drawerOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
      const showList = async () => {
        if (width === 360 && !await drawerOpen()) {
          await page.locator('#appAreaOpener').click();
          await page.waitForFunction(() => document.documentElement.classList.contains('side-open'));
        }
        await list().waitFor();
      };
      const hideList = async () => {
        if (width === 360 && await drawerOpen()) {
          await page.locator('#closeSidebar').click();
          await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
        }
      };
      const row = name => list().getByRole('treeitem', { name, exact: true }).locator('> .wp-tree-row');
      const titleBox = () => page.getByRole('textbox', { name: 'ページの題' });
      const pages = () => fake.withStore(store => store.listPages({ all: true }));
      const bodyOf = pageId => fake.withStore(store => {
        const doc = createPageDocument(Buffer.from(store.exchange({ id: pageId, generation: store.getPage({ id: pageId }).generation }).update, 'base64'));
        try { return JSON.stringify(blocksOf(doc)); } finally { doc.destroy(); }
      });
      const until = async (read, label) => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const value = await read();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error('Timed out waiting for ' + label);
      };
      try {
        await page.goto(shell.app + '/?workspace=' + personal);
        await page.locator('#facePages').waitFor({ state: 'attached' });
        if (width === 360 && !await drawerOpen()) await page.locator('#openSidebar').click();
        await page.locator('#facePages').click();
        await showList();
        await row('公開準備').waitFor();
        await row('週次の振り返り').waitFor();
        await row('公開準備').click();
        await page.locator('.wp-blocks').getByText('12月3日の公開に向けて、案内と確認項目をまとめます。', { exact: true }).waitFor();
        await shot('plus-served-pages');
        await showList();

        // 1. 作る: 新規ページを追加 → 題 → 本文。Plus には作成・改名・本文の同期が、セッション + CSRF で届く
        const name = `ブラウザーで書いたページ ${width}-${theme}`;
        await list().getByRole('button', { name: '新規ページを追加', exact: true }).click();
        await titleBox().waitFor();
        await titleBox().fill(name);
        await titleBox().press('Enter');
        // 360 では一覧（ドロワー）が閉じて本文が開く。並んだかどうかは、広い画面でだけ目で確かめる
        if (width === 1280) await list().getByRole('treeitem', { name, exact: true }).waitFor();
        const field = page.locator('.wp-blocks').getByRole('textbox', { name: 'テキスト', exact: true });
        await field.waitFor();
        await field.pressSequentially('保存の確認用の本文です。');
        await page.locator('.wp-meta [role=status]').filter({ hasText: '保存済み' }).waitFor();
        const created = await until(() => pages().find(item => item.title === name), 'created page on Plus');
        await until(() => bodyOf(created.id).includes('保存の確認用の本文です。'), 'body on Plus');
        await hideList();
        await shot('plus-served-edit');

        // 2. 開き直しても残っている（ブラウザーが Plus から読み直す）
        await page.reload();
        await showList();
        await row(name).waitFor();
        await hideList();

        // 3. 消す → 元に戻す。一覧の「…」から。確認は出ず、知らせに「元に戻す」が付く
        await showList();
        const more = row('週次の振り返り').getByRole('button', { name: '週次の振り返りの操作' });
        if (width === 1280) await row('週次の振り返り').hover();
        await more.click();
        const menu = page.getByRole('menu', { name: 'ページの操作' });
        await menu.waitFor();
        await menu.getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
        await list().getByRole('treeitem', { name: '週次の振り返り', exact: true }).waitFor({ state: 'detached' });
        await toast.waitFor();
        assert.equal(await toastText.textContent(), '「週次の振り返り」をゴミ箱に移しました');
        assert.equal(await undo.textContent(), '元に戻す');
        assert.equal(pages().some(item => item.id === fixture.weekly), false, 'the delete reached Plus');
        await shot('plus-served-delete');
        await undo.click();
        await row('週次の振り返り').waitFor();
        await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === '「週次の振り返り」を元に戻しました');
        assert.equal(pages().some(item => item.id === fixture.weekly), true, 'the undo reached Plus');

        // 4. データベースを作る（追加の種類 → 新規データベース）。ダイアログは出ず、題の欄で名前を付けて Enter で表が開く
        const databaseName = `ブラウザーで作った表 ${width}-${theme}`;
        await list().getByRole('button', { name: '追加の種類を選ぶ' }).click();
        await page.getByRole('button', { name: '新規データベースを追加' }).click();
        const nameBox = page.getByRole('textbox', { name: 'データベース名' });
        await nameBox.waitFor();
        await nameBox.fill(databaseName);
        await nameBox.press('Enter');
        await page.locator('.workspace-db[data-display=full]').first().waitFor();
        const databases = await until(() => pages().filter(item => item.kind === 'database' && item.title === databaseName), 'created database on Plus');
        assert.equal(databases.length, 1);
        await hideList();
        await shot('plus-served-database');

        // Plus に届いたのは全部ブラウザー（クッキー + CSRF）の口。Bearer は 1 つも無い。本物の API が確かめた CSRF は全部通った
        const seen = fake.state.operations.map(item => item.operation);
        for (const operation of ['createPage', 'renamePage', 'sync.exchange', 'deletePage', 'restorePage', 'createDatabase']) {
          assert.ok(seen.includes(operation), operation + ' was sent: ' + [...new Set(seen)].join(','));
        }
        assert.equal(fake.state.operations.every(item => item.session === true && item.authorization === undefined), true);
        assert.equal(checked.rejected, 0);
        assert.ok(checked.forwarded > 0);
        assert.deepEqual(dialogs, []);
        assert.deepEqual(errors, []);
        console.log('OK Plus-served browser writes pages: create, rename, body, reload, delete + undo, database', width, theme,
          `(${checked.forwarded} writes through the real session)`);
      } catch (error) {
        if (shots) await page.screenshot({ path: path.join(shots, `failed-${width}-${theme}.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    fake.close();
    await plus.close();
  }
} catch (error) {
  throw new Error(String(error.stack ?? error).replace(/token=[^\s"')&]+/g, 'token=[test token]'));
} finally {
  await browser?.close();
  if (shell) await new Promise(resolve => { shell.api.closeAllConnections?.(); shell.api.close(() => resolve()); });
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
