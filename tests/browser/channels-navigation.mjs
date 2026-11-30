import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInThisContext } from 'node:vm';
import { startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'channels-navigation' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Navigation' });
  const post = await invoke('channels.post', { channelId: channel.id, text: 'Thread root' });
  const reply = await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: 'Notification target' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const threadHash = feedHash + '/' + encodeURIComponent(post.id);
  await rig.ctx.addInitScript(() => {
    window.plyRemote = { onOpenSession(callback) { window.openFixtureNotice = callback; } };
  });
  const page = rig.page;
  await page.goto(rig.url + feedHash);
  await page.locator('#chFeed [data-post-id="' + post.id + '"]').waitFor();
  const before = await page.evaluate(() => history.length);
  await page.evaluate(id => window.openFixtureNotice(id), `channel:${channel.id}:${post.id}:${reply.id}`);
  await page.waitForURL(url => url.hash === threadHash);
  const result = page.locator('#chThread [data-post-id="' + reply.id + '"]');
  await result.waitFor();
  await result.and(page.locator('.flash')).waitFor();
  assert.equal(await page.evaluate(() => history.length), before + 1);
  await page.goBack();
  await page.waitForURL(url => url.hash === feedHash);
  await page.locator('#chFeed [data-post-id="' + post.id + '"]').waitFor();
  await page.goForward();
  await page.waitForURL(url => url.hash === threadHash);
  await result.waitFor();
  await page.reload();
  await result.waitFor();
  assert.equal(await result.textContent().then(text => text.includes('Notification target')), true);
  assert.equal(await page.evaluate(() => history.length), before + 1);
  assert.equal(await result.and(page.locator('.flash')).count(), 0);
  const bot = await invoke('bots.create', { name: 'Navigation Bot', backend: 'fake' });
  const botHash = '#pleiad/channels/bot/' + encodeURIComponent(bot.id);
  await page.goto(rig.url + botHash);
  await page.waitForFunction(name => document.querySelector('#botName')?.value === name, bot.name);
  await page.locator('#botView .bp-dm').click();
  const dmHash = '#pleiad/channels/channel/' + encodeURIComponent(bot.dmChannelId);
  await page.waitForURL(url => url.hash === dmHash);
  await page.locator('#chFeed').waitFor();
  await page.goBack();
  await page.waitForURL(url => url.hash === botHash);
  await page.locator('#botView').waitFor();
  assert.deepEqual(rig.pageErrors, []);
  console.log('notification, one history entry, back, forward, reload, bot and direct conversation');

  for (const name of process.argv.slice(2)) {
    assert.match(name, /^(channels|channels-composer|channels-failed-display|routine-sheet)\.cjs$/);
    const fixture = new URL(name, import.meta.url);
    const source = (await readFile(fixture, 'utf8'))
      .replace(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/g, rig.url);
    const scenario = runInThisContext('(' + source + '\n)', { filename: name });
    const context = await rig.browser.newContext({ locale: 'ja-JP' });
    try {
      const fixturePage = await context.newPage();
      const errors = [];
      fixturePage.on('pageerror', error => errors.push(error.message));
      console.log(name, await scenario(fixturePage));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
} finally { await rig.close(); }
