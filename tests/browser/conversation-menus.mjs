// node tests/browser/conversation-menus.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// 会話の発言の右クリックと、脇の会話行の右クリック・「…」のメニューが、
// メニューの外を押す・Esc で閉じることを実ブラウザーで確かめる（開き元が行や一覧のとき、それを押しても閉じる）。
import assert from 'node:assert/strict';
import { startRig, makeRoot, openPage, openMain } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'conversation-menus' });
try {
  const first = await makeRoot(rig, 'echo:first conversation');
  const second = await makeRoot(rig, 'echo:second conversation');
  const page = rig.page;
  await openPage(rig);
  await openMain(rig, first);
  await page.waitForSelector('#log .m.ai .body');
  const menu = page.locator('.pop.menu.shared-popover');
  const closes = async (name, dismiss) => {
    await menu.waitFor();
    await dismiss();
    await menu.waitFor({ state: 'detached' });
    console.log(name);
  };

  const message = page.locator('#log .m.ai').first();
  const openMessage = async () => { await message.click({ button: 'right', position: { x: 40, y: 10 } }); };
  await openMessage();
  // メインの会話の発言のメニューの項目も、アイコンを描く（web/composer/message-editing.mjs が plan の icon を渡す）
  await menu.waitFor();
  const icons = await page.evaluate(() => [...document.querySelectorAll('.pop.menu.shared-popover .li')].map((li) => ({
    label: li.textContent.trim(), icon: li.querySelector('svg.i path') ? li.querySelector('svg.i').getBoundingClientRect().width : 0,
  })));
  assert.ok(icons.length >= 2 && icons.every((row) => row.icon > 0), `message: every row draws its icon ${JSON.stringify(icons)}`);
  console.log('message: rows draw icons');
  await closes('message: press the same message',() => message.click({ position: { x: 10, y: 10 } }));
  await openMessage();
  await closes('message: press the page', () => page.mouse.click(5, 5));
  await openMessage();
  await closes('message: Escape', () => page.keyboard.press('Escape'));

  const row = page.locator(`#groups .row[data-session="${second}"]`);
  const openRow = async () => { await row.click({ button: 'right', position: { x: 30, y: 8 } }); };
  await openRow();
  await closes('row: press the same row', () => row.click({ position: { x: 30, y: 8 }, force: true }));
  // 行を押して閉じただけで、その会話は開かない（押しは閉じるのに使われる）
  assert.equal(await page.evaluate(() => document.querySelector('#groups .row[aria-current="page"]')?.dataset.session), first);
  await openRow();
  await closes('row: press the conversation', () => page.locator('#log').click({ position: { x: 5, y: 5 }, force: true }));
  await openRow();
  await closes('row: Escape', () => page.keyboard.press('Escape'));

  const more = async () => {
    await row.hover();
    await row.locator('button').last().click({ force: true });
  };
  await more();
  await closes('row ⋯: press the page', () => page.mouse.click(5, 5));
  await more();
  await closes('row ⋯: Escape', () => page.keyboard.press('Escape'));
  assert.deepEqual(rig.pageErrors, []);
} finally { await rig.close(); }
