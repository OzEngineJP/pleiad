import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { makeRoot, openPage, startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'sidebar-scroll-offset', viewport: { width: 1200, height: 560 } });
// 次の描画の後まで待つ（scroll の知らせや virtualizer の測り直しを流す）
const frames = (page, count = 2) => page.evaluate(n => new Promise(resolve => {
  const step = () => (n-- <= 0 ? resolve() : requestAnimationFrame(step));
  step();
}), count);

try {
  const { page, client } = rig;
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  for (let i = 0; i < 40; i++) {
    await makeRoot(rig, 'echo:chat ' + i);
    await invoke('channels.create', { name: 'channel ' + i, cwd: rig.work });
  }
  await openPage(rig);
  const groups = page.locator('#groups');
  const chats = page.locator('#faceChats');
  const channels = page.locator('#faceChannels');
  const scrollTop = () => groups.evaluate(node => node.scrollTop);
  const maxScroll = () => groups.evaluate(node => node.scrollHeight - node.clientHeight);
  // Scroll like a person: half a window at a time, so rows get measured on the way
  // down. Jumping straight to the bottom leaves the rows above as estimates, and
  // the virtualizer total then underestimates the real content.
  const scrollToBottom = async () => {
    for (let guard = 0; guard < 80; guard++) {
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
  const atBottomOfWindow = () => page.waitForFunction(() => {
    const node = document.querySelector('#groups');
    return node.scrollTop > 600 && node.firstElementChild.matches('.side-window-spacer');
  });

  // 保存位置が 0 の面へ戻ると、先頭の行が見える（spacer を先頭に残さない）
  const firstChatIndex = await groups.locator('.side-chat-row').first().getAttribute('data-index');
  assert.ok(firstChatIndex);
  await channels.click();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await scrollToBottom();
  await atBottomOfWindow();
  // Reproduce a face switch that resets the browser's offset without informing the virtualizer.
  await groups.evaluate(node => {
    const stop = event => { if (event.target === node) event.stopImmediatePropagation(); };
    document.addEventListener('scroll', stop, { capture: true });
    window.stopSuppressingScroll = () => document.removeEventListener('scroll', stop, { capture: true });
  });
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.waitForFunction(index => {
    const node = document.querySelector('#groups');
    const first = node.querySelector('.side-chat-row');
    return node.scrollTop === 0 && first?.dataset.index === index && !node.firstElementChild.matches('.side-window-spacer');
  }, firstChatIndex, { timeout: 5000 });
  await groups.evaluate(() => window.stopSuppressingScroll?.());
  console.log('Returning to Chats restores the first row without a leading spacer.');

  // 1. 行数が変わらないまま下端までスクロールし、面を切り替えて戻しても位置は変わらない
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await scrollToBottom();
  await atBottomOfWindow();
  await frames(page);
  // 選択行を見せるだけでは下端に届かないよう、末尾から4行目を選ぶ。
  const channel = groups.locator('.thread-channel .chsec-head').nth(-4);
  await channel.click();
  await channel.and(groups.locator('.sel')).waitFor();
  await scrollToBottom();
  await frames(page);
  assert.ok(await channel.evaluate(row => {
    const list = row.closest('#groups').getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return rect.top >= list.top && rect.bottom < list.bottom;
  }), 'the selected channel must be visible above the bottom edge');
  const channelsBottom = await scrollTop();
  assert.ok(channelsBottom > 600, `the list must really be at the bottom (${channelsBottom})`);
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await frames(page);
  assert.equal(await scrollTop(), channelsBottom, 'a bottom position must survive a face round trip');
  console.log('1. Bottom position survives a face round trip.');

  // 2. 面を離れている間に一覧が短くなったときだけ、新しい下端へ詰まる（先頭に大きな空白を残さない）
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await scrollToBottom();
  await atBottomOfWindow();
  await frames(page);
  const chatsBottom = await scrollTop();
  await channels.click();
  await page.locator('#faceChannels[aria-pressed="true"]').waitFor();
  await page.fill('#q', '3');
  await page.waitForFunction(() => document.querySelectorAll('#groups .side-search-result').length > 0);
  // 手元の候補に続いて本文検索の結果が増える。件数の読み上げが確定してから面を戻す。
  await page.waitForFunction(() => document.querySelector('#resLive')?.textContent.trim());
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#groups .side-search-result').length > 0);
  await frames(page);
  const shrunkMax = await maxScroll();
  const shrunkTop = await scrollTop();
  assert.ok(chatsBottom > shrunkMax + 100, `the list must really shrink (${chatsBottom} -> ${shrunkMax})`);
  assert.ok(shrunkMax > 100, `the filtered list must still scroll (${shrunkMax})`);
  assert.ok(shrunkTop <= shrunkMax + 1, `the clamped position must not pass the browser bottom (${shrunkTop} vs ${shrunkMax})`);
  assert.ok(shrunkTop < chatsBottom - 100, `the saved position must be clamped down (${shrunkTop} vs ${chatsBottom})`);
  assert.ok(shrunkMax - shrunkTop < 400, `the estimate clamp must stay near the browser bottom (${shrunkTop} vs ${shrunkMax})`);
  const spacer = await groups.evaluate(node => node.firstElementChild?.matches('.side-window-spacer')
    ? node.firstElementChild.getBoundingClientRect().height : 0);
  assert.ok(spacer <= shrunkTop + 1, `the window must not be left behind the position (${spacer} vs ${shrunkTop})`);
  console.log(`2. A shorter list clamps to the new bottom (${shrunkTop}/${shrunkMax}).`);

  assert.deepEqual(rig.pageErrors, []);
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
