// node tests/browser/channels-work-marks.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// bot のスレッドの実行の印（docs/design-system.md「チャンネルのボード」「チャンネルの流れ」）を実ブラウザーで確かめる:
// 実行中の弧・委譲（裏のジョブ）の衛星・承認待ちの ◆・失敗の三角を、脇のチャンネルの行（まとめ）・投稿の下・ボードの列・縦の一覧に出し、
// 終われば弧・衛星・◆ が消える（失敗は次のターンまで残る）。ボードの列は人の状態のまま、実行の状態は行の印だけで出す。
// SHOT_DIR を渡すと、それぞれの画面を明暗で撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOT_DIR;
/** 面の色の移り変わり（--dur-fast）が終わってから撮る */
const SETTLE_MS = 400;
if (shots) mkdirSync(shots, { recursive: true });
// node は PATH から（撮った画面に手元のパスを写さない）
const forever = 'shell:' + JSON.stringify({ name: 'start', arguments: { command: 'node -e "setInterval(() => {}, 1000)"' } });

const rig = await startRig({ tag: 'channels-work-marks', gates: true });
try {
  const { client } = rig;
  // 撮るときは 2 倍で描く（衛星は 1 倍だと小さくて読めない）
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
  const channel = await invoke('channels.create', { name: 'marks', cwd: rig.work, members: [bot.id] });
  const sessionOf = (postId) => until(async () => (await client.cmd('listSessions')).find((r) => r.bot?.threadId === postId), `session of ${postId}`);
  const jobs = async (sessionId) => (await client.cmd('running')).background.filter((x) => x.sessionId === sessionId).flatMap((x) => x.tasks);
  const pending = () => client.events.filter((e) => e.type === 'permission');

  // 衛星: pleiad_shell の裏のジョブだけが残る（ジョブの承認はここで通す）
  const sat = await invoke('channels.post', { channelId: channel.id, text: forever, to: bot.id });
  const satSession = await sessionOf(sat.id);
  const allowed = new Set();
  const satJob = await until(async () => {
    for (const card of pending()) if (!allowed.has(card.id)) { allowed.add(card.id); await client.cmd('resolvePermission', { id: card.id, allow: true }).catch(() => {}); }
    return (await jobs(satSession.id))[0];
  }, 'satellite job');
  // 実行中: ゲートが開くまでターンが終わらない
  const run = await invoke('channels.post', { channelId: channel.id, text: '作業する HOLD_TURN:run', to: bot.id });
  // 承認待ち: 承認を求めたまま
  const ask = await invoke('channels.post', { channelId: channel.id, text: 'ask', to: bot.id });
  // 失敗: ターンが失敗で終わる
  const fail = await invoke('channels.post', { channelId: channel.id, text: 'fail', to: bot.id });
  const askCard = await until(() => pending().find((c) => !allowed.has(c.id)), 'approval card');
  await sessionOf(run.id);
  await sessionOf(fail.id);
  // 題は返答から付く（裏のジョブの返答は作業フォルダーのパスを含む）。撮る画面のために題を決めておく
  for (const [id, title] of [[sat.id, '裏のジョブを待つ'], [run.id, '作業する'], [ask.id, '承認を待つ'], [fail.id, '失敗する']]) {
    await invoke('channels.setThreadTitle', { channelId: channel.id, threadId: id, title });
  }

  const post = (id) => `#chFeed .post[data-post-id="${id}"] .thread-summary`;
  const card = (id) => `.bd-host .bd-card[data-thread="${id}"]`;
  const row = `[data-key="c:${channel.id}"]`;
  const has = (sel) => page.evaluate((s) => !!document.querySelector(s), sel);
  const waitFor = (sel, label) => page.waitForFunction((s) => !!document.querySelector(s), sel, { timeout: 30_000 }).catch(() => { throw new Error(`timeout: ${label} (${sel})`); });
  const waitGone = (sel, label) => page.waitForFunction((s) => !document.querySelector(s), sel, { timeout: 30_000 }).catch(() => { throw new Error(`timeout: ${label} gone (${sel})`); });
  const failedLabel = '[aria-label="失敗"], [title="失敗"]';
  const shoot = async (name) => {
    if (!shots) return;
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(SETTLE_MS);
      await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  /** 1 つのスレッドの印（弧・衛星・◆・失敗）を、scope（投稿の下 or カード）で確かめる */
  const expectMarks = async (scope, label) => {
    await waitFor(`${scope(run.id)} .run:not(.sat)`, `${label}: 実行中の弧`);
    await waitFor(`${scope(sat.id)} .run.sat`, `${label}: 委譲の衛星`);
    await waitFor(`${scope(ask.id)} .wait.only`, `${label}: 承認待ちの ◆`);
    await waitFor(`${scope(fail.id)} .warn-mark`, `${label}: 失敗の三角`);
    assert.ok(await has(`${scope(fail.id)} .warn-mark:is(${failedLabel})`), `${label}: 失敗の三角は「失敗」と読む`);
    assert.equal(await has(`${scope(run.id)} .run.sat`), false, `${label}: 実行中だけのスレッドに衛星は出さない`);
  };

  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#chFeed .post').first().waitFor();

  // ---- 脇のチャンネルの行: ◆（承認待ち）と、走っているものの弧を並べてまとめる
  await waitFor(`${row} .wait.only`, '脇のチャンネルの行の ◆');
  await waitFor(`${row} .run`, '脇のチャンネルの行の弧');
  // ---- 投稿の表示: 根の投稿の下に印
  await expectMarks(post, '投稿');
  assert.equal(await page.locator(`${post(ask.id)}`).textContent().then((t) => /確認中/.test(t ?? '')), false, '確認中の文字は足さない');
  await shoot('posts-working');

  // ---- ボード（列）: 列は人の状態のまま（全部「状態なし」）、カードに印
  const seg = page.locator('#channelsView .top .ch-view-seg');
  await seg.locator('[data-view=board]').click();
  await page.locator('.bd-host .bd-cols').waitFor();
  await expectMarks(card, 'ボードの列');
  assert.equal(await page.locator('.bd-host [data-board-group=""] .bd-card').count(), 4, '実行の状態で列を分けない');
  await shoot('board-cols-working');

  // ---- ボード（縦の一覧）
  await page.locator('#channelsView .top .ch-lay-seg [data-layout=list]').click();
  await page.locator('.bd-host .bd-list').waitFor();
  await expectMarks(card, 'ボードの縦の一覧');
  await shoot('board-list-working');

  // ---- 実行中と承認待ちを終わらせる。裏のジョブだけが残ると、脇のチャンネルの行は衛星にまとまる（弧が衛星より強い）
  rig.gates.open('run');
  await client.cmd('resolvePermission', { id: askCard.id, allow: true });
  await waitGone(`${card(run.id)} .run`, '縦の一覧: 弧');
  await waitGone(`${card(ask.id)} .wait`, '縦の一覧: ◆');
  await waitFor(`${row} .run.sat`, '脇のチャンネルの行の衛星');
  assert.equal(await has(`${row} .wait`), false, '承認が済めば脇の ◆ が消える');
  await shoot('board-list-satellite');
  // ---- 裏のジョブを止める
  await client.cmd('stopBackground', { sessionId: satSession.id, taskId: satJob.id });
  await waitGone(`${card(sat.id)} .run`, '縦の一覧: 衛星');
  assert.ok(await has(`${card(fail.id)} .warn-mark`), '失敗の三角は次のターンまで残る');
  await shoot('board-list-done');
  await page.locator('#channelsView .top .ch-lay-seg [data-layout=cols]').click();
  await page.locator('.bd-host .bd-cols').waitFor();
  for (const id of [run.id, sat.id, ask.id]) await waitGone(`${card(id)} :is(.run, .wait)`, '列: 印');
  await shoot('board-cols-done');
  await seg.locator('[data-view=posts]').click();
  for (const id of [run.id, sat.id, ask.id]) await waitGone(`${post(id)} :is(.run, .wait)`, '投稿: 印');
  await waitGone(`${row} :is(.run, .wait)`, '脇のチャンネルの行: 弧と ◆');
  await shoot('posts-done');

  assert.deepEqual(rig.pageErrors, []);
  console.log('channels-work-marks: ok');
} finally { await rig.close(); }
