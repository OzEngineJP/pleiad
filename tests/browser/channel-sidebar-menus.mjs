import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { makeRoot, startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'channel-sidebar-menus' });
try {
  const { page } = rig;
  page.setDefaultTimeout(8000);
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  const screenshots = process.env.PLEIAD_CHANNEL_MENU_SCREENSHOTS;
  const capture = name => screenshots && page.screenshot({ path: path.join(screenshots, `channel-menu-${name}.png`) });
  const menu = page.locator('.shared-popover[role=menu]:not(.shared-menu-child)');
  const labels = () => menu.locator('.li .lbl').allTextContents();
  const item = label => menu.getByText(label, { exact: true });
  const row = key => page.locator(`[data-key="${key}"][role="treeitem"]`);
  const openDots = async (parent) => {
    await parent.hover();
    await parent.locator('.row-more').first().click();
  };
  const closeMenu = () => page.keyboard.press('Escape');
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const chatId = await makeRoot(rig);
  const bot = await invoke('bots.create', { name: 'MenuBot', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'メニュー確認', purpose: '動作確認用', cwd: rig.work, members: [bot.id] });
  const mark = rig.client.mark();
  const post = await invoke('channels.post', { channelId: channel.id, text: 'echo:メニュー確認', to: bot.id });
  const botTurn = await rig.client.waitFor(event => event.type === 'turnEnd' && event.sessionId !== chatId, { from: mark, ms: 30_000 });
  const draftKey = `th:${channel.id}:${post.id}`;
  assert.equal((await invoke('drafts.save', { key: draftKey, text: '削除対象の下書き' })).saved, true);
  await invoke('todos.add', { sessionId: botTurn.sessionId, items: [{ text: '削除対象の ToDo' }] });
  await invoke('todos.add', { sessionId: chatId, items: [{ text: '残す ToDo' }] });
  const channelRow = row(`c:${channel.id}`);
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  const feed = page.locator('#chFeed');
  await feed.getByText('echo:メニュー確認', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#channelsView .top .ch-more').count(), 0);
  await capture('B');

  await openDots(channelRow);
  await item('チャンネルの設定').waitFor();
  // スレッドはサイドバーに出さない。チャンネルの ⋮ は設定とアーカイブだけ（状態はチャンネルの中で扱う）
  const channelLabels = ['チャンネルの設定', 'アーカイブ'];
  assert.deepEqual(await labels(), channelLabels);
  assert.equal(await page.locator(`[data-key^="s:thread:${channel.id}:"]`).count(), 0);
  await capture('A');
  await item('チャンネルの設定').click();
  const settings = page.locator('.ch-settings[open]');
  await settings.waitFor();
  assert.equal(await settings.getByText('アーカイブ', { exact: true }).count(), 0);
  await settings.locator('.cs-memo').fill('チャンネルのメモ');
  await settings.getByRole('button', { name: '保存' }).click();
  await settings.waitFor({ state: 'hidden' });
  assert.equal((await invoke('channels.get', { channelId: channel.id })).memo, 'チャンネルのメモ');
  await channelRow.click({ button: 'right' });
  await item('チャンネルの設定').waitFor();
  assert.deepEqual(await labels(), channelLabels);
  await closeMenu();

  await openDots(channelRow);
  await item('アーカイブ').click();
  const archivedGroup = page.getByText('アーカイブ済みのチャンネル', { exact: true });
  await archivedGroup.waitFor();
  assert.ok((await invoke('channels.get', { channelId: channel.id })).archivedAt);
  if (!(await channelRow.isVisible())) await archivedGroup.click();
  await openDots(channelRow);
  await item('アーカイブを解除').click();
  await archivedGroup.waitFor({ state: 'hidden' });
  assert.ok(!(await invoke('channels.get', { channelId: channel.id })).archivedAt);
  await openDots(channelRow);
  await item('アーカイブ').click();
  await archivedGroup.waitFor();
  if (!(await channelRow.isVisible())) await archivedGroup.click();

  const archivedLabels = ['チャンネルの設定', 'アーカイブを解除', 'チャンネルを削除'];
  await openDots(channelRow);
  await item('チャンネルを削除').waitFor();
  assert.deepEqual(await labels(), archivedLabels);
  await capture('archived-delete-menu');
  await item('チャンネルを削除').click();
  const deletion = page.getByRole('dialog', { name: 'チャンネル「メニュー確認」を削除' });
  await deletion.waitFor();
  assert.match(await deletion.innerText(), /元に戻せません。.*チャンネル、投稿、スレッド、その会話/s);
  await capture('delete-confirmation');
  await page.keyboard.press('Escape');   // 共通の ConfirmDialog は × と Esc で閉じる（「やめる」のボタンは無い）
  await deletion.waitFor({ state: 'hidden' });
  assert.ok((await invoke('channels.get', { channelId: channel.id })).archivedAt);
  await channelRow.click({ button: 'right' });
  await item('チャンネルを削除').waitFor();
  assert.deepEqual(await labels(), archivedLabels);
  await item('チャンネルを削除').click();
  await deletion.getByRole('button', { name: '削除する' }).click();
  await deletion.waitFor({ state: 'hidden' });
  await channelRow.waitFor({ state: 'detached' });
  await assert.rejects(invoke('channels.get', { channelId: channel.id }));
  await assert.rejects(fs.stat(path.join(rig.base, 'data', 'channels', `${channel.id}.jsonl`)), { code: 'ENOENT' });
  await assert.rejects(invoke('sessions.get', { sessionId: botTurn.sessionId }));
  assert.equal(await invoke('drafts.load', { key: draftKey }), null);
  assert.equal((await invoke('drafts.save', { key: draftKey, text: '削除後に届いた下書き' })).saved, false);
  assert.deepEqual((await invoke('todos.list', { sessionId: botTurn.sessionId })).items, []);
  assert.deepEqual((await invoke('todos.list', { sessionId: chatId })).items.map(item => item.text), ['残す ToDo']);
  assert.equal((await invoke('sessions.get', { sessionId: chatId })).id, chatId);

  await openDots(row(`b:${bot.id}`));
  // bot の ⋮: DM を開く・bot の設定・（区切り）・bot を削除…。どの項目にも絵が付く。DM の設定（メモ・通知）は無い
  await item('bot の設定').waitFor();
  assert.deepEqual(await labels(), ['DM を開く', 'bot の設定', 'bot を削除…']);
  assert.equal(await menu.locator('.li svg.i').count(), 3);
  await item('bot の設定').click();
  await page.waitForSelector('#botView:not([hidden])');
  assert.equal(await page.locator('.ch-settings[open]').count(), 0);
  // DM にはメモ・通知を書けない（画面には出さず、サーバーも断る）
  await assert.rejects(invoke('channels.update', { channelId: bot.dmChannelId, memo: 'ダイレクトメッセージのメモ' }));
  await assert.rejects(invoke('channels.update', { channelId: bot.dmChannelId, notify: false }));
  assert.equal((await invoke('channels.get', { channelId: bot.dmChannelId })).memo ?? '', '');
  await page.locator('#faceChats').click();
  await openDots(row(`s:${chatId}`));
  await item('状態を変更').waitFor();
  assert.deepEqual(rig.pageErrors, []);
  console.log('Channel settings, archive/restore, permanent deletion, bot menu without DM settings, sidebar menu parity, and Chat status menu passed.');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
