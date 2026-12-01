// Plus につないだデスクトップの「ページ」で、ワークスペース（個人・組織・共有されたページ）を切り替える（段 3）。
// 実ホスト＋ビルドした画面＋偽の Plus。1 つだけなら押せない名前の行、複数ならメニュー（見出し・チェック）。
// 選ぶとそのワークスペースのページに替わり、開いていたページは閉じる。選びは開き直しても残り、
// 別のアカウントになる・所属が外れると個人に戻る。ゲストの所には作る・消す入口が出ない。
// WORKSPACE_SWITCH_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { PLUS_ACCOUNT, startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.WORKSPACE_SWITCH_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-plus-switch-'));
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: value ? [{ type: 'text', text: value }] : [] });

function seed(titles, { blank = false } = {}) {
  return store => {
    const pages = titles.map(title => {
      const page = store.createPage({ title });
      if (blank) store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [{ type: 'insert', block: text('') }] });
      return page.id;
    });
    return pages;
  };
}

async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const server = await startPlusHost({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, name, 'plus') });
  const [personal, notes] = plus.withStore(seed(['個人のメモ', '日々の記録']));
  try {
    const client = await open(server);
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
    } finally { client.close(); }
  } catch (error) { await server.stop(); throw error; }
  return { server, plus, fixture: { personal, notes } };
}

let server, browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { plus, fixture } = started;
    server = started.server;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 760 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const goto = async hash => {
      await page.evaluate(next => { location.hash = next; }, hash);
      await page.waitForFunction(next => location.hash === next, hash);
    };
    const shot = async name => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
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
    const hideList = async () => {
      if (width === 360 && await drawerOpen()) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }
    };
    const titleIs = async expected => {
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      await page.waitForFunction(value => document.querySelector('[aria-label="ページの題"]')?.value === value, expected);
    };
    const names = () => list().getByRole('treeitem').locator('> .wp-tree-row .wp-tree-open').allTextContents();
    const listIs = async expected => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
        if (JSON.stringify((await names()).sort()) === JSON.stringify([...expected].sort())) return;
      }
      assert.deepEqual((await names()).sort(), [...expected].sort());
    };
    const switcher = () => list().locator('.wp-workspace');
    const menuButton = label => list().locator('button.wp-workspace').filter({ hasText: label });
    // 選んである行は、チェックの印（CSS の content）が名前に付く。名前は含むかで合わせる
    const choice = (menu, name) => menu.getByRole('menuitemradio', { name: new RegExp(name) });
    const chooseWorkspace = async (from, to) => {
      await menuButton(from).click();
      await choice(page.getByRole('menu', { name: 'ワークスペース' }), to).click();
      await page.getByRole('menu', { name: 'ワークスペース' }).waitFor({ state: 'hidden' });
    };
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await goto(`#pleiad/pages/${fixture.personal}`);
      await titleIs('個人のメモ');
      await showList();

      // 1. 選べる所が 1 つだけ: 押せない名前の行（▾ なし）。個人は「自分のページ」、四角はアカウントの頭文字
      await switcher().waitFor();
      assert.equal(await switcher().getAttribute('data-static'), 'true');
      assert.equal(await list().locator('button.wp-workspace').count(), 0);
      assert.equal((await switcher().textContent()).trim(), 'U自分のページ');
      assert.equal(await switcher().evaluate(element => element === element.parentElement.firstElementChild), true);
      await shot('switch-single');

      // 2. 組織とゲストを足して開き直す: ▾ の付いた行になり、押すと個人・組織・共有されたページの見出しで並ぶ（今のものにチェック）
      const acme = plus.addWorkspace({ name: 'Acme', role: 'admin' });
      const partner = plus.addWorkspace({ name: 'Partner', role: 'guest' });
      plus.withStore(seed(['Acme の方針', 'Acme のロードマップ']), acme);
      plus.withStore(seed(['共有メモ'], { blank: true }), partner);
      await page.reload();
      await titleIs('個人のメモ');
      await showList();
      const button = menuButton(/自分のページ/);
      await button.waitFor();
      assert.equal(await button.getAttribute('aria-haspopup'), 'menu');
      await button.click();
      const menu = page.getByRole('menu', { name: 'ワークスペース' });
      await menu.waitFor();
      assert.deepEqual(await menu.locator('.head, [role=menuitemradio] .lbl').allTextContents(),
        ['個人', '自分のページ', '組織', 'Acme', '共有されたページ', 'Partner']);
      // どの項目も、行と同じ頭文字の四角を持つ（個人はアカウントの頭文字、組織は組織名の頭文字）。四角は読み上げない
      assert.deepEqual(await menu.locator('[role=menuitemradio] .wp-ws-mark').allTextContents(), ['U', 'A', 'P']);
      assert.equal(await menu.locator('[role=menuitemradio] .wp-ws-mark:not([aria-hidden=true])').count(), 0);
      assert.equal(await choice(menu, '自分のページ').getAttribute('aria-checked'), 'true');
      assert.equal(await choice(menu, 'Acme').getAttribute('aria-checked'), 'false');
      await shot('switch-menu');

      // 3. 組織を選ぶ: そのワークスペースのページに替わり、開いていたページは閉じる（空の状態）。選びは開き直しても残る
      await choice(menu, 'Acme').click();
      await menu.waitFor({ state: 'hidden' });
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      await menuButton(/Acme/).waitFor();
      assert.equal(await page.evaluate(() => location.hash), '#pleiad/pages');
      assert.equal(await page.getByRole('textbox', { name: 'ページの題' }).count(), 0);
      assert.equal(await list().locator('.wp-ws-mark').textContent(), 'A');
      await shot('switch-organization');
      await page.reload();
      await showList();
      await menuButton(/Acme/).waitFor();
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      assert.equal(await list().locator('.wp-new-row').count(), 1);                 // 管理者は作れる

      // 4. ゲストの所: 見えて中身は編集できるが、作る・消す・動かす入口は出ない（押して「保存できませんでした」になる入口を残さない）
      await chooseWorkspace(/Acme/, 'Partner');
      await listIs(['共有メモ']);
      assert.equal(await list().locator('.wp-new-row').count(), 0);
      assert.equal(await list().locator('.wp-tree-add, .wp-tree-more').count(), 0);
      assert.equal(await list().getByRole('treeitem').first().locator('> .wp-tree-row').getAttribute('draggable'), 'false');
      await page.locator('.wp-empty').getByText('一覧からページを選んでください。').waitFor();
      assert.equal(await page.locator('.wp-empty button').count(), 0);
      await shot('switch-guest');
      await list().getByRole('treeitem', { name: '共有メモ', exact: true }).locator('> .wp-tree-row .wp-tree-open').click();
      await titleIs('共有メモ');
      await hideList();
      await page.getByRole('textbox', { name: 'テキスト', exact: true }).first().focus();
      await page.keyboard.insertText('/');
      const choices = page.getByRole('listbox', { name: 'ブロックを追加' });
      await choices.getByRole('option', { name: /見出し/ }).first().waitFor();
      assert.equal(await choices.getByRole('option', { name: /子ページ/ }).count(), 0);
      assert.equal(await choices.getByRole('option', { name: /データベース/ }).count(), 0);
      await shot('switch-guest-block-menu');
      await page.keyboard.press('Escape');

      // 5. 所属が外れた組織（ゲストの共有が解かれた）を選んだまま開き直したら、個人に戻る
      plus.removeWorkspace(partner.tenantId);
      await page.reload();
      await showList();
      await menuButton(/自分のページ/).waitFor();
      await listIs(['個人のメモ', '日々の記録']);
      assert.equal(await list().locator('.wp-new-row').count(), 1);

      // 6. ログインし直して別のアカウントになったら、前の人の選びは使わず個人に戻る
      await chooseWorkspace(/自分のページ/, 'Acme');
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      await server.signOut();
      const another = { ...PLUS_ACCOUNT, uid: 'user-2', email: 'user-2@example.com' };
      server.plus.state.nextLogin = { uid: another.uid, email: another.email };   // 偽の Plus のログインが出す人（既定は user-1）
      await server.signIn(another);
      await page.reload();
      await page.waitForSelector('html[data-agent-gate=off]');
      await goto('#pleiad/pages');
      await showList();
      await menuButton(/自分のページ/).waitFor();
      await listIs(['個人のメモ', '日々の記録']);

      assert.deepEqual(errors, []);
      console.log('OK Plus workspace switch: single row, menu, switch closes the page, choice kept, guest without create entries, fall back to personal', width, theme);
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
