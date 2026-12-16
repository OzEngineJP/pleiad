import assert from 'node:assert/strict';
import { startRig, openPage, makeRoot, delegateChild } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'stage5-browser-acceptance' });
try {
  const { page, client } = rig;
  const searchText = 'React 履歴の検証語';
  const session = await makeRoot(rig, 'echo:' + searchText);
  await openPage(rig);
  const search = page.locator('#q');
  await search.fill(searchText);
  const excerpt = page.locator(`#groups .res[data-session="${session}"] .snip`);
  await excerpt.waitFor({ timeout: 20_000 });
  assert.ok(await excerpt.locator('mark.searchhit').count());
  await excerpt.click();
  await page.locator('#thread .m.ai .body').filter({ hasText: searchText }).waitFor();
  console.log('PASS Search body excerpt opens its source conversation and message');

  await search.fill('');
  await search.focus();
  const recent = page.locator('#recentPop');
  await recent.getByRole('option', { name: searchText }).waitFor();
  await search.press('ArrowDown');
  await search.press('Enter');
  await recent.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), searchText);
  console.log('PASS Recent searches reopen via the keyboard');

  const notificationText = 'React 通知の遷移先';
  const notificationSession = await makeRoot(rig, 'echo:' + notificationText);
  const invoke = async (op, args = {}) => {
    const response = await client.cmd('invoke', { op, args });
    return response.result ?? response;
  };
  const { items } = await invoke('notifications.list', {});
  const notice = items.find(item => item.target?.sessionId === notificationSession && item.unread);
  assert.ok(notice, 'new completion notice is unread');
  assert.equal(await page.locator('#notifBell').count(), 0, 'there is no bell (notifications are a rail screen)');
  const bell = page.locator('#faceNotifications');
  await bell.click();
  await page.locator(`.nlist [data-n="${notice.id}"].unread`).click();
  await page.locator('#thread .m.ai .body').filter({ hasText: notificationText }).waitFor();
  const afterward = await invoke('notifications.list', {});
  assert.equal(afterward.items.find(item => item.id === notice.id)?.unread, false);
  console.log('PASS Unread completion opens its target and is marked read');

  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(350);
  if (!(await bell.isVisible())) await page.locator('#openSidebar').click();
  await bell.click();
  const list = page.locator('#sidebar .nlist');
  await list.waitFor();
  await page.waitForFunction(() => {
    const box = document.querySelector('#sidebar')?.getBoundingClientRect();
    return box && box.x > -1 && box.right <= 361;
  });
  const button = page.locator('#sidebar .nseg').getByRole('button', { name: 'すべて', exact: true });
  assert.equal(await button.isVisible(), true);
  await page.locator('#faceChats').click();
  await list.waitFor({ state: 'hidden' });
  console.log('PASS At 360px the notifications screen fits the drawer, filters are visible, and the chats tab leaves it');

  const threadSearch = page.locator('dialog.toc-sheet-dialog[open]');
  const shortcut = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta+f' : 'Control+f';
  const closeSidebar = page.locator('#closeSidebar');
  const origin = page.locator('#openSidebar');
  if (await origin.getAttribute('aria-expanded') === 'true') await closeSidebar.click();
  await origin.waitFor();
  await page.waitForFunction(() => !document.getElementById('openSidebar')?.closest('[inert]'));
  await origin.focus();
  assert.equal(await origin.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press(shortcut);
  await threadSearch.waitFor();
  await threadSearch.locator('input').first().fill(notificationText);
  await threadSearch.locator('.toc-row').filter({ hasText: notificationText }).first().waitFor();
  await page.keyboard.press('Escape');
  await threadSearch.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'openSidebar');
  await page.keyboard.press(shortcut);
  await threadSearch.waitFor();
  await page.mouse.click(180, 30);
  await threadSearch.waitFor({ state: 'hidden' });
  console.log('PASS At 360px conversation search opens from the shortcut and closes with Escape or the backdrop');

  const { taskId } = await delegateChild(rig, notificationSession, { title: 'Nested search', task: 'echo:Open nested search' });
  await page.locator(`.tc-delegate[data-task-id="${taskId}"] .tc-go`).click();
  const work = page.locator('#workDialog[open]');
  await work.waitFor();
  await page.waitForFunction(() => Boolean(document.getElementById('workBody')?.dataset.sessionId));
  await page.keyboard.press(shortcut);
  await threadSearch.waitFor();
  await page.keyboard.press('Escape');
  await threadSearch.waitFor({ state: 'hidden' });
  assert.equal(await work.isVisible(), true);
  console.log('PASS Escape closes nested conversation search while keeping the work dialog open');
  assert.deepEqual(rig.pageErrors, []);
} finally {
  await rig.close();
}
