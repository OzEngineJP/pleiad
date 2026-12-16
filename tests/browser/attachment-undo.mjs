// ページの画像・ファイルのブロックの「ファイルを削除」と、そのあとの「元に戻す」を、実ホスト＋ビルドした画面＋偽の Plus で確かめる。
// ブロックの操作（つまみ）に「ファイルを削除」が出る（画像・ファイルだけ）。押すと確認なしで、押したブロックだけが本文から消え、Plus の
// POST .../pages/{pageId}/sharing/attachments/{id}/release で「このブロックを外した」と伝える。Plus は参照を数え（同じページの複製・別のページのブロック・
// データベースのファイルの列）、どれも使っていなければ添付を 7 日のごみ箱へ移す（{ trashed: true }。ごみ箱が容量を超えて古いファイルが消えたときだけ trashPurged も付き、
// その件数を知らせに足す）。まだ使っていれば何もしない（{ trashed: false }。知らせは「ブロックを外しました。…ファイルは残しています」で、「元に戻す」はブロックを戻すだけ）。
// ごみ箱へ移ったときは、下に 6 秒の知らせ「ファイルをゴミ箱に移しました」＋「元に戻す」が出る。「元に戻す」は POST .../storage/restore で添付を戻してから、
// ブロックを元の位置（同じ blockId）へ戻す。容量が足りない（413 workspace_storage_limit）ときは、Plus の文をそのまま知らせに出し、ブロックは戻さない
// （ファイルはごみ箱に残る）。Plus が断った（403 など）ときは、ブロックを元に戻して知らせる。通常の「削除」は添付に触れない。
// ごみ箱へ移す・戻すのあとは使用量（帯）を読み直す。
// 前提: ビルド済みの web/generated（vite build）。実行: node tests/browser/attachment-undo.mjs
// PLEIAD_TEST_ATTACH_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像（知らせが出ている所）を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLEIAD_TEST_ATTACH_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-attachment-undo-'));
const LIMIT = 1_000_000_000;
const PLUS_MESSAGE = '保存容量が足りないため、ごみ箱のファイルを戻せません。不要なファイルを消すか、容量を追加してください。';
// 無地の PNG（1 画素だと、つまみ（高さ 1 行分）が次の「＋」にかぶる。本物の画像くらいの大きさにする）
function solidPng(width, height, [red, green, blue]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([red, green, blue], 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
const png = solidPng(480, 200, [143, 184, 230]);
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: value ? [{ type: 'text', text: value }] : [] });

// 本文: 段落・画像・ファイル・段落・段落。画像とファイルは、実際にある添付を指す
function seed(store) {
  const memo = store.createPage({ title: '公開準備' });
  const put = (name, mediaType, bytes) => store.addAttachment({ requestId: id(), pageId: memo.id, name, mediaType, bytes: bytes.toString('base64') });
  const picture = put('図.png', 'image/png', png);
  const quote = put('見積書.pdf', 'application/pdf', Buffer.from('%PDF-1.4 見積書'));
  const blocks = {
    intro: text('12月3日の公開に向けて、案内と確認項目をまとめます。'),
    image: { type: 'image', attrs: { blockId: id(), attachmentId: picture.id, name: '図.png', alt: '図.png' } },
    file: { type: 'file', attrs: { blockId: id(), attachmentId: quote.id, name: '見積書.pdf', alt: '見積書.pdf' } },
    middle: text('添付は上の 2 つです。'),
    last: text('以上です。'),
  };
  store.editBlocks({ id: memo.id, ifRevision: memo.revision, edits: Object.values(blocks).map(block => ({ type: 'insert', block })) });
  const blockId = Object.fromEntries(Object.entries(blocks).map(([name, block]) => [name, block.attrs.blockId]));
  return { memo: memo.id, blockId, order: Object.values(blockId), imageAttachment: picture.id, fileAttachment: quote.id };
}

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

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { fixture, plus } = started;
    server = started.server;
    const { blockId } = fixture;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 760 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    const dialogs = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    const toast = page.locator('.file-toast');
    const toastText = page.locator('.file-toast-text');
    const undo = page.locator('.file-toast-action');
    // Plus に届いて成功した呼び出し（failOn で断った回は failed: true で残るので、数えない）
    const sent = operation => plus.state.operations.filter(item => item.operation === operation && !item.failed);
    const until = async check => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (check()) return;
      assert.ok(check());
    };
    const shot = async name => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
    };
    const noOverflow = async label => assert.ok(!(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)), label + ': 横にあふれる');
    const drawerOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
    const hideList = async () => {
      if (width === 360 && await drawerOpen()) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }
    };
    // 画面の本文の順（blockId）と、Plus が持つ本文の順
    const shownOrder = () => page.locator('.wp-block').evaluateAll(items => items.map(item => item.getAttribute('data-wp-block')));
    const plusOrder = () => plus.withStore(store => store.getPage({ id: fixture.memo }).blocks.map(block => block.attrs?.blockId));
    const block = name => page.locator(`[data-wp-block="${blockId[name]}"]`);
    const actions = () => page.getByRole('dialog', { name: 'ブロックの操作' });
    const openActions = async name => {
      if (width === 1280) await block(name).hover();
      // つまみは前後の「＋」（行の間の当たり）と少しかぶる。上から 12 画素の所（どちらの「＋」にもかからない）を押す
      await block(name).locator('.wp-block-handle').click({ position: { x: 18, y: 12 } });
      await actions().waitFor();
    };
    const deleteFile = async name => {
      await openActions(name);
      await actions().getByRole('button', { name: 'ファイルを削除' }).click();
    };
    const usageReads = () => sent('storage.usage').length;
    const waitUsageRead = async before => {
      for (const end = Date.now() + 8000; usageReads() <= before && Date.now() < end;) await page.waitForTimeout(50);
      assert.ok(usageReads() > before, '使用量を読み直していない');
    };
    // 知らせが画面の中に収まっている（横にはみ出さない・下に出ている）
    const toastInside = async label => {
      const box = await toast.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5 && box.y + box.height <= (width === 360 ? 800 : 760) + 0.5, `${label}: 知らせが画面に収まらない ${JSON.stringify(box)}`);
    };
    try {
      plus.state.storage.usage = { usedBytes: 400_000_000, limitBytes: LIMIT, filesBytes: 400_000_000, hostsBytes: null, hostsKnown: false, canAddCapacity: false };
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      await page.evaluate(next => { location.hash = next; }, `#pleiad/pages/${fixture.memo}`);
      await page.getByRole('textbox', { name: 'ページの題' }).waitFor();
      await hideList();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      await block('image').locator('img.wp-image').waitFor();
      await block('file').getByRole('link', { name: '見積書.pdf' }).waitFor();
      assert.deepEqual(await shownOrder(), fixture.order);

      // 0. 「ファイルを削除」は画像・ファイルのつまみにだけ出る（段落には出ない）。通常の「削除」はそのまま残る
      await openActions('intro');
      assert.equal(await actions().getByRole('button', { name: 'ファイルを削除' }).count(), 0, '段落に「ファイルを削除」が出ている');
      assert.equal(await actions().getByRole('button', { name: '削除', exact: true }).count(), 1);
      await page.keyboard.press('Escape');
      await actions().waitFor({ state: 'hidden' });
      await openActions('image');
      // モック 05 の並び: 複製 → コメントを追加 → 上へ・下へ（右に Alt+↑ / Alt+↓）→ 区切り → 削除 → ファイルを削除
      assert.deepEqual((await actions().getByRole('button').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim()),
        ['複製', 'コメントを追加', '上へ移動 Alt+↑', '下へ移動 Alt+↓', '削除', 'ファイルを削除']);
      await noOverflow('ブロックの操作');
      await shot('attachment-menu');
      await page.keyboard.press('Escape');
      await actions().waitFor({ state: 'hidden' });

      // 1. 画像: 消す → 確認は出ず、ブロックが消え、Plus の添付がごみ箱へ移り、6 秒の知らせに「元に戻す」が付く。使用量も読み直す
      let reads = usageReads();
      await deleteFile('image');
      await block('image').waitFor({ state: 'detached' });
      await toast.waitFor();
      assert.equal(await toastText.textContent(), 'ファイルをゴミ箱に移しました');
      assert.equal(await undo.textContent(), '元に戻す');
      assert.deepEqual(dialogs, [], '確認が出ている');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.image));
      await until(() => sent('attachment.release').length === 1);
      assert.equal(sent('attachment.release')[0].id, fixture.imageAttachment);
      assert.equal(sent('attachment.release')[0].pageId, fixture.memo);
      assert.ok(sent('attachment.release')[0].authorization, 'デスクトップ版は Plus の Bearer で呼ぶ');
      assert.ok(plus.state.storage.trashed.has(fixture.imageAttachment));
      await until(() => !plusOrder().includes(blockId.image));
      await waitUsageRead(reads);
      await noOverflow('ファイルをゴミ箱に移した');
      await toastInside('ゴミ箱に移した');
      await shot('attachment-trashed');
      // 6 秒（既定の 4 秒ではない）出ている。4.6 秒たってもまだ残る
      await page.mouse.move(0, 0);
      await page.waitForTimeout(4600);
      assert.ok(await toast.isVisible(), '知らせが 6 秒より早く消えた'); // 知らせの要素は使い回す（消えるときは hidden になるだけ）

      // 2. 元に戻す: ごみ箱から戻し、ブロックを元の位置（同じ blockId）へ戻す。Plus の本文にも戻る
      reads = usageReads();
      await undo.click();
      await block('image').locator('img.wp-image').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルを元に戻しました');
      assert.deepEqual(await shownOrder(), fixture.order, '元の位置に戻っていない');
      await until(() => sent('storage.restore').length === 1);
      assert.deepEqual(sent('storage.restore')[0].body, { ids: [fixture.imageAttachment] });
      assert.ok(sent('storage.restore')[0].authorization);
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      await until(() => plusOrder().join() === fixture.order.join());
      await waitUsageRead(reads);
      await shot('attachment-restored');
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });

      // 3. Plus が断った（ごみ箱へ移せない）: ブロックは元に戻り、そう知らせる（元に戻すは出さない）
      plus.state.failOn = { operation: 'attachment.release', status: 403, body: { error: { code: 'forbidden', message: 'not allowed' } } };
      await deleteFile('image');
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルをゴミ箱に移せませんでした');
      assert.equal(await undo.count(), 0);
      await block('image').locator('img.wp-image').waitFor();
      assert.deepEqual(await shownOrder(), fixture.order, '断られたのにブロックが戻っていない');
      await until(() => plusOrder().join() === fixture.order.join());
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      assert.equal(plus.state.failOn, null);
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });

      // 4. ファイル: 消してから、保存容量がいっぱいのときに「元に戻す」→ 413。Plus の文をそのまま出し、ブロックは戻さない（ファイルはごみ箱に残る）
      reads = usageReads();
      await deleteFile('file');
      await block('file').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルをゴミ箱に移しました');
      await until(() => sent('attachment.release').length === 2);
      assert.equal(sent('attachment.release')[1].id, fixture.fileAttachment);
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file));
      plus.state.storage.usage.usedBytes = LIMIT;
      reads = usageReads();
      await undo.click();
      await page.mouse.move(0, 0);
      await page.waitForFunction(expected => document.querySelector('.file-toast-text')?.textContent?.startsWith(expected), PLUS_MESSAGE);
      const notice = (await toastText.textContent()).replace(/\s+/g, ' ').trim();
      assert.equal(notice, `${PLUS_MESSAGE} ファイルはゴミ箱に残っています（7 日以内なら、設定のストレージから戻せます）`);
      assert.equal(await undo.count(), 1);
      assert.equal(await undo.textContent(), 'ストレージを管理', '元に戻すが残っている（戻せないのに）');
      await until(() => sent('storage.restore').length === 2);
      assert.deepEqual(sent('storage.restore')[1].body, { ids: [fixture.fileAttachment] });
      assert.equal(await block('file').count(), 0, '戻せなかったのにブロックが戻っている');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file));
      assert.ok(plus.state.storage.trashed.has(fixture.fileAttachment), 'ファイルがごみ箱に残っていない');
      await waitUsageRead(reads);
      await page.locator('#appAreaBodies .sb-banner[data-level="100"]').waitFor();
      await noOverflow('戻せなかった');
      await toastInside('戻せなかった');
      if (width === 360) {
        // 狭い画面: 文は上の段で左いっぱい、「ストレージを管理」は下の段（文の横に並べると、文が 6 行に折れる）
        const [box, textBox, actBox] = await Promise.all([toast.boundingBox(), toastText.boundingBox(), undo.boundingBox()]);
        assert.ok(textBox.width >= box.width * 0.7, `文が狭い（${Math.round(textBox.width)}px / ${Math.round(box.width)}px）`);
        assert.ok(actBox.y >= textBox.y + textBox.height - 1, '操作が文の下に出ていない');
        assert.ok(box.height <= 200, `知らせが高い（${Math.round(box.height)}px）`);
      }
      await shot('attachment-restore-full');
      // 6 秒たつと消える。ごみ箱に残ったファイルは、7 日の間は設定のストレージから戻せる
      await toast.waitFor({ state: 'hidden', timeout: 9000 });
      assert.deepEqual(await plusOrder(), fixture.order.filter(item => item !== blockId.file));

      // 4b. ごみ箱が持ち主の容量を超えて古いファイルが完全に消えたとき（Plus は 204 ではなく 200 + { trashPurged }）: 知らせにその件数が足される。
      // 「元に戻す」は変わらず出て、押せばブロックが元の位置へ戻る
      plus.state.storage.usage.usedBytes = 400_000_000;
      plus.state.storage.trashPurged = { files: 3, bytes: 123_456 };
      await deleteFile('image');
      await block('image').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent?.includes('古い 3 件'));
      assert.equal((await toastText.textContent()).replace(/\s+/g, ' ').trim(),
        'ファイルをゴミ箱に移しました。ゴミ箱が容量を超えたため、古い 3 件を完全に削除しました');
      assert.equal(await undo.textContent(), '元に戻す');
      assert.equal(plus.state.storage.trashPurged, null, '200 の答えを 1 回返していない');
      assert.ok(plus.state.storage.trashed.has(fixture.imageAttachment));
      await noOverflow('ゴミ箱の古いファイルを消した');
      await toastInside('ゴミ箱の古いファイルを消した');
      await shot('attachment-trashed-purged');
      await undo.click();
      await block('image').locator('img.wp-image').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルを元に戻しました');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file), '画像が元の位置に戻っていない');
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });

      // 4c. 複製したブロックは同じ添付を指す。「ファイルを削除」は押したブロックだけを外し、ファイルは、どれかのブロックが使っている間はそのまま残す。
      // 最後の 1 つを外したときに初めて、ごみ箱へ移す（参照を数えるのは Plus）。ファイルが残るときの「元に戻す」はブロックを戻すだけ
      await openActions('image');
      await actions().getByRole('button', { name: '複製', exact: true }).click();
      await actions().waitFor({ state: 'hidden' });
      // ファイルのブロックは 4 で消えている（4 つ）ので、複製で 5 つ
      await page.waitForFunction(count => document.querySelectorAll('.wp-block').length === count, fixture.order.length);
      const withCopy = await shownOrder();
      const copy = withCopy.find(item => !fixture.order.includes(item));
      assert.ok(copy, '複製したブロックが出ない');
      assert.equal(withCopy.indexOf(copy), withCopy.indexOf(blockId.image) + 1, '複製は元の直後に入る');
      await page.locator('img.wp-image').nth(1).waitFor();
      assert.equal(await page.locator('img.wp-image').count(), 2, '複製の画像が出ていない');
      await until(() => plusOrder().includes(copy));
      blockId.copy = copy;
      const releasesBefore = sent('attachment.release').length;
      const restoresBefore = sent('storage.restore').length;
      await deleteFile('image');
      await toast.waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent?.startsWith('ブロックを外しました'));
      assert.equal((await toastText.textContent()).replace(/\s+/g, ' ').trim(), 'ブロックを外しました。ほかのブロックが同じファイルを使っているので、ファイルは残しています');
      assert.equal(await undo.textContent(), '元に戻す');
      // 押したブロックだけが外れ、複製は残る（「表示できないファイル」の行にならない）
      assert.deepEqual(await shownOrder(), withCopy.filter(item => item !== blockId.image), '押していないブロックまで外れている');
      assert.equal(await page.locator('img.wp-image').count(), 1, '複製の画像が消えている');
      assert.equal(await page.locator('.wp-hidden').count(), 0, '「表示できないファイル」の行が出ている');
      await until(() => sent('attachment.release').length === releasesBefore + 1);
      assert.equal(sent('attachment.release')[releasesBefore].id, fixture.imageAttachment);
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment), 'まだ使われているファイルがごみ箱に入っている');
      await until(() => !plusOrder().includes(blockId.image) && plusOrder().includes(copy));
      await noOverflow('複製の片方を外した');
      await toastInside('複製の片方を外した');
      await shot('attachment-kept');
      // 「元に戻す」はブロックだけを元の位置へ戻す（ファイルは動いていないので、ごみ箱から戻す口は呼ばない）
      await undo.click();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ブロックを元に戻しました');
      assert.deepEqual(await shownOrder(), withCopy, '外したブロックが元の位置に戻っていない');
      await until(() => plusOrder().join() === withCopy.join());
      assert.equal(sent('storage.restore').length, restoresBefore, 'ファイルを動かしていないのに戻す口を呼んでいる');
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });
      // 複製の側を外しても、元のブロックが使っているのでファイルは残る。最後の 1 つ（元のブロック）を外したときに初めて、ごみ箱へ移る
      await deleteFile('copy');
      await block('copy').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent?.startsWith('ブロックを外しました'));
      await until(() => sent('attachment.release').length === releasesBefore + 2);
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment), '元のブロックが残っているのにごみ箱へ入っている');
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });
      reads = usageReads();
      await deleteFile('image');
      await block('image').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルをゴミ箱に移しました');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file && item !== blockId.image));
      await until(() => sent('attachment.release').length === releasesBefore + 3);
      assert.ok(plus.state.storage.trashed.has(fixture.imageAttachment), '最後の 1 つを外したのにごみ箱へ入っていない');
      // ごみ箱の添付を指すブロックが Plus の本文に残らない（残ると、再読み込みや別の端末で「表示できないファイル」の行になる）
      await until(() => plus.withStore(store => store.getPage({ id: fixture.memo }).blocks.filter(item => item.attrs?.attachmentId === fixture.imageAttachment).length) === 0);
      await waitUsageRead(reads);
      await noOverflow('最後の 1 つを外した');
      await toastInside('最後の 1 つを外した');
      await shot('attachment-trashed-last');
      // 元に戻す: ごみ箱から戻し、ブロックを元の位置へ戻す
      await undo.click();
      await block('image').locator('img.wp-image').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルを元に戻しました');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file), '最後のブロックが元の位置に戻っていない');
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      assert.equal(sent('storage.restore').length, restoresBefore + 1);
      assert.deepEqual(sent('storage.restore')[restoresBefore].body, { ids: [fixture.imageAttachment] });
      await until(() => plusOrder().join() === fixture.order.filter(item => item !== blockId.file).join());
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });

      // 4d. 別のページのブロックが同じ添付を使っているときも同じ。このページのブロックを外しても、別のページが使っている間はファイルを残し、
      // 別のページの側も外れて最後の 1 つになったときに初めて、ごみ箱へ移る
      const otherBlock = id();
      const other = plus.withStore(store => {
        const created = store.createPage({ title: '別のページ' });
        store.editBlocks({ id: created.id, ifRevision: created.revision, edits: [{ type: 'insert',
          block: { type: 'image', attrs: { blockId: otherBlock, attachmentId: fixture.imageAttachment, name: '図.png', alt: '図.png' } } }] });
        return created.id;
      });
      const releasesNow = sent('attachment.release').length;
      await deleteFile('image');
      await block('image').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent?.startsWith('ブロックを外しました'));
      await until(() => sent('attachment.release').length === releasesNow + 1);
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment), '別のページが使っているファイルがごみ箱に入っている');
      await undo.click();
      await block('image').locator('img.wp-image').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ブロックを元に戻しました');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file), '外したブロックが元の位置に戻っていない');
      assert.equal(sent('storage.restore').length, restoresBefore + 1, 'ファイルを動かしていないのに戻す口を呼んでいる');
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });
      // 別のページのブロックを外す（Plus の本文から直接）。これでこのページのブロックが最後の 1 つになる
      plus.withStore(store => {
        store.editBlocks({ id: other, ifRevision: store.getPage({ id: other }).revision, edits: [{ type: 'delete', blockId: otherBlock }] });
      });
      await deleteFile('image');
      await block('image').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルをゴミ箱に移しました');
      await until(() => sent('attachment.release').length === releasesNow + 2);
      assert.ok(plus.state.storage.trashed.has(fixture.imageAttachment), '最後の 1 つを外したのにごみ箱へ入っていない');
      await undo.click();
      await block('image').locator('img.wp-image').waitFor();
      await page.waitForFunction(() => document.querySelector('.file-toast-text')?.textContent === 'ファイルを元に戻しました');
      assert.deepEqual(await shownOrder(), fixture.order.filter(item => item !== blockId.file));
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      await page.locator('.file-toast-close').click();
      await toast.waitFor({ state: 'hidden' });

      // 5. 通常の「削除」は、ブロックだけを消す（添付はごみ箱へ移さない・知らせも出さない）
      const deletes = sent('attachment.release').length;
      await openActions('image');
      await actions().getByRole('button', { name: '削除', exact: true }).click();
      await block('image').waitFor({ state: 'detached' });
      await until(() => !plusOrder().includes(blockId.image));
      await page.waitForTimeout(400);
      assert.equal(sent('attachment.release').length, deletes, '通常の削除が添付をごみ箱へ移している');
      assert.ok(!plus.state.storage.trashed.has(fixture.imageAttachment));
      assert.ok(!(await toast.isVisible()), '通常の削除で知らせが出ている');
      assert.deepEqual(errors, []);
      assert.deepEqual(dialogs, []);
      console.log(`  OK  ${width}px ${theme}`);
    } catch (error) {
      if (shots) {
        await page.screenshot({ path: path.join(shots, `fail-${width}-${theme}.png`) }).catch(() => {});
        console.log(await page.evaluate(() => JSON.stringify({ hash: location.hash, toast: document.querySelector('.file-toast')?.textContent,
          blocks: [...document.querySelectorAll('.wp-block')].map(item => item.getAttribute('data-wp-block')) })).catch(() => '(state unavailable)'));
      }
      throw error;
    } finally {
      await context.close();
      await server.stop();
    }
  }
  console.log('attachment-undo: ok');
} finally {
  await browser?.close();
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
}
