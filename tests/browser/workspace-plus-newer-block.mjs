// Plus が先に新しい種類のブロックを持ったページを、実ホスト＋ビルドした画面＋偽の Plus で確かめる（段 4）。
// この版が知らないブロックは編集できない場所取りで出て（取っ手も出ない）、隣の段落を書き換えても Plus 側に同じ形のまま残る。
// PLEIAD_TEST_PLUS_NEWER_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import * as Y from 'yjs';
import { blocksOf, createPageDocument } from '../../core/workspace-data/document.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLEIAD_TEST_PLUS_NEWER_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-plus-newer-'));
const element = (name, attrs, children = []) => {
  const node = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (children.length) node.insert(0, children);
  return node;
};
const text = value => { const node = new Y.XmlText(); node.insert(0, value); return node; };

async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, name, 'plus') });
  const ids = { intro: id(), chart: id(), outro: id() };
  const memo = plus.withStore(store => store.createPage({ title: '新しい種類のブロック' }).id);
  // 段落・新しい種類（入れ子つき・この版が名前を知らない）・段落。ページの本文は偽の Plus の同期だけが読み書きする
  const raw = createPageDocument();
  raw.getXmlFragment('default').insert(0, [
    element('paragraph', { blockId: ids.intro }, [text('公開前の確認です。')]),
    element('fancyChart', { blockId: ids.chart, title: '売上', series: '[1,2,3]' }, [element('fancyLegend', { position: 'right' }, [text('凡例')])]),
    element('paragraph', { blockId: ids.outro }, [text('下の段落はそのまま。')]),
  ]);
  plus.state.newerDocs.set(memo, raw);
  try {
    const client = await open(server);
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
    } finally { client.close(); }
  } catch (error) { await server.stop(); throw error; }
  return { server, plus, memo, ids, raw };
}

let server, browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { plus, memo, ids, raw } = started;
    server = started.server;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 760 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const shot = async name => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
    };
    const until = async check => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (check()) return;
      assert.ok(check());
    };
    const chartOf = () => blocksOf(raw).filter(block => block.type.startsWith('fancy'));
    const original = JSON.stringify(chartOf());
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await page.evaluate(next => { location.hash = next; }, `#pleiad/pages/${memo}`);
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      if (width === 360 && await page.evaluate(() => document.documentElement.classList.contains('side-open'))) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }

      // 1. 知らないブロックは編集できない場所取りで出る。取っ手は出ず、隣の段落は今までどおり書ける
      const placeholder = page.locator(`[data-wp-block="${ids.chart}"] .wp-unknown`);
      await placeholder.waitFor();
      assert.equal((await placeholder.textContent()).trim(), 'このブロックは新しい版の Pleiad で表示できます');
      assert.equal(await page.locator(`[data-wp-block="${ids.chart}"] [contenteditable=true]`).count(), 0);
      assert.equal(await page.locator(`[data-wp-block="${ids.chart}"]`).getByRole('button').count(), 0);
      assert.ok(await page.locator(`[data-wp-block="${ids.intro}"] .wp-editable`).count() > 0);
      await shot('newer-block-placeholder');

      // 2. 隣の段落を書き換えても、知らないブロックは Plus 側に種類・属性・入れ子のまま残り、blockId も足されない
      const intro = page.locator(`[data-wp-block="${ids.intro}"] .wp-editable`);
      await intro.click();
      await page.keyboard.press('End');
      await page.keyboard.insertText('（追記）');
      await until(() => blocksOf(raw)[0].content.map(item => item.text).join('').includes('（追記）'));
      assert.equal(JSON.stringify(chartOf()), original);
      assert.equal(blocksOf(raw).map(block => block.type).join(), 'paragraph,fancyChart,paragraph');
      assert.equal(blocksOf(raw)[1].attrs.blockId, ids.chart);
      assert.equal(plus.state.operations.filter(item => item.operation === 'sync.exchange' && item.failed).length, 0);
      await shot('newer-block-after-edit');

      // 3. 開き直しても同じ場所に場所取りが出て、書き足した文字が読める
      await page.reload();
      await placeholder.waitFor();
      await page.getByText('公開前の確認です。（追記）').waitFor();
      assert.equal(JSON.stringify(chartOf()), original);
      assert.deepEqual(errors, []);
      console.log('OK Plus newer block: placeholder, no handle, neighbor edit keeps the unknown block', width, theme);
    } catch (error) {
      if (shots) await page.screenshot({ path: path.join(shots, `failed-newer-${width}-${theme}.png`) }).catch(() => {});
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
