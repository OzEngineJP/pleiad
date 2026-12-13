// Plus のページの共同編集を、実ホスト＋ビルドした画面＋偽の Plus（collab の知らせ付き）で、2 つの窓を並べて確かめる。
// 1. 片方の窓で打った文字が、もう片方の窓に 1 秒ほどで出る（打っている最中の窓にも、相手の文字がカーソルを動かさずに入る）
// 2. 同じ段落に 2 つの窓で同時に打っても、どちらの文字も残り、2 つの窓と Plus が同じ本文になる
// 3. collab が途切れている間の変更は、つなぎ直したときに追いつく
// 4. 読むだけの人の窓は書けない（入力欄にならない）が、ほかの人の変更は届く
// 5. 在席とカーソル: 別の人（書く人・読むだけの人）が開くと、見出しの横に頭文字の丸が出る（自分は出ない）。書く人のカーソル（色の線・名前の札・選択の帯）が
//    本文の上に出て、読むだけの人のカーソルは出ない。閉じると消える。暗い配色と 360 px の幅も確かめる
// 動かす条件: ビルドした画面（npm run build:web の web/generated）。PLEIAD_TEST_PLUS_LIVE_SHOTS=<dir> を付けると、各段の 2 つの窓を並べた画像と動画を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { collabDocumentName, collabFeed } from '../../core/plus/collab-feed.mjs';
import { createPageDocument, makeCursor } from '../../core/workspace-data/document.mjs';
import { fromBase64 } from '../../core/workspace-data-core/validation.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLEIAD_TEST_PLUS_LIVE_SHOTS;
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
  server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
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
  // 両方が編集者として再接続してから、閲覧者のために偽の Plus の権限を切り替える。
  assert.ok(await until(() => plus.state.collab.sockets.size === 2) >= 0, '編集する窓が再接続していない');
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

  // 5. 在席とカーソル: 別の人（花子・書く人）と閲覧者（読むだけ）が collab に直接つなぐ。窓 A・読むだけの窓に、その人の丸（頭文字）と、
  //    書く人だけのカーソル（色の線・名前の札・選択の色の帯）が出る。自分は出ない。相手が閉じると消える
  const scope = { ...plus.state, pageId: memo, generation: plus.withStore(store => store.getPage({ id: memo }).generation) };
  const replica = createPageDocument();
  Y.applyUpdate(replica, fromBase64(plus.withStore(store => store.exchange({ id: memo, generation: scope.generation }).update)));
  const visit = person => collabFeed({ name: collabDocumentName(scope), authorize: async () => ({ ticket: plus.state.collab.ticket(person) }),
    connect: () => new WebSocket(server.plus.url.replace(/^http/, 'ws') + '/collab', { perMessageDeflate: false }) });
  const at = (from, to) => {
    const place = offset => ({ blockId: block, path: [], segment: 0, offset });
    return makeCursor(replica, { anchor: place(from), head: place(to) });
  };
  const avatar = (page, uid) => page.locator(`.wp-peer-avatar[data-peer="${uid}"]`);
  const flag = (page, uid) => page.locator(`.wp-peer-mark[data-peer="${uid}"] .wp-peer-flag`);
  const visible = async locator => (await locator.count()) > 0;
  const hanako = visit({ uid: 'user-2', name: '花子' });
  const viewer = visit({ uid: 'user-3', name: '閲覧者', access: 'read' });
  try {
    assert.ok(await until(async () => await visible(avatar(a, 'user-2')) && await visible(avatar(a, 'user-3'))) >= 0, '在席の丸が A に出ない');
    assert.equal((await avatar(a, 'user-2').textContent()).trim(), '花', '丸の中が表示名の頭の 1 文字ではない');
    assert.equal(await a.locator('.wp-peer-avatar[data-peer="user-1"]').count(), 0, '自分の丸が出ている');
    assert.equal(await a.locator('.wp-peer-caret').count(), 0, 'カーソルを送る前なのに線が出ている');
    assert.ok(await until(async () => await visible(avatar(reader, 'user-2'))) >= 0, '読むだけの窓に在席の丸が出ない');
    await pair('5a-presence', a, reader, '5. 別の人（花子）と閲覧者が開いた: 見出しの横に丸（頭文字）。左は書く人の窓、右は読むだけの窓。カーソルはまだ無い');

    // 花子が本文の中ほどを選ぶ → A に色の線・名前の札・選択の帯。閲覧者のカーソルは送られても出ない
    const text = await textOf(a);
    hanako.setLocal(at(2, Math.min(8, text.length)));
    viewer.setLocal(at(1, 1));
    timings.caret = await until(async () => await visible(flag(a, 'user-2')));
    assert.ok(timings.caret >= 0 && timings.caret < 2000, `花子のカーソルが A に出るまで ${timings.caret} ms`);
    assert.equal((await flag(a, 'user-2').textContent()).trim(), '花子');
    assert.ok(await a.locator('.wp-peer-mark[data-peer="user-2"] .wp-peer-selection').count() > 0, '選択の帯が出ない');
    assert.equal(await a.locator('.wp-peer-mark[data-peer="user-3"]').count(), 0, '読むだけの人のカーソルが出ている');
    assert.ok(await until(async () => await visible(flag(reader, 'user-2'))) >= 0, '読むだけの窓にカーソルが出ない');
    const box = await a.locator('.wp-peer-mark[data-peer="user-2"] .wp-peer-caret').boundingBox();
    const line = await paragraph(a).boundingBox();
    assert.ok(box && line && box.y >= line.y - 4 && box.y <= line.y + line.height, `線が本文の段落の上にない: ${JSON.stringify({ box, line })}`);
    await pair('5b-caret', a, reader, `5. 花子が本文の中ほどを選んだ: 色の線と名前の札、選択の色の帯（${timings.caret} ms）。閲覧者のカーソルは出ない`);

    // 窓 A の選択も、花子の画面（collab の購読）に位置だけで届く。本文は載らない
    await caret(a, 'start');
    assert.ok(await until(() => hanako.peers().some(peer => peer.uid === 'user-1' && peer.cursor)) >= 0, 'A のカーソルが花子に届かない');
    assert.ok(!JSON.stringify([...plus.state.collab.sockets].map(socket => socket.awareness)).includes(start.trim()), 'collab の在席に本文が載っている');

    // 花子が動く（動画に残す）
    for (const [from, to] of [[0, 4], [5, 5], [3, Math.min(12, text.length)]]) {
      hanako.setLocal(at(from, to));
      await new Promise(resolve => setTimeout(resolve, 450));
    }

    // 暗い配色と 360 px の幅
    await a.emulateMedia({ colorScheme: 'dark' });
    await reader.emulateMedia({ colorScheme: 'dark' });
    await pair('5c-dark', a, reader, '5. 暗い配色');
    await a.emulateMedia({ colorScheme: 'light' });
    await reader.emulateMedia({ colorScheme: 'light' });
    await a.setViewportSize({ width: 360, height: 640 });
    assert.ok(await visible(flag(a, 'user-2')), '360 px の幅でカーソルが消えた');
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '360 px の幅で横にはみ出す');
    if (shots) await a.screenshot({ path: path.join(shots, '5d-360px.png'), animations: 'disabled' });
    await a.setViewportSize(viewport);

    // 花子が閉じる → 丸もカーソルも消える。閲覧者の丸は残る
    hanako.close();
    timings.left = await until(async () => !(await visible(avatar(a, 'user-2'))) && !(await visible(flag(a, 'user-2'))));
    assert.ok(timings.left >= 0, '花子が閉じても丸やカーソルが残る');
    assert.ok(await visible(avatar(a, 'user-3')), '閲覧者の丸まで消えた');
    assert.ok(await until(async () => !(await visible(avatar(reader, 'user-2')))) >= 0, '読むだけの窓に花子の丸が残る');
    await pair('5e-left', a, reader, `5. 花子が閉じた: 丸とカーソルが消えた（${timings.left} ms）。閲覧者の丸は残る`);
  } finally { hanako.close(); viewer.close(); }

  assert.deepEqual(errors, []);
  const videos = shots ? [a.video(), reader.video()] : [];
  await context.close();
  // 動画は窓ごとに 1 本（書く人の窓 A・読むだけの窓）。乱数の名前をわかる名前にする
  for (const [index, video] of videos.entries()) await fs.rename(await video.path(), path.join(shots, ['video-writer-a.webm', 'video-reader.webm'][index]));
  console.log('ok workspace-plus-live', JSON.stringify(timings));
} finally {
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
}
