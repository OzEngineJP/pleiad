import assert from 'node:assert/strict';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

// チャンネル・スレッドの入力欄は、押した瞬間に送った字を消す（応答を待たない）。送れなかったら字を欄へ戻す。
// channels.post の応答は bot を起こし終えてから返り、遠隔の窓では往復も足されるので、応答を待って消していた頃は、
// スレッドに投稿が載った後も送った字が欄に何秒も残った（#開発 のスレッドで見つかった）。
// 応答をページの WebSocket で握って「投稿は載ったが応答はまだ」を作り、その間の欄を見る。
// 送れない送信は、送る直前に宛先のチャンネルを無いものへ書き換えて、サーバーに本当に断らせる。
const rig = await startRig({ tag: 'channels-send-clears' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Clears' });
  const root = await invoke('channels.post', { channelId: channel.id, text: 'スレッドの根' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const threadHash = feedHash + '/' + encodeURIComponent(root.id);

  await rig.ctx.addInitScript(() => {
    window.__postIds = new Set();
    window.__heldPosts = [];
    window.__holdPost = false;
    window.__failPost = false;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (payload) {
      try {
        const message = JSON.parse(payload);
        if (message?.command === 'invoke' && message.args?.op === 'channels.post') {
          if (window.__holdPost) window.__postIds.add(message.id);
          if (window.__failPost) {
            message.args.args.channelId = 'missing-channel';
            return send.call(this, JSON.stringify(message));
          }
        }
      } catch { /* テスト外の通信 */ }
      return send.call(this, payload);
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      set onmessage(fn) {
        super.onmessage = fn && ((event) => {
          try {
            const message = JSON.parse(event.data);
            if (message.kind === 'response' && window.__postIds.has(message.id)) {
              window.__postIds.delete(message.id);
              window.__heldPosts.push(() => fn(event));
              return;
            }
          } catch { /* テスト外の通信 */ }
          return fn(event);
        });
      }
      get onmessage() { return super.onmessage; }
    };
    window.__releasePost = () => {
      window.__holdPost = false;
      for (const deliver of window.__heldPosts.splice(0)) deliver();
    };
  });

  let page = rig.page;
  const value = (selector) => page.evaluate((s) => document.querySelector(s).value, selector);
  const type = async (selector, text) => {
    await page.locator(selector).click();
    await page.evaluate((t) => document.execCommand('insertText', false, t), text);
    assert.equal(await value(selector), text);
  };
  const stored = async (threadId, text) => (await invoke('channels.read', { channelId: channel.id, ...(threadId ? { threadId } : {}), limit: 100 })).posts.filter((p) => p.text === text);

  /** 応答を握ったまま送る。投稿が画面に載った時点で欄は空。応答を渡した後も空のまま、投稿は 1 回だけ */
  async function sendWhileHeld({ input, list, threadId, text }) {
    await page.evaluate(() => { window.__holdPost = true; });
    await type(input, text);
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => window.__heldPosts.length === 1, null, { timeout: 8000 });
    await page.waitForFunction(({ list, text }) => [...document.querySelectorAll(`${list} .post`)].some((p) => p.textContent.includes(text)), { list, text }, { timeout: 8000 });
    assert.equal(await value(input), '', `${input}: the sent text must leave the input as soon as it is sent, not when the slow reply arrives`);
    await page.evaluate(() => window.__releasePost());
    await sleep(400);
    assert.equal(await value(input), '', `${input}: the input stays empty after the reply arrives`);
    assert.equal((await stored(threadId, text)).length, 1, `${input}: the post is stored once`);
  }

  // ---- チャンネルの流れの入力欄
  await page.goto(rig.url + feedHash);
  await page.locator(`#chFeed [data-post-id="${root.id}"]`).waitFor();
  await page.locator('#chFeedPrompt').waitFor();
  await sendWhileHeld({ input: '#chFeedPrompt', list: '#chFeed', threadId: null, text: 'チャンネルへ送る' });

  // ---- スレッドの入力欄（流れの画面からハッシュだけ替えると流れの欄が残るので、新しいページで開く）
  page = await rig.ctx.newPage();
  await page.goto(rig.url + threadHash);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator(`#chThread .post[data-post-id="${root.id}"]`).waitFor();
  await page.locator('#thPrompt').waitFor();
  await sendWhileHeld({ input: '#thPrompt', list: '#chThread', threadId: root.id, text: 'スレッドへ送る' });

  // bot の許可を取りやめると、添付を含む下書きと編集の記録が戻る
  await invoke('settings.set', { key: 'botEnabled', value: false });
  await type('#thPrompt', '許可を取りやめる');
  await page.setInputFiles('#thComposer input[type=file]', { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') });
  await page.locator('#thPrompt .md-att:not([data-pid])').waitFor({ timeout: 8000 });
  const draft = await value('#thPrompt');
  await page.locator('#thPrompt').focus();
  await page.keyboard.press('Control+Enter');
  await page.locator('#botEnableCancel').waitFor({ timeout: 8000 });
  assert.equal(await value('#thPrompt'), '');
  await page.locator('#botEnableCancel').click();
  await waitUntil(async () => await value('#thPrompt') === draft, 'restore cancelled draft', 5000);
  assert.equal(await page.locator('#thPrompt .md-att').count(), 1);
  await page.locator('#thPrompt').focus();
  await page.keyboard.press('Control+z');
  assert.equal(await value('#thPrompt'), '許可を取りやめる');
  await page.keyboard.press('Control+z');
  assert.equal(await value('#thPrompt'), '');
  await invoke('settings.set', { key: 'botEnabled', value: true });

  // 送れなかった: 字は欄へ戻り、理由が出る
  await page.evaluate(() => { window.__failPost = true; });
  await type('#thPrompt', '戻ってくる字');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.querySelector('#thComposer .settings-error')?.textContent, null, { timeout: 8000 });
  assert.equal(await value('#thPrompt'), '戻ってくる字', 'a failed send puts the text back into the input');
  // この PC に無いチャンネルは、人向けの文で出す（エージェント向けの文と内部の id は出さない）
  assert.equal(await page.locator('#thComposer .settings-error').textContent(),
    '投稿できませんでした: このチャンネルは見つかりません。削除された可能性があります。');
  assert.deepEqual(rig.pageErrors, []);

  // 送っている間に書き足していた: 戻す字を先に、書き足した分を後ろに残す（どちらも消さない）
  await page.locator('#thPrompt').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.evaluate(() => { window.__holdPost = true; });
  await type('#thPrompt', '先に送った字');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__heldPosts.length === 1, null, { timeout: 8000 });
  assert.equal(await value('#thPrompt'), '', 'the input is empty while the failing send is on its way');
  await type('#thPrompt', '書き足した字');
  await page.evaluate(() => window.__releasePost());
  await waitUntil(async () => await value('#thPrompt') === '先に送った字\n\n書き足した字' || null, 'the failed text comes back ahead of what was typed meanwhile', 5000);
  await page.evaluate(() => { window.__failPost = false; });
  assert.equal((await stored(root.id, '先に送った字')).length, 0, 'nothing was stored for the failed send');

  assert.deepEqual(rig.pageErrors, []);
  console.log('channel and thread inputs clear the moment a post is sent, and a failed send puts the text back');
} finally { await rig.close(); }
