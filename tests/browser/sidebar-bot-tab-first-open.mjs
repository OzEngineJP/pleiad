import assert from 'node:assert/strict';
import { makeRoot, openPage, startRig } from '../lib/child-modal-rig.mjs';

// チャットの長い一覧を下までスクロールしてから、初めて bot タブを開く。
// 短い bot の一覧が、チャットの面の古い位置を引き継いで「上だけ空く」ことがない、を確かめる。
const rig = await startRig({ tag: 'sidebar-bot-tab-first-open', viewport: { width: 1280, height: 720 } });
const frames = (page, count = 2) => page.evaluate(n => new Promise(resolve => {
  const step = () => (n-- <= 0 ? resolve() : requestAnimationFrame(step));
  step();
}), count);

try {
  const { page, client } = rig;
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  for (let i = 0; i < 60; i++) await makeRoot(rig, 'echo:chat ' + i);
  for (let i = 0; i < Number(process.env.CHANNELS ?? 3); i++) await invoke('channels.create', { name: 'channel ' + i, cwd: rig.work });
  await openPage(rig);
  const groups = page.locator('#groups');
  const chats = page.locator('#faceChats');
  const channels = page.locator('#faceChannels');
  const scrollToBottom = async () => {
    for (let guard = 0; guard < 120; guard++) {
      const atEnd = await groups.evaluate(node => {
        const max = node.scrollHeight - node.clientHeight;
        if (node.scrollTop >= max - 1) { node.scrollTop = max; return true; }
        node.scrollTop = Math.min(max, node.scrollTop + node.clientHeight / 2);
        return false;
      });
      if (atEnd) break;
      await frames(page, 2);
    }
  };
  // 先頭の行（チャンネルの見出し）が描かれ、手前に空きの spacer が残っていない
  const expectTopRows = async label => {
    await frames(page, 3);
    const state = await groups.evaluate(node => {
      const head = node.querySelector('.chsec-head');
      const spacer = node.firstElementChild?.matches('.side-window-spacer')
        ? node.firstElementChild.getBoundingClientRect().height : 0;
      return {
        scrollTop: node.scrollTop, spacer, hasHead: Boolean(head),
        headTop: head ? head.getBoundingClientRect().top - node.getBoundingClientRect().top : null,
        rows: node.querySelectorAll('.row, .chsec-head').length,
      };
    });
    assert.ok(state.hasHead, `${label}: the first channel rows must be painted (${JSON.stringify(state)})`);
    assert.ok(state.spacer < 1, `${label}: no leading spacer (${JSON.stringify(state)})`);
    assert.ok(state.headTop >= 0 && state.headTop < 200, `${label}: the head must be at the top (${JSON.stringify(state)})`);
    return state;
  };

  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await scrollToBottom();
  await frames(page);
  assert.ok(await groups.evaluate(node => node.scrollTop) > 600, 'the chat list must really be scrolled down');

  // 1. 初めて開く bot タブ
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  // 撮影用（SHOT_DIR を渡したときだけ。前後の画面の比較に使う）
  if (process.env.SHOT_DIR) {
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await frames(page, 3);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/${process.env.SHOT_PREFIX ?? 'shot'}-${scheme}.png` });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await expectTopRows('first open');
  console.log('1. First open of the bot tab paints its first rows.');

  // 2. チャットへ戻ってまた bot タブ
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await scrollToBottom();
  await frames(page);
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await expectTopRows('second open');
  console.log('2. Returning to the bot tab keeps its first rows painted.');

  // 3. 面の切り替えでブラウザーが位置を詰めても scroll の知らせが来ない場合でも、先頭の行が描かれる
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await scrollToBottom();
  await frames(page);
  await groups.evaluate(node => {
    const stop = event => { if (event.target === node) event.stopImmediatePropagation(); };
    document.addEventListener('scroll', stop, { capture: true });
    window.stopSuppressingScroll = () => document.removeEventListener('scroll', stop, { capture: true });
  });
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await frames(page, 30);   // tanstack の「スクロール終了」の遅れた知らせ（150ms）が届いた後で確かめる
  if (process.env.SHOT_DIR) {
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${process.env.SHOT_PREFIX ?? 'shot'}-quick-switch-light.png` });
  }
  await expectTopRows('without scroll events');
  await groups.evaluate(() => window.stopSuppressingScroll?.());
  console.log('3. The bot tab paints its first rows even when scroll events are lost.');

  // 4. 下までスクロールした直後（virtualizer の「スクロール終了」の遅れた知らせが届く前）に bot タブへ切り替える
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await scrollToBottom();
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await frames(page, 30);
  await expectTopRows('right after scrolling');
  console.log('4. Switching right after scrolling does not bring the stale position over.');

  assert.deepEqual(rig.pageErrors, []);
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
