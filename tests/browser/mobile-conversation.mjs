import '../lib/source-read-guard.cjs';
import path from 'node:path';
import fs from 'node:fs';
import { makeRoot, openMain, openPage, startRig } from '../lib/child-modal-rig.mjs';

const run = async page => page.evaluate(async () => {
  const results = [];
  const check = (condition, label) => { if (!condition) throw Error(label); results.push(label); };
  const { t } = await import('/i18n.mjs');
  const wait = () => new Promise(resolve => setTimeout(resolve, 80));
  const more = document.querySelector('#sessionMore');
  const openMenu = () => { document.querySelectorAll('dialog[open]').forEach(d => d.close()); more.click(); };
  const row = label => [...document.querySelectorAll('.pop.menu:not([hidden]) button')].find(b => b.querySelector('.lbl')?.textContent === label);
  const mobile = matchMedia('(max-width:700px)').matches;
  const { makeBranchRow, layoutBranchSpine } = await import('/branch-view.mjs');
  const fixture = document.createElement('div'); fixture.className = 'thread';
  Object.assign(fixture.style, { position: 'fixed', width: '300px', top: '0', left: '0', opacity: '0', pointerEvents: 'none' });
  const spine = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); spine.classList.add('spine');
  const { createThreadPresentation } = await import('/generated/react.mjs');
  const history = createThreadPresentation(fixture);
  const branch = makeBranchRow('test', [{ id: 'a', name: 'A', n: 1 }, { id: 'b', name: 'B', n: 1 }], 'a', () => {}, undefined, history.branchRow);
  fixture.append(spine, branch); document.body.append(fixture);
  branch.layout(); layoutBranchSpine(fixture, history.spine);
  const ring = branch.querySelector('.branch-ring').getBoundingClientRect(), box = branch.getBoundingClientRect();
  const origin = mobile ? 12 : 20;
  check(Math.abs(ring.x + ring.width / 2 - box.x - origin) < 1, 'Branch ring aligns with gutter center');
  check(spine.querySelector('path')?.getAttribute('d').startsWith(`M${origin},`), 'Branch spine uses the same center');
  history.dispose();
  fixture.remove();
  if (!mobile) {
    check(getComputedStyle(document.querySelector('#usageChip')).display !== 'none', 'PC keeps the usage chip');
    check(document.querySelector('#contextMeter').getBoundingClientRect().height > 0, 'PC keeps the context strip');
    document.querySelector('#usageChip').click(); await wait();
    check(!document.querySelector('dialog.conversation-sheet[open]'), 'PC keeps its anchored usage popover');
    check(!document.querySelector('#usagePop').hidden, 'PC usage popover opens');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { results };
  }
  check(getComputedStyle(document.querySelector('#usageChip')).display === 'none', 'Mobile hides the composer usage chip');
  check(document.querySelector('#contextMeter').getBoundingClientRect().height === 0, 'Mobile hides the context strip');
  const controlRow = document.querySelector('#modelChip').parentElement;
  const chips = [document.querySelector('#modelChip'), document.querySelector('#cwdChip')];
  const send = controlRow.querySelector('.send');
  const boxes = [...chips, send].map(n => n.getBoundingClientRect());
  check(boxes.every(b => Math.abs(b.top - boxes[0].top) < 1), 'Model, directory and send share one row');
  check(boxes.at(-1).right <= innerWidth && boxes[0].left >= 0, 'Composer controls fit the viewport');
  check(chips.every(n => n.querySelector('.v').getBoundingClientRect().width > 0), 'Both chips keep their names');
  check([...controlRow.querySelectorAll('.ef,.git-br,.wt-sfx')].every(n => n.getBoundingClientRect().width === 0), 'Effort and branch stay inside sheets');
  const names = chips.map(n => n.querySelector('.mn') ?? n.querySelector('.v'));
  const originals = names.map(n => n.textContent);
  names.forEach(n => { n.textContent = 'a-very-long-model-or-directory-name-for-mobile'; });
  check(names.every(n => n.clientWidth > 0 && n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow === 'ellipsis'), 'Long model and directory names truncate with ellipses');
  check(send.getBoundingClientRect().right <= innerWidth, 'Long names keep send inside the viewport');
  names.forEach((n, i) => { n.textContent = originals[i]; });
  check(getComputedStyle(document.querySelector('#prompt')).fontSize === '17px', 'Mobile input is 17px');
  check(getComputedStyle(document.querySelector('#titleEdit')).display === 'none' || !document.querySelector('#titleEdit').getClientRects().length, 'Mobile title moves to the menu');
  check(getComputedStyle(document.querySelector('.m.ai > .body')).fontSize === '17px', 'Mobile body is 17px');
  check(getComputedStyle(document.querySelector('#thread')).getPropertyValue('--gut').trim() === '24px', 'Mobile gutter is 24px');
  if (document.querySelector('.tc-main')) {
    check(getComputedStyle(document.querySelector('.tc-main')).fontSize === '16px', 'Tool target is 16px');
    check(getComputedStyle(document.querySelector('.tc-label')).fontSize === '14px', 'Tool verb is 14px');
    check(document.querySelector('.tc-head').getBoundingClientRect().height >= 44, 'Tool row is at least 44px');
  }
  openMenu();
  const labels = [...document.querySelectorAll('.pop.menu:not([hidden]) .lbl')].map(b => b.textContent);
  check(labels.includes(t('usage.header.title')) && labels.includes(t('compaction.short')), 'Menu has usage and compact');
  check(!labels.includes(t('compaction.disableConversation')), 'Auto-compaction switch is absent from root menu');
  check(!labels.includes(t('session.menu.rename')) && !labels.includes(t('session.menu.delete')), 'Full sidebar operations leave header menu');
  const title = document.querySelector('#menuTitleEdit');
  check(getComputedStyle(title).fontSize === '20px', 'Mobile menu title is 20px');
  title.focus();
  check(document.querySelector('#menuTitleWand').getBoundingClientRect().width > 0, 'AI title action is reachable while editing title');
  title.blur();
  const buttons = [...document.querySelectorAll('.pop.menu:not([hidden]) button.li')];
  check(buttons.every(b => b.querySelector('svg.conversation-menu-icon')), 'All menu rows have icons');
  const iconStyle = getComputedStyle(buttons[0].querySelector('svg'));
  check(iconStyle.width === '20px' && iconStyle.strokeWidth === '1.6px', 'Icons are 20px with 1.6px strokes');
  check(row(t('usage.header.title')).querySelector('.usage-mini i')?.style.width === '73%', 'Usage row uses most constrained window');
  check(row(t('compaction.short')).querySelector('.usage-mini i')?.style.width === '82%', 'Compact row uses context usage');
  row(t('compaction.short')).click(); await wait();
  let dialog = document.querySelector('dialog.conversation-sheet[open]');
  check(dialog && dialog.querySelector('.conversation-graph'), 'Compact opens a context sheet');
  check([...dialog.querySelectorAll('.conversation-graph .value')].every(n => parseInt(n.textContent) <= 100), 'Compression progress never exceeds 100%');
  // モデルの長さ（200k など）の末尾は、残り 0k ではない。
  check(!dialog.textContent.includes('残り 0') && !/(?:^|[^0-9])0k/.test(dialog.textContent), 'Threshold reached omits zero remaining tokens');
  check(dialog.querySelector('[role=switch]'), 'Compact sheet contains per-conversation toggle');
  check([...dialog.querySelectorAll('button')].some(b => b.textContent === t('compaction.now')), 'Compact sheet has compact-now action');
  const toggle = dialog.querySelector('[role=switch]');
  const before = toggle.getAttribute('aria-checked'); toggle.click();
  for (let i = 0; i < 60 && dialog.querySelector('[role=switch]').getAttribute('aria-checked') === before; i++) await wait();
  check(dialog.querySelector('[role=switch]').getAttribute('aria-checked') !== before, 'Auto-compaction toggle saves');
  dialog.querySelector('[role=switch]').click();
  for (let i = 0; i < 60 && dialog.querySelector('[role=switch]').getAttribute('aria-checked') !== before; i++) await wait();
  check(dialog.querySelector('[role=switch]').getAttribute('aria-checked') === before, 'Auto-compaction toggle restores');
  dialog.close(); await wait();
  check(document.activeElement === more, 'Closing sheet returns focus to header menu');
  openMenu(); row(t('usage.header.title')).click(); await wait();
  dialog = document.querySelector('dialog.conversation-sheet[open]');
  check(dialog && dialog.contains(document.querySelector('#usagePop')), 'Usage opens a bottom sheet');
  check(!dialog.querySelector('.conversation-context'), 'Usage sheet does not repeat the context graph');
  check(dialog.querySelector('.usage-agent .usage-bar'), 'Usage sheet includes quota graphs');
  const others = dialog.querySelector('.usage-other-agents');
  check(!others || !others.open, 'Other agents start collapsed');
  dialog.close(); await wait();
  return { results, emulation: { width: innerWidth, touch: navigator.maxTouchPoints, coarse: matchMedia('(pointer:coarse)').matches, ua: navigator.userAgent } };
});

const env = { PLEIAD_WORKTREES: 'off', PLEIAD_FAKE_USAGE: '1' };
const rig = await startRig({ tag: 'mobile-conversation', env, seed(data) {
  env.PLEIAD_FAKE_QUOTA = path.join(data, 'quota.json');
  fs.writeFileSync(env.PLEIAD_FAKE_QUOTA, JSON.stringify({ windows: [
    { label: '5h', usedPercent: 73, resetsAt: Date.now() + 3600000, minutes: 300 },
    { label: 'Week', usedPercent: 25, resetsAt: Date.now() + 86400000, minutes: 10080 },
  ] }));
} });
try {
  const id = await makeRoot(rig);
  await openPage(rig);
  await openMain(rig, id);
  await rig.page.locator('#contextMeter').waitFor();
  await run(rig.page);
  await rig.page.setViewportSize({ width: 390, height: 844 });
  await run(rig.page);
  console.log('PASS mobile-conversation');
} finally { await rig.close(); }
