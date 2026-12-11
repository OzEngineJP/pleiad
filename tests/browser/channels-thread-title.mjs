// node tests/browser/channels-thread-title.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// 流れの根の投稿の下の要約に出すスレッドの題（docs/design-system.md「スレッドの要約の行」）を実ブラウザーで確かめる:
// 題が 1 行目から作る題（channels.threads の autoTitle）と違うときだけ、要約を 2 行にして上の行に題を出す（太字・1 行で切る・ホバーで全文）。
// 題なし・1 行目と同じは 1 行のまま。右の状態の札は折り返さない。作業中・あなた待ち・失敗の印は返信の行に出る。
// SHOT_DIR を渡すと、1280px・360px を明暗で撮り、ホバーも撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOT_DIR;
/** 面の色の移り変わり（--dur-fast）が終わってから撮る */
const SETTLE_MS = 400;
if (shots) mkdirSync(shots, { recursive: true });

const rig = await startRig({ tag: 'channels-thread-title', gates: true });
try {
  const { client } = rig;
  const page = shots ? await (await rig.browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: 'ja-JP' })).newPage() : rig.page;
  if (shots) page.on('pageerror', (e) => rig.pageErrors.push(e.message));
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  const until = async (fn, label) => {
    const end = Date.now() + 30_000;
    while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); }
    throw new Error(`timeout: ${label}`);
  };
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'titles', cwd: rig.work, members: [bot.id] });
  const sessionOf = (postId) => until(async () => (await client.cmd('listSessions')).find((r) => r.bot?.threadId === postId), `session of ${postId}`);
  const rows = async () => (await invoke('channels.threads', { channelId: channel.id, all: true, everyRoot: true })).threads;
  const setTitle = (threadId, title) => invoke('channels.setThreadTitle', { channelId: channel.id, threadId, title });
  const say = async (text) => {
    const root = await invoke('channels.post', { channelId: channel.id, text });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: '了解です' });
    return root;
  };
  const review = (await invoke('channels.organizeThreads', { channelId: channel.id, action: 'createStatus', name: 'レビュー待ち', icon: '👀' })).threadStatuses.find((s) => s.name === 'レビュー待ち');

  // bot のスレッド: 作業中（ゲートが開くまでターンが終わらない）・あなた待ち（承認を求めたまま）・失敗
  const run = await invoke('channels.post', { channelId: channel.id, text: '作業する HOLD_TURN:run', to: bot.id });
  const ask = await invoke('channels.post', { channelId: channel.id, text: 'ask', to: bot.id });
  const fail = await invoke('channels.post', { channelId: channel.id, text: 'fail', to: bot.id });
  const askCard = await until(() => client.events.find((e) => e.type === 'permission'), 'approval card');
  await sessionOf(run.id);
  await sessionOf(fail.id);
  // 人のスレッド
  const plain = await say('ただの雑談です');
  const same = await say('週次の振り返り\n今週はリリースの準備と、依存の更新をした');
  const long = await say('画面の写しを PR に載せる手順\n明暗と幅を揃えて撮る');
  const titled = await say('依存のバージョンを上げたら CI が落ちるようになったので、原因を一緒に見てほしい\nログは添付のとおり');
  const autoOf = async (id) => (await rows()).find((r) => r.threadId === id)?.autoTitle;
  // 1 行目と同じ題は、空白の違いがあっても出さない
  await setTitle(same.id, `  ${await autoOf(same.id)} `);
  await setTitle(titled.id, '依存の更新で CI が落ちる');
  const longTitle = 'PR の画面の写しは明暗・1280px・360px・ホバーを揃えて撮り、偽のデータだけを写して手元のパスや個人の情報は写さないようにする';
  await setTitle(long.id, longTitle);
  await invoke('channels.organizeThreads', { channelId: channel.id, action: 'moveThread', threadId: long.id, statusId: review.id });
  for (const [id, title] of [[run.id, 'ビルドの手順を直す'], [ask.id, '設定の変更を確かめる'], [fail.id, '試験を流し直す']]) await setTitle(id, title);
  const byId = new Map((await rows()).map((r) => [r.threadId, r]));
  assert.equal(byId.get(plain.id)?.title, byId.get(plain.id)?.autoTitle, '題を付けていないスレッドの題は 1 行目から作る題');

  const foot = (id) => `#chFeed .post[data-post-id="${id}"] .post-foot`;
  const summary = (id) => `${foot(id)} .thread-summary`;
  const waitFor = (sel, label) => page.waitForFunction((s) => !!document.querySelector(s), sel, { timeout: 30_000 }).catch(() => { throw new Error(`timeout: ${label} (${sel})`); });
  const count = (sel) => page.locator(sel).count();
  const box = (sel) => page.locator(sel).first().evaluate((n) => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });

  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#chFeed .post').first().waitFor();

  // ---- 題あり: 2 行。上の行が題（太字・ホバーで全文）、下の行が返信の数
  await waitFor(`${summary(titled.id)}.titled .ts-title`, '題あり');
  const t = page.locator(`${summary(titled.id)} .ts-title`);
  assert.equal(await t.textContent(), '依存の更新で CI が落ちる', '題を出す');
  assert.equal(await page.locator(summary(titled.id)).getAttribute('title'), '依存の更新で CI が落ちる', 'ホバーで題の全文');
  assert.ok(Number(await t.evaluate((n) => getComputedStyle(n).fontWeight)) >= 600, '題は太字');
  assert.equal(await t.evaluate((n) => getComputedStyle(n).fontSize), '12px', '題は 12px（新しい字の大きさを足さない）');
  assert.match(await page.locator(`${summary(titled.id)} .ts-line .ts-count`).textContent(), /1 件の返信/, '下の行に返信の数');
  const titleBox = await box(`${summary(titled.id)} .ts-title`);
  const lineBox = await box(`${summary(titled.id)} .ts-line`);
  assert.ok(lineBox.top >= titleBox.bottom - 1, '題の下に返信の行');

  // ---- 題なし・1 行目と同じ: 1 行のまま（高さも変えない）
  for (const [id, label] of [[plain.id, '題なし'], [same.id, '1 行目と同じ']]) {
    await waitFor(summary(id), label);
    assert.equal(await count(`${summary(id)}.titled, ${summary(id)} .ts-title`), 0, `${label}: 題を出さない`);
  }
  const oneLine = await box(summary(plain.id));
  const twoLines = await box(summary(titled.id));
  assert.ok(twoLines.height > oneLine.height * 1.5, `題ありは 2 行（${twoLines.height}px・1 行 ${oneLine.height}px）`);
  assert.equal((await box(summary(same.id))).height, oneLine.height, '1 行目と同じ題は 1 行の高さのまま');

  // ---- 長い題: 1 行で切って「…」。右の状態の札は折り返さず、返信の行に揃える
  const checkLong = async (label) => {
    await waitFor(`${summary(long.id)} .ts-title`, `${label}: 長い題`);
    const cut = await page.locator(`${summary(long.id)} .ts-title`).evaluate((n) => ({ over: n.scrollWidth > n.clientWidth, ellipsis: getComputedStyle(n).textOverflow, lh: parseFloat(getComputedStyle(n).lineHeight), h: n.getBoundingClientRect().height }));
    assert.ok(cut.over && cut.ellipsis === 'ellipsis', `${label}: 長い題は 1 行で切って「…」`);
    assert.ok(cut.h <= cut.lh + 1, `${label}: 題は 1 行`);
    const s = await box(summary(long.id));
    const chip = await box(`${foot(long.id)} .ts-chip`);
    assert.ok(chip.left >= s.right - 1, `${label}: 札は要約の右（折り返さない）`);
    assert.ok(chip.top > s.top + 4 && chip.bottom <= s.bottom + 1, `${label}: 札は返信の行の高さに揃える`);
    const wrap = await page.locator(`${foot(long.id)} .ts-chip`).evaluate((n) => n.getBoundingClientRect().height <= parseFloat(getComputedStyle(n).lineHeight) + 12);
    assert.ok(wrap, `${label}: 札の字は折り返さない`);
  };
  await checkLong('1280px');

  // ---- bot のスレッド: 作業中・あなた待ち・失敗の印は返信の行に出す（題は上の行）
  for (const [id, sel, label] of [[run.id, '.run:not(.sat)', '作業中の弧'], [ask.id, '.wait.only', 'あなた待ちの ◆'], [fail.id, '.warn-mark', '失敗の三角']]) {
    await waitFor(`${summary(id)}.titled .ts-line ${sel}`, `${label}`);
    assert.equal(await count(`${summary(id)} .ts-title ${sel}`), 0, `${label}は題の行に入れない`);
  }

  // ---- ホバー: 2 行をまとめて面 2 で包む
  const bg = () => page.locator(summary(titled.id)).evaluate((n) => getComputedStyle(n).backgroundColor);
  const surface2 = await page.evaluate(() => { const n = document.createElement('div'); n.style.background = 'var(--surface-2)'; document.body.append(n); const c = getComputedStyle(n).backgroundColor; n.remove(); return c; });
  await page.locator(summary(titled.id)).hover();
  await page.waitForFunction(([s, c]) => getComputedStyle(document.querySelector(s)).backgroundColor === c, [summary(titled.id), surface2], { timeout: 5_000 }).catch(() => {});
  assert.equal(await bg(), surface2, 'ホバーで 2 行をまとめて面 2 で包む');
  assert.equal(await page.locator(summary(titled.id)).evaluate((n) => getComputedStyle(n).borderRadius), '14px', '包みの角丸は 14');

  const shoot = async (name) => {
    if (!shots) return;
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(SETTLE_MS);
      await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  if (shots) {
    await page.mouse.move(0, 0);
    await page.locator(`#chFeed .post[data-post-id="${run.id}"]`).scrollIntoViewIfNeeded();
    await shoot('1280-states');
    await page.locator(summary(titled.id)).scrollIntoViewIfNeeded();
    await page.locator(summary(titled.id)).hover();
    await shoot('1280-hover');
    await page.mouse.move(0, 0);
    await shoot('1280-list');
  }

  // ---- 360px: 長い題も 1 行で切り、札は折り返さない
  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForTimeout(SETTLE_MS);
  await checkLong('360px');
  if (shots) {
    await page.locator(summary(titled.id)).scrollIntoViewIfNeeded();
    await shoot('360-list');
    await page.locator(summary(titled.id)).hover();
    await shoot('360-hover');
  }

  rig.gates.open('run');
  await client.cmd('resolvePermission', { id: askCard.id, allow: true });
  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-thread-title: ok');
} finally { await rig.close(); }
