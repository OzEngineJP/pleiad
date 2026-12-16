// Plus につないだページの本文の操作を、実ホスト＋ビルドした画面＋偽の Plus で確かめる（段 2）。
// 選んだ文字へのコメント（相対位置で Plus に届き、開き直しても同じ文字に印が付く）、
// 「/」のメニューに Plus のページ形式（取り決め）が持てる全部のブロック（画像・ファイル・Mermaid・表・リンクしたビュー・子ページ）が出て、選ぶと Plus に保存されること、
// データベースの操作に取り込み・書き出しが出ないこと、
// 読めない参照（Plus の references で null: 読めない・無い・ごみ箱）を指すブロックが、名前も中身も出さない伏せた形で残り、押しても開かず、消せること。
// PLEIAD_TEST_PLUS_EDITOR_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
// PLEIAD_TEST_DATABASE_SHARING_SHOT=<file> を付けると、1280 のライトでデータベースの共有画面を書き出す。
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

const shots = process.env.PLEIAD_TEST_PLUS_EDITOR_SHOTS;
const sharingShot = process.env.PLEIAD_TEST_DATABASE_SHARING_SHOT;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-plus-editor-'));
const sentence = '12月3日の公開に向けて、案内と確認項目をまとめます。';
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: value ? [{ type: 'text', text: value }] : [] });

function seed(store) {
  const memo = store.createPage({ title: '公開準備' });
  const sentenceBlock = text(sentence);
  store.editBlocks({ id: memo.id, ifRevision: memo.revision, edits: [{ type: 'insert', block: sentenceBlock },
    ...Array.from({ length: 6 }, () => ({ type: 'insert', block: text('') }))] });
  const makeDatabase = (title, label) => {
    const status = id();
    const options = ['未着手', '完了'].map(name => ({ id: id(), label: name }));
    return store.createDatabase({ title, properties: [{ id: status, name: label, kind: 'select', options }],
      views: [{ id: id(), kind: 'table', name: '表', settings: { titleName: '名前' } }] }).database;
  };
  const projects = makeDatabase('案件', '状態');
  const customers = makeDatabase('顧客', '区分');
  store.createRow({ databaseId: projects.id, title: 'ヘルプの更新' });
  return { memo: memo.id, block: sentenceBlock.attrs.blockId, projects: projects.id, customers: customers.id };
}

async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  // 先に一致した経路が使われる。中継用の簡易応答より先に、画面が使う共有情報を返す。
  const email = 'guest@example.com';
  for (const [route, body] of [
    [/\/pages\/[^/]+\/sharing$/, { policy: { webPublishing: true, guestInvites: true }, publicDelivery: true, publications: [], guests: [] }],
    [/\/pages\/[^/]+\/sharing\/candidates$/, { roles: [{ role: 'guest', name: 'ゲスト' }], people: [], invite: { email, allowed: true } }],
  ]) server.plus.route('GET', route, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, name, 'plus'), pageAccess: 4 });
  plus.state.sharing.grants = [{ principal_kind: 'role', principal: 'owner', access: 4 }];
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

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { fixture, plus } = started;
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
    const titleIs = async expected => {
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      await page.waitForFunction(value => document.querySelector('[aria-label="ページの題"]')?.value === value, expected);
    };
    const drawerOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
    const hideList = async () => {
      if (width === 360 && await drawerOpen()) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }
    };
    // 画面は送信の結果を待たずに出すことがある。Plus 側の状態は少し待って読む
    const until = async check => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (check()) return;
      assert.ok(check());
    };
    const sent = operation => plus.state.operations.filter(item => item.operation === operation && !item.failed);
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await goto(`#pleiad/pages/${fixture.memo}`);
      await titleIs('公開準備');
      await hideList();

      // 1. 選んだ文字へのコメント。Plus には文書の相対位置で届き、開き直しても同じ文字に印が付く
      const paragraph = page.locator(`[data-wp-block="${fixture.block}"] .wp-editable`);
      await paragraph.waitFor();
      await paragraph.evaluate(element => {
        const selection = window.getSelection();
        const range = document.createRange();
        range.setStart(element.firstChild, 0);
        range.setEnd(element.firstChild, 9);
        selection.removeAllRanges();
        selection.addRange(range);
      });
      const selected = sentence.slice(0, 9);
      await page.getByRole('toolbar', { name: '書式' }).getByRole('button', { name: 'コメント' }).click();
      const composer = page.getByRole('dialog', { name: 'コメントを追加' });
      await composer.getByRole('textbox', { name: 'コメント' }).fill('公開日の確認をお願いします。');
      await shot('plus-comment-composer');
      await composer.getByRole('button', { name: '投稿' }).click();
      const thread = page.getByRole('dialog', { name: 'コメントのスレッド' });
      await thread.getByText('公開日の確認をお願いします。').waitFor();
      await until(() => plus.state.comments.length === 1);
      const posted = sent('addComment').at(-1);
      assert.equal(typeof posted.body.range.start.relative, 'string');
      assert.equal(posted.body.range.start.offset, undefined);
      assert.equal(posted.body.blockId, fixture.block);
      assert.equal(plus.state.comments.length, 1);
      await thread.getByRole('textbox', { name: '返信', exact: true }).fill('了解です。');
      await thread.getByRole('button', { name: '返信', exact: true }).click();
      await thread.getByText('了解です。').waitFor();
      await thread.getByText('Hanako Yamada').first().waitFor();
      await until(() => plus.state.comments.length === 2);
      assert.equal(plus.state.comments[1].threadId, plus.state.comments[0].id);
      await shot('plus-comment-thread');
      await page.keyboard.press('Escape');

      await page.reload();
      await titleIs('公開準備');
      await hideList();
      const mark = page.locator(`[data-wp-block="${fixture.block}"] .wp-comment-mark`);
      await mark.first().waitFor();
      assert.equal((await mark.allTextContents()).join(''), selected);
      await page.getByRole('button', { name: 'コメント 1 件' }).waitFor();
      await page.getByRole('button', { name: 'コメント', exact: true }).click();
      // 右のパネルは、窓が狭いと全画面になり、そのときは「補足」ではなく「ダイアログ」として出る
      const panel = page.getByRole(width === 360 ? 'dialog' : 'complementary', { name: 'すべてのコメント' });
      await panel.getByText(selected, { exact: true }).waitFor();             // 一覧の見出しは Plus の範囲から今の本文で引いた文字
      await panel.getByText('了解です。').waitFor();
      await shot('plus-comments-panel');
      // 一覧は、引用・本文・返信を並べたスレッドごとの塊。スレッドを開くのは、その塊の「返信」
      await panel.locator('.wp-thread').filter({ hasText: selected }).getByRole('button', { name: '返信', exact: true }).click();
      const reopened = page.getByRole('dialog', { name: 'コメントのスレッド' });
      await reopened.getByText('公開日の確認をお願いします。').waitFor();
      await reopened.getByText('了解です。').waitFor();
      assert.equal(await reopened.getByText('Hanako Yamada').count(), 2);   // 自分のコメントも、Plus が付ける今の表示名（メールアドレスではない）で出る
      assert.equal(await reopened.getByText('user-1@example.com').count(), 0);
      await page.keyboard.press('Escape');
      await reopened.waitFor({ state: 'hidden' });
      await panel.getByRole('button', { name: 'コメントを閉じる' }).click();
      await panel.waitFor({ state: 'hidden' });

      // 2. 「/」のメニューには、Plus のページ形式（取り決め）が持てるブロックが全部出る。押すと保存できる（画像・ファイル・Mermaid・表・リンクしたビュー）
      // 空の段落は種に 6 つ入れてある。Mermaid の図の中身の欄（.wp-code の中）も「テキスト」の空欄なので、段落だけを選ぶ
      const empties = () => page.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ })
        .and(page.locator(':not(.wp-code *)')).last();
      const choices = page.getByRole('listbox', { name: 'ブロックを追加' });
      // 直前に作ったブロックの保存が戻ると、画面は編集の場所をそのブロックへ戻す。その後に空の段落を選んで打つ（先に打つと「/」がそちらへ入る）
      const openMenu = async () => {
        await page.getByText('保存済み', { exact: true }).first().waitFor();
        for (let attempt = 0; ; attempt += 1) {
          await empties().focus();
          await page.waitForTimeout(250);
          if (await empties().evaluate(element => element === document.activeElement)) break;
          assert.ok(attempt < 5, '空の段落にフォーカスが留まらない');
        }
        await page.keyboard.insertText('/');
        await choices.getByRole('option', { name: /見出し/ }).first().waitFor();
      };
      const memoBlocks = () => plus.withStore(store => store.getPage({ id: fixture.memo }).blocks);
      const ofType = type => memoBlocks().filter(block => block.type === type);
      await openMenu();
      await choices.getByRole('option', { name: /箇条書き/ }).first().waitFor();
      await choices.getByRole('option', { name: /コード/ }).first().waitFor();
      for (const shown of [/画像/, /ファイル/, /Mermaid の図/, /Markdown の表/, /リンクしたビュー/, /子ページ/]) {
        await choices.getByRole('option', { name: shown }).first().waitFor();
      }
      await shot('plus-block-menu');

      // Mermaid の図: 空の段落が図のブロックに替わり、Plus に Mermaid のブロックとして届く
      await choices.getByRole('option', { name: /Mermaid の図/ }).first().click();
      await until(() => ofType('mermaid').length === 1);

      // Markdown の表: header・rows・align のまま届く
      await openMenu();
      await choices.getByRole('option', { name: /Markdown の表/ }).first().click();
      await until(() => ofType('markdownTable').length === 1);
      const table = ofType('markdownTable')[0];
      assert.equal(table.attrs.header.length, 2);
      assert.equal(table.attrs.rows.length, 1);
      assert.equal(table.attrs.align.length, 2);

      // 画像: 選んだファイルを Plus の添付に上げ、本文のブロックは Plus が決めた添付の id を指す
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await openMenu();
      const imageChooser = page.waitForEvent('filechooser');
      await choices.getByRole('option', { name: /画像/ }).first().click();
      await (await imageChooser).setFiles({ name: '図.png', mimeType: 'image/png', buffer: png });
      await until(() => ofType('image').length === 1);
      assert.equal(sent('sharing.addAttachment').length, 1);
      const image = ofType('image')[0];
      assert.equal(image.attrs.name, '図.png');
      assert.equal(plus.withStore(store => store.getAttachment({ id: image.attrs.attachmentId }).pageId), fixture.memo);

      // ファイル: 名前が長くても（Plus は添付の名前を 180 字に縮める）、ブロックには縮んだ名前を書く。ページ形式の名前の上限は 256 字
      const longName = 'あ'.repeat(300) + '.txt';
      await openMenu();
      const fileChooser = page.waitForEvent('filechooser');
      await choices.getByRole('option', { name: /ファイル/ }).first().click();
      await (await fileChooser).setFiles({ name: longName, mimeType: 'text/plain', buffer: Buffer.from('メモ') });
      await until(() => ofType('file').length === 1);
      assert.equal(sent('sharing.addAttachment').length, 2);
      assert.equal(ofType('file')[0].attrs.name.length, 180);

      // リンクしたビュー: データベースを選ぶと、Plus に databaseView（display: linked）のブロックとして届く
      await openMenu();
      await choices.getByRole('option', { name: /リンクしたビュー/ }).first().click();
      const linking = page.getByRole('dialog', { name: 'リンクするデータベース' });
      await linking.getByRole('combobox').first().selectOption({ label: '案件' });
      await linking.getByRole('button', { name: 'ビューをリンク' }).click();
      await until(() => ofType('databaseView').length === 1);
      assert.equal(ofType('databaseView')[0].attrs.databaseId, fixture.projects);
      assert.equal(ofType('databaseView')[0].attrs.display, 'linked');
      await page.locator('.workspace-db').first().waitFor();
      await shot('plus-new-blocks');

      // 読めない参照: references が null の先を指す子ページ・リンクしたビュー・画像・ファイルは、名前も中身も出さない 1 行の伏せた形で本文に残る
      // （押しても開かない・添付も取りに行かない）。ブロックとしては残るので、操作の入口から消せる
      const secret = plus.withStore(store => {
        const hidden = store.createPage({ title: '非公開の下書き' });
        store.editBlocks({ id: fixture.memo, ifRevision: store.getPage({ id: fixture.memo }).revision,
          edits: [{ type: 'insert', block: { type: 'childPage', attrs: { blockId: id(), pageId: hidden.id }, content: [] } }] });
        return hidden.id;
      });
      for (const block of [...ofType('image'), ...ofType('file')]) plus.state.hiddenReferences.add(block.attrs.attachmentId);
      plus.state.hiddenReferences.add(secret).add(fixture.projects);
      const attachmentReads = sent('getAttachment').length;
      await page.reload();
      await titleIs('公開準備');
      await hideList();
      await page.waitForFunction(() => document.querySelectorAll('.wp-blocks [data-hidden-reference]').length === 4);
      const cards = page.locator('.wp-blocks [data-hidden-reference]');
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => [node.dataset.hiddenReference, node.textContent]).sort()), [
        ['database', 'アクセスできないデータベース'], ['file', '表示できないファイル'], ['file', '表示できないファイル'], ['page', 'アクセスできないページ']]);
      const bodyText = await page.locator('.wp-blocks').innerText();
      for (const leaked of ['図.png', '非公開の下書き', '案件', 'あああ']) assert.ok(!bodyText.includes(leaked), leaked + ' が伏せた形から漏れている');
      assert.equal(await page.locator('.wp-blocks img, .wp-blocks a[download], .wp-blocks .workspace-db').count(), 0);
      const before = await page.evaluate(() => location.hash);
      for (let index = 0; index < 4; index += 1) await cards.nth(index).click();
      assert.equal(await page.evaluate(() => location.hash), before);
      assert.equal(sent('getAttachment').length, attachmentReads);
      const hiddenPage = page.locator('.wp-block', { has: page.locator('[data-hidden-reference="page"]') });
      assert.equal(await hiddenPage.locator('.wp-block-handle').count(), 1);
      await cards.first().scrollIntoViewIfNeeded();
      await shot('plus-hidden-references');
      await hiddenPage.locator('.wp-block-handle').click();
      await page.getByRole('dialog', { name: 'ブロックの操作' }).getByRole('button', { name: '削除', exact: true }).click();
      await until(() => ofType('childPage').length === 0);
      assert.equal(ofType('image').length + ofType('file').length + ofType('databaseView').length, 3);
      await page.waitForFunction(() => document.querySelectorAll('.wp-blocks [data-hidden-reference]').length === 3);

      // 4. データベースの操作に、取り込み・書き出しは出ない（中継が持たない）
      await goto(`#pleiad/pages/${fixture.projects}`);
      await page.locator('.workspace-db[data-display=full]').waitFor();
      await hideList();
      await page.getByRole('button', { name: 'データベースの操作', exact: true }).click();
      const menu = page.getByRole('dialog', { name: 'データベースの操作', exact: true });
      await menu.getByRole('button', { name: 'プロパティを追加', exact: true }).waitFor();
      assert.equal(await menu.getByRole('button', { name: '取り込み', exact: true }).count(), 0);
      assert.equal(await menu.getByRole('button', { name: '書き出し', exact: true }).count(), 0);
      await shot('plus-database-menu');
      await menu.getByRole('button', { name: '共有', exact: true }).click();
      await menu.waitFor({ state: 'hidden' });
      const sharing = page.getByRole('dialog', { name: '共有', exact: true });
      await sharing.getByText('案件', { exact: true }).waitFor();
      await sharing.getByRole('heading', { name: 'このページにアクセスできる人' }).waitFor();
      await sharing.getByRole('heading', { name: 'ウェブに公開' }).waitFor();
      const publish = sharing.getByRole('switch', { name: '表', exact: true });
      await publish.waitFor();
      assert.ok(await publish.isEnabled());
      assert.equal(await publish.getAttribute('aria-checked'), 'false');
      await sharing.getByRole('combobox').fill('guest@example.com');
      await sharing.getByText('データベースにはゲストを招待できません。').waitFor();
      assert.equal(await sharing.getByRole('button', { name: '招待', exact: true }).count(), 0);
      assert.equal(await sharing.getByRole('option').count(), 0);
      if (sharingShot && width === 1280 && theme === 'light') {
        await fs.mkdir(path.dirname(sharingShot), { recursive: true });
        await page.screenshot({ path: sharingShot, animations: 'disabled' });
      }
      await sharing.getByRole('button', { name: '閉じる' }).click();
      await sharing.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      console.log('OK Plus editor: range comments, page blocks, database menu and sharing dialog', width, theme);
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
