// bot スレッドの可視化を［広げる］で広げたとき、左右が切れず、道具列（狭くするボタン）が見えたまま元に戻せることを確かめる。
//   - 広げた可視化は投稿の箱より外（左のアバターの上・右の余白）まで伸びる。投稿の content-visibility:auto が描画を
//     投稿の箱に閉じ込めると、広げた分が左右で切れ、右上の道具列ごと隠れて押せなくなる（広い窓ほど大きく切れる）
//   - チャット（#thread .mw-body）の広げ方・360 幅（［広げる］を出さない）が変わらないことも一緒に見る
//
// 実行: node tests/browser/thread-visualize-widen.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, openPage, openMain } from '../lib/child-modal-rig.mjs';

// 広い窓: 広げた分の切れが大きく出て（道具列は全部隠れる）、直す前は確実に落ちる
const rig = await startRig({ tag: 'thread-visualize-widen', viewport: { width: 2560, height: 820 } });
try {
  const { page } = rig;
  page.setDefaultTimeout(20_000);
  await page.emulateMedia({ colorScheme: 'dark' });
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bars = Array.from({ length: 12 }, (_, i) => `<div style="flex:1;height:${40 + i * 10}px;background:#3c4a9e"></div>`).join('');
  fs.writeFileSync(path.join(rig.work, 'chart.html'), `<!doctype html><html><body style="margin:0;font-family:sans-serif"><h1 id="title">アーキテクチャ</h1><div style="display:flex;align-items:flex-end;gap:8px;height:240px">${bars}</div></body></html>`);
  const workPath = rig.work.replaceAll('\\', '/');
  const wide = `visualize{"path":"${workPath}/chart.html","title":"wide","mode":"wide"}`;
  const normal = `visualize{"path":"${workPath}/chart.html","title":"normal"}`;
  const steps = { steps: [{ text: `図にしました。\n${wide}\n${normal}\n下の段落も読めます。` }] };

  // ページの中で: 可視化カードのどれだけが見えているか（祖先の overflow の切り抜きと、content-visibility:auto・contain の描画の閉じ込め）
  const measure = (where, index) => page.evaluate(({ cardSelector, laneSelector, index }) => {
    const card = document.querySelectorAll(cardSelector)[index];
    const r1 = (x) => Math.round(x * 10) / 10;
    const clipOf = (rect) => {
      let { left, right } = rect;
      for (let el = card.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        const cs = getComputedStyle(el);
        const paint = cs.contentVisibility === 'auto' || /paint|strict|content/.test(cs.contain);
        const clipX = cs.overflowX !== 'visible';
        if (!paint && !clipX) continue;
        const box = el.getBoundingClientRect();
        const l0 = clipX ? box.left + el.clientLeft : box.left;
        const r0 = clipX ? box.left + el.clientLeft + el.clientWidth : box.right;
        if (l0 > left) left = l0;
        if (r0 < right) right = r0;
      }
      return { left, right };
    };
    const cr = card.getBoundingClientRect();
    const tools = card.querySelector('.present-tools');
    const tr = tools.getBoundingClientRect();
    const cardSeen = clipOf(cr);
    const toolsSeen = clipOf(tr);
    const btn = card.querySelector('.visualize-widen');
    const br = btn.getBoundingClientRect();
    const hit = br.width ? document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2) : null;
    const lane = card.closest(laneSelector).getBoundingClientRect();
    return {
      widened: card.classList.contains('visualize-widened'),
      width: r1(cr.width), left: r1(cr.left), right: r1(cr.right),
      cutL: r1(cardSeen.left - cr.left), cutR: r1(cr.right - cardSeen.right),
      toolsHiddenW: r1(tr.width - Math.max(0, toolsSeen.right - toolsSeen.left)),
      toolsOpacity: getComputedStyle(tools).opacity,
      widenDisplay: getComputedStyle(btn).display,
      widenHit: !!(hit && btn.contains(hit)),
      laneL: r1(lane.left), laneR: r1(lane.right), vw: innerWidth,
      scrollW: document.documentElement.scrollWidth,
    };
  }, { cardSelector: where.card, laneSelector: where.lane, index });
  const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // 動き（margin の遷移）が終わるまで、描画の 2 コマごとに同じ寸法が 3 回続くのを待つ
  const settled = async (where, index) => {
    let last = '', same = 0;
    for (let i = 0; i < 120 && same < 3; i++) {
      const now = JSON.stringify(await measure(where, index));
      same = now === last ? same + 1 : 0;
      last = now;
      await frames();
    }
    assert.ok(same >= 3, `${where.name}: the card size settles`);
    return JSON.parse(last);
  };
  const widenedClass = (where, index, on) => page.waitForFunction(({ s, index, on }) => document.querySelectorAll(s)[index]?.classList.contains('visualize-widened') === on, { s: where.card, index, on });

  // 広げる → 切れ・道具列・狭くするボタンの当たり → 元に戻す、を 1 枚ずつ確かめる
  async function checkWiden(where, index, label, { inside }) {
    const card = page.locator(where.card).nth(index);
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    const before = await settled(where, index);
    assert.equal(before.widened, false, `${label}: starts narrow`);
    assert.notEqual(before.widenDisplay, 'none', `${label}: the widen button is offered at this width`);
    await card.locator('.visualize-widen').click();
    await widenedClass(where, index, true);
    await page.waitForFunction(({ s, index, width }) => document.querySelectorAll(s)[index].getBoundingClientRect().width > width, { s: where.card, index, width: before.width });
    await card.hover();
    const after = await settled(where, index);
    assert.ok(after.width > before.width + 4, `${label}: widening makes the card wider (${before.width} -> ${after.width})`);
    assert.ok(after.cutL <= 0.5 && after.cutR <= 0.5, `${label}: the widened card is not cut (left ${after.cutL}px, right ${after.cutR}px)`);
    if (inside) assert.ok(after.left >= after.laneL - 0.5 && after.right <= after.laneR + 0.5, `${label}: the widened card stays in the column (${after.left}-${after.right} vs ${after.laneL}-${after.laneR})`);
    assert.ok(after.toolsHiddenW <= 0.5, `${label}: the tool row is not hidden (${after.toolsHiddenW}px cut)`);
    assert.equal(after.toolsOpacity, '1', `${label}: the tool row shows while pointing at the card`);
    assert.ok(after.widenHit, `${label}: the narrow button is what a click on it reaches`);
    // ポインターを外した（投稿に触れていない）ときも、広げた分は切れない
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.activeElement?.blur?.());
    const away = await settled(where, index);
    assert.ok(away.cutL <= 0.5 && away.cutR <= 0.5, `${label}: not cut with the pointer away (left ${away.cutL}px, right ${away.cutR}px)`);
    // 狭くするボタンを実クリックで押して、元の幅に戻る
    await card.hover();
    await card.locator('.visualize-widen').click({ timeout: 5000 });
    await widenedClass(where, index, false);
    await page.waitForFunction(({ s, index, width }) => Math.abs(document.querySelectorAll(s)[index].getBoundingClientRect().width - width) < 1.5, { s: where.card, index, width: before.width });
    const back = await settled(where, index);
    assert.ok(Math.abs(back.width - before.width) < 1.5, `${label}: the narrow button restores the width (${before.width} -> ${back.width})`);
    console.log(`${label}: ${before.width} -> ${after.width}, cut ${after.cutL}/${after.cutR}, tools cut ${after.toolsHiddenW}, restored ${back.width}`);
  }

  // --- bot のスレッド ---
  const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await invoke('channels.create', { name: 'viz-widen', purpose: '可視化の確認', cwd: rig.work, members: [bot.id] });
  const mark = rig.client.mark();
  const post = await invoke('channels.post', { channelId: channel.id, text: `@Owl steps:${JSON.stringify(steps)}` });
  await rig.client.waitFor((e) => e.type === 'turnEnd', { from: mark, ms: 30_000 });
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.locator(`#chFeed .post[data-post-id="${post.id}"] .thread-summary`).click();
  const thread = { name: 'thread', card: '#chThread .post-presents .present-visualization', lane: '.col-lane' };
  await page.waitForFunction((s) => document.querySelectorAll(s + ' iframe').length >= 2, thread.card);
  assert.equal(await page.locator(thread.card).count(), 2, 'the thread shows the wide and the normal visualization');
  assert.ok(await page.locator(thread.card).first().evaluate((el) => el.classList.contains('visualize-wide')), 'the first one is mode:wide');
  await checkWiden(thread, 0, 'thread wide', { inside: true });
  await checkWiden(thread, 1, 'thread normal', { inside: true });

  // --- 360 幅: ［広げる］を出さず、横にはみ出さない ---
  await page.setViewportSize({ width: 360, height: 820 });
  await page.waitForFunction(() => innerWidth === 360);
  const narrow = await settled(thread, 0);
  assert.equal(narrow.widenDisplay, 'none', 'at 360 the widen button is not offered');
  assert.ok(narrow.right <= narrow.vw + 0.5 && narrow.left >= -0.5, `at 360 the card stays inside the screen (${narrow.left}-${narrow.right})`);
  assert.ok(narrow.scrollW <= narrow.vw, `at 360 the page does not scroll sideways (${narrow.scrollW} > ${narrow.vw})`);
  console.log(`thread 360: card ${narrow.left}-${narrow.right}, no widen button`);
  await page.setViewportSize({ width: 2560, height: 820 });
  await page.waitForFunction(() => innerWidth === 2560);

  // --- チャット（#thread .mw-body）: これまでどおり広がる ---
  const turn = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: `steps:${JSON.stringify({ steps: [{ text: `図にしました。\n${wide}\n下の段落です。` }] })}` });
  // 根を開き直すと最後に見ていた場所へ戻る。bot のチャンネルのままだと脇は bot の面で、チャットの行（data-session）が無い。
  // 先にチャットの会話を開いてから根を開き直す（チャットの面とその会話へ戻る）
  await page.goto(`${rig.url}#pleiad/chats/${turn.sessionId}`, { waitUntil: `load` });
  await page.waitForFunction(() => !document.body.classList.contains('channels'));
  await openPage(rig);
  await page.goto(`${rig.url}#pleiad/chats/${turn.sessionId}`, { waitUntil: `load` });
  const chat = { name: 'chat', card: '#thread .present-visualization', lane: '.mw-body' };
  await page.waitForFunction((s) => document.querySelectorAll(s + ' iframe').length >= 1, chat.card);
  await checkWiden(chat, 0, 'chat wide', { inside: false });

  assert.deepEqual(rig.pageErrors, []);
  console.log('OK');
} finally { await rig.close(); }
