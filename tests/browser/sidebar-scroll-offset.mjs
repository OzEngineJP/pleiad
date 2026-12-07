import assert from 'node:assert/strict';
import { makeRoot, openPage, startRig } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'sidebar-scroll-offset', viewport: { width: 1200, height: 560 } });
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
  const firstChatIndex = await groups.locator('.side-chat-row').first().getAttribute('data-index');
  assert.ok(firstChatIndex);
  const selectedIndex = await groups.locator('.side-chat-row.sel').first().getAttribute('data-index');
  assert.ok(selectedIndex, 'the current chat row is painted at the top');
  // スクロールの知らせを止める（面の切り替えでブラウザーが位置を変えても virtualizer に届かない、を再現する）
  const holdScrollEvents = () => groups.evaluate(node => {
    window.__holdSideScroll = event => { if (event.target === node) event.stopImmediatePropagation(); };
    document.addEventListener('scroll', window.__holdSideScroll, { capture: true });
  });
  const releaseScrollEvents = () => groups.evaluate(() => {
    document.removeEventListener('scroll', window.__holdSideScroll, { capture: true });
  });

  // ---- 1: 保存位置 0 へ戻る
  await channels.click();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await groups.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => {
    const node = document.querySelector('#groups');
    return node.scrollTop > 600 && node.firstElementChild.matches('.side-window-spacer');
  });
  await holdScrollEvents();
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.waitForFunction(index => {
    const node = document.querySelector('#groups');
    const first = node.querySelector('.side-chat-row');
    return node.scrollTop === 0 && first?.dataset.index === index && !node.firstElementChild.matches('.side-window-spacer');
  }, firstChatIndex, { timeout: 5000 });
  await releaseScrollEvents();

  // ---- 2: 戻ったときに reveal が選択行まで動かした位置を、古い保存位置で上書きしない
  await groups.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => {
    const node = document.querySelector('#groups');
    const first = node.querySelector('.side-chat-row');
    return node.scrollTop > 600 && first && Number(first.dataset.index) > 10;
  });
  assert.equal(await groups.locator(`.side-chat-row[data-index="${selectedIndex}"]`).count(), 0,
    'the selected row is out of the window before switching');
  // reveal が DOM を動かしても virtualizer には知らせない
  await holdScrollEvents();
  await channels.click();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.waitForFunction(index => !!document.querySelector(`#groups .side-chat-row[data-index="${index}"]`),
    selectedIndex, { timeout: 5000 });
  await releaseScrollEvents();
  assert.deepEqual(rig.pageErrors, []);
  console.log('Returning to Chats restores the first row without a leading spacer, and reveal is not overwritten by the saved offset.');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}