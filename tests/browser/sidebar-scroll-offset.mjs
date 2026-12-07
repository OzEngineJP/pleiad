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
  await channels.click();
  await groups.locator('.chsec-head[data-key^="c:"]').first().waitFor();
  await groups.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => {
    const node = document.querySelector('#groups');
    return node.scrollTop > 600 && node.firstElementChild.matches('.side-window-spacer');
  });
  // Reproduce a face switch that resets the browser's offset without informing the virtualizer.
  await groups.evaluate(node => {
    document.addEventListener('scroll', event => {
      if (event.target === node) event.stopImmediatePropagation();
    }, { capture: true });
  });
  await chats.click();
  await page.locator('#faceChats[aria-pressed="true"]').waitFor();
  await page.waitForFunction(index => {
    const node = document.querySelector('#groups');
    const first = node.querySelector('.side-chat-row');
    return node.scrollTop === 0 && first?.dataset.index === index && !node.firstElementChild.matches('.side-window-spacer');
  }, firstChatIndex, { timeout: 5000 });
  assert.deepEqual(rig.pageErrors, []);
  console.log('Returning to Chats restores the first row without a leading spacer.');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
