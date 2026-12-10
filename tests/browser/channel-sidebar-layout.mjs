// チャンネルの行の配置（docs/design-system.md「スレッドの行」「チャンネルのスレッドのフォルダー」）を本物の Chrome で測る。
// 中身の無い印・時刻と件数は幅を取らない／⋮ はホバー中だけ時刻・件数の場所に重ねる／印・時刻・⋮ は 1 行目にそろえる／
// 名前は 2 行まで（絞り込みの「長い名前をすべて表示」で全部）／360 幅のタッチでは ⋮ を 44px で常に出す。
// 実行: node tests/browser/channel-sidebar-layout.mjs（PW_CORE・PW_CHROMIUM で替えられる）
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const LONG_CHANNEL = 'とても長いチャンネルの名前で、二行に折り返したうえで末尾を省略することを確かめるための名前';
const LONG_FOLDER = 'とても長いフォルダーの名前で折り返しを確かめる';
const LONG_THREAD = 'echo:とても長いスレッドの題で、二行に折り返したうえで末尾を省略することを確かめるための題です';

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
  const long = await post(channel.id, LONG_THREAD);
  const marked = await post(channel.id, 'echo:印のある行');
  const inFolder = await post(channel.id, 'echo:フォルダーの中');
  await post(short.id, 'echo:短い');
  await invoke('channels.setThreadStatus', { channelId: channel.id, threadId: marked.id, status: '確認中' });
  const organized = await invoke('channels.organizeThreads', { channelId: channel.id, action: 'createFolder', name: LONG_FOLDER });
  const folderId = organized.threadFolders.folders[0].id;
  await invoke('channels.organizeThreads', { channelId: channel.id, action: 'moveThread', folderId, threadId: inFolder.id });

  /** 行の中の部品の箱と、見えているか（display・visibility・opacity）。⋮ と時刻の入れ替えを待つ間も同じ物差しで測れるよう、ページに置く */
  const installMeasure = context => context.addInitScript(() => {
    window.__layoutMeasure = node => {
      const box = n => { if (!n) return null; const r = n.getBoundingClientRect(); const s = getComputedStyle(n); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, shown: s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.5, display: s.display, opacity: s.opacity }; };
      const lines = n => { if (!n) return 0; const s = getComputedStyle(n); return Math.round(n.getBoundingClientRect().height / parseFloat(s.lineHeight)); };
      const name = node.querySelector(':scope > .grp-name, .row-t');
      return {
        row: box(node), name: box(name), nameLines: lines(name), clipped: name ? name.scrollHeight > name.clientHeight + 1 : false, title: name?.getAttribute('title'), text: name?.textContent,
        mark: box(node.querySelector('.channel-thread-mark, .one-mark')), when: box(node.querySelector('.row-when')), more: box(node.querySelector(':scope > .row-more')),
        hovered: node.matches(':hover'),
      };
    };
  });
  await installMeasure(rig.ctx);
  /** 一覧は描き直すたびに行が作り直される。作り直された直後・作り直す前の古い行は箱が 0 なので、
   *  行を引き直して、箱がある行を測れるまで待つ */
  const measure = async locator => {
    let last = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      last = await locator.evaluate(node => window.__layoutMeasure(node)).catch(() => null);
      if (last && last.row.width > 0 && last.row.height > 0) return last;
      await page.waitForTimeout(50);
    }
    throw new Error(`行の箱が 0 のまま（${JSON.stringify(last)}）`);
  };
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(short.id));
  const row = key => page.locator(`[data-key="${key}"][role="treeitem"]`);
  const face = row(`c:${channel.id}`);
  const shortFace = row(`c:${short.id}`);
  const longRow = row(`s:thread:${channel.id}:${long.id}`);
  const markedRow = row(`s:thread:${channel.id}:${marked.id}`);
  await longRow.waitFor();
  const folder = page.locator('.channel-folder-head').filter({ hasText: LONG_FOLDER });
  if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  await row(`s:thread:${channel.id}:${inFolder.id}`).waitFor();
  await page.mouse.move(0, 0);

  const near = (a, b, label, tolerance = 1) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} と ${b}`);
  /** ⋮ と時刻の入れ替え（不透明度の移り変わり）が終わった行を測る。
   *  チャンネルの頭の行は一覧を描き直すたびに作り直され、作り直した直後の行にはまだ :hover が付いていない。
   *  確かめてから別の呼び出しで測ると、その間の描き直しで外れるので、入れ替えが終わったのを見たフレームで測った値を返す */
  const settle = async (key, moreShown) => {
    const selector = `[data-key="${key}"][role="treeitem"]`;
    const read = () => page.evaluate(selector => { const node = document.querySelector(selector); return node && window.__layoutMeasure(node); }, selector);
    try {
      const settled = await page.waitForFunction(([selector, shown]) => {
        const node = document.querySelector(selector);
        const m = node && window.__layoutMeasure(node);
        if (!m || (shown && !m.hovered)) return false;
        return (!m.more || m.more.opacity === (shown ? '1' : '0')) && (!m.when || m.when.opacity === (shown ? '0' : '1')) && m;
      }, [selector, moreShown], { polling: 'raf' });
      return await settled.jsonValue();
    } catch (error) {
      throw new Error(`⋮ と時刻の入れ替えが終わらない（${JSON.stringify(await read())}）`, { cause: error });
    }
  };

  // ---- 1280 幅（ホバーできる）
  let m = await measure(face);
  assert.equal(m.mark.display, 'none', '中身の無い印は幅を取らない');
  assert.ok(!m.more.shown, 'ホバーしていない行には ⋮ を出さない');
  near(m.when.width, 28, '開いたチャンネルの件数の場所は ⋮ の幅だけ残す');
  near(m.when.right, m.row.right - 4, '件数の場所は行の右端（右 4px）');
  near(m.name.right, m.when.left - 6, '名前は件数の場所の手前まで使う');
  assert.equal(m.nameLines, 2, '長いチャンネル名は 2 行に折り返す');
  assert.ok(m.clipped, '2 行に収まらない名前は省略する');
  assert.equal(m.title, LONG_CHANNEL, 'チャンネル名の全文はツールチップで読める');
  near(m.when.top, m.row.top, '件数は 1 行目にそろえる');
  near(m.when.height, 32, '1 行目の高さは 1 行の行と同じ');

  await face.hover();
  const hovered = await settle(`c:${channel.id}`, true);
  assert.ok(hovered.more.shown && !hovered.when.shown, 'ホバー中は件数の場所に ⋮ を入れ替えて出す');
  near(hovered.more.right, hovered.when.right, '⋮ と件数の右端をそろえる');
  near(hovered.more.top, hovered.row.top, '⋮ は 1 行目にそろえる');
  near(hovered.name.right, m.name.right, 'ホバーしても名前の幅は変わらない');
  await page.mouse.move(0, 0);

  m = await measure(shortFace);
  near(m.row.height, 32, '1 行のチャンネルの行は 32px のまま');
  // 終わって未確認の印を消すため、長い題の行を一度開いてから印のある行へ移る
  await longRow.click();
  await longRow.locator('.unread-mark').waitFor({ state: 'detached' });
  await markedRow.click();
  await page.mouse.move(0, 0);
  m = await settle(`s:thread:${channel.id}:${marked.id}`, false);
  assert.ok(m.when.shown && !m.more.shown, '選んだ行もホバーするまで時刻を出す');
  m = await measure(longRow);
  assert.equal(m.mark.display, 'none', '印の無いスレッドの行は印の幅を取らない');
  assert.ok(m.when.shown && !m.more.shown, 'スレッドの行は時刻を出し、⋮ は出さない');
  near(m.name.right, m.when.left - 6, '題は時刻の手前まで使う');
  assert.equal(m.nameLines, 2, '長い題は 2 行に折り返す');
  assert.ok(m.text.includes(LONG_THREAD.slice('echo:'.length)) && m.title === m.text, '題の全文はツールチップで読める');
  near(m.when.top, m.row.top, '時刻は 1 行目にそろえる');
  m = await measure(markedRow);
  assert.ok(m.mark.shown && m.mark.width >= 18, '印のある行は印を出す');
  near(m.mark.right, m.when.left - 6, '印は時刻のすぐ左');
  near(m.row.height, 42, '作業フォルダーの行がある 1 行のスレッドの行は 42px のまま');
  m = await measure(folder);
  assert.equal(m.nameLines, 2, '長いフォルダー名は 2 行に折り返す');
  assert.equal(m.title, LONG_FOLDER);

  // ---- 長い名前をすべて表示（端末に残る）
  // 絞り込みは Notion 型（.notion-filter）。「表示」の種類に「長い名前をすべて表示」があり、選ぶと #groups.full-names になる
  await page.locator('.filter-mount .notion-filter-trigger').click();
  await page.locator('.notion-filter-pop .notion-filter-kind-row', { hasText: '表示' }).click();
  const toggle = page.locator('.notion-filter-pop .notion-filter-row[role="option"]', { hasText: '長い名前をすべて表示' });
  assert.equal(await toggle.getAttribute('aria-selected'), 'false');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('#groups')?.classList.contains('full-names'));
  await page.keyboard.press('Escape');
  await page.reload();
  await longRow.waitFor();
  assert.ok(await page.locator('#groups').evaluate(node => node.classList.contains('full-names')), '切り替えは読み直しても残る');
  m = await measure(face);
  assert.ok(m.nameLines > 2 && !m.clipped, '全部出すと 3 行以上でも省略しない');
  m = await measure(longRow);
  assert.ok(!m.clipped, '題も省略しない');

  // ---- 360 幅のタッチ（引き出し）
  const touch = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true, locale: 'ja-JP' });
  await installMeasure(touch);
  try {
    const phone = await touch.newPage();
    phone.setDefaultTimeout(8000);
    await phone.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(short.id));
    // チャンネルの面が出るまでは Chats の #openSidebar も見えているが、出たあとは面に覆われる。
    // 画面の visibleOpener（web/sidebar-drawer.mjs）と同じく inert の中の ≡ は数えず、面が出てからその頭の ≡ を押す
    await phone.locator('#channelsView:not([inert]) #chOpenSidebar').tap();
    const phoneRow = key => phone.locator(`[data-key="${key}"][role="treeitem"]`);
    await phoneRow(`s:thread:${channel.id}:${long.id}`).waitFor();
    m = await measure(phoneRow(`c:${channel.id}`));
    assert.ok(m.more.shown && m.more.width === 44 && m.more.height === 44, 'タッチでは ⋮ を 44px で常に出す');
    near(m.more.top + m.more.height / 2, m.row.top + 22, '⋮ は 1 行目の中央');
    m = await measure(phoneRow(`s:thread:${channel.id}:${long.id}`));
    assert.ok(m.when.shown && m.when.right <= m.row.right, '360 幅の時刻も PC と同じく右端に置く');
    assert.ok(m.more.shown);
    m = await measure(phoneRow(`c:${short.id}`));
    near(m.row.height, 44, 'タッチの 1 行のチャンネルの行は 44px のまま');
  } finally { await touch.close(); }

  assert.deepEqual(rig.pageErrors, []);
  console.log('channel sidebar layout: ok');
} finally {
  await rig.close();
  console.log(`Test server stopped (port ${rig.server.port}).`);
}
