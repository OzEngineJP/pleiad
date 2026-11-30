// node tests/browser/channels-post-menu.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// Channels の流れとスレッドで、投稿の右クリックメニューに項目のアイコンが描かれ、
// メニューの外を押す・Esc で閉じることを実ブラウザーで確かめる。
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const menuSelector = '.pop.menu.shared-popover';

const rig = await startRig({ tag: 'channels-post-menu' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Post menu' });
  const root = await invoke('channels.post', { channelId: channel.id, text: 'Thread root for the menu' });
  await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: 'A reply in the thread' });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const page = rig.page;
  const menu = page.locator(menuSelector);

  async function rows() {
    return page.evaluate((selector) => [...document.querySelectorAll(selector + ' .li')].map((li) => ({
      label: li.textContent.trim(),
      icon: li.querySelector('svg.i path') ? li.querySelector('svg.i').getBoundingClientRect().width : 0,
    })), menuSelector);
  }
  async function check(screen, post) {
    await post.waitFor();
    // 押した位置は投稿の本文。ここは右クリックの前にフォーカスを持つ投稿そのもの
    await post.click({ button: 'right', position: { x: 80, y: 20 } });
    await menu.waitFor();
    const shown = await rows();
    assert.ok(shown.length >= 2, `${screen}: the menu has rows`);
    for (const row of shown) assert.ok(row.icon > 0, `${screen}: "${row.label}" draws its icon`);

    // メニューの外（メニューの左、同じ投稿の上）を押すと閉じる。メニューは押した位置から右下に開く
    await post.click({ position: { x: 10, y: 20 } });
    await menu.waitFor({ state: 'detached' });
    // 空白を押しても閉じる
    await post.click({ button: 'right', position: { x: 80, y: 20 } });
    await menu.waitFor();
    await page.mouse.click(5, 5);
    await menu.waitFor({ state: 'detached' });
    // Esc で閉じる
    await post.click({ button: 'right', position: { x: 80, y: 20 } });
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    console.log(`${screen}: ${shown.map((row) => row.label).join(' / ')}`);
  }

  await page.goto(rig.url + feedHash);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await check('feed', page.locator('#chFeed [data-post-id="' + root.id + '"]'));
  await page.goto(rig.url + feedHash + '/' + encodeURIComponent(root.id));
  await check('thread', page.locator('#chThread [data-post-id]').first());
  assert.deepEqual(rig.pageErrors, []);
} finally { await rig.close(); }
