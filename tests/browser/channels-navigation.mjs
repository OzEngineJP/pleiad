import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInThisContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { makeRoot, startRig, waitUntil } from '../lib/child-modal-rig.mjs';

async function checkChatSelection(rig) {
  const prompt = 'Selected conversation';
  const sessionId = await makeRoot(rig, `echo:${prompt}`);
  for (let index = 0; index < 10; index++) {
    await makeRoot(rig, `echo:Newer conversation ${index + 1}`);
  }
  const { page } = rig;
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 380 });
  const rowSelector = `#groups .row[data-session="${sessionId}"]`;
  const row = page.locator(rowSelector);
  const selected = row.and(page.locator('.sel[aria-selected="true"]'));
  const message = page.locator('body:not(.channels) #logFrame .m.user').filter({ hasText: prompt });
  const isRowInView = selector => {
    const bounds = document.querySelector(selector)?.getBoundingClientRect();
    const list = document.getElementById('groups').getBoundingClientRect();
    return Boolean(bounds && bounds.top >= list.top && bounds.top + bounds.height / 2 < list.bottom);
  };
  await row.click();
  await message.waitFor();
  await selected.waitFor();
  await page.locator('#groups').evaluate(list => { list.scrollTop = 0; });
  await page.waitForFunction(selector => {
    const row = document.querySelector(selector);
    const list = document.getElementById('groups');
    return !row || row.getBoundingClientRect().top >= list.getBoundingClientRect().bottom;
  }, rowSelector);

  await page.locator('#faceChannels').click();
  await page.locator('body.channels #channelsView').waitFor();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await page.locator('#faceChats').click();
  await message.waitFor();
  await selected.waitFor({ timeout: 5000 });
  await page.waitForFunction(isRowInView, rowSelector, { timeout: 5000 });
  await page.setViewportSize(viewport);
}

async function checkNavigation(rig) {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Navigation' });
  const post = await invoke('channels.post', { channelId: channel.id, text: 'Thread root' });
  const reply = await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: 'Notification target' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const threadHash = feedHash + '/' + encodeURIComponent(post.id);
  await rig.ctx.addInitScript(() => {
    window.plyRemote = { notify: {} };
    const send = WebSocket.prototype.send;
    window.delayBotSettings = () => {
      const pending = [];
      WebSocket.prototype.send = function (payload) {
        const message = typeof payload === 'string' ? JSON.parse(payload) : null;
        if (message?.args?.op === 'bots.enabled') {
          pending.push(() => send.call(this, payload));
          return;
        }
        return send.call(this, payload);
      };
      window.pendingBotSettings = () => pending.length;
      window.releaseBotSettings = () => {
        WebSocket.prototype.send = send;
        for (const request of pending) request();
      };
    };
  });
  const page = rig.page;
  const renames = [];
  page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
    const { args } = JSON.parse(payload);
    if (args?.op === 'bots.update' && args.args.name) renames.push(args.args.name);
  }));
  await page.goto(rig.url + feedHash);
  await page.locator('#chFeed [data-post-id="' + post.id + '"]').waitFor();
  const before = await page.evaluate(() => history.length);
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('plyremote:open', { detail: { sessionId: id } })), `channel:${channel.id}:${post.id}:${reply.id}`);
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

  for (let index = 0; index < 50; index++) {
    await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: `Newer reply ${index + 1}` });
  }
  await page.reload();
  await page.locator('#chThread').getByText('Newer reply 50', { exact: true }).waitFor();
  assert.equal(await result.count(), 0);
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('plyremote:open', { detail: { sessionId: id } })), `channel:${channel.id}:${post.id}:${reply.id}`);
  await result.and(page.locator('.flash')).waitFor();
  assert.equal(await page.evaluate(() => history.length), before + 1);

  // The local host has no Plus entrance. Exercise its startup hook with the reloaded thread's address.
  const handoffs = await page.evaluate(async () => {
    const { mountPcAppHandoff } = await import('/pc-app-handoff.mjs');
    const calls = [];
    const handle = mountPcAppHandoff({
      location: { search: '?workspace=fixture', hash: location.hash, href: location.href, assign: url => calls.push(url) },
      document, show: () => () => {},
    });
    handle?.dispose();
    return calls;
  });
  assert.deepEqual(handoffs, [], 'reloading a thread must not ask the browser to launch the desktop app');
  await page.locator('.th-close').click();
  await page.waitForURL(url => url.hash === feedHash, { timeout: 3000 });
  await page.locator('#chFeed .thread-summary').first().click();
  await page.waitForURL(url => url.hash === threadHash);

  await page.locator('#faceChats').click();
  await page.evaluate(() => window.delayBotSettings());
  await page.locator('#faceChannels').click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await page.locator('body.channels #channelsView').waitFor();
  await page.waitForFunction(() => window.pendingBotSettings() > 0);
  await page.locator('#faceChats').click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.evaluate(() => window.releaseBotSettings());
  console.log('Channels and Chats switch while the bot enablement setting is delayed');
  await checkChatSelection(rig);
  console.log('The displayed chat is selected after returning from Channels');

  const bot = await invoke('bots.create', { name: 'NavigationBot', backend: 'fake' });
  const botHash = '#pleiad/channels/bot/' + encodeURIComponent(bot.id);
  await page.goto(rig.url + botHash);
  await page.waitForFunction(name => document.querySelector('#botName')?.value === name, bot.name);
  const botName = page.locator('#botName');
  const botPersona = page.locator('#botPersona');
  await botName.fill('DiscardedName');
  await botName.press('Escape');
  assert.equal(await botName.inputValue(), bot.name);
  await botName.fill('EditedNavigationBot');
  await botName.press('Enter');
  await botPersona.fill('Edited bot persona');
  await botPersona.blur();
  await page.locator('#botView .bp-dm').click();
  const dmHash = '#pleiad/channels/channel/' + encodeURIComponent(bot.dmChannelId);
  await page.waitForURL(url => url.hash === dmHash);
  await page.locator('#chFeed').waitFor();
  const dmRoot = await invoke('channels.post', { channelId: bot.dmChannelId, text: 'fail' });
  const dmThread = { channelId: bot.dmChannelId, threadId: dmRoot.id };
  await page.locator(`#chFeed [data-post-id="${dmRoot.id}"] .thread-summary`).click();
  await page.waitForURL(url => url.hash === dmHash + '/' + encodeURIComponent(dmRoot.id));
  const retry = page.locator('#chThread .post-retry');
  await retry.waitFor();
  const beforeRetry = await invoke('channels.read', dmThread);
  const failedPost = beforeRetry.posts.find(post => post.state === 'failed' && post.turn?.botId === bot.id);
  assert.ok(failedPost, 'the fake failure is shown before retrying');
  await retry.click();
  await waitUntil(async () => {
    const history = (await rig.client.cmd('loadSession', { sessionId: failedPost.turn.sessionId })).messages;
    return history.some(row => row.kind === 'contextNote' && row.tag === 'inner' && row.innerKind === 'wake'
      && (row.body ?? '').includes('前のターンは') && (row.body ?? '').includes('続きから進めて'));
  }, 'the retry continuation reaches the current conversation');
  const readback = await invoke('channels.read', dmThread);
  assert.equal(readback.posts.filter(post => post.author.kind === 'human' && post.text === 'fail').length, 1);
  const sameFailure = readback.posts.find(post => post.id === failedPost.id);
  assert.ok(sameFailure && !sameFailure.deletedAt && !sameFailure.withdrawnAt, 'the failed post stays in the thread');
  assert.equal(readback.posts.filter(post => post.state === 'failed').length, 1);
  await page.goBack();
  await page.waitForURL(url => url.hash === dmHash);
  await page.goBack();
  await page.waitForURL(url => url.hash === botHash);
  await page.locator('#botView').waitFor();
  await page.waitForFunction(() => document.querySelector('#botName')?.value === 'EditedNavigationBot'
    && document.querySelector('#botPersona')?.value === 'Edited bot persona');
  assert.deepEqual(renames, ['EditedNavigationBot'], 'Escape must not save the discarded name');
  const avatar = page.locator('#botView .bp-av');
  await avatar.click();
  const color = bot.color === 2 ? 3 : 2;
  const swatch = page.locator(`#botColorPop [data-color="${color}"]`);
  const colorStyle = await swatch.locator('.bot-face-icon').evaluate(node => node.style.getPropertyValue('--bot-color'));
  await swatch.click();
  await page.locator('#botColorPop').waitFor({ state: 'detached' });
  await page.waitForFunction(value => document.querySelector('#botView .bp-av-face')?.style.getPropertyValue('--bot-color') === value, colorStyle);
  await avatar.click();
  await page.locator(`#botColorPop [data-color="${color}"][aria-pressed="true"]`).waitFor();
  await page.keyboard.press('Escape');
  await avatar.and(page.locator(':focus')).waitFor();
  await page.locator('#botAddFolder').click();
  const folderInput = page.locator('#botFolderPop .cpath');
  await folderInput.fill(fileURLToPath(new URL('../../web/absent-stage5-browser-fixture/', import.meta.url)));
  await folderInput.press('Enter');
  await folderInput.and(page.locator('[aria-invalid="true"]')).waitFor();
  await folderInput.fill(fileURLToPath(new URL('../../web/', import.meta.url)));
  await folderInput.press('Enter');
  const folderAccess = page.locator('#botView .bp-fold-acc');
  await folderAccess.waitFor();
  const initialAccess = await folderAccess.textContent();
  await folderAccess.click();
  await page.waitForFunction(label => document.querySelector('#botView .bp-fold-acc')?.textContent !== label, initialAccess);
  await page.locator('#botView .bp-fold-rm').click();
  await folderAccess.waitFor({ state: 'detached' });
  const routine = await invoke('routines.create', {
    name: 'Navigation routine', prompt: 'Review the channel', botId: bot.id,
    channelId: channel.id, trigger: { kind: 'daily', at: '09:00' }, paused: true,
  });
  const routineHash = '#pleiad/channels/routine/' + encodeURIComponent(routine.id);
  await page.goto(rig.url + routineHash);
  await page.locator('#routineSheet[open]').waitFor();
  await page.waitForFunction(name => document.querySelector('#rsName')?.value === name, routine.name);
  const routineHistory = await page.evaluate(() => history.length);
  await page.reload();
  await page.waitForFunction(name => document.querySelector('#rsName')?.value === name, routine.name);
  assert.equal(await page.evaluate(() => history.length), routineHistory);
  assert.deepEqual(rig.pageErrors, []);
  console.log('notification, one history entry, back, forward, reload, bot editing, direct conversation, retry and routine');
  await checkComposerAfterChannelStartup(rig, channel, post);
}

// Channels のスレッドから起動して Chats へ戻ったとき、初回の接続待ちが入力欄に残らない
async function checkComposerAfterChannelStartup(rig, channel, post) {
  const context = await rig.browser.newContext({ locale: 'ja-JP', viewport: rig.page.viewportSize() });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const threadHash = '#pleiad/channels/channel/' + [channel.id, post.id].map(encodeURIComponent).join('/');
    await page.goto(rig.url + threadHash);
    await page.locator('#chThread [data-post-id="' + post.id + '"]').waitFor();
    await page.locator('#faceChats').click();
    await page.locator('#faceChats[aria-pressed="true"]').waitFor();
    await page.waitForFunction(() => {
      const prompt = document.querySelector('#prompt');
      const box = document.querySelector('#cbox');
      return prompt && !prompt.readOnly && !prompt.disabled && !box?.hasAttribute('aria-busy');
    }, null, { timeout: 4000 });
    await page.locator('#prompt').pressSequentially('abc');
    assert.equal((await page.locator('#prompt').textContent()).trim(), 'abc');
    assert.deepEqual(errors, []);
    console.log('The composer is usable after starting on a channel thread and switching to Chats');
  } finally { await context.close(); }
}

// bot の面を開く瞬間に、設定が読めない・切れている間に押しても、脇の一覧が押せないままにならない
async function checkBotAccess(rig) {
  await rig.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  const context = await rig.browser.newContext({ locale: 'ja-JP', viewport: rig.page.viewportSize() });
  const errors = [];
  try {
    await context.addInitScript(() => {
      const send = WebSocket.prototype.send;
      const Native = WebSocket;
      window.WebSocket = class extends Native {
        constructor(...args) { super(...args); window.lastSocket = this; }
      };
      // 設定の読み取りだけを、サーバーの失敗の返事（fail）に差し替える
      window.failBotSettings = false;
      WebSocket.prototype.send = function (payload) {
        const message = typeof payload === 'string' ? JSON.parse(payload) : null;
        if (window.failBotSettings && message?.args?.op === 'bots.enabled') {
          queueMicrotask(() => this.onmessage({ data: JSON.stringify({ kind: 'response', id: message.id, ok: false, error: 'fixture failure' }) }));
          return;
        }
        return send.call(this, payload);
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    // つなぎ直しを止められるよう、WS をいったん通す（blocked の間に開く接続は、開く前に閉じる）
    let blocked = false;
    let live = null;
    await page.routeWebSocket(/\/ws/, (ws) => {
      if (blocked) { void ws.close(); return; }
      live = ws;
      ws.connectToServer();
    });
    await page.goto(rig.url);
    await page.locator('#faceChannels').waitFor();
    await page.waitForFunction(() => window.lastSocket?.readyState === WebSocket.OPEN);
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
    const released = () => page.waitForFunction(() => !document.getElementById('groups').inert
      && !document.getElementById('channelsBody').inert && !document.getElementById('channelsBody').hasAttribute('aria-busy'));
    const retry = page.locator('.file-toast.has-action .file-toast-action');

    // 2 回続けて読めない: 一覧は押せるまま戻り、「もう一度」で読み直せる
    await page.evaluate(() => { window.failBotSettings = true; });
    await page.locator('#faceChannels').click();
    await retry.waitFor();
    await released();
    await retry.click();
    await retry.waitFor();
    await released();
    await page.evaluate(() => { window.failBotSettings = false; });
    await retry.click();
    await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
    await released();
    await page.locator('#faceChats').click();
    await page.locator('#faceChats[aria-pressed="true"]').waitFor();
    console.log('The side list stays usable when the bot setting cannot be read, and reading can be retried');

    // 切れている間に押す: 一覧は押せるまま戻り、つながったとき（ready）に読み直す
    blocked = true;
    live.close();
    await page.waitForFunction(() => window.lastSocket?.readyState === WebSocket.CLOSED);
    await page.locator('#faceChannels').click();
    await retry.waitFor();
    await released();
    blocked = false;
    await page.waitForFunction(() => window.lastSocket?.readyState === WebSocket.OPEN, null, { timeout: 30_000 });
    await page.locator('body.channels #channelsView').waitFor();
    await released();
    assert.equal(await page.locator('#faceChannels[aria-pressed="true"]').count(), 1);
    await page.waitForFunction(() => window.lastSocket?.readyState === WebSocket.OPEN);
    assert.deepEqual(errors, []);
    console.log('The side list stays usable while disconnected and the bot setting is read again on reconnect');
  } finally { await context.close(); }
}

const rig = await startRig({ tag: 'channels-navigation' });
try {
  const failures = [];
  const reportLoadErrors = (page, errors) => page.on('response', (response) => {
    if (response.request().resourceType() === 'script' && !response.ok() && response.status() !== 304) {
      errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  const scenarios = process.argv.slice(2);
  for (const name of scenarios.length ? scenarios : ['navigation', 'bot-access']) {
    if (name === 'bot-access') {
      try { await checkBotAccess(rig); }
      catch (error) { failures.push(error); console.error('channels bot access:', error); }
      continue;
    }
    if (name === 'navigation') {
      reportLoadErrors(rig.page, rig.pageErrors);
      try { await checkNavigation(rig); }
      catch (error) { failures.push(error); console.error('channels navigation:', error, rig.pageErrors); }
      continue;
    }
    assert.match(name, /^(channels|channels-composer|channels-failed-display|routine-sheet)\.cjs$/);
    await rig.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const fixture = new URL(name, import.meta.url);
    const source = (await readFile(fixture, 'utf8'))
      .replace(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/g, rig.url);
    const scenario = runInThisContext('(' + source + '\n)', { filename: name });
    const context = await rig.browser.newContext({ locale: 'ja-JP' });
    const errors = [];
    try {
      const fixturePage = await context.newPage();
      fixturePage.on('pageerror', error => errors.push(error.message));
      reportLoadErrors(fixturePage, errors);
      console.log(name, await scenario(fixturePage));
      assert.deepEqual(errors, []);
    } catch (error) {
      failures.push(error);
      console.error(name, error, errors);
    } finally { await context.close(); }
  }
  assert.equal(failures.length, 0, 'all Channels browser scenarios pass');
} finally { await rig.close(); }
