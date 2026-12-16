// ページの削除（確認なし・すぐ「元に戻す」の知らせ）を、実ホスト＋ビルドした画面で確かめる。
// 一覧の「…」・右クリック・見出しの「…」、開いているページを消したときの行き先（親→次のページ→空の画面）、
// 元に戻す、親の本文の子ページのリンク（消すと本文から消え、戻すと同じ位置に戻る）、データベースのページ、スマホ幅。
// データベースの行も同じ（表の行の右クリック・「…」・開いた行の「…」→ 削除 → 元に戻す）。ゲスト（作る・消す権限なし）には出さない。
// PLEIAD_TEST_DELETE_SHOTS=<dir> を付けると、1280・800・360 × ライト・ダークの画像を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';
// ページ・データベースは Plus のもの。デスクトップ版のこの画面はホストの中継（core/plus/workspace-pages.mjs）経由で
// 偽の Plus を読み書きする。中身（ページ）は偽の Plus のストアに置き、ホストのローカルの SQLite には何も置かない。

const shots = process.env.PLEIAD_TEST_DELETE_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-delete-'));

const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: [{ type: 'text', text: value }] });

function seed(store) {
  {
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
    store.createRow({ databaseId: database.id, title: 'オンボーディング改善', cells: { [status]: options[0].id } });
    store.createRow({ databaseId: database.id, title: '公開チェック', cells: { [status]: options[2].id } });
    return { top: top.id, child: child.id, weekly: weekly.id, database: database.id };
  }
}

// 試験ごとに、データの置き場とホストを新しく作る（この試験はページを全部消すため）
async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, name, 'plus') });
  const fixture = plus.withStore(seed);
  try {
    const client = await open(server);
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
    } finally { client.close(); }
  } catch (error) { await server.stop(); throw error; }
  return { fixture, server, plus };
}

let server, browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of (process.env.PLEIAD_TEST_WIDTHS ?? '1280,800,360').split(',').map(Number)) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { fixture, plus } = started;
    server = started.server;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 700 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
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
      if (width !== 360) await weekly.hover();
      assert.equal(await more.getAttribute('aria-haspopup'), 'menu');
      await more.click();
      const menu = page.getByRole('menu', { name: 'ページの操作' });
      await menu.waitFor();
      await shot('delete-menu', width !== 360);
      await menu.getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await gone('週次の振り返り');
      await toast.waitFor();
      assert.equal(await toastText.textContent(), '「週次の振り返り」をゴミ箱に移しました');
      assert.equal(await undo.textContent(), '元に戻す');
      assert.deepEqual(dialogs, []);
      assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${fixture.top}`);
      await shot('delete-toast');
      await undo.click();
      await row('週次の振り返り').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === '「週次の振り返り」を元に戻しました');
      assert.equal(await undo.count(), 0);

      // 2. 開いているページ（親の本文からリンクされた子ページ）を、右クリックのメニューから消す。画面は動かず、上に帯が出る（知らせは出ない）。親の本文からはブロックが消え、元に戻すと同じ位置に戻る
      await goto(`#pleiad/pages/${fixture.child}`);
      await titleIs('議事録');
      await showList();
      if (width !== 360) {
        await row('議事録').click({ button: 'right' });
        await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      } else {
        await row('議事録').getByRole('button', { name: '議事録の操作' }).click();
        await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      }
      await gone('議事録');
      const banner = page.locator('.wp-trash-banner');
      await banner.waitFor();
      assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${fixture.child}`);
      assert.equal(await page.locator('.file-toast-text', { hasText: '議事録' }).count(), 0);   // 開いているページには知らせを出さない
      assert.equal(await banner.getByRole('button', { name: '元に戻す' }).count(), 1);
      // ごみ箱に入った子ページのブロックは、親の本文から消える（リンクもカードも残らない）
      await goto(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');
      await page.waitForFunction(() => document.querySelectorAll('.wp-page-link').length === 0);
      assert.equal(await page.locator('.wp-hidden[data-hidden-reference=page]').count(), 0);
      await goto(`#pleiad/pages/${fixture.child}`);
      await banner.waitFor();
      await hideList();
      await banner.getByRole('button', { name: '元に戻す' }).click();
      await banner.waitFor({ state: 'detached' });
      // 親の本文には、同じ位置（段落の次）にリンクが戻る
      await goto(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');
      await page.locator('.wp-block .wp-page-link', { hasText: '議事録' }).waitFor();
      assert.equal(await page.locator('.wp-page-link').count(), 1);
      assert.deepEqual(await page.locator('.wp-block').evaluateAll(blocks => blocks.map(block => block.querySelector('.wp-page-link') ? 'link' : 'text')), ['text', 'link']);
      await goto(`#pleiad/pages/${fixture.child}`);
      await titleIs('議事録');

      // 3. 見出しの「…」から消す。同じページに留まり帯が出る。ゴミ箱の一覧からも戻せる
      await hideList();
      await heading().click();
      await shot('delete-heading-menu');
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await banner.waitFor();
      assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${fixture.child}`);
      await shot('delete-banner');
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await showList();
      const trashOpener = list().getByRole('button', { name: 'ゴミ箱' });
      // 「ゴミ箱」の行は、ほかの行と同じ位置に字が並ぶ（アイコンと字の間を広げない）
      const labelLeft = loc => loc.evaluate(el => Math.round(el.getBoundingClientRect().left));
      assert.equal(await labelLeft(trashOpener.locator('.wp-tree-open-label')),
        await labelLeft(list().getByRole('treeitem', { name: '案件', exact: true }).locator('> .wp-tree-row .wp-tree-open')));
      await trashOpener.click();
      // ゴミ箱の一覧は共通の小窓（Popover）。行は アイコン・題・元の場所、右に ↺ と ごみ箱のアイコン（名前つき）
      const trashPop = page.getByRole('dialog', { name: 'ゴミ箱' });
      await trashPop.waitFor();
      const trashItem = trashPop.locator('.wp-trash-item', { hasText: '議事録' });
      await trashItem.waitFor();
      assert.equal(await trashItem.getByRole('button', { name: '「議事録」を完全に削除' }).getAttribute('title'), '完全に削除');
      await shot('delete-trash-list');
      await trashItem.getByRole('button', { name: '「議事録」を元に戻す' }).click();
      await trashItem.waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');                          // Esc で閉じ、フォーカスは「ゴミ箱」の行へ戻る
      await trashPop.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes('ゴミ箱') ?? false), true);
      await goto(`#pleiad/pages/${fixture.child}`);            // 戻したページは親の下に居る。開けて題が読めればよい
      await titleIs('議事録');
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');

      // 3d. 子を先にゴミ箱へ入れ、後で親を入れた状態で親を「完全に削除」すると、Plus は 409（page_has_children）で断る。
      //     画面は汎用の失敗ではなく、理由と次にすることを出す。断られた間は項目が残り、子・親の順に戻せる
      await goto(`#pleiad/pages/${fixture.child}`);      // 子の行が一覧に見えるよう、親を開いた状態にする
      await titleIs('議事録');
      await showList();
      const trashRow = async name => {
        if (width !== 360) await row(name).click({ button: 'right' });
        else await row(name).getByRole('button', { name: `${name}の操作` }).click();
        await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
        await gone(name);
      };
      await trashRow('議事録');
      await trashRow('公開準備');
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');
      await showList();
      const trashToggle = list().getByRole('button', { name: 'ゴミ箱' });
      if (await trashToggle.getAttribute('aria-expanded') === 'true') await trashToggle.click();   // 開いたままの一覧は読み直されないので、いったん閉じて開き直す
      await trashToggle.click();
      const trashList = page.getByRole('dialog', { name: 'ゴミ箱' });
      const trashNamed = name => trashList.locator('.wp-trash-item').filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
      const parentTrash = trashNamed('公開準備');
      await parentTrash.waitFor();
      await trashNamed('議事録').waitFor();
      plus.state.failOn = { operation: 'purgeTrash', status: 409, body: { version: 1, code: 'conflict', message: 'page_has_children' } };
      await parentTrash.getByRole('button', { name: '「公開準備」を完全に削除' }).click();
      // 確認は同じ小窓の中（別のダイアログは開かない）
      assert.equal(await page.getByRole('dialog').count(), 1);
      await trashList.getByText('「公開準備」を完全に削除しますか。元に戻せません。').waitFor();
      await shot('delete-trash-confirm');
      await trashList.getByRole('button', { name: '完全に削除', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent
        === 'このページの下に、先にゴミ箱に入れたページがあります。そちらを先に元に戻すか、完全に削除してください。');
      assert.equal(plus.state.failOn, null);
      // 1 行に収まらない文は … で切らず折り返し、全文が読める（収まる短い知らせは 3e で丸い 1 行のまま）
      await page.waitForFunction(() => document.querySelector('.file-toast')?.classList.contains('wrap'));
      assert.equal(await toastText.evaluate(node => node.scrollWidth <= node.clientWidth), true);
      await shot('delete-purge-refused');
      await parentTrash.waitFor();                    // 断られた間は、項目はごみ箱に残る
      await parentTrash.getByRole('button', { name: '「公開準備」を元に戻す' }).click();
      await parentTrash.waitFor({ state: 'detached' });
      const childTrash = trashNamed('議事録');
      await childTrash.getByRole('button', { name: '「議事録」を元に戻す' }).click();
      await childTrash.waitFor({ state: 'detached' });
      await shot('delete-trash-empty');
      await page.keyboard.press('Escape');
      await trashList.waitFor({ state: 'detached' });
      await goto(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');

      // 3e. Ctrl+L: ページの画面で、開いているページのリンクをコピーする（「…」の「リンクをコピー」と同じ知らせ）。
      //     収まる短い知らせは丸い 1 行のまま（折り返しの印 .wrap が付かない）
      await hideList();
      await page.locator('.wp-document').click({ position: { x: 4, y: 4 } }).catch(() => {});
      await page.keyboard.press('Control+L');
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'リンクをコピーしました');
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), new RegExp(`#pleiad/pages/${fixture.top}$`));
      assert.equal(await toast.evaluate(box => box.classList.contains('wrap')), false);
      assert.equal(await toastText.evaluate(node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await toast.evaluate(box => parseFloat(getComputedStyle(box).borderRadius) >= box.getBoundingClientRect().height / 2 - 1), true);

      // 3e'. ページの画面を離れたら（チャットへ移ったら）ページの画面は外れ、Ctrl+L は何もコピーしない
      await page.evaluate(() => navigator.clipboard.writeText('sentinel'));
      await page.locator('[data-face="chats"]').first().click();
      await page.locator('.wp-editor').waitFor({ state: 'detached' });
      await page.keyboard.press('Control+L');
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'sentinel');
      await goto(`#pleiad/pages/${fixture.top}`);
      await titleIs('公開準備');

      // 3a. ページを探す窓: Ctrl+K で開き、打って Enter で開き、Esc で閉じたら元の場所に戻る
      await hideList();
      await page.keyboard.press('Control+K');
      const palette = page.getByRole('dialog', { name: 'ページを検索' });
      await palette.waitFor();
      await palette.getByRole('searchbox').fill('議事');
      await palette.getByRole('option', { name: /議事録/ }).waitFor();
      await shot('search-palette');
      // 本文に一致した候補: 題の右に場所（小さく薄く）、2 行目は一致した本文の 1 行だけ
      // 偽の Plus は本文の検索を持たないので、この 1 回だけ、本文に一致した答え（Plus の search と同じ形）を返す
      // 探す窓は保存先ごとに search を投げるので、答えもその保存先のものだけにする（全部に同じ答えを返すと同じ候補が重なって見える）
      const bodyHits = [{ pageId: fixture.weekly, blockId: id(), title: '週次の振り返り', text: '今週の振り返りです。', source: 'body' }];
      const searchBody = route => route.fulfill({ json: route.request().postDataJSON().place === 'plus' ? bodyHits : [] });
      await page.route('**/workspace-data/search', searchBody);
      await palette.getByRole('searchbox').fill('今週');
      const bodyHit = palette.getByRole('option', { name: /週次の振り返り/ });
      await bodyHit.waitFor();
      assert.equal(await bodyHit.count(), 1);
      assert.equal(await bodyHit.locator('.wp-search-hit-line').textContent(), '今週の振り返りです。');
      assert.equal(await bodyHit.locator('.wp-search-hit-line mark').textContent(), '今週');   // 打った語の所が太字
      assert.ok(Number(await bodyHit.locator('.wp-search-hit-line mark').evaluate(el => getComputedStyle(el).fontWeight)) >= 600);
      await shot('search-palette-body');
      await page.unroute('**/workspace-data/search', searchBody);
      await palette.getByRole('searchbox').fill('議事');
      await palette.getByRole('option', { name: /議事録/ }).waitFor();
      assert.equal(await palette.getByRole('option', { name: /議事録/ }).locator('.wp-search-hit-line').count(), 0);
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'detached' });
      await page.keyboard.press('Control+P');
      await palette.waitFor();
      await palette.getByRole('searchbox').fill('議事');
      await palette.getByRole('option', { name: /議事録/ }).waitFor();
      await page.keyboard.press('Enter');
      await where(`#pleiad/pages/${fixture.child}`);
      await titleIs('議事録');
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');

      // 3c. 読み込み中: ホストの答えを遅らせて読み直す。ツリーは場所の見出しを残して骨組み、本文は題・題の下の行・決まった帯（光は共通）
      if (shots) {
        await page.route('**/workspace-data/**', async route => { await new Promise(done => setTimeout(done, 3000)); await route.continue().catch(() => {}); });
        await page.reload();
        await page.locator('.wp-loading').waitFor();
        await page.waitForTimeout(500);
        await showList();
        await shot('page-loading');
        await page.unroute('**/workspace-data/**');
        await titleIs('週次の振り返り');
      }

      // 3b. データベースの行を消す（表の行の右クリック・「…」・開いた行の「…」）。確認は出ず、知らせに「元に戻す」が付く。
      //     画面（データベースのページ）は動かない。開いている行を消すと、行の画面が閉じてデータベースに戻る
      await goto(`#pleiad/pages/${fixture.database}`);
      await page.locator('.workspace-db[data-display=full]').waitFor();
      await hideList();
      const db = page.locator('.workspace-db');
      const dbRow = name => db.getByRole('button', { name: `${name}を開く`, exact: true });
      const rowMore = name => db.getByRole('button', { name: `${name}の操作`, exact: true });
      const rowMenu = () => page.getByRole('menu', { name: 'ページの操作' });
      const noticeIs = expected => page.waitForFunction(value => document.querySelector('.file-toast-text')?.textContent === value, expected);
      const detail = page.locator('.wp-right-pane-row');
      const database = `#pleiad/pages/${fixture.database}`;
      for (const name of ['ヘルプの更新', 'オンボーディング改善', '公開チェック']) await dbRow(name).waitFor();
      // 見出しの印と行名は、同じ左端・同じ余白に並ぶ。
      const headingLeft = await db.getByRole('columnheader', { name: '案件名', exact: true }).locator('.workspace-db-column').evaluate(element => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft));
      // PC の「開く」は行名の横の別ボタン。タッチ画面では行名自体がボタンになる。
      const title = width !== 360
        ? db.locator('.workspace-db-title-cell input[value="ヘルプの更新"]')
        : dbRow('ヘルプの更新');
      assert.equal(width !== 360 ? await title.inputValue() : await title.textContent(), 'ヘルプの更新');
      const cellLeft = await title.evaluate(element => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft));
      assert.ok(Math.abs(headingLeft - cellLeft) < 1.5, `heading content starts at ${headingLeft}, row text at ${cellLeft}`);

      // 右クリック（広い画面）か「…」（狭い画面）→ 削除 → 知らせ → 元に戻す
      if (width !== 360) await dbRow('ヘルプの更新').click({ button: 'right' });
      else await rowMore('ヘルプの更新').click();
      await rowMenu().waitFor();
      assert.deepEqual(await rowMenu().getByRole('menuitem').allTextContents(), ['ゴミ箱に移動']);
      await shot('delete-row-menu', width !== 360);
      await rowMenu().getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await dbRow('ヘルプの更新').waitFor({ state: 'detached' });
      await toast.waitFor();
      assert.equal(await toastText.textContent(), '「ヘルプの更新」をゴミ箱に移しました');
      assert.equal(await undo.textContent(), '元に戻す');
      assert.equal(await page.evaluate(() => location.hash), database);
      assert.deepEqual(dialogs, []);
      await shot('delete-row-toast');
      await undo.click();
      await dbRow('ヘルプの更新').waitFor();
      await noticeIs('「ヘルプの更新」を元に戻しました');
      assert.equal(await undo.count(), 0);
      await shot('delete-row-undone');

      // 行の「…」（広い画面では行に乗せると出る）
      if (width !== 360) await dbRow('オンボーディング改善').hover();
      assert.equal(await rowMore('オンボーディング改善').getAttribute('aria-haspopup'), 'menu');
      await rowMore('オンボーディング改善').click();
      await rowMenu().waitFor();
      assert.equal(await rowMore('オンボーディング改善').getAttribute('aria-expanded'), 'true');
      await shot('delete-row-more-menu', width !== 360);
      await rowMenu().getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await dbRow('オンボーディング改善').waitFor({ state: 'detached' });
      await noticeIs('「オンボーディング改善」をゴミ箱に移しました');
      await undo.click();
      await dbRow('オンボーディング改善').waitFor();

      // 開いた行（横の画面。狭い画面では全面）の「…」から消す: 行の画面が閉じ、データベースに戻る
      await dbRow('公開チェック').click();
      await detail.waitFor();
      await detail.getByRole('button', { name: 'ページの操作', exact: true }).click();
      await rowMenu().waitFor();
      await shot('delete-row-detail-menu');
      await rowMenu().getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await detail.waitFor({ state: 'detached' });
      await dbRow('公開チェック').waitFor({ state: 'detached' });
      await noticeIs('「公開チェック」をゴミ箱に移しました');
      assert.equal(await page.evaluate(() => location.hash), database);
      await undo.click();
      await dbRow('公開チェック').waitFor();
      await noticeIs('「公開チェック」を元に戻しました');
      assert.equal(await detail.count(), 0);          // 元に戻しても、閉じた行の画面は開き直さない
      assert.equal(await page.evaluate(() => location.hash), database);
      assert.deepEqual(await db.getByRole('table').locator('tbody .workspace-db-title-cell').evaluateAll(cells =>
        cells.map(cell => cell.querySelector('input')?.value ?? cell.querySelector('.workspace-db-row-link').textContent).sort()),
        ['オンボーディング改善', '公開チェック', 'ヘルプの更新'].sort());
      assert.deepEqual(errors, []);

      // 4. 開いているページを消すと帯が出る。「完全に削除」は確認の後で消し、次のページへ（最後なら一つ前へ）
      const purge = async () => {
        await banner.getByRole('button', { name: '完全に削除' }).click();
        await page.getByRole('dialog', { name: 'このページを削除しますか。元に戻せません' }).getByRole('button', { name: '完全に削除' }).click();
      };
      await hideList();
      await goto(`#pleiad/pages/${fixture.weekly}`);
      await titleIs('週次の振り返り');
      await heading().click();
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await banner.waitFor();
      await purge();
      await where(`#pleiad/pages/${fixture.database}`);
      await page.locator('.workspace-db[data-display=full]').waitFor();
      await hideList();
      await heading().click();
      await shot('delete-database-menu');
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await banner.waitFor();
      await purge();
      await where(`#pleiad/pages/${fixture.top}`);          // 最後の一つ（データベース）を消すと、一つ前へ
      await titleIs('公開準備');

      // 5. 残りの 1 ページ（子の「議事録」ごと）を消すと、空の画面（「新規ページを追加」）になる
      await hideList();
      await heading().click();
      await page.getByRole('menu', { name: 'ページの操作' }).getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
      await banner.waitFor();
      await purge();
      await where('#pleiad/pages');
      await page.getByRole('button', { name: '新規ページを追加' }).last().waitFor();
      assert.equal(await page.evaluate(() => location.hash), '#pleiad/pages');
      await shot('delete-empty');

      // 6. ゲスト（消す権限なし）の所: データベースの行に「…」も右クリックのメニューも出さない。開いた行の見出しにも「…」は無い
      const partner = plus.addWorkspace({ name: 'Partner', role: 'guest' });
      plus.withStore(seed, partner);
      await page.reload();
      await showList();
      await page.locator('.side-rail > .workspace-trigger').click();   // ワークスペースは左のアイコンの列のボタンから（幅 360 では引き出しの中）
      await page.getByRole('menu', { name: 'ワークスペース' }).getByRole('menuitemradio', { name: /Partner/ }).click();
      await page.getByRole('menu', { name: 'ワークスペース' }).waitFor({ state: 'hidden' });
      // 名前が替わった後も会話の読み直しで引き出しが閉じる。切り替えが揃ってから開く。
      await page.locator('.side-rail > .workspace-trigger[title="Partner"][data-switch="closing"]').waitFor({ state: 'attached' });
      await showList();
      await list().getByRole('treeitem', { name: '案件', exact: true }).locator('> .wp-tree-row .wp-tree-open').click();
      await page.locator('.workspace-db[data-display=full]').waitFor();
      await hideList();
      await dbRow('ヘルプの更新').waitFor();
      assert.equal(await db.locator('.workspace-db-row-more').count(), 0);
      assert.equal(await db.getByRole('button', { name: /^(ヘルプの更新|オンボーディング改善|公開チェック)の操作$/ }).count(), 0);
      if (width !== 360) {
        await dbRow('ヘルプの更新').click({ button: 'right' });
        assert.equal(await page.getByRole('menu').count(), 0);
      }
      await dbRow('ヘルプの更新').click();
      await detail.waitFor();
      assert.equal(await detail.getByRole('button', { name: 'ページの操作', exact: true }).count(), 0);
      await shot('delete-row-guest');
      assert.deepEqual(dialogs, []);
      assert.deepEqual(errors, []);
      console.log('OK delete a page and a database row with undo: row menu, right-click, heading menu, navigation, database page, guest', width, theme);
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
