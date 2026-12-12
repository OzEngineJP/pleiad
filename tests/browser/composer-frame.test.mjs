import { startRig, makeRoot, delegateChild, openPage, openChildModal } from '../lib/child-modal-rig.mjs';
import { MENU_PATH, MORE_PATH, WAND_PATH } from '../../web/icons.mjs';
import { beforeAll, beforeEach, afterAll, test, expect } from 'vitest';

let rig, parent;
beforeAll(async () => {
  rig = await startRig({ tag: 'composer-frame' });
  rig.page.setDefaultTimeout(8000);
  await rig.client.cmd('setPref', { key: 'composer.suggestions', value: true });
  parent = await makeRoot(rig);
}, 60000);

beforeEach(async () => {
  await rig.page.setViewportSize({ width: 1280, height: 800 });
  await openPage({ ...rig, url: rig.url + '#pleiad/chats/' + parent });
  await rig.page.waitForSelector('.m.user');
}, 60000);

afterAll(async () => { await rig?.close(); }, 30000);

test('感嘆符の手入力でシェルを開き、解除後は候補と送信履歴を使える', async () => {
  const { page } = rig;
  const prompt = page.locator('#prompt');
  await prompt.click();
  await prompt.evaluate(node => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '!');
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await page.waitForFunction(() => document.querySelector('#prompt').value === '!');
  expect(await page.locator('#shellHead').isVisible()).toBe(false);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('!');
  await page.waitForSelector('#shellHead');
  await page.keyboard.press('Backspace');
  await page.waitForSelector('#shellHead', { state: 'hidden' });
  const text = 'echo:完了 suggest:確認して';
  await page.keyboard.insertText(text);
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.composer-ghost.on');
  expect(await page.locator('.composer-ghost.on .cg-text').textContent()).toBe('確認して');
  await page.keyboard.press('ArrowUp');
  await page.waitForSelector('.recall-row.on');
  expect(await prompt.evaluate(node => node.value)).toBe(text);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.composer-ghost.on');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.composer-ghost.on', { state: 'hidden' });
}, 25000);

test('会話の目次をボタンで開き、ショートカットで切り替える', async () => {
  const { page } = rig;
  const toc = page.locator('#tocEntry');
  await toc.click();
  await page.waitForSelector('#tocEntry[aria-expanded="true"]');
  expect(await page.locator('#filePreview').isVisible()).toBe(true);
  expect(await toc.boundingBox()).toMatchObject({ width: 30, height: 30 });
  await toc.click();
  await page.waitForSelector('#tocEntry[aria-expanded="false"]');
  await page.keyboard.press('Control+f');
  await page.waitForSelector('#tocEntry[aria-expanded="true"]');
  await toc.click();
}, 20000);

test('作業一覧を閉じて会話の幅を保ち、再度開いてから閉じるアイコンで戻れる', async () => {
  const { page } = rig;
  const { taskId } = await delegateChild(rig, parent, { title: '子の作業', task: 'echo:完了' });
  await openChildModal(rig, parent, taskId);
  await page.setViewportSize({ width: 900, height: 800 });
  await page.locator('#workCloseList').click();
  await page.waitForFunction(() => document.querySelector('#workSide').offsetWidth === 52);
  expect((await page.locator('.work-detail').boundingBox()).width).toBeGreaterThanOrEqual(360);
  await page.keyboard.press('Control+b');
  await page.waitForFunction(() => document.querySelector('#workSide').offsetWidth === 320);
  await page.locator('#workDialog header [data-close] svg path').dispatchEvent('click');
  await page.waitForSelector('#workDialog', { state: 'hidden' });
}, 45000);

test('添付メニューに端末とホストを表示し、作業場所のフォルダーをたどれる', async () => {
  const { page } = rig;
  await page.locator('#attach').click();
  await page.waitForSelector('#attachPop [data-key=files]');
  expect(await page.locator('#attachPop [data-key=host]').isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .caction').first().click();
  await page.waitForSelector('#cwdPop .crumb');
  const here = await page.locator('#cwdPop .crumb').textContent();
  await page.locator('#cwdPop .cbrowse').getByText('..', { exact: true }).first().click();
  await page.waitForFunction(old => {
    const current = document.querySelector('#cwdPop .crumb')?.textContent;
    return current && old.startsWith(current) && old !== current;
  }, here);
  await page.keyboard.press('Escape');
}, 20000);

test('タッチ画面で長い入力と作業場所が収まり、一覧から会話のメニューを開ける', async () => {
  const page = await rig.browser.newPage({ hasTouch: true, locale: 'ja-JP' });
  page.setDefaultTimeout(8000);
  try {
    await openPage({ ...rig, page, url: rig.url + '#pleiad/chats/' + parent });
    await page.waitForSelector('.m.user');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.locator('#prompt').click();
    await page.keyboard.insertText('長い入力\n'.repeat(40));
    const size = await page.evaluate(() => {
      const prompt = document.querySelector('#prompt');
      const label = document.querySelector('#cwdChip .v');
      label.textContent = 'folder'.repeat(40);
      window.dispatchEvent(new Event('resize'));
      const send = document.querySelector('#send').getBoundingClientRect();
      return {
        line: parseFloat(getComputedStyle(prompt).lineHeight), font: parseFloat(getComputedStyle(prompt).fontSize),
        height: prompt.offsetHeight, content: prompt.scrollHeight,
        width: label.offsetWidth, full: label.scrollWidth,
        right: send.right, end: label.getBoundingClientRect().right, left: send.left,
      };
    });
    expect(size.height).toBeGreaterThan(80);
    expect(size.font).toBeGreaterThanOrEqual(16);
    expect(size.height).toBeLessThanOrEqual(size.line * 6 + 20);
    expect((await page.locator('#cwdChip').boundingBox()).height).toBe(44);
    expect(size.content).toBeGreaterThan(size.height);
    expect(size.width).toBeGreaterThan(0);
    expect(size.width).toBeLessThan(size.full);
    expect(size.end).toBeLessThanOrEqual(size.left);
    expect(size.right).toBeLessThanOrEqual(390);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.locator('#openSidebar').tap();
    await page.waitForSelector('#openSidebar[aria-expanded="true"]');
    await page.locator('#groups .row[data-session] .row-more').first().tap();
    await page.waitForSelector('.pop.menu.shared-popover .li');
    await page.keyboard.press('Escape');
    await page.locator('#closeSidebar').tap();
    await page.waitForSelector('#openSidebar[aria-expanded="false"]');
  } finally { await page.close(); }
}, 20000);

test('会話、チャンネル、スレッド、bot の同じ操作には同じ絵を出す', async () => {
  const { page, client } = rig;
  const icon = selector => page.locator(selector + ' svg path').first().getAttribute('d');
  expect(await icon('#titleWand')).toBe(WAND_PATH);
  expect(await icon('#sessionMore')).toBe(MORE_PATH);
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'icons', cwd: rig.work, members: [bot.id] });
  const post = await invoke('channels.post', { channelId: channel.id, text: '題' });
  const go = path => page.evaluate(path => { location.hash = '#pleiad/channels/' + path; }, path);
  await go('channel/' + channel.id);
  await page.locator('#chFeed .post').first().waitFor();
  expect(await page.locator('#channelsView .top:visible .more-btn:visible').count()).toBe(0);
  await go('channel/' + channel.id + '/' + post.id);
  expect(await icon('.th-top .side-opener')).toBe(MENU_PATH);
  expect(await icon('#thTitleWand')).toBe(WAND_PATH);
  expect(await icon('#thMore')).toBe(MORE_PATH);
  await go('bot/' + bot.id);
  expect(await icon('.bp-more')).toBe(MORE_PATH);
}, 30000);
