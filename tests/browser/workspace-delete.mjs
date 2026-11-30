// ページの削除（確認なし・すぐ「元に戻す」の知らせ）を、実ホスト＋ビルドした画面で確かめる。
// 一覧の「…」・右クリック・見出しの「…」、開いているページを消したときの行き先（親→次のページ→空の画面）、
// 元に戻す、親の本文に残る子ページのリンク、データベースのページ、スマホ幅。
// PLY_DELETE_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';
// つなぎの形: デスクトップ版（この画面）は、Plus のページへ届く道ができるまで、ログインしていてもページを出さない。
// ページの画面はその間開けないので、この試験は動かさない。道ができたら（registerWorkspacePages が pagesReady を立てたら）
// true にして、偽の Plus を相手に動かし直す。
const PAGES_REACHABLE = false;
if (!PAGES_REACHABLE) {
  console.log('SKIP workspace-delete.mjs: the desktop screen keeps Pages hidden until it can reach the Plus pages');
  process.exit(0);
}


const shots = process.env.PLY_DELETE_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-delete-'));

const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: [{ type: 'text', text: value }] });

function seed(dataDir) {
  const store = openWorkspaceData(dataDir);
  try {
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
  } finally { store.close(); }
}

// 試験ごとに、データの置き場とホストを新しく作る（この試験はページを全部消すため）
async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const fixture = seed(dataDir);
  const server = await startPlusHost({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: '' } });
  try {
    const client = await open(server);
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
    } finally { client.close(); }
  } catch (error) { await server.stop(); throw error; }
  return { fixture, server };
}

let server, browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { fixture } = started;
    server = started.server;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 700 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    const dialogs = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    const goto = async hash => {
      await page.evaluate(next => { location.hash = next; }, hash);
      await page.waitForFunction(next => location.hash === next, hash);
    };
    const where = expected => page.waitForFunction(next => location.hash === next, expected);
    const toast = page.locator('.file-toast');
    const toastText = page.locator('.file-toast-text');
    const undo = page.locator('.file-toast-action');
    // keepMouse: 一覧の行に乗せたまま撮る（行の「…」はマウスが乗っている間だけ見える）
    const shot = async (name, keepMouse = false) => {
      if (!shots) return;
      if (!keepMouse) await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
    };
    const titleIs = async expected => {
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      await page.waitForFunction(value => document.querySelector('[aria-label="ページの題"]')?.value === value, expected);
    };
    const list = () => page.locator('.wp-list');
    const drawerOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
    const showList = async () => {
      if (width === 360 && !await drawerOpen()) {
        await page.locator('#appAreaOpener').click();
        await page.waitForFunction(() => document.documentElement.classList.contains('side-open'));
      }
      await list().waitFor();
    };
    // 狭い画面では一覧が引き出し。本文の操作の前に閉じる
    const hideList = async () => {
      if (width === 360 && await drawerOpen()) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }
    };
    const heading = () => page.locator('.wp-top').getByRole('button', { name: 'ページの操作', exact: true });
    const row = name => list().getByRole('treeitem', { name, exact: true }).locator('> .wp-tree-row');
    const gone = async name => list().getByRole('treeitem', { name, exact: true }).waitFor({ state: 'detached' });
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');

      // 1. 一覧の行の「…」から消す。確認は出ず、知らせに「元に戻す」が付く。開いていないページなので画面は動かない
      await showList();
      await goto(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');
      await showList();
      const weekly = row('週次の振り返り');
      const more = weekly.getByRole('button', { name: '週次の振り返りの操作' });
      if (width === 1280) await weekly.hover();
      assert.equal(await more.getAttribute('aria-haspopup'), 'menu');
      await more.click();
      const menu = page.getByRole('menu', { name: 'ページの操作' });
      await menu.waitFor();
      await shot('delete-menu', width === 1280);
      await menu.getByRole('menuitem', { name: '削除' }).click();
      await gone('週次の振り返り');
      await toast.waitFor();
      assert.equal(await toastText.textContent(), '「週次の振り返り」を削除しました');
      assert.equal(await undo.textContent(), '元に戻す');
      assert.deepEqual(dialogs, []);
      assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${fixture.top}`);
      await shot('delete-toast');
      await undo.click();
      await row('週次の振り返り').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === '「週次の振り返り」を元に戻しました');
      assert.equal(await undo.count(), 0);

      // 2. 開いているページ（親の本文からリンクされた子ページ）を、右クリックのメニューから消す。親へ移り、親の本文には行き先の無いリンクが残る
      await goto(`#pleiad/pages/${fixture.child}`);
      await titleIs('議事録');
      await showList();
      if (width === 1280) {
        await row('議事録').click({ button: 'right' });
        await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      } else {
        await row('議事録').getByRole('button', { name: '議事録の操作' }).click();
        await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      }
      await where(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');
      const removed = page.locator('.wp-page-link', { hasText: '削除されたページ' });
      await removed.waitFor();
      assert.equal(await removed.isDisabled(), true);
      await toast.waitFor();
      await undo.click();
      await where(`#pleiad/pages/${fixture.child}`);           // まだ親にいるので、元に戻したページを開き直す
      await titleIs('議事録');

      // 3. 見出しの「…」から消す（子ページ → 親へ）。元に戻す前にほかへ移っていたら、画面は動かさない
      await hideList();
      await page.locator('.file-toast-close').click();           // 前の知らせを閉じてから撮る
      await toast.waitFor({ state: 'hidden' });
      await heading().click();
      await shot('delete-heading-menu');
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      await where(`#pleiad/pages/${fixture.top}`);
      await toast.waitFor();
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await undo.click();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === '「議事録」を元に戻しました');
      assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${fixture.weekly}`);
      await goto(`#pleiad/pages/${fixture.child}`);            // 戻したページは親の下（畳まれた枝）に居る。開けて題が読めればよい
      await titleIs('議事録');
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');

      // 4. 一番上の階層のページを消すと、次のページへ（最後なら一つ前へ）。データベースのページも同じ
      await hideList();
      await heading().click();
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      await where(`#pleiad/pages/${fixture.database}`);
      await page.locator('.workspace-db[data-display=full]').waitFor();
      await hideList();
      await heading().click();
      await shot('delete-database-menu');
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      await where(`#pleiad/pages/${fixture.top}`);          // 最後の一つ（データベース）を消すと、一つ前へ
      await titleIs('公開準備');

      // 5. 残りの 1 ページ（子の「議事録」ごと）を消すと、空の画面（「新規ページを追加」）になる
      await hideList();
      await heading().click();
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: '削除' }).click();
      await where('#pleiad/pages');
      await page.getByRole('button', { name: '新規ページを追加' }).last().waitFor();
      assert.equal(await page.evaluate(() => location.hash), '#pleiad/pages');
      await shot('delete-empty');
      assert.deepEqual(dialogs, []);
      assert.deepEqual(errors, []);
      console.log('OK delete a page with undo: row menu, right-click, heading menu, navigation, database page', width, theme);
    } catch (error) {
      if (shots) await page.screenshot({ path: path.join(shots, `failed-${width}-${theme}.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      await server.stop();
      server = undefined;
    }
  }
} catch (error) {
  throw new Error(String(error.stack ?? error).replace(/token=[^\s"')&]+/g, 'token=[test token]'));
} finally {
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
