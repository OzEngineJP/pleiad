// node tests/browser/channels-edit-delete.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// 投稿の編集・削除（承認済み 2026-12-11。モック message-edit-delete）を本物の画面で確かめる。
//   1. PC の窓・流れ: 自分の投稿のメニューに「編集」と最後に赤の「削除」。［保存］で直すと本文の末尾に「（編集済み）」。空にすると保存できない
//   2. 流れの削除: すぐ消えて「投稿を削除しました」の知らせ。［元に戻す］で戻り、ホストへは送らない。
//      閉じてから（6 秒）送る。後ろに投稿が続くものは「削除された投稿」の行で残り、末尾のものは畳む
//   3. スレッド: bot の投稿は「削除」だけ（編集は無い）。bot が読んだ投稿を直すと帯の 2 行目に「Owl には、次に届けるときに…」。
//      直しても bot を起こさない。最後の返信を消すと行ごと消え、元に戻すと戻る
//   4. リモートの窓（中継越しの殻 desktop）とスマホ（殻 mobile・360 幅）: 同じ編集・削除・元に戻すが、はみ出さずに動く
// 本物のサーバー（fake バックエンド・一時のデータ置き場）・中継・端末側のプロキシを立てる。実データには触れない。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';

const UNDO_MS = 6000;
const WAIT_MS = 15_000;

// 端末の鍵の保管は試験の中だけの AES（OS の鍵の保管に触れない）
const cipherKey = crypto.randomBytes(32);
const cipher = {
  async status() { return { encrypted: true, backend: 'test' }; },
  async encrypt(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', cipherKey, iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  },
  async decrypt(b64) {
    const raw = Buffer.from(b64, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', cipherKey, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  },
};

const rig = await startRig({ tag: 'channels-edit-delete' });
const secret = crypto.randomBytes(32).toString('base64url');
const relay = createRelay({ enrollSecret: secret, trustProxy: false, logger: () => {} });
let device = null;
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'Edits', members: [owl.id] });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const threadHash = (rootId) => feedHash + '/' + encodeURIComponent(rootId);
  const read = async (threadId = null) => (await invoke('channels.read', { channelId: channel.id, ...(threadId ? { threadId } : {}), limit: 100 })).posts;
  const stored = async (id, threadId = null) => (await read(threadId)).find((p) => p.id === id);

  // スレッド: 根で Owl を呼び、返事を待つ
  const root = await invoke('channels.post', { channelId: channel.id, text: '@Owl echo:書きました' });
  const botReply = await waitUntil(async () => (await read(root.id)).find((p) => p.author?.kind === 'bot' && (p.text ?? '').includes('書きました') && p.state !== 'working'), 'Owl replied in the thread', 30_000);
  // 流れ: 3 つ並べる
  const one = await invoke('channels.post', { channelId: channel.id, text: '一つ目' });
  const two = await invoke('channels.post', { channelId: channel.id, text: '二つ目' });
  const three = await invoke('channels.post', { channelId: channel.id, text: '三つ目' });

  // ---------------------------------------------------------------- 道具
  const MENU = '.pop.menu.shared-popover';
  const postSel = (list, id) => `${list} .post[data-post-id="${id}"]`;
  async function menuFor(page, list, id) {
    const post = page.locator(postSel(list, id));
    await post.waitFor();
    await post.click({ button: 'right', position: { x: 80, y: 14 } });
    await page.locator(MENU).waitFor();
    return page.locator(MENU);
  }
  const rowNames = (page) => page.evaluate(() => [...document.querySelectorAll('.pop.menu.shared-popover .li')].map((li) => ({ name: (li.querySelector('.lbl')?.textContent ?? li.textContent).trim(), danger: li.classList.contains('danger') })));
  async function closeMenu(page) { await page.keyboard.press('Escape'); await page.locator(MENU).waitFor({ state: 'detached' }); }
  const pick = (page, name) => page.getByRole('menuitem', { name, exact: true }).click();
  const value = (page, input) => page.evaluate((s) => document.querySelector(s).value, input);
  async function replaceText(page, input, text) {
    await page.locator(input).click();
    await page.keyboard.press('Control+A');
    await page.evaluate((t) => document.execCommand('insertText', false, t), text);
    assert.equal(await value(page, input), text);
  }
  const shownRow = (page, list, id) => page.evaluate((s) => { const n = document.querySelector(s); return Boolean(n && n.isConnected && !n.hidden && n.getClientRects().length); }, postSel(list, id));
  const bodyText = (page, list, id) => page.evaluate((s) => document.querySelector(s)?.querySelector('.post-body')?.textContent?.trim() ?? '', postSel(list, id));
  const toast = (page) => page.evaluate(() => { const b = document.querySelector('.file-toast'); return b && !b.hidden ? { text: b.querySelector('.file-toast-text')?.textContent, action: b.querySelector('.file-toast-action')?.textContent ?? null } : null; });
  const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  // スマホの入力欄は焦点が入るとばねで広がるので、動き終わるまで（最長 3 秒）待ってから見る
  const inView = async (page, sel) => {
    const measure = () => page.evaluate((s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, vw: innerWidth, vh: innerHeight, vv: visualViewport?.height ?? null }; }, sel);
    const fits = (at) => Boolean(at) && at.width > 0 && at.left >= -1 && at.right <= at.vw + 1 && at.bottom <= at.vh + 1;
    const until = Date.now() + 3000;
    let at = await measure();
    while (!fits(at) && Date.now() < until) { await sleep(100); at = await measure(); }
    const ok = fits(at);
    if (!ok && process.env.EDIT_DELETE_SHOTS) await page.screenshot({ path: path.join(process.env.EDIT_DELETE_SHOTS, `edit-delete-${Date.now()}.png`) });
    if (!ok) console.log('not in view:', sel, JSON.stringify(at));
    return ok;
  };

  /** 投稿を直して保存する。本文の末尾に「（編集済み）」、ホストの本文も変わる */
  async function editAndSave(page, { list, composer, input, id, threadId = null, text }) {
    await menuFor(page, list, id);
    await pick(page, '編集');
    await page.locator(`${composer} .edit-note`).waitFor();
    await replaceText(page, input, text);
    const save = page.locator(`${composer} .erow .btn-primary`);
    assert.equal((await save.textContent()).trim(), '保存', 'the edit band has a single 保存 button');
    await save.click();
    await page.locator(`${composer} .edit-note`).waitFor({ state: 'detached' });
    await waitUntil(async () => (await bodyText(page, list, id)) === `${text}（編集済み）` || null, `${id}: the body shows the new text with （編集済み） at its end`, WAIT_MS);
    const mark = await page.evaluate((s) => { const m = document.querySelector(s)?.querySelector('.post-body .post-edited'); return m ? { text: m.textContent, title: m.getAttribute('title') } : null; }, postSel(list, id));
    assert.ok(mark?.text === '（編集済み）' && /に編集$/.test(mark.title ?? ''), `the edited mark and its title: ${JSON.stringify(mark)}`);
    const saved = await stored(id, threadId);
    assert.ok(saved.text === text && typeof saved.editedAt === 'number', 'the host has the new text and editedAt');
  }

  /** 消す → すぐ消える（畳む or 「削除された投稿」）・知らせ → ［元に戻す］で戻る（送らない） */
  async function deleteThenUndo(page, { list, id, threadId = null, keepsRow }) {
    const before = await bodyText(page, list, id);
    await menuFor(page, list, id);
    const rows = await rowNames(page);
    assert.ok(rows.at(-1)?.name === '削除' && rows.at(-1).danger, `削除 is the last row and red: ${JSON.stringify(rows)}`);
    await pick(page, '削除');
    if (keepsRow) await waitUntil(async () => (await bodyText(page, list, id)) === '' && (await page.locator(postSel(list, id)).textContent()).includes('削除された投稿') || null, `${id}: the row stays as 削除された投稿`, 5000);
    else await waitUntil(async () => !(await shownRow(page, list, id)) || null, `${id}: the row goes away`, 5000);
    const shown = await toast(page);
    assert.deepEqual(shown, { text: '投稿を削除しました', action: '元に戻す' }, 'the toast says 投稿を削除しました with 元に戻す');
    await page.locator('.file-toast-action').click();
    await waitUntil(async () => (await shownRow(page, list, id)) && (await bodyText(page, list, id)) === before || null, `${id}: 元に戻す brings the post back`, 5000);
    await sleep(UNDO_MS + 800);
    assert.equal((await stored(id, threadId))?.deletedAt, undefined, 'after 元に戻す nothing is sent to the host');
  }

  /** 消して 6 秒待つと、ホストへ送られる（それより前は送らない） */
  async function deleteAndCommit(page, { list, id, threadId = null, keepsRow }) {
    await menuFor(page, list, id);
    await pick(page, '削除');
    const at = Date.now();
    // 押した所のポインターが、あとから出る知らせ（画面の下）の上に残ると、知らせは「載っている間は閉じない」ので 6 秒が始まらない
    // （幅の狭い窓では、メニューの最後の行を押した位置が知らせの位置と重なる。メニューが動き終わる前に押すかで変わるので、環境で揺れる）。
    // 人は押した後に手を離す。ここでも知らせの外へ動かして、6 秒の時計が止まらないようにする
    await page.mouse.move(1, 1);
    if (keepsRow) await waitUntil(async () => (await page.locator(postSel(list, id)).textContent()).includes('削除された投稿') || null, `${id}: the row stays as 削除された投稿`, 5000);
    else await waitUntil(async () => !(await shownRow(page, list, id)) || null, `${id}: the row goes away`, 5000);
    assert.equal((await stored(id, threadId))?.deletedAt, undefined, 'nothing is sent while the toast is up');
    await waitUntil(async () => typeof (await stored(id, threadId))?.deletedAt === 'number' || null, `${id}: the host deletes it after the toast closes`, UNDO_MS + 8000);
    assert.ok(Date.now() - at >= UNDO_MS - 500, `the delete is sent only after the ${UNDO_MS} ms toast (${Date.now() - at} ms)`);
  }

  // ================================================================ 1. PC の窓・流れ
  let page = rig.page;
  await page.goto(rig.url + feedHash);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator(postSel('#chFeed', three.id)).waitFor();
  const feed = { list: '#chFeed', composer: '#chFeedComposer', input: '#chFeedPrompt' };

  await menuFor(page, '#chFeed', three.id);
  const own = await rowNames(page);
  const names = own.map((r) => r.name);
  assert.ok(names.includes('編集') && names.at(-1) === '削除' && own.at(-1).danger, `own post menu: ${JSON.stringify(own)}`);
  assert.ok(!own.slice(0, -1).some((r) => r.danger), 'only 削除 is red');
  await closeMenu(page);

  await editAndSave(page, { ...feed, id: three.id, text: '三つ目（直した）' });

  // 空にすると保存できない（添付も無い）
  await menuFor(page, '#chFeed', two.id);
  await pick(page, '編集');
  await page.locator('#chFeedComposer .edit-note').waitFor();
  await page.locator('#chFeedPrompt').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  assert.equal(await value(page, '#chFeedPrompt'), '');
  // ［保存］も Ctrl+Enter も何もしない（帯は残り、ホストの本文も変わらない。「編集して再送信」の帯と同じ止め方）
  await page.locator('#chFeedComposer .erow .btn-primary').click();
  await page.keyboard.press('Control+Enter');
  await sleep(600);
  assert.ok(await page.locator('#chFeedComposer .edit-note').isVisible(), 'an empty body is not saved: the band stays');
  assert.equal((await stored(two.id))?.text, '二つ目', 'an empty body is not saved: the host keeps the text');
  const toldFeed = await page.locator('#chFeedComposer .edit-note .en-2').allTextContents();
  assert.ok(!toldFeed.some((line) => line.includes('次に届けるときに')), `no bot read the feed post, so no 2nd line: ${JSON.stringify(toldFeed)}`);
  await page.keyboard.press('Escape');
  await page.locator('#chFeedComposer .edit-note').waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
    await page.locator('#chFeedComposer .edit-note .en-act').nth(1).click();
    await page.locator('#chFeedComposer .edit-note').waitFor({ state: 'detached' });
  });
  assert.equal((await stored(two.id))?.text, '二つ目', 'cancelling an edit leaves the post as it was');
  console.log('PASS: feed — 編集 / 保存 / （編集済み） / an empty body is blocked');

  // ================================================================ 2. 流れの削除
  await deleteThenUndo(page, { list: '#chFeed', id: three.id, keepsRow: false });
  await deleteAndCommit(page, { list: '#chFeed', id: two.id, keepsRow: true });
  // 最後のものを消すと、その手前の「削除された投稿」も末尾になって畳む
  await deleteAndCommit(page, { list: '#chFeed', id: three.id, keepsRow: false });
  await waitUntil(async () => !(await shownRow(page, '#chFeed', two.id)) || null, 'the deleted 二つ目 folds once it is at the end', 5000);
  assert.ok(await shownRow(page, '#chFeed', one.id), '一つ目 stays');
  console.log('PASS: feed — delete hides at once, 元に戻す restores without sending, the host gets it after 6 s, trailing deleted rows fold');

  // ================================================================ 3. スレッド（bot の投稿・bot が読んだ投稿）
  page = await rig.ctx.newPage();
  page.on('pageerror', (e) => rig.pageErrors.push(e.message));
  await page.goto(rig.url + threadHash(root.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator(postSel('#chThread', botReply.id)).waitFor();
  const thread = { list: '#chThread', composer: '#thComposer', input: '#thPrompt', threadId: root.id };

  await menuFor(page, '#chThread', botReply.id);
  const botRows = await rowNames(page);
  assert.ok(!botRows.some((r) => r.name === '編集') && botRows.at(-1)?.name === '削除' && botRows.at(-1).danger, `bot post: 削除 only, last and red: ${JSON.stringify(botRows)}`);
  await closeMenu(page);

  // bot が読んだ投稿を直す: 帯の 2 行目に、次に届けるときに伝える旨
  await menuFor(page, '#chThread', root.id);
  await pick(page, '編集');
  await waitUntil(async () => (await page.locator('#thComposer .edit-note .en-2').allTextContents()).some((line) => line === 'Owl には、次に届けるときに直したことを伝えます') || null,
    'the 2nd line tells that Owl will hear about the change next time', WAIT_MS);
  const title = await page.locator('#thComposer .edit-note .en-1').textContent();
  assert.ok(title.includes('の投稿を編集中'), `the band title: ${title}`);
  await page.keyboard.press('Escape');
  await page.locator('#thComposer .edit-note').waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
    await page.locator('#thComposer .edit-note .en-act').nth(1).click();
    await page.locator('#thComposer .edit-note').waitFor({ state: 'detached' });
  });
  const botPostsBefore = (await read(root.id)).filter((p) => p.author?.kind === 'bot').length;
  await editAndSave(page, { ...thread, id: root.id, text: '@Owl echo:書き直しました' });
  await sleep(2000);
  assert.equal((await read(root.id)).filter((p) => p.author?.kind === 'bot').length, botPostsBefore, 'saving an edit does not wake Owl');

  // 最後の返信（bot の投稿）を消す: 行ごと消え、元に戻すと戻る。6 秒後に送る
  await deleteThenUndo(page, { list: '#chThread', id: botReply.id, threadId: root.id, keepsRow: false });
  await deleteAndCommit(page, { list: '#chThread', id: botReply.id, threadId: root.id, keepsRow: false });
  assert.ok(await shownRow(page, '#chThread', root.id), 'the root stays');
  console.log('PASS: thread — a bot post can be deleted but not edited, the told line, no wake on save, the last reply goes and comes back');
  await page.close();

  // ================================================================ 4. リモートの窓・スマホ（中継越し）
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  const mark = rig.client.mark();
  await rig.client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: secret, enabled: true, hostName: 'PC' });
  await rig.client.waitFor((e) => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: mark, ms: WAIT_MS });
  device = createRemoteDevice({ dir: path.join(rig.base, 'device'), cipher, app: 'test', name: 'phone', proxyOptions: { connectTimeoutMs: 5000, requestWaitMs: 5000 } });
  const offer = await rig.client.cmd('remotePairingStart');
  const from = rig.client.mark();
  const pairing = device.pair(offer.payload, { onCode: () => {} });
  pairing.catch(() => {});
  const request = await rig.client.waitFor((e) => e.type === 'remotePairing' && e.phase === 'request', { from, ms: WAIT_MS });
  await rig.client.cmd('remotePairingApprove', { id: request.request.id });
  const { hostId } = await pairing;
  const proxy = await device.open(hostId);

  for (const { shell, viewport } of [{ shell: 'desktop', viewport: { width: 1280, height: 800 } }, { shell: 'mobile', viewport: { width: 360, height: 760 } }]) {
    const label = shell === 'desktop' ? 'remote window' : 'phone 360';
    const r = await invoke('channels.post', { channelId: channel.id, text: `${label} の根` });
    const reply = await invoke('channels.post', { channelId: channel.id, threadId: r.id, text: `${label} の返信` });
    const context = await rig.browser.newContext({ viewport, locale: 'ja-JP', ...(shell === 'mobile' ? { hasTouch: true } : {}) });
    try {
      await context.addInitScript(({ id, kind }) => {
        const remote = { hostId: id, hostName: 'PC', relay: 'relay', device: 'phone', shell: kind,
          gestureInsets: () => ({}), status: () => Promise.resolve({ state: 'connected' }), onStatus: () => () => {}, retry: () => Promise.resolve(), backToHosts: () => {}, closeWindow: () => {}, setTheme: () => {} };
        Object.defineProperty(window, 'plyRemote', { value: Object.freeze(remote), writable: false, configurable: false, enumerable: false });
      }, { id: hostId, kind: shell });
      const remotePage = await context.newPage();
      remotePage.setDefaultTimeout(WAIT_MS);
      remotePage.on('pageerror', (e) => rig.pageErrors.push(`${label}: ${e.message}`));
      await remotePage.goto(proxy.url + threadHash(r.id));
      await remotePage.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 3000 }).catch(() => {});
      await remotePage.evaluate(() => document.getElementById('onboardingDialog')?.close());
      await remotePage.locator(postSel('#chThread', reply.id)).waitFor();

      // 編集の帯が欄に収まる
      await menuFor(remotePage, '#chThread', reply.id);
      await pick(remotePage, '編集');
      await remotePage.locator('#thComposer .edit-note').waitFor();
      assert.ok(await inView(remotePage, '#thComposer .erow .btn-primary'), `${label}: the 保存 button is inside the screen`);
      assert.ok(await noOverflow(remotePage), `${label}: nothing sticks out sideways while editing`);
      await remotePage.locator('#thComposer .edit-note .en-act').nth(1).click();
      await remotePage.locator('#thComposer .edit-note').waitFor({ state: 'detached' });

      await editAndSave(remotePage, { ...thread, threadId: r.id, id: reply.id, text: `${label} の返信（直した）` });
      assert.ok(await noOverflow(remotePage), `${label}: nothing sticks out sideways with the edited mark`);

      // 消す → 知らせが画面に収まる → 元に戻す → もう一度消して 6 秒後に送る
      await menuFor(remotePage, '#chThread', reply.id);
      await pick(remotePage, '削除');
      await waitUntil(async () => !(await shownRow(remotePage, '#chThread', reply.id)) || null, `${label}: the row goes away`, 5000);
      assert.ok(await inView(remotePage, '.file-toast'), `${label}: the toast is inside the screen`);
      assert.ok(await inView(remotePage, '.file-toast-action'), `${label}: 元に戻す is inside the screen`);
      await remotePage.locator('.file-toast-action').click();
      await waitUntil(async () => (await shownRow(remotePage, '#chThread', reply.id)) || null, `${label}: 元に戻す brings it back`, 5000);
      await deleteAndCommit(remotePage, { list: '#chThread', id: reply.id, threadId: r.id, keepsRow: false });
      console.log(`PASS: ${label} — edit, delete, 元に戻す and the 6 s send work through the relay`);
    } finally { await context.close(); }
  }

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels edit and delete work on the PC window, the remote window and a 360 px phone');
} finally {
  try { await device?.closeAll(); } catch { /* 閉じ済み */ }
  try { await relay.close(); } catch { /* 閉じ済み */ }
  await rig.close();
}
