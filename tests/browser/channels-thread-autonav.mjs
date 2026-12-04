import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// 新しいスレッドを立てた直後に別のスレッドを開いたとき、投稿の応答で画面が新しいスレッドへ戻されないこと。
// 応答をページの WebSocket で握るのは、サーバーが遅いときにも確実に「送ったあと移った」を作るため（サーバー側の投稿と bot の返事は進む）。
const rig = await startRig({ tag: 'channels-thread-autonav' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'Autonav', members: [bot.id] });
  const other = await invoke('channels.post', { channelId: channel.id, text: '別スレッドの根' });
  await invoke('channels.post', { channelId: channel.id, threadId: other.id, text: '別スレッドの返信' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const otherHash = feedHash + '/' + encodeURIComponent(other.id);
  const script = JSON.stringify({ steps: [
    { tool: 'Bash', input: { command: 'wait' }, result: 'waited', ms: 1500 },
    { text: '遅い返事' },
  ] });
  const postText = `@Owl steps:${script}`;

  await rig.ctx.addInitScript(() => {
    window.__postIds = new Set();
    window.__heldPosts = [];
    window.__navLog = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (payload) {
      try {
        const message = JSON.parse(payload);
        if (window.__holdPost && message?.command === 'invoke' && message.args?.op === 'channels.post') window.__postIds.add(message.id);
      } catch { /* テスト外の通信 */ }
      return send.call(this, payload);
    };
    const originalPushState = history.pushState;
    history.pushState = function (...args) {
      window.__navLog.push({ at: Math.round(performance.now()), hash: String(args[2] ?? ''), stack: String(new Error('navigate').stack ?? '') });
      return originalPushState.apply(this, args);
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

  const page = rig.page;
  await page.goto(rig.url + feedHash);
  await page.locator(`#chFeed [data-post-id="${other.id}"]`).waitFor();
  await page.locator(`#chFeed [data-post-id="${other.id}"] .thread-summary`).waitFor();

  await page.evaluate(() => { window.__holdPost = true; });
  await page.locator('#chFeedComposerInput').click();
  await page.evaluate((text) => document.execCommand('insertText', false, text), postText);
  assert.equal(await page.evaluate(() => document.getElementById('chFeedComposerInput').value), postText);
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__heldPosts.length === 1, null, { timeout: 8000 });

  await page.locator(`#chFeed [data-post-id="${other.id}"] .thread-summary`).click();
  await page.waitForURL((url) => url.hash === otherHash);
  await page.locator('#chThread').waitFor();

  const made = await waitUntil(async () => {
    const pageData = await invoke('channels.read', { channelId: channel.id, limit: 100 });
    return pageData.posts.find((post) => post.text?.includes('steps:') && !post.threadId) ?? null;
  }, 'the posted thread root is stored');
  await page.evaluate(() => window.__releasePost());
  await waitUntil(async () => {
    const thread = await invoke('channels.read', { channelId: channel.id, threadId: made.id, limit: 100 });
    return thread.posts.some((post) => post.author?.kind === 'bot' && post.text?.includes('遅い返事')) || null;
  }, 'the delayed bot reply arrived', 10_000);

  const actualHash = await page.evaluate(() => location.hash);
  const navLog = await page.evaluate(() => window.__navLog);
  assert.equal(actualHash, otherHash, `the view must stay on the thread the user opened\nnavLog=${JSON.stringify(navLog, null, 2)}`);

  // 送ったあと移っていなければ、今までどおり新しいスレッドを開く
  await page.locator('#chThread .th-close').click();
  await page.waitForURL((url) => url.hash === feedHash);
  const quickText = '@Owl echo:すぐ開く';
  await page.locator('#chFeedComposerInput').click();
  await page.keyboard.press('Control+A');
  await page.evaluate((text) => document.execCommand('insertText', false, text), quickText);
  await page.keyboard.press('Control+Enter');
  const quick = await waitUntil(async () => {
    const pageData = await invoke('channels.read', { channelId: channel.id, limit: 100 });
    return pageData.posts.find((post) => post.text === quickText && !post.threadId) ?? null;
  }, 'the second thread root is stored');
  const quickHash = feedHash + '/' + encodeURIComponent(quick.id);
  await waitUntil(async () => await page.evaluate(() => location.hash) === quickHash, 'the new thread opens when the user has not moved', 5000);

  assert.deepEqual(rig.pageErrors, []);
  console.log('the view stays on the manually opened thread after the new thread reply; an unmoved sender still opens the new thread');
} finally { await rig.close(); }
