// node tests/browser/thread-reply.mjs (PW_CHROMIUM follows child-modal-rig.mjs)
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'thread-reply' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: '画面の見直し' });
  const root = await invoke('channels.post', { channelId: channel.id, text: '設定画面の並びを見直します。' });
  const scope = { channelId: channel.id, threadId: root.id };
  const post = (text, answerTo) => invoke('channels.post', { ...scope, text, answerTo });
  const target = await post('左のメニューに項目を追加する案です。狭い画面では項目が折り返さないようにします。');
  const prior = await post('並びを確認しました。', root.id);
  const deleted = await post('削除する投稿');
  await post('削除前に送った返信です。', deleted.id);
  await invoke('channels.delete', { channelId: channel.id, postId: deleted.id });

  const url = rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id) + '/' + encodeURIComponent(root.id);
  async function open(page) {
    await page.goto(url);
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    await page.locator('#chThread .post[data-post-id="' + target.id + '"]').waitFor();
  }
  const page = rig.page;
  const node = (id) => page.locator('#chThread .post[data-post-id="' + id + '"]');
  const input = page.locator('#thPrompt');
  const targetChip = page.locator('.th-reply-target');
  const shot = (page, name) => process.env.THREAD_REPLY_SHOTS ? page.screenshot({ path: path.join(process.env.THREAD_REPLY_SHOTS, name) }) : undefined;
  const hasFocus = (locator) => locator.evaluate((el) => document.activeElement === el);

  await open(page);
  const reply = node(target.id).locator('.post-tool.reply');
  await node(target.id).locator('.post-tool').first().focus();
  // Tab が吹き出しに届くと、隠れていた操作列とフォーカス輪郭が出る。
  for (let i = 0; i < 5 && !(await hasFocus(reply)); i++) await page.keyboard.press('Tab');
  assert.equal(await hasFocus(reply), true);
  assert.equal(await reply.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
  await reply.press('Enter');
  await targetChip.waitFor();
  assert.equal(await hasFocus(input), true);
  const draft = '幅を狭くして確認します。';
  await input.fill(draft);
  await shot(page, '1280-light-selected.png');
  await input.press('Escape');
  await targetChip.waitFor({ state: 'hidden' });
  assert.equal(await hasFocus(reply), true);
  assert.equal(await input.textContent(), draft);

  await node(root.id).hover();
  await node(root.id).locator('.post-tool.reply').click();
  await node(target.id).hover();
  await reply.click();
  assert.match(await targetChip.textContent(), /左のメニュー/);
  await targetChip.locator('button').click();
  assert.equal(await hasFocus(input), true);
  assert.equal(await input.textContent(), draft);
  await node(target.id).hover();
  await reply.click();
  await input.press('Control+Enter');
  await targetChip.waitFor({ state: 'hidden' });
  const sent = await waitUntil(async () => (await invoke('channels.read', scope)).posts.find((p) => p.text === draft), 'reply persisted');
  assert.equal(sent.answerTo, target.id);
  const quote = node(sent.id).locator('button.quote');
  assert.match(await quote.textContent(), /左のメニュー/);
  assert.equal(await quote.evaluate((el) => el.nextElementSibling?.classList.contains('post-body')), true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await quote.press('Enter');
  await node(target.id).and(page.locator('.flash')).waitFor();
  assert.equal(await node(target.id).evaluate((el) => getComputedStyle(el).animationName), 'none');
  await node(target.id).and(page.locator('.flash')).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.quote.gone').textContent(), '元の投稿は削除されました');

  const imagePath = path.join(rig.work, 'sample.png');
  writeFileSync(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64'));
  const imagePost = await invoke('channels.post', { ...scope, text: `[添付] ${imagePath}`,
    attachments: [{ path: imagePath, name: 'sample.png', mime: 'image/png' }] });
  const imageReply = await post('この画像を使います。', imagePost.id);
  const imageQuote = node(imageReply.id).locator('button.quote');
  await imageQuote.locator('svg').waitFor();
  assert.match(await imageQuote.textContent(), /画像$/);
  await input.focus();
  await page.setViewportSize({ width: 360, height: 800 });
  await shot(page, '360-light-quotes.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '360-dark-quotes.png');
  const touch = await rig.browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, locale: 'ja-JP' });
  await open(touch);
  const more = touch.locator('#chThread .post[data-post-id="' + prior.id + '"] .post-tool.more');
  await more.tap();
  const menuReply = touch.getByRole('menuitem', { name: 'この投稿に返信' });
  await menuReply.waitFor();
  assert.ok((await menuReply.boundingBox()).height >= 44);
  await shot(touch, '360-touch-menu.png');
  await menuReply.tap();
  assert.match(await touch.locator('.th-reply-target').textContent(), /並びを確認しました/);
  assert.equal(await hasFocus(touch.locator('#thPrompt')), true);
  await touch.close();

  // 引用を押すと引用元の前後だけを読み、最新の返信は表示範囲から外れる。
  for (let i = 0; i < 50; i++) await post('追記 ' + i);
  const latest = await post('古い投稿への返信です。', target.id);
  await page.reload();
  await page.locator('#chThread .post[data-post-id="' + latest.id + '"] button.quote').waitFor();
  assert.equal(await node(target.id).count(), 0);
  const modifiedText = '引用元の本文を更新しました。';
  await invoke('channels.edit', { channelId: channel.id, postId: target.id, text: modifiedText });
  await node(latest.id).locator('button.quote').getByText(modifiedText).waitFor();
  await node(latest.id).locator('button.quote').click();
  await node(target.id).and(page.locator('.flash')).waitFor();
  assert.equal(await node(latest.id).count(), 0);
  await page.locator('#chThread .nav-latest').click();
  await node(latest.id).locator('button.quote').getByText(modifiedText).waitFor();
  await invoke('channels.delete', { channelId: channel.id, postId: target.id });
  await node(latest.id).locator('.quote.gone').waitFor();

  const bot = await invoke('bots.create', { name: 'ReplyBot', backend: 'fake' });
  const botChannel = await invoke('channels.create', { name: 'Bot replies', members: [bot.id] });
  const botRoot = await invoke('channels.post', { channelId: botChannel.id, text: '@ReplyBot echo:元の投稿です。' });
  const botScope = { channelId: botChannel.id, threadId: botRoot.id };
  const botPost = await waitUntil(async () => (await invoke('channels.read', botScope)).posts
    .find((p) => p.author.botId === bot.id && p.state === 'done'), 'original bot post');
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(botChannel.id) + '/' + encodeURIComponent(botRoot.id));
  await node(botPost.id).hover();
  await node(botPost.id).locator('.post-tool.reply').click();
  assert.match(await targetChip.textContent(), /ReplyBot · 元の投稿です。/);
  await input.fill('echo:引用を確認しました。');
  await input.press('Control+Enter');
  await targetChip.waitFor({ state: 'hidden' });
  const botReply = await waitUntil(async () => (await invoke('channels.read', botScope)).posts
    .find((p) => p.answerTo === botPost.id), 'reply to a bot post');
  await node(botReply.id).locator('button.quote').waitFor();
  const sessionId = (await invoke('channels.read', botScope)).threads[0].sessions[bot.id];
  const delivered = await waitUntil(async () => (await rig.client.cmd('loadSession', { sessionId })).messages
    .find((m) => m.kind === 'channelEvent' && m.postId === botReply.id), 'quote delivered to bot');
  assert.match(delivered.body, /> 元の投稿です。\s+echo:引用を確認しました。/);
  assert.deepEqual(rig.pageErrors, []);
  console.log('thread reply passed on port ' + rig.server.port);
} finally {
  await rig.close();
}
