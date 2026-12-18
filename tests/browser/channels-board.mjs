// node tests/browser/channels-board.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// チャンネルのボードを実ブラウザーで確かめる:
// ［投稿｜ボード］で入れ替わる／列のカードを掴んで別の列へ置くと状態が変わる（channels.organizeThreads に届く）／
// 縦の一覧では元の場所を置くまで残し、置いた後に閉じる／Esc で取りやめる／状態の削除を元に戻せる／
// 表示（ボード・縦・節の開閉）を再読み込みの後も覚える／360 幅は並べ方を選んでいなければ縦／脇にスレッドを出さない／
// 列の頭のアイコンを押すとアイコンの窓（状態だけ・列の広い画面だけ。見出しはチャットの状態と同じ）。
// SHOT_DIR を渡すと、1280 の明暗と 360 の画面を撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const menu = '.pop.menu.shared-popover';
const shots = process.env.SHOT_DIR;
/** 面の色の移り変わり（--dur-fast）が終わってから撮る */
const SETTLE_MS = 400;
if (shots) mkdirSync(shots, { recursive: true });
const rig = await startRig({ tag: 'channels-board' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Board' });
  const organize = (args) => invoke('channels.organizeThreads', { channelId: channel.id, ...args });
  const doing = (await organize({ action: 'createStatus', name: '進行中' })).threadStatuses.find((s) => s.name === '進行中');
  const review = (await organize({ action: 'createStatus', name: '確認待ち', icon: '👀' })).threadStatuses.find((s) => s.name === '確認待ち');
  const roots = [];
  for (const text of ['ボードの根 A', 'ボードの根 B', 'ボードの根 C']) {
    const root = await invoke('channels.post', { channelId: channel.id, text });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `${text} への返信` });
    roots.push(root.id);
  }
  const [a, b, c] = roots;
  await organize({ action: 'moveThread', threadId: a, statusId: doing.id });
  const archiveSeed = await invoke('channels.post', { channelId: channel.id, text: 'アーカイブの根' });
  await organize({ action: 'moveThread', threadId: archiveSeed.id, statusId: 'archive' });
  const statusOf = async (id) => (await invoke('channels.threads', { channelId: channel.id, perChannel: 50, everyRoot: true })).threads.find((r) => r.threadId === id)?.statusId ?? '';
  const waitStatus = async (id, want, why) => {
    for (let i = 0; i < 40 && await statusOf(id) !== want; i++) await rig.page.waitForTimeout(100);
    assert.equal(await statusOf(id), want, why);
  };

  const page = rig.page;
  const group = (id) => page.locator(`.bd-host [data-board-group="${id}"]`);
  const card = (id) => page.locator(`.bd-host .bd-card[data-thread="${id}"]`);
  const center = async (loc) => { const r = await loc.boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  /** カードを掴んで to の上まで運ぶ（置く前に止まる） */
  const lift = async (from, to) => {
    const p = await center(from);
    const q = await center(to);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 6, p.y + 6, { steps: 2 });
    await page.mouse.move(q.x, q.y, { steps: 8 });
  };
  // 画面が送った頼みを、読み込みごとに 1 から記録する（tests/browser/remote-visible-history.mjs と同じ見方: op と args だけ）
  await page.addInitScript(() => {
    const sent = window.__sent = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        const frame = JSON.parse(data);
        if (frame.command) sent.push({ name: frame.args?.op ?? frame.command, args: frame.args?.args ?? frame.args ?? {} });
      } catch { /* 本文でない */ }
      return send.call(this, data);
    };
  });
  const sentNow = () => page.evaluate(() => window.__sent.slice());
  const feedReads = (rows) => rows.filter((r) => r.name === 'channels.read' && r.args.channelId === channel.id && !r.args.threadId);
  const feedMarks = (rows) => rows.filter((r) => r.name === 'channels.markRead' && r.args.channelId === channel.id && !r.args.threadId);
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#chFeed .post').first().waitFor();

  // ---- 脇にスレッドを出さない（チャンネルの行だけ）
  const side = await page.locator('#sidebar').textContent();
  assert.ok(!/ボードの根/.test(side ?? ''), '脇にスレッドの行を出さない');

  // ---- ［投稿｜ボード］。投稿のときは並べ方を場所だけ残して消す
  const seg = page.locator('#channelsView .top .ch-view-seg');
  await seg.waitFor();
  assert.equal(await seg.locator('button.on').getAttribute('data-view'), 'posts', '最初は投稿');
  assert.ok((await page.locator('#channelsView .top .ch-lay-seg').getAttribute('class')).includes('lay-off'), '投稿のときは並べ方を消す');
  await seg.locator('[data-view=board]').click();
  await page.locator('.bd-host .bd-cols').waitFor();
  assert.equal(await page.locator('#chFeed .ch-log').isVisible(), false, 'ボードのときは投稿の列を隠す');
  assert.equal(await page.locator('#chFeedComposer').isVisible(), false, 'ボードのときは入力欄を隠す');
  const names = await page.locator('.bd-host .bd-col:not(.add) .bd-nm').allTextContents();
  assert.deepEqual(names, ['状態なし', '進行中', '確認待ち', 'アーカイブ'], '状態なし・状態・アーカイブの順に列を並べる');
  assert.ok((await group('archive').getAttribute('class')).includes('folded'), 'アーカイブは畳んで始める');
  await page.waitForFunction(() => window.__sent.some((r) => r.name === 'channels.threads' && r.args.statusId === ''));
  assert.ok(!(await sentNow()).some((r) => r.name === 'channels.threads' && r.args.statusId === 'archive'), '畳んだアーカイブは読まない');

  // ---- ほかの所で畳んだアーカイブへ移ったカードは、読み直しで前の列から消える（移し先の頁を読んでいなくても残さない）
  await organize({ action: 'moveThread', threadId: a, statusId: 'archive' });
  await page.waitForFunction(({ thread, from }) => !document.querySelector(`.bd-host [data-board-group="${from}"] .bd-card[data-thread="${thread}"]`),
    { thread: a, from: doing.id });
  await organize({ action: 'moveThread', threadId: a, statusId: doing.id });
  await page.waitForFunction(({ thread, group }) => Boolean(document.querySelector(`.bd-host [data-board-group="${group}"] .bd-card[data-thread="${thread}"]`)),
    { thread: a, group: doing.id });

  await group('archive').locator('.bd-col-head').click();
  await page.waitForFunction(() => window.__sent.some((r) => r.name === 'channels.threads' && r.args.statusId === 'archive'));
  await group('archive').locator('.bd-card').first().waitFor();
  assert.equal(await group('archive').locator('.bd-card').count(), 1, '開いたアーカイブはその状態の頁を読む');
  assert.equal(await group('archive').locator('.bd-count').first().textContent(), '1', '列の頭は読めた枚数ではなく状態の件数');
  assert.equal(await group('').locator('.bd-card').count(), 2, '状態なしの列に 2 枚');
  assert.equal(await group(doing.id).locator('.bd-card').count(), 1, '進行中の列に 1 枚');
  if (shots) {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-cols-1280-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-cols-1280-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // ---- 列の頭のアイコン（モック channel-thread-status-per-channel の 02・04）。状態だけが押せ、押すと「「〈名前〉」のアイコン」の窓。
  // アイコンの中心（左から 23px）と名前（40px）は押せない列と同じ。窓はアイコンの下 4px・左をそろえる。開いている間は押した形
  {
    const icb = group(review.id).locator('.bd-col-head .bd-icb');
    assert.equal(await icb.getAttribute('title'), 'アイコンを変える', '列の頭のアイコンは押せる（ツールチップ「アイコンを変える」）');
    assert.equal(await group('').locator('.bd-icb').count(), 0, '状態なしのアイコンは押せない');
    assert.equal(await group('archive').locator('.bd-icb').count(), 0, 'アーカイブのアイコンは押せない');
    assert.equal(await group(doing.id).locator('.bd-col-head .bd-icb .ts-chip-icon').count(), 1, 'アイコンの無い状態もフォルダーの印を押せる');
    const at = await page.evaluate((id) => {
      const col = document.querySelector(`.bd-host [data-board-group="${id}"]`), b = col.querySelector('.bd-icb');
      const glyph = b.querySelector('.ts-chip-icon'), nm = col.querySelector('.bd-col-head .bd-nm');
      const c = col.getBoundingClientRect(), r = b.getBoundingClientRect(), g = glyph.getBoundingClientRect();
      return { w: r.width, h: r.height, center: g.left + g.width / 2 - c.left, name: nm.getBoundingClientRect().left - c.left, radius: getComputedStyle(b).borderRadius,
        bg: getComputedStyle(b).backgroundColor };
    }, review.id);
    assert.deepEqual([at.w, at.h, at.radius], [28, 28, '8px'], '押せるアイコンは 28×28・角 8px');
    assert.ok(Math.abs(at.center - 23) <= 1, `アイコンの中心は列の左から 23px（${at.center}）`);
    assert.ok(Math.abs(at.name - 40) <= 1, `名前は列の左から 40px（${at.name}）`);
    assert.equal(at.bg, 'rgba(0, 0, 0, 0)', 'ふだんは面なし');
    await icb.click();
    const pop = page.locator('#iconPop');
    await pop.waitFor({ state: 'visible' });
    assert.equal(await pop.locator(':scope > .head').textContent(), '「確認待ち」のアイコン', '見出しはチャットの状態と同じ形');
    assert.equal(await icb.getAttribute('aria-expanded'), 'true', '窓が開いている間は押した形');
    await page.waitForTimeout(SETTLE_MS);   // 出る動き（少し下から上がる）が終わってから測る
    const place = await page.evaluate(() => {
      const r = document.querySelector('.bd-host .bd-icb[aria-expanded=true]').getBoundingClientRect(), p = document.getElementById('iconPop').getBoundingClientRect();
      return { dy: p.top - r.bottom, dx: p.left - r.left, bg: getComputedStyle(document.querySelector('.bd-host .bd-icb[aria-expanded=true]')).backgroundColor };
    });
    assert.ok(Math.abs(place.dy - 4) <= 1 && Math.abs(place.dx) <= 1, `窓はアイコンの下 4px・左をそろえる（${place.dx}, ${place.dy}）`);
    assert.notEqual(place.bg, 'rgba(0, 0, 0, 0)', '窓が開いている間は面 3');
    if (shots) {
      await page.screenshot({ path: join(shots, 'board-icon-1280-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(SETTLE_MS);
      await page.screenshot({ path: join(shots, 'board-icon-1280-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await pop.locator('input.field').fill('rocket');
    await pop.locator('.egrid button[data-e="🚀"]').first().click();
    await pop.waitFor({ state: 'hidden' });
    assert.equal(await icb.getAttribute('aria-expanded'), 'false', '閉じると押した形を戻す');
    await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"] .bd-icb`)?.textContent === '🚀', review.id);
    assert.ok((await sentNow()).some((r) => r.name === 'channels.organizeThreads' && r.args.action === 'setStatusIcon' && r.args.statusId === review.id && r.args.icon === '🚀'),
      '選んだアイコンをその状態に書く');
    // ⋮ の「アイコンを変える…」も同じ見出し
    await group(doing.id).locator('.bd-col-head').hover();
    await group(doing.id).locator('.bd-ib:not(.bd-new)').click();
    await page.locator(`${menu} .li`, { hasText: 'アイコンを変える' }).click();
    await pop.waitFor({ state: 'visible' });
    assert.equal(await pop.locator(':scope > .head').textContent(), '「進行中」のアイコン', '⋮ から開いた窓も同じ見出し');
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
  }

  // ---- 列: 掴んで確認待ちへ置く。掴んでいる間は元のカードが場所を残して消え、行き先に置く場所が開く
  await lift(card(b), group(review.id));
  await page.locator('.bd-host .bd-ghost').waitFor();
  assert.ok((await card(b).getAttribute('class')).includes('lifted'), '掴んだカードは場所を残して消す');
  await page.waitForFunction((id) => document.querySelector(`.bd-host [data-board-group="${id}"]`)?.classList.contains('over'), review.id);
  await page.waitForFunction((id) => (document.querySelector(`.bd-host [data-board-group="${id}"] .bd-slot.open`)?.getBoundingClientRect().height ?? 0) > 20, review.id);
  if (shots) await page.screenshot({ path: join(shots, 'board-cols-1280-drag.png') });
  await page.mouse.up();
  await waitStatus(b, review.id, '置いた列の状態に変わる');
  await group(review.id).locator(`.bd-card[data-thread="${b}"]`).waitFor();
  await page.locator('.bd-host .bd-ghost').waitFor({ state: 'detached' });

  // ---- Esc で取りやめる
  await lift(card(c), group(doing.id));
  await page.locator('.bd-host .bd-ghost').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.bd-host .bd-ghost').waitFor({ state: 'detached' });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await statusOf(c), '', 'Esc で取りやめると状態は変わらない');

  // ---- 縦の一覧。元の場所は置くまで残し、置いた後に閉じて消える
  await page.locator('#channelsView .top .ch-lay-seg [data-layout=list]').click();
  await page.locator('.bd-host .bd-list').waitFor();
  assert.ok(await card(a).evaluate((n) => n.classList.contains('row')), '縦の一覧のカードは行の形');
  assert.equal(await page.locator('.bd-host .bd-icb').count(), 0, '縦の一覧ではアイコンは畳む印を兼ねるので押せない');
  if (shots) await page.screenshot({ path: join(shots, 'board-list-1280-light.png') });
  const before = (await card(a).boundingBox()).height;
  await lift(card(a), group(''));
  await page.locator('.bd-host .bd-ghost').waitFor();
  const kept = await card(a).evaluate((n) => ({ h: n.getBoundingClientRect().height, v: getComputedStyle(n).visibility }));
  assert.equal(kept.v, 'hidden', '掴んだ行は見えなくする');
  assert.ok(Math.abs(kept.h - before) < 1, '掴んでいる間、元の行は場所を残す');
  await page.waitForFunction(() => (document.querySelector('.bd-host [data-board-group=""] .bd-slot.open')?.getBoundingClientRect().height ?? 0) > 20);
  await page.mouse.up();
  const closing = page.locator(`.bd-host [data-board-group="${doing.id}"] .bd-slot.closing`);
  await closing.waitFor({ state: 'attached' });
  await closing.waitFor({ state: 'detached', timeout: 2000 });
  await waitStatus(a, '', '状態なしの節へ置くと状態なしになる');

  // ---- 節の開閉は名前で覚える
  await group(review.id).locator('.bd-disc').click();
  await group(review.id).locator('.bd-sec-body').waitFor({ state: 'detached' });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('pleiad-channel-view') ?? '{}'));
  assert.equal(stored.view, 'board', 'ボードを覚える');
  assert.equal(stored.layout, 'list', '縦の一覧を覚える');
  assert.deepEqual(stored.fold, ['確認待ち'], '畳んだ節を名前で覚える');

  // ---- 再読み込みしても、ボード・縦・畳んだ節のまま
  await page.reload();
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('.bd-host .bd-list').waitFor();
  assert.equal(await group(review.id).locator('.bd-disc').getAttribute('aria-expanded'), 'false', '畳んだ節は畳んだまま');
  assert.equal(await group('archive').locator('.bd-disc').getAttribute('aria-expanded'), 'false', 'アーカイブは畳んで始める');
  assert.equal(await seg.locator('button.on').getAttribute('data-view'), 'board', '再読み込みの後もボード');

  // ---- ボードで開いたチャンネルは、投稿の本文を頼まず、既読も送らない。カードは目次の要約（返信の数）から描く
  await page.waitForFunction(() => window.__sent.some((r) => r.name === 'channels.threads'));
  await page.waitForTimeout(800);   // 既読は 300ms 置いて送るので、それより長く待って何も出ないことを見る
  {
    const rows = await sentNow();
    assert.deepEqual(feedReads(rows), [], 'ボードの間はチャンネルの投稿の本文を頼まない');
    assert.deepEqual(feedMarks(rows), [], 'ボードを見ただけでは既読を送らない');
    assert.ok(!rows.some((r) => r.name === 'channels.read'), 'ボードの間はどのスレッドの本文も頼まない');
    assert.match(await card(c).locator('.bd-n').first().textContent(), /1/, '返信の数は目次の要約から出す');
  }

  // ---- 状態の削除は確かめずに動かし、元に戻せる
  await group(doing.id).locator('.bd-sec-head').hover();
  await group(doing.id).locator('.bd-ib:not(.bd-new)').click();
  await page.locator(`${menu} .li`, { hasText: 'この状態を削除' }).click();
  const toast = page.locator('.file-toast');
  await toast.locator('.file-toast-text', { hasText: '「進行中」を削除しました' }).waitFor();
  await group(doing.id).waitFor({ state: 'detached' });
  await toast.locator('.file-toast-action').click();
  await group(doing.id).waitFor();
  {
    const rows = await sentNow();
    assert.deepEqual(feedReads(rows), [], '状態を変えても、チャンネルの投稿の本文は頼まない');
    assert.deepEqual(feedMarks(rows), [], '状態を変えても既読は送らない');
  }

  // ---- カードを開くと、そのスレッドだけを読み、そのスレッドだけを既読にする
  await card(c).locator('.bd-t').click();
  await page.waitForFunction((id) => window.__sent.some((r) => r.name === 'channels.read' && r.args.threadId === id), c);
  await page.waitForFunction((id) => window.__sent.some((r) => r.name === 'channels.markRead' && r.args.threadId === id), c);
  {
    const rows = await sentNow();
    assert.deepEqual(feedReads(rows), [], 'スレッドを開いても、チャンネルの投稿の本文は頼まない');
    assert.deepEqual(feedMarks(rows), [], 'スレッドを開いても、チャンネルの投稿一覧は既読にしない');
    assert.deepEqual([...new Set(rows.filter((r) => r.name === 'channels.read').map((r) => r.args.threadId))], [c], '読むのは開いたスレッドだけ');
  }

  // ---- 投稿へ戻すと投稿の列と入力欄が戻り、そこで初めて投稿を読んで既読にする
  await seg.locator('[data-view=posts]').click();
  await page.locator('#chFeed .ch-log').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.bd-host').isVisible(), false, '投稿のときはボードを隠す');
  await page.locator('#chFeed .post', { hasText: 'ボードの根 A' }).waitFor();
  assert.equal(feedReads(await sentNow()).length, 1, '投稿へ戻したときに投稿を 1 回読む');
  // スレッドを開いている間（デッキが分かれている間）は、今までどおり投稿一覧を既読にしない。閉じると付く
  await page.evaluate((id) => { location.hash = '#pleiad/channels/channel/' + encodeURIComponent(id); }, channel.id);
  await page.waitForFunction((id) => window.__sent.some((r) => r.name === 'channels.markRead' && r.args.channelId === id && !r.args.threadId), channel.id);

  // ---- 360 幅: 並べ方を選んでいなければ縦。並べ方は ⋮ のメニュー
  await page.evaluate(() => localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board' })));
  await page.setViewportSize({ width: 360, height: 780 });
  await page.reload();
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('.bd-host .bd-list[data-narrow=true]').waitFor();
  await page.locator('#channelsView .top .ch-lay-more').waitFor();
  {
    const head = await page.evaluate(() => {
      const h = document.querySelector('#channelsView .top.ch-top h2'), s = document.querySelector('#channelsView .top .ch-view-seg');
      return { cut: h.scrollWidth > h.clientWidth, nameBottom: h.getBoundingClientRect().bottom, segTop: s.getBoundingClientRect().top };
    });
    assert.equal(head.cut, false, '360 幅でもチャンネル名を切らない');
    assert.ok(head.segTop >= head.nameBottom - 1, '［投稿｜ボード］は名前の下の段');
  }
  const hit = await card(b).locator('.bd-more').boundingBox();
  assert.ok(hit && hit.width >= 44 && hit.height >= 44, '狭い幅のカードの ⋮ は 44px');
  if (shots) {
    await page.screenshot({ path: join(shots, 'board-list-360-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(shots, 'board-list-360-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  }
  await page.locator('#channelsView .top .ch-lay-more').click();
  await page.locator(`${menu} .li`, { hasText: '列で並べる' }).click();
  await page.locator('.bd-host .bd-cols').waitFor();
  assert.equal(await page.locator('.bd-host .bd-icb').count(), 0, '狭い幅では列の頭のアイコンは押せない（⋮ から開く）');
  if (shots) await page.screenshot({ path: join(shots, 'board-cols-360-light.png') });

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-board: ok');
} finally { await rig.close(); }
