import '../lib/source-read-guard.cjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openPage, startRig } from '../lib/child-modal-rig.mjs';

const run = async (page, { url = page.url() } = {}) => {
  const results = [];
  const check = (ok, text) => { if (!ok) throw Error(text); results.push(text); };
  await page.evaluate(() => { localStorage.removeItem('pleiad-side'); localStorage.removeItem('pleiad-side-routines-open'); });
  // Tall enough that a drag between two status groups needs no scrolling (rows are two lines).
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(url);
  await page.locator('#onboardingDismiss').click({ timeout: 1500 }).catch(() => {});
  await page.locator('#backToChat').click({ timeout: 1000 }).catch(() => {});
  await page.locator('#groups [data-side-key^="group:"]').first().waitFor();
  check(await page.locator('#sideOrder').count() === 0, 'one tree without the order switch');
  // The side has two faces. The chat face shows only chats: no bots, no routines, no channels.
  check(await page.locator('#faceChats').getAttribute('aria-pressed') === 'true', 'the chat face is shown first');
  // 「チャット」の見出しは無い（11）。状態ごとのフォルダーが一番上の段
  const groups = page.locator('#groups');
  check(await page.locator('#groups .chsec').count() === 0, 'the chat face has no チャット heading (11)');
  check(await page.locator('#groups .botsec, #groups [data-sec="routines"], #groups [data-sec="channels"]').count() === 0, 'the chat face has no bots, routines or channels');
  check(await page.locator('#botStrip').count() === 0, 'there is no Bots strip');
  check(await groups.locator(':scope > .grp .row[data-session]').count() > 0, 'status folders are the top level, rows inside them');
  check(await page.locator('#groups .bot-waits').count() === 0, 'waiting does not get a separate section');

  // No section is trimmed by count: there is no "N more" / "show less" row anywhere.
  check(await page.locator('#groups .row.more, #groups .cs-more').count() === 0, 'no section folds its rows into an N more row');

  const inProgress = page.locator('[data-side-key="group:進行中"]');
  const review = page.locator('[data-side-key="group:レビュー待ち"]');
  // Choose an imported row. Moving it must update the real server, not just the DOM.
  const source = inProgress.locator('.row[data-session]').first();
  const id = await source.getAttribute('data-session');
  await source.dragTo(review.locator(':scope > .grp-head'));
  await review.locator(`.row[data-session="${id}"]`).waitFor();
  check(await review.locator(`.row[data-session="${id}"]`).count() === 1, 'dragging a quick chat changes its status');
  // Put both ends of the drag on screen first (scrolling mid-drag cancels it).
  const bothShown = await page.evaluate(sid => {
    const g = document.getElementById('groups'), box = g.getBoundingClientRect();
    const head = document.querySelector('[data-side-key="group:進行中"] > .grp-head').getBoundingClientRect();
    const row = document.querySelector(`.row[data-session="${sid}"]`).getBoundingClientRect();
    g.scrollTop += Math.max(0, row.bottom - box.bottom + 4);
    const h = document.querySelector('[data-side-key="group:進行中"] > .grp-head').getBoundingClientRect();
    return h.top >= box.top && head.top - box.top >= row.bottom - box.bottom;
  }, id);
  check(bothShown, 'the moved row and the 進行中 heading fit on screen together');
  await review.locator(`.row[data-session="${id}"]`).dragTo(inProgress.locator(':scope > .grp-head'));
  await inProgress.locator(`.row[data-session="${id}"]`).waitFor();

  // Keyboard: the status folders are the top level (level 1), their rows are level 2. Home -> first folder -> rows -> back.
  await page.locator('#groups').focus();
  await page.keyboard.press('Home');
  const activeKey = () => page.evaluate(() => document.getElementById(document.getElementById('groups').getAttribute('aria-activedescendant'))?.dataset.key ?? '');
  const activeLevel = () => page.evaluate(() => document.getElementById(document.getElementById('groups').getAttribute('aria-activedescendant'))?.getAttribute('aria-level'));
  check((await activeKey()).startsWith('g:'), 'Home reaches the first status folder first');
  check(await activeLevel() === '1', 'the first status folder is level 1');
  await page.keyboard.press('ArrowRight');
  check(await activeLevel() === '2', 'right arrow enters the folder rows (level 2)');
  await page.keyboard.press('ArrowLeft'); // from a row: back to its folder
  check(await activeLevel() === '1', 'left arrow from a row reaches its folder');
  await page.keyboard.press('ArrowLeft'); // open folder: collapse it
  check(await activeLevel() === '1', 'left arrow on an open folder collapses it, focus stays on it');
  await page.keyboard.press('ArrowRight'); // closed folder: open it
  await page.keyboard.press('ArrowRight'); // open folder: first row
  check(await activeLevel() === '2', 'right arrow reopens the folder and reaches its first row');

  // Each status folder folds on its own (there is no parent heading to fold any more).
  await inProgress.locator('.grp-name').click();
  check(await inProgress.locator(':scope > .rows').isHidden(), 'status header collapses');
  check(await review.locator(':scope > .rows').isVisible(), 'the other status folder stays open');
  await inProgress.locator('.grp-name').click();

  // 絞り込み（NotionFilter）: 漏斗 → 種類の行 → 値の行。条件を外すのは、札を押して開く値の面の削除ボタン
  const filterTrigger = page.locator('.filter-mount .notion-filter-trigger');
  const filterPop = page.locator('.notion-filter-pop');
  const dropFirstChip = async () => {
    await page.locator('.filter-mount .notion-filter-chip').first().click();
    await filterPop.locator('.notion-filter-delete').click();
  };
  await filterTrigger.click();
  await filterPop.locator('.notion-filter-kind-row', { hasText: '状態' }).click();
  await filterPop.locator('.notion-filter-row', { hasText: '進行中' }).click();
  check(await groups.locator('.grp').count() === 1 && await page.locator('#groups .cs-sec').count() === 0, 'status filter keeps matching statuses');
  await dropFirstChip();
  await filterTrigger.click();
  await filterPop.locator('.notion-filter-kind-row', { hasText: 'エージェント' }).click();
  await filterPop.locator('.notion-filter-check-row', { hasText: /fake/i }).click();
  await page.keyboard.press('Escape');
  check(await page.locator('#groups .chsec').count() === 0 && await page.locator('#groups > .grp').count() >= 1, 'agent filter keeps the status folders at the top (no チャット heading)');
  await dropFirstChip();

  await page.locator('#q').fill('サイドバー');
  await page.locator('#groups .row.res').first().waitFor();
  check(await page.locator('#groups .grp').count() === 0, 'search stays flat');
  await page.locator('#q').fill('');
  await groups.waitFor();
  // Real fake-backend approval: reading the notification must not clear its waiting mark.
  await page.evaluate(async () => {
    const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/ws${location.search}`);
    const pending = new Map(); let sequence = 0;
    window.__sidebarEvents = [];
    window.__sidebarCmd = (command, args = {}) => new Promise((resolve, reject) => {
      const id = `sidebar-${++sequence}`; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ kind: 'command', command, args, id }));
    });
    await new Promise(resolve => ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.kind === 'ready') { window.__sidebarHome = m.homeDir; resolve(); }
      if (m.kind === 'event') window.__sidebarEvents.push(m.event);
      if (m.kind === 'response' && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(Error(m.error));
      }
    }));
    await window.__sidebarCmd('runTurn', { prompt: 'echo:sidebar unread', backend: 'fake', mode: 'default', cwd: window.__sidebarHome });
    window.__sidebarAsk = window.__sidebarCmd('runTurn', { prompt: 'ask', backend: 'fake', mode: 'default', cwd: window.__sidebarHome }).catch(e => String(e));
  });
  const waitFor = async (fn) => { for (let i = 0; i < 80; i++) { const result = await page.evaluate(fn); if (result) return result; await page.waitForTimeout(100); } throw Error('waiting state timeout'); };
  const permission = await waitFor(() => window.__sidebarEvents.find(e => e.type === 'permission'));
  await page.evaluate(async sid => { await window.__sidebarCmd('setStatus', { sessionId: sid, status: '進行中' }); }, permission.sessionId);
  await waitFor(() => document.querySelector('[data-side-key="group:進行中"] .wait'));
  check(await inProgress.locator('.wait').count() > 0, 'waiting chat stays in its own status');
  await inProgress.locator('.grp-name').click();
  check(await inProgress.locator(':scope > .grp-head .wait').count() === 1, 'collapsed status shows waiting diamond');
  await inProgress.locator('.grp-name').click();
  await page.locator('#faceNotifications').click();
  await page.locator('.nlist .row[data-n]', { hasText: '承認を待っています' }).click();
  check(await page.locator('#faceNotifications .has-wait').count() === 1, 'opening a waiting notification preserves the rail diamond');
  check(await page.locator('#notifBell').count() === 0, 'there is no bell; the rail tab is the only entry');
  await page.locator('.nlist .row.unread', { hasText: '会話が完了しました' }).waitFor();
  await page.locator('.ntools .btn').click();
  await waitFor(() => document.querySelector('#faceNotifications .has-wait') && !document.querySelector('#faceNotifications .unread-mark'));
  check(true, 'read all removes the unread mark but preserves unresolved waiting');
  await page.evaluate(async id => { await window.__sidebarCmd('resolvePermission', { id, allow: false }); await window.__sidebarAsk; }, permission.id);
  await waitFor(() => !document.querySelector('#faceNotifications .has-wait'));
  check(true, 'answering the approval removes the waiting diamond');
  // The bot face: routines → channels by name → Bots, with a create row at the end of each list.
  await page.locator('#faceChannels').click();
  await page.locator('#groups .botsec').first().waitFor();
  check(await page.locator('#faceChannels').getAttribute('aria-pressed') === 'true' && await page.locator('#groups [data-side-key^="group:"]').count() === 0, 'the bot face hides the status folders of the チャット face');
  const order = await page.locator('#groups > *').evaluateAll(ns => ns.map(n => n.dataset.sec ?? n.dataset.sideKey));
  check(order.join('/') === 'routines/section:channels/section:bots', 'routines, channels, then Bots');
  const footers = await page.locator('#groups > .side-list > .rows > .side-add-row:last-child').evaluateAll(ns => ns.map(n => n.dataset.key));
  check(footers.join('/') === 'add:routine/add:channel/add:bot', 'every group ends with its create row');
  const faces = await page.locator('#groups .botsec-head .bot-face-av').evaluateAll(ns => ns.map(n => [n.getBoundingClientRect().width, n.getBoundingClientRect().height]));
  check(faces.length > 0 && faces.every(([w, h]) => w === 20 && h === 20), 'bot rows show a 20px face');
  const names = await page.locator('#groups .thread-channel > .grp-head .chsec-name').allTextContents();
  check(names.join() === [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })).join(), 'channels are sorted by name');
  const channel = page.locator('#groups .thread-channel').first();
  check(await channel.locator('.row[data-thread]').count() === 0 && await channel.locator('.row.more').count() === 0, 'channels are one row each; threads stay inside the channel');
  const channelRow = channel.locator('.chsec-head');
  check(await channelRow.locator('.channel-thread-mark').count() === 1 && await channelRow.locator('.row-more').count() === 1, 'a channel row has the aggregate mark and its ⋮');
  await channelRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'チャンネルの設定' }).waitFor();
  await page.keyboard.press('Escape');
  check(true, 'channel settings are available from its menu');
  await page.locator('#faceChats').click();
  await groups.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  if (!await groups.isVisible()) await page.locator('#openSidebar').click();
  check(await groups.isVisible() && await groups.locator('.grp').count() >= 2, '390px drawer uses the same tree');
  check(await page.locator('#sideFace').isVisible(), '390px drawer has the same face switch');
  return { passed: true, results };
};

const env = { PLEIAD_WORKTREES: 'off', PLEIAD_FAKE_USAGE: '1' };
const rig = await startRig({ tag: 'sidebar-tree', env, seed(data) {
  execFileSync(process.execPath, ['tests/lib/search-seed.mjs', data, path.join(path.dirname(data), 'work')]);
} });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'TestBot', backend: 'fake' });
  for (const name of ['Z', 'A', 'C', 'B']) await invoke('channels.create', { name, cwd: rig.work, members: [bot.id] });
  await openPage(rig);
  await run(rig.page);
  console.log('PASS sidebar-tree');
} finally { await rig.close(); }
