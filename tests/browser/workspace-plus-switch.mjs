// Plus につないだデスクトップの「ページ」で、ワークスペース（個人・組織・共有されたページ）を切り替える（段 3）。
// 実ホスト＋ビルドした画面＋偽の Plus。左のアイコンの列のワークスペースのボタンから、横に開くメニューで選ぶ（今のものにチェック）。
// 選ぶとそのワークスペースのページに替わり、開いていたページは閉じる（前のワークスペースのページを新しい所で開こうとしないので、
// 「このページを開けません」も読めない応答も出ない）。選びは開き直しても残り、別のアカウントになる・所属が外れると個人に戻る。
// ゲストの所には作る・消す入口が出ない。メニューの「＋ ワークスペースを追加」で作れ（名前は Plus と同じ 100 字まで）、切り替えた直後でも作れる。
// Plus が支払いを求めたら、ダイアログが理由を言い、実行のボタンが支払いの画面を開くものに替わる。
// WORKSPACE_SWITCH_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import '../lib/source-read-guard.cjs';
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
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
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
    // コンソールの誤りと、ホストの答えの 4xx・5xx（わざと断らせた作成を除く。読めないページを読みに行けば 404 がここに出る）
    const consoleErrors = [];
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(`${message.text()} ${message.location().url}`); });
    const refused = [];
    page.on('response', response => { if (response.status() >= 400) refused.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    const unexpected = () => ({
      console: consoleErrors.filter(line => !/\/workspace-data\/createWorkspace$/.test(line)),
      responses: refused.filter(line => !/^(400|403) \/workspace-data\/createWorkspace$/.test(line)),
    });
    const unavailable = () => page.getByText('このページを開けません', { exact: false }).count();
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
    // ワークスペースのボタンは、左のアイコンの列の P の印のすぐ下（幅 360 では引き出しの中）
    const trigger = () => page.locator('.side-rail > .workspace-trigger');
    const menu = () => page.getByRole('menu', { name: 'ワークスペース' });
    const showRail = async () => {
      if (width === 360 && !await drawerOpen()) {
        await page.locator('#appAreaOpener').click();
        await page.waitForFunction(() => document.documentElement.classList.contains('side-open'));
      }
      await trigger().waitFor();
    };
    // 名前が替わった後も、会話の読み直しで引き出しが閉じる。切り替えが済んでから一覧を開く。
    const triggerIs = name => page.waitForFunction(value => {
      const button = document.querySelector('.side-rail > .workspace-trigger');
      return button?.getAttribute('title') === value && !button.matches('[data-switch=asking], [data-switch=loading]');
    }, name);
    // 選んである行は、チェックの印（CSS の content）が名前に付く。名前は含むかで合わせる
    const choice = name => menu().getByRole('menuitemradio', { name: new RegExp(name) });
    const openMenu = async () => {
      await showRail();
      await trigger().click();
      await menu().waitFor();
    };
    const chooseWorkspace = async to => {
      await openMenu();
      await choice(to).click();
      await menu().waitFor({ state: 'hidden' });
      await triggerIs(to);
    };
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await goto(`#pleiad/pages/${fixture.personal}`);
      await titleIs('個人のメモ');
      await showList();

      // 1. 選べる所が 1 つだけでもボタンは出る（追加の入口がメニューにある）。四角はアカウントの頭文字、名前は Plus が付けた名前
      await showRail();
      assert.equal(await trigger().evaluate(element => element.previousElementSibling?.id), 'sideMark');
      assert.equal((await trigger().textContent()).trim(), 'U');
      assert.equal(await trigger().getAttribute('aria-label'), 'ワークスペースを切り替え（Personal）');
      assert.equal(await trigger().getAttribute('aria-haspopup'), 'menu');
      assert.equal(await list().locator('.wp-workspace, .wp-ws-mark').count(), 0);   // ページの一覧からは外した
      await openMenu();
      assert.deepEqual(await menu().locator('[role=menuitemradio] .lbl').allTextContents(), ['Personal']);
      assert.equal(await menu().getByRole('menuitem', { name: 'ワークスペースを追加' }).count(), 1);
      await shot('switch-single');
      await page.keyboard.press('Escape');
      await menu().waitFor({ state: 'hidden' });

      // 2. 組織とゲストを足して開き直す: 一覧は Plus の並び（見出しなし）、今のものにチェック、どの行も頭文字の四角（読み上げない）
      const acme = plus.addWorkspace({ name: 'Acme', role: 'admin' });
      const partner = plus.addWorkspace({ name: 'Partner', role: 'guest' });
      plus.withStore(seed(['Acme の方針', 'Acme のロードマップ']), acme);
      plus.withStore(seed(['共有メモ'], { blank: true }), partner);
      await page.reload();
      await titleIs('個人のメモ');
      await openMenu();
      assert.deepEqual(await menu().locator('[role=menuitemradio] .lbl').allTextContents(), ['Personal', 'Acme', 'Partner']);
      assert.deepEqual(await menu().locator('[role=menuitemradio] .workspace-mark').allTextContents(), ['U', 'A', 'P']);
      assert.equal(await menu().locator('[role=menuitemradio] .workspace-mark:not([aria-hidden=true])').count(), 0);
      assert.equal(await choice('Personal').getAttribute('aria-checked'), 'true');
      assert.equal(await choice('Acme').getAttribute('aria-checked'), 'false');
      assert.equal(await menu().getByRole('button', { name: /^(閉じる|キャンセル)$/ }).count(), 0);
      await shot('switch-menu');

      // 3. 組織を選ぶ: そのワークスペースのページに替わり、開いていたページは閉じる（空の状態）。選びは開き直しても残る
      await choice('Acme').click();
      await menu().waitFor({ state: 'hidden' });
      await triggerIs('Acme');
      await showList();
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      assert.equal(await page.evaluate(() => location.hash), '#pleiad/pages');
      assert.equal(await page.getByRole('textbox', { name: 'ページの題' }).count(), 0);
      assert.equal(await unavailable(), 0);
      assert.equal((await trigger().textContent()).trim(), 'A');
      await shot('switch-organization');
      await page.reload();
      await showList();
      await triggerIs('Acme');
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      assert.equal(await list().locator('.wp-new-row').count(), 1);                 // 管理者は作れる

      // 4. ゲストの所: 見えて中身は編集できるが、作る・消す・動かす入口は出ない（押して「保存できませんでした」になる入口を残さない）
      await chooseWorkspace('Partner');
      await showList();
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

      // 5. ページを開いたまま別のワークスペースを選ぶ: 新しい所のページの一覧に替わり、前のページを開こうとしない
      //    （「このページを開けません」も、読めないページの 404 もコンソールの誤りも出ない）
      await chooseWorkspace('Personal');
      await showList();
      await listIs(['個人のメモ', '日々の記録']);
      assert.equal(await page.evaluate(() => location.hash), '#pleiad/pages');
      assert.equal(await page.getByRole('textbox', { name: 'ページの題' }).count(), 0);
      assert.equal(await unavailable(), 0);
      assert.deepEqual(unexpected(), { console: [], responses: [] });
      await shot('switch-after-page');

      // 6. 切り替えた直後に、そのまま ＋ ワークスペースを追加: 名前の欄だけの確認のダイアログ（✖ と「作成」だけ）。名前は 100 字まで。
      //    作れなければダイアログに理由が出て、作れたら閉じてそのワークスペースに移る（空の一覧。作った人は作れる）
      const addDialog = async () => {
        await openMenu();
        await menu().getByRole('menuitem', { name: 'ワークスペースを追加' }).click();
        const opened = page.getByRole('dialog', { name: 'ワークスペースを追加' });
        await opened.waitFor();
        return opened;
      };
      const buttons = target => target.locator('button').evaluateAll(nodes => nodes.map(node => node.textContent.trim() || node.getAttribute('aria-label')));
      const dialog = await addDialog();
      assert.equal(await menu().count(), 0);
      const nameField = dialog.getByRole('textbox', { name: 'ワークスペース名' });
      assert.equal(await nameField.evaluate(element => element === document.activeElement), true);
      assert.equal(await dialog.getByRole('textbox').count(), 1);
      assert.deepEqual(await buttons(dialog), ['閉じる', '作成']);
      assert.equal(await dialog.getByRole('button', { name: '作成' }).isDisabled(), true);
      const long = 'あいうえおかきくけこ'.repeat(10);
      await nameField.click();
      await page.keyboard.insertText(long + 'さしすせそ');                                  // 打てるのは 100 字まで（Plus が受ける長さ）
      assert.equal(await nameField.inputValue(), long);
      await shot('switch-add-long-name');
      await nameField.fill('Seamth');
      await shot('switch-add');
      plus.state.createFail = { status: 400, body: { error: { code: 'bad_request', message: 'name' } } };
      await dialog.getByRole('button', { name: '作成' }).click();
      assert.equal(await dialog.getByRole('alert').textContent(), 'ワークスペースを作成できませんでした');
      await shot('switch-add-failed');
      await dialog.getByRole('button', { name: '作成' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await triggerIs('Seamth');
      assert.equal((await trigger().textContent()).trim(), 'S');
      await showList();
      await listIs([]);
      assert.equal(await list().locator('.wp-new-row').count(), 1);
      assert.equal(await unavailable(), 0);
      assert.deepEqual(plus.state.operations.filter(item => item.operation === 'tenant.create').map(item => item.body), [{ name: 'Seamth' }, { name: 'Seamth' }]);

      // 7. Plus が支払いを求めたら、理由とその先（支払いの画面）への入口を出す。押すと外の Plus を開くので、ここでは押さない。
      //    作れなかった（403 not_plus）: 支払いが要ること。作ったが支払うまで開かない組織: 作ったことと、使い始めるには支払いが要ること
      const paymentButtons = ['閉じる', '支払いの画面を開く'];
      let payment = await addDialog();
      await payment.getByRole('textbox', { name: 'ワークスペース名' }).fill('Unpaid');
      plus.state.createFail = { status: 403, body: { error: { code: 'not_plus', message: 'not plus' } } };
      await payment.getByRole('button', { name: '作成' }).click();
      await payment.getByRole('button', { name: '支払いの画面を開く' }).waitFor();
      assert.equal(await payment.getByRole('alert').textContent(), 'ワークスペースを作成できませんでした。作成するには、Pleiad Plus での支払いが必要です。');
      assert.deepEqual(await buttons(payment), paymentButtons);
      await shot('switch-add-payment-refused');
      await payment.getByRole('button', { name: '閉じる' }).click();
      await payment.waitFor({ state: 'hidden' });
      payment = await addDialog();
      await payment.getByRole('textbox', { name: 'ワークスペース名' }).fill('Unpaid');
      plus.state.createUnpaid = true;
      await payment.getByRole('button', { name: '作成' }).click();
      await payment.getByRole('button', { name: '支払いの画面を開く' }).waitFor();
      assert.equal(await payment.getByRole('alert').textContent(), 'ワークスペース「Unpaid」を作成しました。使い始めるには、Pleiad Plus での支払いが必要です。');
      assert.deepEqual(await buttons(payment), paymentButtons);
      await shot('switch-add-payment');
      await payment.getByRole('button', { name: '閉じる' }).click();
      await payment.waitFor({ state: 'hidden' });
      await triggerIs('Seamth');                                                       // 今のワークスペースは替わらない
      await openMenu();
      assert.deepEqual(await menu().locator('[role=menuitemradio] .lbl').allTextContents(), ['Personal', 'Acme', 'Partner', 'Seamth', 'Unpaid']);
      await page.keyboard.press('Escape');
      await menu().waitFor({ state: 'hidden' });
      assert.deepEqual(unexpected(), { console: [], responses: [] });

      // 8. 所属が外れた組織（ゲストの共有が解かれた）を選んだまま開き直したら、個人に戻る
      await chooseWorkspace('Partner');
      await showList();
      await listIs(['共有メモ']);
      plus.removeWorkspace(partner.tenantId);
      await page.reload();
      await showList();
      await triggerIs('Personal');
      await listIs(['個人のメモ', '日々の記録']);
      assert.equal(await list().locator('.wp-new-row').count(), 1);

      // 9. ログインし直して別のアカウントになったら、前の人の選びは使わず個人に戻る
      await chooseWorkspace('Acme');
      await showList();
      await listIs(['Acme の方針', 'Acme のロードマップ']);
      await server.signOut();
      const another = { ...PLUS_ACCOUNT, uid: 'user-2', email: 'user-2@example.com' };
      server.plus.state.nextLogin = { uid: another.uid, email: another.email };   // 偽の Plus のログインが出す人（既定は user-1）
      await server.signIn(another);
      await page.reload();
      await page.waitForSelector('html[data-agent-gate=off]');
      await goto('#pleiad/pages');
      await showList();
      await triggerIs('Personal');
      await listIs(['個人のメモ', '日々の記録']);

      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected(), { console: [], responses: [] });
      console.log('OK Plus workspace switch: rail button and menu, switch closes the page without opening it elsewhere, choice kept, guest without create entries, add right after a switch, payment refusals, fall back to personal', width, theme);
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
