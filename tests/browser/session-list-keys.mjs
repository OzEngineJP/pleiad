import '../lib/source-read-guard.cjs';
import { makeRoot, openPage, startRig } from '../lib/child-modal-rig.mjs';

// 会話一覧のキー操作（docs/design-system.md §4.1「キーボード」）。一覧はひとつのツリーで、Tab 1 回で入って 1 回で抜ける。
// 状態の付いた会話が 2 つ以上と、fork でできたグループ（器）が 1 つ要る。
const run = async (page) => {
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(label); results.push(label); };
  const state = () => page.evaluate(() => {
    const g = document.getElementById('groups');
    const active = document.getElementById(g.getAttribute('aria-activedescendant') ?? '');
    return {
      focused: document.activeElement === g, inside: g.contains(document.activeElement),
      active: active?.dataset.key ?? null, activeClass: active?.className ?? '', level: active?.getAttribute('aria-level'),
      expanded: active?.getAttribute('aria-expanded'), sel: document.querySelector('#groups .row.sel')?.dataset.key ?? null,
      hint: !document.getElementById('keyHint').hidden, ring: active ? getComputedStyle(active).outlineWidth : null,
      menu: [...document.querySelectorAll('.pop.menu .li .lbl')].map(n => n.textContent),
    };
  });
  await page.goto(rig.url);
  await page.locator('#groups [role=treeitem]').first().waitFor();
  if (await page.locator('#onboardingDialog[open]').count()) await page.locator('#onboardingDismiss').click();

  const tree = await page.evaluate(() => { const g = document.getElementById('groups'); return { role: g.getAttribute('role'), tab: g.tabIndex, label: g.getAttribute('aria-label') }; });
  check(tree.role === 'tree' && tree.tab === 0 && tree.label, 'the list is one tree with one tab stop');
  check(await page.locator('#groups .row[tabindex="0"], #groups button:not([tabindex="-1"])').count() === 0, 'no row or button inside the list is in the tab order');

  // 開いている会話は白い面と aria-selected・aria-current
  const conversation = page.locator('#groups .row:not(.sel)[data-session]').first();
  const opened = await conversation.getAttribute('data-key');
  await conversation.click();
  await page.waitForFunction(k => document.querySelector('#groups .row.sel[aria-current="page"]')?.dataset.key === k, opened);
  check(await page.locator('#groups .row.sel[aria-selected="true"]').count() === 1, 'the open row has aria-selected=true');
  check(!(await state()).hint, 'no key hint after a mouse click');

  // 検索欄 → 漏斗 → 新規チャット → 一覧。入ると開いている行を指す
  await page.locator('#q').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  let s = await state();
  check(s.focused && s.active === opened, 'Tab enters the list at the open row');
  check(s.hint && s.ring === '2px', 'key hint and 2px ring while the keyboard is in the list');

  // 矢印は指すだけで開かない
  await page.keyboard.press('ArrowDown');
  s = await state();
  check(s.active !== opened && s.sel === opened, 'ArrowDown moves without opening');
  const pointed = s.active;

  // Tab 1 回で抜け、Shift+Tab で戻ると同じ項目を指している
  await page.keyboard.press('Tab');
  await page.locator('#keyHint').waitFor({ state: 'hidden' });
  s = await state();
  check(!s.inside && !s.hint, 'one Tab leaves the list and hides the key hint');
  await page.keyboard.press('Shift+Tab');
  s = await state();
  check(s.focused && s.active === pointed, 'Shift+Tab returns to the same item');

  // Home は先頭（状態の見出し）。← で畳み、→ で開く
  await page.keyboard.press('Home');
  s = await state();
  const firstItem = await page.locator('#groups [role="treeitem"]').first().getAttribute('data-key');
  check(s.active === firstItem, 'Home goes to the first item');
  if (!s.activeClass.includes('status-head')) await page.keyboard.press('ArrowDown');
  s = await state();
  check(s.activeClass.includes('status-head') && s.level === '1' && s.expanded === 'true', 'the first status heading is expanded at level 1');
  await page.keyboard.press('ArrowLeft');
  check((await state()).expanded === 'false', 'ArrowLeft collapses a heading');
  await page.keyboard.press('ArrowDown');
  s = await state();
  check(s.activeClass.includes('grp-head'), 'collapsed rows are skipped');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  check((await state()).expanded === 'true', 'ArrowRight expands a heading');
  await page.keyboard.press('ArrowRight');
  s = await state();
  check(s.level === '2', 'ArrowRight on an open heading goes to its first child');
  await page.keyboard.press('ArrowLeft');
  check((await state()).activeClass.includes('grp-head'), 'ArrowLeft on a row goes to its heading');

  // 見出しの Shift+F10 に「この状態で新しいセッション」。Esc で一覧へ戻る
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem').first().waitFor();
  s = await state();
  check(s.menu.includes('この状態で新しいセッション'), 'heading menu offers a new session in the status');
  await page.keyboard.press('Escape');
  s = await state();
  check(s.focused && !s.menu.length, 'Escape closes the menu and returns to the list');

  // 親の会話: → で開いて枝へ、← で親へ
  for (let i = 0; i < 40 && !(await state()).activeClass.includes('fam-root'); i++) await page.keyboard.press('ArrowDown');
  s = await state();
  check(s.activeClass.includes('fam-root'), 'the parent conversation is reachable with arrows');
  if (s.expanded === 'false') await page.keyboard.press('ArrowRight');
  check((await state()).expanded === 'true', 'ArrowRight opens the group');
  await page.keyboard.press('ArrowRight');
  s = await state();
  check(s.level === '3', 'ArrowRight moves into the group');
  await page.keyboard.press('ArrowLeft');
  check((await state()).activeClass.includes('fam-root'), 'ArrowLeft returns to the parent conversation');

  const parent = (await state()).active;
  await page.keyboard.press('ArrowLeft');
  check((await state()).expanded === 'false', 'ArrowLeft collapses the group on its parent');
  await page.keyboard.press('Enter');
  await page.waitForFunction(k => document.querySelector('#groups .fam-root.sel')?.dataset.key === k, parent);
  check((await state()).expanded === 'false', 'Enter opens the parent conversation and keeps the group collapsed');
  await page.locator('#groups').focus();
  await page.keyboard.press('ArrowRight');
  check((await state()).expanded === 'true', 'the selected parent can be expanded again');

  // 行の Shift+F10 はその行のメニュー。Space で開く
  await page.keyboard.press('ArrowDown');
  s = await state();
  check(s.level === '3' && s.activeClass.includes('fam-branch'), 'ArrowDown points to a branch row');
  const target = s.active;
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem').first().waitFor();
  s = await state();
  check(s.menu.includes('開く'), `row menu opens with Shift+F10 (${s.focused}; ${s.menu.join(', ')})`);
  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  await page.waitForFunction(k => document.querySelector('#groups .row.sel')?.dataset.key === k, target);
  check(true, 'Space opens the pointed row');

  // 検索欄の ↓ は一覧の先頭の行へ
  await page.locator('#q').focus();
  await page.keyboard.press('ArrowDown');
  s = await state();
  const firstRow = await page.evaluate(() => document.querySelector('#groups .row')?.dataset.key);
  check(s.focused && s.active === firstRow, 'ArrowDown in the search field enters the list at the first row');

  // Enter で開く
  await page.keyboard.press('Enter');
  await page.waitForFunction(k => document.querySelector('#groups .row.sel')?.dataset.key === k, firstRow);
  check(true, 'Enter opens the pointed row');
  return { passed: true, results };
};

const env = { PLEIAD_WORKTREES: 'off', PLEIAD_FAKE_USAGE: '1' };
const rig = await startRig({ tag: 'session-list-keys', env });
try {
  const sessionId = await makeRoot(rig);
  await rig.client.cmd('setStatus', { sessionId, status: '進行中' });
  await rig.client.cmd('fork', { sessionId });
  await rig.client.cmd('setStatus', { sessionId: await makeRoot(rig), status: '進行中' });
  await openPage(rig);
  await run(rig.page);
  console.log('PASS session-list-keys');
} finally { await rig.close(); }
