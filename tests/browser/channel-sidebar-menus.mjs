import assert from 'node:assert/strict';
import path from 'node:path';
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
  const post = await invoke('channels.post', { channelId: channel.id, text: 'echo:メニュー確認', to: bot.id });
  const channelRow = row(`c:${channel.id}`);
  const threadRow = row(`s:thread:${channel.id}:${post.id}`);
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  const feed = page.locator('#chFeed');
  await feed.getByText('echo:メニュー確認', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#channelsView .top .ch-more').count(), 0);
  await capture('B');

  await openDots(channelRow);
  await item('チャンネルの設定').waitFor();
  const channelLabels = ['チャンネルの設定', 'アーカイブ', 'フォルダーを作る'];
  assert.deepEqual(await labels(), channelLabels);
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
  await item('フォルダーを作る').click();
  const folderInput = page.locator('.shared-menu-child input');
  await folderInput.fill('確認用フォルダー');
  await folderInput.press('Enter');
  await page.getByText('確認用フォルダー', { exact: true }).first().waitFor();

  await openDots(threadRow);
  await item('作業ディレクトリをコピー').waitFor();
  const threadLabels = ['移動', '作業ディレクトリをコピー', 'セッション ID をコピー'];
  assert.deepEqual(await labels(), threadLabels);
  const pathHint = menu.locator('.shared-menu-path');
  assert.equal(await pathHint.getAttribute('title'), rig.work);
  assert.ok(await pathHint.evaluate(node => node.scrollWidth > node.clientWidth));
  assert.ok((await menu.boundingBox()).width < 350);
  await capture('C');
  await closeMenu();
  await threadRow.click({ button: 'right' });
  await item('セッション ID をコピー').waitFor();
  assert.deepEqual(await labels(), threadLabels);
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

  await openDots(row(`b:${bot.id}`));
  await item('ダイレクトメッセージの設定').click();
  await settings.waitFor();
  await settings.locator('.cs-memo').fill('ダイレクトメッセージのメモ');
  await settings.getByRole('button', { name: '保存' }).click();
  await settings.waitFor({ state: 'hidden' });
  assert.equal((await invoke('channels.get', { channelId: bot.dmChannelId })).memo, 'ダイレクトメッセージのメモ');
  await page.locator('#faceChats').click();
  await openDots(row(`s:${chatId}`));
  await item('状態を変更').waitFor();
  assert.deepEqual(rig.pageErrors, []);
  console.log('Channel settings, folder creation, archive/restore, DM settings, sidebar menu parity, and Chat status menu passed.');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
