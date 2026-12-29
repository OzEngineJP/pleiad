import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

let plus, databaseId;
async function start(config) {
  const server = await startPlusHost(config);
  plus = installFakePlusWorkspace(server.plus, { dir: config.dataDir + '/workspace' });
  plus.withStore(store => {
    const doc = store.createPage({ id, title: '共同編集のメモ' });
    store.editBlocks({ id, ifRevision: doc.revision, edits: [{ type: 'insert', block: {
      type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: '準備' }],
    } }] });
    databaseId = store.createDatabase({ title: '共同編集の表' }).page.id;
  });
  return server;
}
async function keepOnPlus(client) {
  const invoke = (op, args = {}) => client.cmd('invoke', { op, args });
  const status = () => invoke('place.status');
  if ((await status()).current.kind === 'plus') return;
  await invoke('place.start', { kind: 'move', from: 'current', to: 'plus' });
  await until(async () => (await status()).move?.status === 'done');
  await invoke('place.closeMove');
}

async function until(check) {
  for (const end = Date.now() + 15000; !await check();) {
    assert.ok(Date.now() < end, 'expected change did not arrive');
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}

const id = randomUUID();
const conversation = { id: 'pages-link', title: '旅行の相談', text: '[旅行の計画](#pleiad/pages/' + id + ')' };
const fixture = await startMultiHostScreenFixture({ remoteCount: 2, remoteOptions: [{ conversations: [conversation] }, { start, join: keepOnPlus }] });
const { local, remote, proxy } = fixture;
async function request(host, operation, input = {}) {
  const { port, token } = host.server;
  const response = await fetch('http://127.0.0.1:' + port + '/workspace-data/' + operation, {
    method: 'POST', headers: { cookie: 'pleiad_token=' + encodeURIComponent(token), 'content-type': 'application/json' },
    body: JSON.stringify({ place: 'pc', ...input }),
  });
  const value = await response.json();
  assert.equal(response.status, 200, operation + ' ' + value.code);
  return value;
}

let browser;
try {
  for (const [host, title] of [[local, '今週の予定'], [remote, '旅行の計画']]) {
    const doc = await request(host, 'createPage', { id, title });
    await request(host, 'editBlocks', { id, ifRevision: doc.revision, edits: [{ type: 'insert', block: {
      type: 'paragraph', attrs: { blockId: randomUUID() }, content: [{ type: 'text', text: 'メモ' }],
    } }] });
  }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ja' });
  page.setDefaultTimeout(12000);
  await page.addInitScript(multiHostInitScript(fixture) + '\nwindow.plyDesktop.openExternal = async () => {};');
  let conversationOnly = false;
  let changedPlace = false;
  let pauseCheck = false;
  let notifyChange, releaseCheck;
  await page.routeWebSocket(url => url.searchParams.get('token') === remote.server.token, socket => {
    const server = socket.connectToServer();
    notifyChange = () => socket.send(JSON.stringify({ kind: 'event', event: { type: 'placeChanged', sessionId: null } }));
    socket.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (pauseCheck && frame.args?.op === 'place.status') {
        releaseCheck = () => server.send(message);
        return;
      }
      server.send(message);
    });
    server.onMessage(message => {
      if (typeof message === 'string') {
        const frame = JSON.parse(message);
        if (conversationOnly && frame.kind === 'ready') return socket.send(JSON.stringify({ ...frame, browserAccess: 'conversation' }));
        if (changedPlace && frame.result?.current?.kind === 'this-pc') {
          frame.result.current = { id: 'server:other', kind: 'server', link: 'ok' };
          return socket.send(JSON.stringify(frame));
        }
      }
      socket.send(message);
    });
  });
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  await page.locator('#facePages').click();
  const picker = page.locator('.wp-host-current');
  const title = page.getByRole('textbox', { name: 'ページの題' });
  // Only count records belonging to B. Never copy the stored page contents to the test log.
  const records = table => page.evaluate(async ({ table, id }) => {
    const name = (await indexedDB.databases()).find(item => item.name?.endsWith('pleiad-page-keep'))?.name;
    if (!name) return 0;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = reject;
      open.onsuccess = () => {
        const db = open.result;
        const read = db.transaction(table).objectStore(table).getAll();
        read.onsuccess = () => resolve(read.result.filter(row => row.id === id).length);
        read.onerror = reject;
        db.close();
      };
    });
  }, { table, id: remote.hostId });
  const tree = name => page.locator('.wp-tree-open').filter({ hasText: name });
  async function choose(name) {
    await picker.click();
    await page.locator('.wp-host-menu').getByText(name, { exact: true }).click();
  }
  const saved = () => page.locator('.wp-meta [role=status]').filter({ hasText: '保存済み' }).waitFor();
  const list = host => request(host, 'listPages', { all: true, showInternal: true });
  const read = host => request(host, 'getPage', { id });
  const field = page.locator('.wp-blocks .wp-editable').first();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  async function check(host, name, other) {
    const before = await list(other);
    const otherPage = await read(other);
    const mark = proxy.mark();
    const start = proxy.calls.httpRemote.length;
    if (host === remote) await choose(remote.name);
    await tree(name).click();
    assert.equal(await title.inputValue(), name);
    await field.click();
    await page.keyboard.insertText(name + 'の本文');
    await saved();
    await page.locator('.wp-end-add').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('option', { name: /画像/ }).first().click();
    await (await chooser).setFiles({ name: '図.png', mimeType: 'image/png', buffer: png });
    await page.locator('.wp-blocks img').first().evaluate(image => image.decode());
    await saved();
    const doc = await read(host);
    assert.ok(JSON.stringify(doc.blocks).includes(name + 'の本文'));
    assert.ok(doc.blocks.some(block => block.type === 'image'));
    await page.locator('.wp-search-entry').click();
    await page.getByRole('searchbox').fill(name);
    await page.getByRole('option', { name: new RegExp(name) }).first().click();
    await page.getByRole('button', { name: '新規ページを追加' }).click();
    await title.fill(name + 'のメモ');
    await title.press('Enter');
    await tree(name + 'のメモ').waitFor();
    await saved();
    await page.getByRole('button', { name: name + 'のメモに子ページを追加' }).click();
    await title.fill(name + 'の詳細');
    await title.press('Enter');
    await tree(name + 'の詳細').waitFor();
    await saved();
    const pages = await list(host);
    assert.equal(pages.find(row => row.title === name + 'の詳細').parentId, pages.find(row => row.title === name + 'のメモ').id);
    await page.locator('.wp-top').getByRole('button', { name: 'ページの操作', exact: true }).click();
    await page.getByRole('menuitem', { name: 'ゴミ箱に移動' }).click();
    await tree(name + 'の詳細').waitFor({ state: 'detached' });
    await page.locator('.wp-trash-open').click();
    const item = page.locator('.wp-trash-item', { hasText: name + 'の詳細' });
    await item.getByRole('button', { name: /元に戻す/ }).click();
    await item.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await page.locator('.wp-new-row .wp-icon-button').click();
    await page.locator('.wp-new-menu button').click();
    await page.getByRole('button', { name: '新規行を末尾に追加' }).click();
    const cell = page.locator('.workspace-db-title-cell input');
    await cell.fill(name + 'の行');
    await cell.press('Enter');
    await page.getByRole('button', { name: name + 'の行を開く' }).waitFor();
    assert.ok((await list(host)).some(row => row.kind === 'database'));
    assert.deepEqual(await list(other), before);
    assert.deepEqual(await read(other), otherPage);
    const { httpLocal, local: commands } = proxy.since(mark);
    const operations = calls => calls.map(call => call.path.split('?')[0]).filter(path => path.startsWith('/workspace-data/'));
    const left = operations(httpLocal);
    const right = operations(proxy.calls.httpRemote.slice(start));
    const selected = host === remote ? right : left;
    for (const op of ['getPage', 'editBlocks', 'search', 'addAttachment', 'getAttachment', 'createPage',
      'createDatabase', 'createRow', 'updateRow', 'deletePage', 'listTrash', 'restorePage']) {
      assert.ok(selected.includes('/workspace-data/' + op), op);
    }
    assert.deepEqual(host === remote ? left : right, []);
    if (host === remote) assert.equal(commands.filter(call => call.args?.op?.startsWith('workspace.')).length, 0);
  }
  await picker.waitFor();
  await check(local, '今週の予定', remote);
  await check(remote, '旅行の計画', local);

  // A cell still focused at disconnect commits on blur. Keep the table visible but inert.
  const rowTitle = page.locator('.workspace-db-title-cell input').first();
  const updates = () => proxy.calls.httpRemote.filter(call => call.path.startsWith('/workspace-data/updateRow?')).length;
  const previousUpdates = updates();
  await rowTitle.fill('送信を待つ行');
  await proxy.whileDisconnected(remote.hostId, async () => {
    await page.locator('.workspace-db-main[inert]').waitFor();
    assert.equal(await rowTitle.inputValue(), '送信を待つ行');
    assert.equal(updates(), previousUpdates);
    assert.equal(await rowTitle.evaluate(input => { input.focus(); return document.activeElement === input; }), false);
  });
  await page.locator('.workspace-db-main:not([inert])').waitFor();
  await page.getByRole('button', { name: '送信を待つ行を開く' }).waitFor();
  assert.equal(updates(), previousUpdates + 1);

  // Compare every visible block or row before disconnection, while frozen and after resuming.
  async function checkPositions(selector) {
    const positions = async () => {
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return page.locator(selector).evaluateAll(nodes => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      }));
    };
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const before = await positions();
      assert.ok(before.length >= 2);
      await proxy.whileDisconnected(remote.hostId, async () => {
        await page.locator('.wp-top .wp-offline').waitFor();
        assert.deepEqual(await positions(), before);
      });
      await page.locator('.wp-top .wp-offline').waitFor({ state: 'detached' });
      assert.deepEqual(await positions(), before);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await checkPositions('.workspace-db-main tr');
  const beforeReload = updates();
  await rowTitle.fill('閉じる前の行');
  await proxy.whileDisconnected(remote.hostId, async () => {
    await page.locator('.workspace-db-main[inert]').waitFor();
    await page.reload();
    await page.locator('.workspace-db-main[inert]').waitFor();
    assert.equal(await rowTitle.inputValue(), '閉じる前の行');
  });
  await page.getByRole('button', { name: '閉じる前の行を開く' }).waitFor();
  await until(() => updates() === beforeReload + 1);

  // Restore a conflicting row in the table itself. Retry must use the version at click time.
  const rowId = (await list(remote)).find(item => item.title === '閉じる前の行').id;
  const readRow = () => request(remote, 'getRow', { id: rowId });
  const changeRow = async title => request(remote, 'updateRow', { id: rowId, title, ifVersion: (await readRow()).version });
  await rowTitle.fill('持ち物の確認');
  await proxy.whileDisconnected(remote.hostId, async () => {
    await page.locator('.workspace-db-main[inert]').waitFor();
    await changeRow('相手の変更');
    await page.reload();
    await page.locator('.workspace-db-main[inert]').waitFor();
  });
  const conflict = page.locator('.workspace-db-main [role=alert]').filter({ hasText: 'ほかの変更' });
  await conflict.waitFor();
  assert.equal((await readRow()).title, '相手の変更');
  assert.equal(await rowTitle.inputValue(), '持ち物の確認');
  const changed = await changeRow('再試行の直前');
  await conflict.getByRole('button', { name: '再試行' }).click();
  await until(async () => (await readRow()).title === '持ち物の確認');
  assert.equal((await readRow()).version, changed.version + 1);
  await conflict.waitFor({ state: 'detached' });
  await until(async () => await records('drafts') === 0);
  const route = hash => page.evaluate(hash => { location.hash = hash; }, '#pleiad/' + hash);
  await route('pages/' + id);
  await titleIs('今週の予定');
  await field.click();
  await page.keyboard.insertText('日曜日');
  await route('chats/' + remote.hostId + '/' + conversation.id);
  await page.locator('#thread a[href*="' + id + '"]').last().click();
  await page.locator('.wp-host-crumbs').waitFor();
  assert.equal(await title.inputValue(), '旅行の計画');
  await page.locator('.wp-top .back-chat').waitFor();
  await until(async () => JSON.stringify((await read(local)).blocks).includes('日曜日'));
  assert.ok(!JSON.stringify(await read(remote)).includes('日曜日'));

  const localPage = 'pages/' + id;
  const remotePage = 'pages/host/' + remote.hostId + '/' + id;
  async function titleIs(value) {
    await page.waitForFunction(value => document.querySelector('.wp-title-input')?.value === value, value);
  }
  // Hold the response after B has handled the operation. Switch to A before delivering it.
  async function delayed(operation, open, leave) {
    const release = Promise.withResolvers();
    let waiting = false;
    const pattern = '**/_multi-host-http/**';
    await page.route(pattern, async route => {
      const input = route.request().postDataJSON();
      if (!input.path.startsWith('/workspace-data/' + operation + '?')) return route.continue();
      const response = await route.fetch();
      waiting = true;
      await release.promise;
      await route.fulfill({ response });
    });
    try {
      await open();
      await until(() => waiting);
      await leave();
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await title.inputValue(), '今週の予定');
    assert.ok((await field.innerText()).includes('日曜日'));
  }
  await route(localPage);
  await titleIs('今週の予定');
  await delayed('getPage', () => route(remotePage), async () => {
    await page.goBack();
    await titleIs('今週の予定');
  });
  await page.goForward();
  await titleIs('旅行の計画');
  await delayed('editBlocks', async () => {
    await field.click();
    await page.keyboard.insertText('出発時刻');
  }, async () => {
    // The second edit is queued behind the pending save. It will be sent after the PC switch.
    await page.keyboard.insertText('の確認');
    await choose('この PC');
    await tree('今週の予定').first().click();
    await titleIs('今週の予定');
  });
  await until(async () => JSON.stringify((await read(remote)).blocks).includes('出発時刻の確認'));
  assert.ok(!JSON.stringify(await read(local)).includes('出発時刻'));
  await title.fill('今週の目標');
  await route(remotePage);
  await titleIs('旅行の計画');
  await title.fill('旅行の日程');
  await page.goBack();
  await titleIs('今週の目標');
  await page.goForward();
  await titleIs('旅行の日程');
  await until(async () => (await read(remote)).title === '旅行の日程');
  assert.equal((await read(local)).title, '今週の目標');
  // A save failure must stay visible and retry on B even after leaving the page.
  await page.route('**/_multi-host-http/**', route => {
    if (route.request().postDataJSON().path.startsWith('/workspace-data/updatePage?')) return route.abort();
    return route.continue();
  });
  await title.fill('旅行の行程');
  await title.press('Tab');
  await page.locator('.wp-editor .wp-error').waitFor();
  await page.unrouteAll({ behavior: 'wait' });
  await route(localPage);
  await titleIs('今週の目標');
  await route(remotePage);
  await titleIs('旅行の行程');
  await page.locator('.wp-editor .wp-error button').click();
  await until(async () => (await read(remote)).title === '旅行の行程');
  assert.equal((await read(local)).title, '今週の目標');
  // Reopening a page must show the unsent body so that further typing cannot replace it with stale text.
  await page.route('**/_multi-host-http/**', route => {
    if (route.request().postDataJSON().path.startsWith('/workspace-data/editBlocks?')) return route.abort();
    return route.continue();
  });
  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('乗車券');
  await page.locator('.wp-editor .wp-error').waitFor();
  await page.unrouteAll({ behavior: 'wait' });
  await route(localPage);
  await titleIs('今週の目標');
  await route(remotePage);
  await titleIs('旅行の行程');
  await page.locator('.wp-editor .wp-error').waitFor();
  assert.ok((await field.innerText()).includes('乗車券'));
  await page.locator('.wp-editor .wp-error button').click();
  await until(async () => JSON.stringify((await read(remote)).blocks).includes('乗車券'));
  assert.ok(!JSON.stringify(await read(local)).includes('乗車券'));
  // A place notice does not interrupt typing or permit writes until the check completes.
  await saved();
  pauseCheck = true;
  notifyChange();
  await until(() => releaseCheck);
  const startCheck = proxy.calls.httpRemote.length;
  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('駅の出口');
  await page.locator('.wp-meta').getByText('送信待ち').waitFor();
  assert.equal(await field.evaluate(node => node.isContentEditable), true);
  assert.ok(await tree('旅行の行程').isVisible());
  assert.equal(await page.locator('.wp-offline, .wp-error').count(), 0);
  assert.equal(proxy.calls.httpRemote.slice(startCheck).filter(call => call.path.startsWith('/workspace-data/editBlocks?')).length, 0);
  pauseCheck = false;
  releaseCheck();
  await saved();
  assert.ok(JSON.stringify((await read(remote)).blocks).includes('駅の出口'));

  await checkPositions('.wp-blocks > .wp-block');

  // Leave an edit on B pending while selecting C for settings. All three PCs have the same page id.
  const third = fixture.remotes[1];
  {
    const localBefore = await read(local);
    const mark = proxy.mark();
    const start = proxy.calls.httpRemote.length;
    releaseCheck = undefined;
    pauseCheck = true;
    notifyChange();
    await until(() => releaseCheck);
    await field.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('改札前');
    await page.locator('.wp-meta').getByText('送信待ち').waitFor();

    const settings = page.locator('.settings-lane .settings-host');
    const settingsOn = async host => {
      await settings.filter({ hasText: host ? host.name : 'この PC' }).waitFor();
      assert.ok(page.url().endsWith('#pleiad/settings/' + (host ? 'host/' + host.hostId + '/' : '') + 'chat'));
    };
    await route('settings/chat');
    await settingsOn();
    await settings.click();
    await page.locator('.settings-host-menu input[value="' + third.hostId + '"]').click();
    await settingsOn(third);
    pauseCheck = false;
    releaseCheck();
    await until(async () => JSON.stringify((await read(remote)).blocks).includes('改札前'));

    const backToPage = async () => {
      await page.goBack();
      await settingsOn();
      await page.goBack();
      await titleIs('旅行の行程');
      assert.ok(page.url().endsWith('#pleiad/' + remotePage));
      assert.ok((await field.innerText()).includes('改札前'));
    };
    await backToPage();
    await page.goForward();
    await settingsOn();
    await page.goForward();
    await settingsOn(third);
    await backToPage();
    await field.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('に集合');
    await saved();
    assert.ok(JSON.stringify((await read(remote)).blocks).includes('改札前に集合'));
    assert.deepEqual(await read(local), localBefore);
    const pages = call => call.path.startsWith('/workspace-data/');
    assert.equal(proxy.since(mark).httpLocal.filter(pages).length, 0);
    const calls = proxy.calls.httpRemote.slice(start).filter(pages);
    assert.ok(calls.some(call => call.path.startsWith('/workspace-data/editBlocks?')));
    assert.ok(calls.every(call => call.hostId === remote.hostId));
  }

  // A title is still focused when the window goes away. No blur or explicit save.
  const other = await request(remote, 'createPage', { id: randomUUID(), title: '旅の持ち物' });
  await route('pages/host/' + remote.hostId + '/' + other.id);
  await titleIs('旅の持ち物');
  await title.fill('旅の持ち物リスト');
  await page.reload();
  await titleIs('旅の持ち物リスト');
  await until(async () => (await request(remote, 'getPage', { id: other.id })).title === '旅の持ち物リスト');
  await until(async () => await records('drafts') === 0);
  assert.equal((await request(remote, 'getPage', { id: other.id })).revision, other.revision + 1);
  await route(remotePage);
  await titleIs('旅行の行程');
  // Hold a save across a real socket disconnect, both before delivery and after the host committed it.
  async function interrupted(text, delivered, during, restart = false) {
    const before = await read(remote);
    const start = proxy.calls.httpRemote.length;
    const mark = proxy.mark();
    const release = Promise.withResolvers();
    let held = false;
    await page.route('**/_multi-host-http/**', async route => {
      if (!route.request().postDataJSON().path.startsWith('/workspace-data/editBlocks?')) return route.continue();
      if (delivered) await route.fetch();
      held = true;
      await release.promise;
      await route.abort();
    });
    try {
      await field.click();
      await page.keyboard.press('End');
      await page.keyboard.insertText(text);
      await until(() => held);
      await proxy.whileDisconnected(remote.hostId, async () => {
        await page.locator('.wp-host-crumbs .wp-offline').waitFor();
        release.resolve();
        await page.unrouteAll({ behavior: 'wait' });
        await page.locator('.wp-meta').getByText('つながり次第、保存します').waitFor();
        assert.ok((await field.innerText()).includes(text));
        assert.equal(await field.evaluate(node => node.isContentEditable), false);
        assert.equal(await title.count(), 0);
        assert.equal(await page.locator('.wp-end-add,.wp-block-handle,.wp-tree-add,.wp-tree-row[draggable=true]').count(), 0);
        for (const selector of ['.wp-search-entry', '.wp-trash-open', '.wp-new-row button']) {
          assert.ok(await page.locator(selector).first().isDisabled());
        }
        if (!delivered && !during) {
          // Leave the page and select the disconnected PC again, including an attachment already read.
          await choose(fixture.remotes[1].name);
          await tree('共同編集のメモ').waitFor();
          await choose(remote.name + ' · オフライン');
          await tree('旅行の行程').first().click();
          await page.locator('.wp-host-crumbs .wp-offline').waitFor();
          assert.ok((await field.innerText()).includes(text));
          await page.locator('.wp-blocks img').first().evaluate(image => image.decode());
        }
        if (restart) {
          assert.equal(await records('drafts'), 1);
          if (!delivered && !during) {
            // Another signed-in person in the same browser profile must not see B's offline copy.
            const root = url => url.pathname === '/';
            await page.route(root, async route => {
              const response = await route.fetch();
              const body = (await response.text()).replace('<head>', '<head><meta name="pleiad-person" content="second">');
              await route.fulfill({ response, body });
            });
            await page.reload();
            await page.locator('html[data-person="second"]').waitFor();
            await page.locator('#appAreaBodies .wp-empty [role=alert]').waitFor();
            assert.equal(await field.count(), 0);
            await page.waitForFunction(async () => (await indexedDB.databases()).some(item =>
              item.name === 'pleiad-person:second:pleiad-page-keep'));
            assert.equal(await tree('旅行の行程').count(), 0);
            await page.unroute(root);
          }
          await page.reload();
          await page.locator('.wp-host-crumbs .wp-offline').waitFor();
          await tree('旅行の行程').first().waitFor();
          assert.ok((await field.innerText()).includes(text));
          assert.equal(await field.evaluate(node => node.isContentEditable), false);
        }
        await during?.(before);
      });
      await titleIs('旅行の行程');
      if (during) await page.locator('.wp-editor .wp-error').waitFor();
      else await saved();
      assert.ok((await field.innerText()).includes(text));
      if (restart) await until(async () => await records('drafts') === (during ? 1 : 0));
      const after = await read(remote);
      assert.equal(after.revision, before.revision + 1);
      assert.equal(JSON.stringify(after.blocks).includes(text), !during);
      const writes = proxy.calls.httpRemote.slice(start).filter(call => call.path.startsWith('/workspace-data/editBlocks?'));
      assert.equal(writes.length, during ? 0 : 1);
      // A full application boot also reads the local workspace directory.
      assert.deepEqual(proxy.since(mark).httpLocal.filter(call => call.path.startsWith('/workspace-data/') &&
        !(restart && call.path === '/workspace-data/workspaces')), []);
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }
  }
  await saved();
  await interrupted('集合時刻', false, undefined, true);
  await interrupted('宿の場所', true, undefined, true);
  await interrupted('当日の連絡先', false, async before => {
    const blockId = before.blocks[0].attrs.blockId;
    await request(remote, 'editBlocks', { id, ifRevision: before.revision,
      edits: [{ type: 'text', blockId, path: [], segment: 0, at: 0, remove: 0, insert: '現地からの追記' }] });
  }, true);
  assert.ok((await page.locator('.wp-editor .wp-error').innerText()).includes('ほかの変更'));
  assert.ok(JSON.stringify((await read(remote)).blocks).includes('現地からの追記'));
  for (const bad of ['invalid', '', '%', 'z'.repeat(26)]) {
    await route('pages/host/' + bad + '/' + id);
    await page.locator('#appAreaBodies .wp-empty [role=alert]').waitFor();
    assert.equal(await page.locator('.wp-list').count(), 0);
  }

  // A third PC keeps its personal pages on Plus. Force a live edit, then a database notification.
  const mark = proxy.mark();
  await choose(third.name);
  await tree('共同編集のメモ').click();
  await until(() => plus.state.collab.sockets.size > 0);
  await field.click();
  await page.keyboard.insertText('計画');
  await until(() => plus.withStore(store => JSON.stringify(store.getPage({ id }).blocks).includes('計画')));
  await until(() => plus.state.collab.notices.length > 0);
  await tree('共同編集の表').click();
  await page.getByRole('button', { name: '新規行を末尾に追加' }).waitFor();
  await until(() => [...plus.state.collab.sockets].some(socket => socket.name.includes(databaseId)));
  const row = plus.withStore(store => store.createRow({ databaseId, title: '別の窓から追加' }));
  const { tenantId, workspaceId, collab } = plus.state;
  collab.notifyDatabase({ tenantId, workspaceId, databaseId }, { type: 'database_row', rowId: row.id, version: row.version });
  await page.getByRole('button', { name: '別の窓から追加を開く' }).waitFor();
  for (const op of ['pageSyncScope', 'pageSync', 'pageEvents', 'pagePresence', 'databaseEvents']) {
    assert.ok(proxy.calls.httpRemote.some(call => call.hostId === third.hostId && call.path.startsWith('/workspace-data/' + op + '?')), op);
  }
  assert.deepEqual(proxy.since(mark).httpLocal.filter(call => call.path.startsWith('/workspace-data/')).map(call => call.path.split('?')[0]), []);

  // Reconnect to a different destination while the title is still focused. The new host must not receive it.
  const moving = await request(remote, 'createPage', { id: randomUUID(), title: '移動前の題' });
  await route('pages/host/' + remote.hostId + '/' + moving.id);
  await titleIs('移動前の題');
  const beforeMove = proxy.calls.httpRemote.length;
  await title.fill('未送信の題');
  await proxy.whileDisconnected(remote.hostId, async () => {
    await page.locator('.wp-host-crumbs .wp-offline').waitFor();
    await page.locator('.wp-document .wp-title-field').filter({ hasText: '未送信の題' }).waitFor();
    changedPlace = true;
  });
  await page.locator('.wp-meta').getByText(/変更を保存できませんでした/).waitFor();
  assert.ok((await page.locator('.wp-document .wp-title-field').innerText()).includes('未送信の題'));
  assert.equal(proxy.calls.httpRemote.slice(beforeMove).filter(call => call.path.startsWith('/workspace-data/updatePage?')).length, 0);
  assert.equal((await request(remote, 'getPage', { id: moving.id })).title, '移動前の題');

  assert.equal(await records('drafts'), 2);
  await page.reload();
  await page.locator('html[data-agent-gate="off"]').waitFor();
  await page.locator('.wp-host-current').waitFor();
  await until(async () => await records('copies') === 0);
  assert.equal(await records('drafts'), 2);
  assert.equal(proxy.calls.httpRemote.slice(beforeMove).filter(call => call.path.startsWith('/workspace-data/updatePage?')).length, 0);

  // Re-open B with a conversation-only connection. The relay's permission checks have separate server tests.
  conversationOnly = true;
  const previous = proxy.calls.httpRemote.length;
  await page.reload();
  await page.locator('html[data-agent-gate="off"]').waitFor();
  await route('chats/' + remote.hostId + '/' + conversation.id);
  await page.locator('#thread a[href*="' + id + '"]').last().click();
  await page.locator('.present-preview-dialog').getByText(/出発時刻の確認/).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#facePages').click();
  await picker.click();
  await page.locator('.wp-host-menu').getByText(third.name).waitFor();
  assert.equal(await page.locator('.wp-host-menu').getByText(remote.name).count(), 0);
  await page.keyboard.press('Escape');
  await route(remotePage);
  await page.locator('#appAreaBodies .wp-empty [role=alert]').waitFor();
  assert.equal(proxy.calls.httpRemote.slice(previous).filter(call =>
    call.hostId === remote.hostId && call.path.startsWith('/workspace-data/')).length, 0);
} finally {
  await browser?.close();
  await fixture.close();
}
