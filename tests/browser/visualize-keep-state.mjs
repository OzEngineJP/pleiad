// 会話の中の可視化を、可視化の中でスクロールし・［広げる］で広げた後に、会話へ新しい発言・ツールの行が届いても、
// 同じ iframe のまま（作り直さない・読み直さない）スクロールの位置と広げた状態が保たれることを確かめる。
//   - チャット（#thread）と bot のスレッド（#chThread）の両方
//   - 保つもの: iframe の要素そのもの、枠の中のスクロール位置（読み直すと 0 に戻る）、カードの .visualize-widened
//
// 実行: node tests/browser/visualize-keep-state.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, openPage, openMain, sleep } from '../lib/child-modal-rig.mjs';

const rig = await startRig({ tag: 'visualize-keep-state', viewport: { width: 2560, height: 820 } });
try {
  const { page } = rig;
  page.setDefaultTimeout(20_000);
  await page.emulateMedia({ colorScheme: 'dark' });
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  // 枠の中で縦にスクロールできる、背の高い可視化（会話の枠の高さは 900px まで）
  const rows = Array.from({ length: 120 }, (_, i) => `<p style="margin:0;height:40px">行 ${i}</p>`).join('');
  fs.writeFileSync(path.join(rig.work, 'tall.html'), `<!doctype html><html><body style="margin:0;font-family:sans-serif"><h1 id="title">縦に長い図</h1>${rows}</body></html>`);
  const workPath = rig.work.replaceAll('\\', '/');
  const viz = `visualize{"path":"${workPath}/tall.html","title":"tall","mode":"wide"}`;
  const first = { steps: [{ text: `図にしました。\n${viz}\n下の段落です。` }] };
  const later = (n) => ({ steps: [
    { tool: 'Bash', input: { command: `echo update ${n}` }, result: `out ${n}`, ms: 50 },
    { text: `更新 ${n}: 続きの発言です。` },
    { tool: 'Bash', input: { command: `echo more ${n}` }, result: `more ${n}`, ms: 50 },
    { text: `更新 ${n}: もう 1 件。` },
  ] });

  // iframe に目印を付け、枠の中を AT までスクロールして、後から同じかを確かめる
  const mark = async (where) => {
    const handle = await page.locator(`${where.card} iframe`).first().elementHandle();
    await handle.evaluate((el) => { el.__keepMark = 'kept'; });
    const frame = await handle.contentFrame();
    await frame.waitForSelector('#title');
    await frame.evaluate(() => { window.__frameLoadMark = 'first-load'; scrollTo(0, 600); });
    await frame.waitForFunction(() => window.scrollY >= 590);
  };
  const state = (where) => page.evaluate(async (s) => {
    const card = document.querySelector(s);
    const iframe = card?.querySelector('iframe');
    return {
      cards: document.querySelectorAll(s).length,
      sameFrame: iframe?.__keepMark === 'kept',
      widened: !!card?.classList.contains('visualize-widened'),
      connected: !!iframe?.isConnected,
    };
  }, where.card);
  const frameState = async (where) => {
    // 枠が作り直された（読み直された）ときは、取れない・目印が無いので、そのまま失敗の値にする
    try {
      const frame = await (await page.locator(`${where.card} iframe`).first().elementHandle({ timeout: 2000 })).contentFrame();
      return await frame.evaluate(() => ({ scrollY: Math.round(window.scrollY), load: window.__frameLoadMark ?? null }));
    } catch { return { scrollY: -1, load: null }; }
  };
  async function checkKept(where, label, update) {
    const card = page.locator(where.card).first();
    await card.scrollIntoViewIfNeeded();
    await mark(where);
    await card.hover();
    await card.locator('.visualize-widen').click();
    await page.waitForFunction((s) => document.querySelector(s)?.classList.contains('visualize-widened'), where.card);
    const before = { ...(await state(where)), ...(await frameState(where)) };
    assert.equal(before.widened, true, `${label}: widened before the update`);
    assert.ok(before.scrollY >= 590, `${label}: scrolled inside the frame before the update (${before.scrollY})`);
    await update();
    await sleep(600);
    const after = { ...(await state(where)), ...(await frameState(where)) };
    assert.equal(after.cards, 1, `${label}: still exactly one visualization card`);
    assert.equal(after.sameFrame, true, `${label}: the iframe element is the same one (not recreated)`);
    assert.equal(after.load, 'first-load', `${label}: the frame document was not reloaded`);
    assert.ok(after.scrollY >= 590, `${label}: the scroll position inside the frame is kept (${before.scrollY} -> ${after.scrollY})`);
    assert.equal(after.widened, true, `${label}: the widened state is kept`);
    console.log(`${label}: kept (scrollY ${before.scrollY} -> ${after.scrollY}, widened ${after.widened})`);
  }

  // --- チャット: 同じ会話に後から発言が届く ---
  const turn = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: `steps:${JSON.stringify(first)}` });
  await openPage(rig);
  await openMain(rig, turn.sessionId);
  const chat = { card: '#thread .present-visualization' };
  await page.waitForFunction((s) => document.querySelectorAll(s + ' iframe').length >= 1, chat.card);
  let n = 0;
  await checkKept(chat, 'chat', () => rig.client.runTurn({ backend: 'fake', cwd: rig.work, sessionId: turn.sessionId, prompt: `steps:${JSON.stringify(later(++n))}` }));
  // もう一度（2 回目の更新でも保たれる）
  await sleep(200);
  await rig.client.runTurn({ backend: 'fake', cwd: rig.work, sessionId: turn.sessionId, prompt: `steps:${JSON.stringify(later(++n))}` });
  await sleep(600);
  const again = { ...(await state(chat)), ...(await frameState(chat)) };
  assert.ok(again.sameFrame && again.widened && again.scrollY >= 590 && again.load === 'first-load', `chat: kept after a second update ${JSON.stringify(again)}`);

  // 返事が流れている最中（ツールの行・本文が次々に届く間）も、同じ枠のまま保たれる
  const longTurn = rig.client.runTurn({ backend: 'fake', cwd: rig.work, sessionId: turn.sessionId, prompt: `steps:${JSON.stringify({ steps: Array.from({ length: 8 }, (_, i) => [
    { tool: 'Bash', input: { command: `echo live ${i}` }, result: `live ${i}`, ms: 250 },
    { text: `流れる発言 ${i}: ${'本文。'.repeat(40)}` },
  ]).flat() })}` });
  let streaming = true;
  longTurn.finally(() => { streaming = false; });
  let samples = 0;
  while (streaming) {
    const now = { ...(await state(chat)), ...(await frameState(chat)) };
    assert.ok(now.sameFrame && now.widened && now.scrollY >= 590 && now.load === 'first-load', `chat: kept while streaming ${JSON.stringify(now)}`);
    samples++;
    await sleep(120);
  }
  await longTurn;
  assert.ok(samples >= 5, `chat: sampled while streaming (${samples})`);
  console.log(`chat: kept through ${samples} samples while streaming`);

  // --- bot のスレッド ---
  const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await invoke('channels.create', { name: 'viz-keep', purpose: '可視化の確認', cwd: rig.work, members: [bot.id] });
  const m0 = rig.client.mark();
  const post = await invoke('channels.post', { channelId: channel.id, text: `@Owl steps:${JSON.stringify(first)}` });
  await rig.client.waitFor((e) => e.type === 'turnEnd', { from: m0, ms: 30_000 });
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.locator(`#chFeed .post[data-post-id="${post.id}"] .thread-summary`).click();
  const thread = { card: '#chThread .post-presents .present-visualization' };
  await page.waitForFunction((s) => document.querySelectorAll(s + ' iframe').length >= 1, thread.card);
  await checkKept(thread, 'thread', async () => {
    const m1 = rig.client.mark();
    const stream = { steps: Array.from({ length: 6 }, (_, i) => [
      { tool: 'Bash', input: { command: `echo live ${i}` }, result: `live ${i}`, ms: 250 },
      { text: `流れる返事 ${i}: ${'本文。'.repeat(40)}` },
    ]).flat() };
    await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: `@Owl steps:${JSON.stringify(stream)}` });
    let ended = false;
    const end = rig.client.waitFor((e) => e.type === 'turnEnd', { from: m1, ms: 30_000 }).then(() => { ended = true; });
    let samples = 0;
    // 返事が流れている最中も、同じ枠のまま保たれる
    while (!ended) {
      const now = { ...(await state(thread)), ...(await frameState(thread)) };
      assert.ok(now.sameFrame && now.widened && now.scrollY >= 590 && now.load === 'first-load', `thread: kept while streaming ${JSON.stringify(now)}`);
      samples++;
      await sleep(120);
    }
    await end;
    assert.ok(samples >= 5, `thread: sampled while streaming (${samples})`);
    console.log(`thread: kept through ${samples} samples while streaming`);
  });

  assert.deepEqual(rig.pageErrors, []);
  console.log('OK');
} finally { await rig.close(); }
