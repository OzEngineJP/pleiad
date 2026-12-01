// Plus のページの共同編集を、実ホスト＋ビルドした画面＋偽の Plus（collab の知らせ付き）で、2 つの窓を並べて確かめる。
// 1. 片方の窓で打った文字が、もう片方の窓に 1 秒ほどで出る（打っている最中の窓にも、相手の文字がカーソルを動かさずに入る）
// 2. 同じ段落に 2 つの窓で同時に打っても、どちらの文字も残り、2 つの窓と Plus が同じ本文になる
// 3. collab が途切れている間の変更は、つなぎ直したときに追いつく
// 4. 読むだけの人の窓は書けない（入力欄にならない）が、ほかの人の変更は届く
// 動かす条件: ビルドした画面（npm run build:web の web/generated）。PLY_PLUS_LIVE_SHOTS=<dir> を付けると、各段の 2 つの窓を並べた画像と動画を書き出す。
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLY_PLUS_LIVE_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-plus-live-'));
const block = id();
const start = '公開の案内: ';

let server, browser;
const timings = {};
try {
  const dataDir = path.join(work, 'data');
  const cwd = path.join(work, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  server = await startPlusHost({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake', AGENT_HOST_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, 'plus') });
  const memo = plus.withStore(store => {
    const page = store.createPage({ title: '共同編集のメモ' });
    store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [
      { type: 'insert', at: 0, block: { type: 'paragraph', attrs: { blockId: block }, content: [{ type: 'text', text: start }] } }] });
    return page.id;
  });
  const admin = await open(server);
  try {
    await admin.cmd('authLogin', { backend: 'fake' });
    await admin.cmd('completeSetup', { backend: 'fake', cwd });
  } finally { admin.close(); }

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });
  const viewport = { width: 640, height: 520 };
  const context = await browser.newContext({ viewport, locale: 'ja-JP', reducedMotion: 'reduce',
    ...(shots ? { recordVideo: { dir: shots, size: viewport } } : {}) });
  const errors = [];
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const window = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForSelector('html[data-agent-gate=off]');
    await page.waitForURL(/#pleiad\/chats/);
    await page.evaluate(next => { location.hash = next; }, `#pleiad/pages/${memo}`);
    // 読むだけの人の題は入力欄にならないので、本文の段落が出るのを待つ
    await page.locator(`[data-wp-block="${block}"] .wp-editable`).waitFor();
    return page;
  };
  const paragraph = page => page.locator(`[data-wp-block="${block}"] .wp-editable`);
  const textOf = page => paragraph(page).evaluate(element => element.textContent);
  const onPlus = () => plus.withStore(store => store.getPage({ id: memo }).blocks)
    .find(item => item.attrs?.blockId === block)?.content?.map(part => part.text ?? '').join('') ?? '';
  const until = async (check, ms = 8000) => {
    const started = Date.now();
    for (;;) {
      if (await check()) return Date.now() - started;
      if (Date.now() - started > ms) return -1;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  /** カーソルを段落の先頭か末尾に置く */
  const caret = (page, where) => paragraph(page).evaluate((element, at) => {
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(at === 'start');
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, where);
  /** 2 つの窓を並べた 1 枚の画像（左が A、右が B） */
  const pair = async (name, a, b, caption) => {
    if (!shots) return;
    const [left, right] = await Promise.all([a, b].map(page => page.screenshot({ animations: 'disabled' })));
    const sheet = await browser.newPage({ viewport: { width: viewport.width * 2 + 24, height: viewport.height + 56 } });
    await sheet.setContent(`<body style="margin:0;background:#222;font:14px sans-serif;color:#eee">
      <div style="padding:8px 12px">${caption}</div>
      <div style="display:flex;gap:24px"><img src="data:image/png;base64,${left.toString('base64')}"><img src="data:image/png;base64,${right.toString('base64')}"></div></body>`);
    await sheet.screenshot({ path: path.join(shots, `${name}.png`) });
    await sheet.close();
  };

  const a = await window();
  const b = await window();
  // 2 つの窓が、それぞれホストの中継を通して collab の知らせを聞いている
  assert.ok(await until(() => plus.state.collab.sockets.size >= 2) >= 0, 'collab に 2 つの購読がつながらない');
  await pair('0-opened', a, b, '0. 同じページを 2 つの窓で開いた');

  // 1. A で打つと B に出る。B が段落の先頭で打っている途中でも、B のカーソルは自分の位置のまま
  await caret(b, 'start');
  await caret(a, 'end');
  await a.keyboard.type('12月3日に公開', { delay: 30 });
  timings.aToB = await until(async () => (await textOf(b)).endsWith('12月3日に公開'));
  assert.ok(timings.aToB >= 0 && timings.aToB < 1500, `A の入力が B に出るまで ${timings.aToB} ms`);
  await b.keyboard.type('【確定】');
  assert.ok(await until(async () => (await textOf(a)).startsWith('【確定】')) >= 0, 'B が先頭に打った文字が A に出ない');
  assert.equal(await textOf(b), '【確定】' + start + '12月3日に公開', 'B の窓で、相手の文字が入ってもカーソルが自分の打っている位置に留まらない');
  await pair('1-each-other', a, b, `1. 左（A）が末尾に打った文字が右（B）に ${timings.aToB} ms で出た。右が先頭に打った【確定】も左に出た`);

  // 2. 同じ段落に同時に打つ
  await caret(a, 'start');
  await caret(b, 'end');
  await Promise.all([a.keyboard.type('[A]', { delay: 40 }), b.keyboard.type('[B]', { delay: 40 })]);
  timings.converge = await until(async () => {
    const [left, right] = await Promise.all([textOf(a), textOf(b)]);
    return left === right && left.includes('[A]') && left.includes('[B]') && onPlus() === left;
  });
  assert.ok(timings.converge >= 0, `同時に打った後、2 つの窓と Plus がそろわない: A=${await textOf(a)} B=${await textOf(b)} Plus=${onPlus()}`);
  const together = await textOf(a);
  assert.ok(together.startsWith('[A]') && together.endsWith('[B]'), together);
  await pair('2-simultaneous', a, b, `2. 同じ段落に同時に打った: 両方の文字が残り、左右と Plus が同じ（${together}）`);

  // 3. collab が途切れている間の変更は、つなぎ直したときに追いつく
  plus.state.collab.paused = true;
  await caret(a, 'end');
  await a.keyboard.type(' 途切れている間');
  assert.ok(await until(() => onPlus().includes('途切れている間')) >= 0, 'A の入力が Plus に保存されない');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(!(await textOf(b)).includes('途切れている間'), '知らせを止めているのに B に届いた');
  await pair('3a-paused', a, b, '3. collab の知らせが途切れた間: 左の入力は Plus に保存されたが、右にはまだ出ない');
  plus.state.collab.paused = false;
  plus.state.collab.drop();
  timings.catchUp = await until(async () => (await textOf(b)).includes('途切れている間'));
  assert.ok(timings.catchUp >= 0, 'つなぎ直しても B が追いつかない');
  await pair('3b-caught-up', a, b, `3. つなぎ直した: 右が ${timings.catchUp} ms で追いついた`);

  // 4. 読むだけの人の窓: 入力欄にならない。ほかの人の変更は届く
  await b.close();
  assert.ok(await until(() => plus.state.collab.sockets.size === 1) >= 0, '閉じた窓の購読が残る');
  plus.state.stage = 'read';
  const reader = await window();
  // 読むだけの券を取り終えるまで（collab の購読がつながるまで）は read のまま
  assert.ok(await until(() => plus.state.collab.sockets.size >= 2) >= 0, '読むだけの窓が collab につながらない');
  await reader.waitForFunction(selector => document.querySelector(selector)?.getAttribute('contenteditable') === null,
    `[data-wp-block="${block}"] .wp-editable`);
  plus.state.stage = 'write';
  assert.equal(await paragraph(reader).getAttribute('contenteditable'), null, '読むだけの窓の段落が入力欄になっている');
  await caret(a, 'end');
  await a.keyboard.type(' 読む人へ');
  timings.toReader = await until(async () => (await textOf(reader)).includes('読む人へ'));
  assert.ok(timings.toReader >= 0 && timings.toReader < 1500, `読むだけの窓に届くまで ${timings.toReader} ms`);
  await pair('4-reader', a, reader, `4. 右は読むだけの人: 書けないが、左の入力は ${timings.toReader} ms で届く`);

  assert.deepEqual(errors, []);
  await context.close();
  console.log('ok workspace-plus-live', JSON.stringify(timings));
} finally {
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
}
