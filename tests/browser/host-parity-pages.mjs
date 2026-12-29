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
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  await page.locator('#facePages').click();
  const picker = page.locator('.wp-host-current');
  const title = page.getByRole('textbox', { name: 'ページの題' });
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
  for (const bad of ['invalid', '', '%', 'z'.repeat(26)]) {
    await route('pages/host/' + bad + '/' + id);
    await page.locator('#appAreaBodies .wp-empty [role=alert]').waitFor();
    assert.equal(await page.locator('.wp-list').count(), 0);
  }

  // A third PC keeps its personal pages on Plus. Force a live edit, then a database notification.
  const third = fixture.remotes[1];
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

  // Re-open B with a conversation-only connection. The relay's permission checks have separate server tests.
  await page.routeWebSocket(url => url.searchParams.get('token') === remote.server.token, socket => {
    const server = socket.connectToServer();
    server.onMessage(message => {
      if (typeof message === 'string') {
        const frame = JSON.parse(message);
        if (frame.kind === 'ready') return socket.send(JSON.stringify({ ...frame, browserAccess: 'conversation' }));
      }
      socket.send(message);
    });
  });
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
