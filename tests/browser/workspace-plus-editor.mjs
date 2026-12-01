// Plus につないだページの本文の操作を、実ホスト＋ビルドした画面＋偽の Plus で確かめる（段 2）。
// 選んだ文字へのコメント（相対位置で Plus に届き、開き直しても同じ文字に印が付く）、
// 「/」のメニューに Plus のページ形式で保存できないブロック（画像・ファイル・Mermaid・表・リンクしたビュー）が出ないこと、
// データベースの操作に取り込み・書き出しが出ないこと。
// PLY_PLUS_EDITOR_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLY_PLUS_EDITOR_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-plus-editor-'));
const sentence = '12月3日の公開に向けて、案内と確認項目をまとめます。';
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: value ? [{ type: 'text', text: value }] : [] });

function seed(store) {
  const memo = store.createPage({ title: '公開準備' });
  const sentenceBlock = text(sentence);
  store.editBlocks({ id: memo.id, ifRevision: memo.revision, edits: [{ type: 'insert', block: sentenceBlock },
    { type: 'insert', block: text('') }, { type: 'insert', block: text('') }, { type: 'insert', block: text('') }] });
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
  const server = await startPlusHost({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: '' } });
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
      await thread.getByText('user-1@example.com').first().waitFor();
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
      const panel = page.getByRole('complementary', { name: 'すべてのコメント' });
      await panel.getByText(selected, { exact: true }).waitFor();             // 一覧の見出しは Plus の範囲から今の本文で引いた文字
      await panel.getByText('了解です。').waitFor();
      await shot('plus-comments-panel');
      await panel.getByRole('button', { name: selected }).click();
      const reopened = page.getByRole('dialog', { name: 'コメントのスレッド' });
      await reopened.getByText('公開日の確認をお願いします。').waitFor();
      await reopened.getByText('了解です。').waitFor();
      assert.equal(await reopened.getByText('user-1@example.com').count(), 2);   // 自分の uid は自分のメールアドレスで出る
      await page.keyboard.press('Escape');
      await reopened.waitFor({ state: 'hidden' });
      await panel.getByRole('button', { name: 'コメントを閉じる' }).click();
      await panel.waitFor({ state: 'hidden' });

      // 2. 「/」のメニューには Plus のページ形式で保存できるものだけが出る（押して保存できなかった、になる入口を残さない）
      const empties = () => page.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ }).first();
      await empties().focus();
      await page.keyboard.insertText('/');
      const choices = page.getByRole('listbox', { name: 'ブロックを追加' });
      await choices.getByRole('option', { name: /見出し/ }).first().waitFor();
      await choices.getByRole('option', { name: /箇条書き/ }).first().waitFor();
      await choices.getByRole('option', { name: /コード/ }).first().waitFor();
      for (const hidden of [/画像/, /ファイル/, /Mermaid の図/, /Markdown の表/, /リンクしたビュー/]) {
        assert.equal(await choices.getByRole('option', { name: hidden }).count(), 0, `hidden entry ${hidden}`);
      }
      await shot('plus-block-menu');
      await page.keyboard.press('Escape');
      assert.equal(sent('sharing.addAttachment').length, 0);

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
      assert.deepEqual(errors, []);
      console.log('OK Plus editor: range comments, block menu without unsavable blocks, database menu without import/export', width, theme);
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
