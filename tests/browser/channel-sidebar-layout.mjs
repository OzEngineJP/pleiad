// 脇のチャンネルの行（docs/design-system.md「チャンネルの行」）を本物の Chrome で測る。
// 1 チャンネル 1 行で、スレッド・フォルダー・アーカイブの行は出さない／「# 名前」と、右端に印 28px・⋮ 28px／
// ⋮ はホバー中だけ出て印の位置は動かない／行のどこを押してもチャンネルを開く／
// 名前は 1 行で省略（絞り込みの「長い名前をすべて表示」で全部）／360 幅のタッチでは 44px の行と常に出る ⋮。
// 実行: node tests/browser/channel-sidebar-layout.mjs（PW_CORE・PW_CHROMIUM で替えられる）
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const LONG_CHANNEL = 'とても長いチャンネルの名前で、一行に収まらずに末尾を省略することを確かめるための名前';

const rig = await startRig({ tag: 'channel-sidebar-layout' });
try {
  const { page } = rig;
  page.setDefaultTimeout(8000);
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'LayoutBot', backend: 'fake' });
  const channel = await invoke('channels.create', { name: LONG_CHANNEL, purpose: '配置の確認', cwd: rig.work, members: [bot.id] });
  const short = await invoke('channels.create', { name: 'dev', purpose: '配置の確認', cwd: rig.work, members: [bot.id] });
  const post = async (channelId, text) => {
    const mark = rig.client.mark();
    const posted = await invoke('channels.post', { channelId, text, to: bot.id });
    await rig.client.waitFor(event => event.type === 'turnEnd', { from: mark, ms: 30_000 });
    return posted;
  };
  const threads = [await post(channel.id, 'echo:一つ目'), await post(channel.id, 'echo:二つ目')];
  await post(short.id, 'echo:短い');
  await invoke('channels.organizeThreads', { channelId: channel.id, action: 'moveThread', threadId: threads[1].id, statusId: 'archive' });

  /** 行の中の部品の箱と、見えているか（display・visibility・opacity） */
  const installMeasure = context => context.addInitScript(() => {
    window.__layoutMeasure = node => {
      const box = n => { if (!n) return null; const r = n.getBoundingClientRect(); const s = getComputedStyle(n); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, shown: s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.5, display: s.display, opacity: s.opacity }; };
      const name = node.querySelector(':scope > .grp-name');
      return {
        row: box(node), name: box(name), clipped: name ? name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1 : false,
        lines: name ? Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)) : 0,
        title: name?.getAttribute('title'), hash: box(node.querySelector(':scope > .chsec-ic')),
        mark: box(node.querySelector(':scope > .channel-thread-mark')), more: box(node.querySelector(':scope > .row-more')),
        hovered: node.matches(':hover'),
      };
    };
  });
  await installMeasure(rig.ctx);
  /** 一覧は描き直すたびに行が作り直される。箱がある行を測れるまで待つ */
  const measure = async locator => {
    let last = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      last = await locator.evaluate(node => window.__layoutMeasure(node)).catch(() => null);
      if (last && last.row.width > 0 && last.row.height > 0) return last;
      await page.waitForTimeout(50);
    }
    throw new Error(`行の箱が 0 のまま（${JSON.stringify(last)}）`);
  };
  const near = (a, b, label, tolerance = 1) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} と ${b}`);
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(short.id));
  const row = key => page.locator(`[data-key="${key}"][role="treeitem"]`);
  const face = row(`c:${channel.id}`);
  const shortFace = row(`c:${short.id}`);
  await face.waitFor();
  await page.mouse.move(0, 0);

  // ---- 脇にスレッド・フォルダー・アーカイブの行が無い
  const extra = await page.evaluate(() => [...document.querySelectorAll('#groups [data-key^="s:thread:"], #groups .channel-folder-head, #groups .channel-archive-head, #groups .chsec-chev')].length);
  assert.equal(extra, 0, '脇にスレッド・フォルダー・アーカイブ・開閉の行を出さない');
  assert.equal(await face.getAttribute('aria-expanded'), null, 'チャンネルの行は開閉しない');

  // ---- 1280 幅（ホバーできる）
  let m = await measure(face);
  near(m.row.height, 32, 'チャンネルの行は 32px');
  assert.ok(m.hash.shown, '「#」を名前の前に出す');
  near(m.mark.width, 28, '印の場所は 28px');
  assert.ok(m.more && !m.more.shown, 'ホバーしていない行には ⋮ を出さない');
  near(m.more.width, 28, '⋮ の場所は 28px');
  near(m.mark.right, m.more.left, '印は ⋮ のすぐ左', 7);
  assert.ok(m.clipped, '長い名前は 1 行で省略する');
  assert.equal(m.title, LONG_CHANNEL, 'チャンネル名の全文はツールチップで読める');
  const markLeft = m.mark.left;

  await face.hover();
  await page.waitForFunction(selector => { const n = document.querySelector(selector); const m = n && window.__layoutMeasure(n); return m?.hovered && m.more.opacity === '1'; }, `[data-key="c:${channel.id}"][role="treeitem"]`, { polling: 'raf' });
  m = await measure(face);
  assert.ok(m.more.shown, 'ホバー中は ⋮ を出す');
  near(m.mark.left, markLeft, 'ホバーしても印の位置は動かない');
  await page.mouse.move(0, 0);

  // 行のどこを押してもチャンネルを開く（名前ではなく右の印の場所を押す）
  const markBox = (await measure(face)).mark;
  await page.mouse.click(markBox.left + markBox.width / 2, markBox.top + markBox.height / 2);
  await page.waitForFunction(id => location.hash.includes(encodeURIComponent(id)), channel.id);
  await page.waitForFunction(selector => document.querySelector(selector)?.classList.contains('sel'), `[data-key="c:${channel.id}"][role="treeitem"]`);

  m = await measure(shortFace);
  near(m.row.height, 32, '短いチャンネルの行も 32px');

  // ---- 長い名前をすべて表示（端末に残る）
  await page.locator('.filter-mount .notion-filter-trigger').click();
  await page.locator('.notion-filter-pop .notion-filter-kind-row', { hasText: '表示' }).click();
  const toggle = page.locator('.notion-filter-pop .notion-filter-row[role="option"]', { hasText: '長い名前をすべて表示' });
  assert.equal(await toggle.getAttribute('aria-selected'), 'false');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('#groups')?.classList.contains('full-names'));
  await page.keyboard.press('Escape');
  await page.reload();
  await face.waitFor();
  assert.ok(await page.locator('#groups').evaluate(node => node.classList.contains('full-names')), '切り替えは読み直しても残る');
  m = await measure(face);
  assert.ok(m.lines >= 2 && !m.clipped, '全部出すと折り返して省略しない');

  // ---- 360 幅のタッチ（引き出し）
  const touch = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true, locale: 'ja-JP' });
  await installMeasure(touch);
  try {
    const phone = await touch.newPage();
    phone.setDefaultTimeout(8000);
    await phone.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(short.id));
    // チャンネルの面が出てからその頭の ≡ を押す（inert の中の ≡ は数えない。web/sidebar-drawer.mjs の visibleOpener と同じ）
    await phone.locator('#channelsView:not([inert]) #chOpenSidebar').tap();
    // 引き出しの移動中は端の座標が端数になり、44px の幅も getBoundingClientRect ではずれる。
    await phone.waitForFunction(() => {
      const drawer = document.querySelector(':root.side-open #sidebar');
      return drawer && getComputedStyle(drawer).transform === 'none';
    });
    const phoneRow = key => phone.locator(`[data-key="${key}"][role="treeitem"]`);
    await phoneRow(`c:${channel.id}`).waitFor();
    m = await measure(phoneRow(`c:${channel.id}`));
    near(m.row.height, 44, 'タッチのチャンネルの行は 44px');
    assert.ok(m.more.shown && m.more.width === 44 && m.more.height === 44, 'タッチでは ⋮ を 44px で常に出す');
    assert.equal(await phone.evaluate(() => document.querySelectorAll('#groups [data-key^="s:thread:"]').length), 0, '360 幅でもスレッドの行を出さない');
  } finally { await touch.close(); }

  assert.deepEqual(rig.pageErrors, []);
  console.log('channel sidebar layout: ok');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
