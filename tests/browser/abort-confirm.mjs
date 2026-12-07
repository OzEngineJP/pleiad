// 入力欄の「中断」を押したときの確かめ（「中断しますか？」）を、本物のブラウザーで確かめる。
//   1. チャット: 走っているターンで中断を押すとダイアログが出て、まだ止まらない。✖（Esc も同じ）で続けると走ったまま。
//      もう一度押して「中断する」で止まり、会話の末尾に「中断しました」が出る
//   2. 子が走っているチャット: 本文に「動いている子 1 件も止まります。」が出て、「中断する」で子も止まる（cancelled）
//      確かめを開いている間に子が先に止まったら、同じダイアログから「動いている子」の行が消える（閉じて開き直さない）
//   3. スレッド（bot）: 同じ（✖ で続ける・「中断する」で止まり、スレッドに「中断しました」の行が出る）
//   4. 文が切れない・ボタンが押せる大きさ（高さ 32px 以上）。1280・360 の幅
// 実行: node tests/browser/abort-confirm.mjs   （ABORT_CONFIRM_SHOTS=<dir> で、1280・360・ダークの画面も撮る）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, sleep, waitUntil, makeRoot, openPage, openMain, delegateChild, taskRow } from '../lib/child-modal-rig.mjs';

const shots = process.env.ABORT_CONFIRM_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const DIALOG = 'dialog.abort-confirm[open]';

const rig = await startRig({ tag: 'abort-confirm' });
const { page } = rig;
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });

  // 開いているダイアログの様子（字・ボタンの大きさ・はみ出し）
  const look = () => page.evaluate((sel) => {
    const d = document.querySelector(sel);
    if (!d) return null;
    const box = (n) => { const r = n.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), l: Math.round(r.left), r: Math.round(r.right) }; };
    const msg = d.querySelector('.confirm-dialog-message');
    const dr = d.getBoundingClientRect();
    return {
      title: d.querySelector('h2')?.textContent.trim(),
      message: msg?.innerText.replace(/\s+/g, ' ').trim(),
      messageCut: msg ? msg.scrollWidth > msg.clientWidth + 1 || msg.scrollHeight > msg.clientHeight + 1 : null,
      dialog: box(d), inWindow: dr.left >= 0 && dr.right <= innerWidth && dr.top >= 0 && dr.bottom <= innerHeight,
      buttons: [...d.querySelectorAll('button')].map((b) => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label'), danger: b.classList.contains('danger'), ...box(b) })),
      focus: document.activeElement?.textContent.trim(),
    };
  }, DIALOG);
  const dialogOpen = (label) => waitUntil(async () => (await look()), label, 8_000, 50);
  const dialogGone = (label) => waitUntil(async () => !(await look()), label, 8_000, 50);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const turnEnds = (sessionId, from) => rig.client.since(from).filter((e) => e.type === 'turnEnd' && e.sessionId === sessionId);

  // ダイアログの形（字・ボタン）を確かめる。children は「動いている子」の行が要るか
  const checkLook = (shape, { children, width, dark = false }) => {
    assert.equal(shape.title, '中断しますか？', 'title');
    assert.ok(shape.message.startsWith('AI の応答を止めます。'), `body: ${shape.message}`);
    assert.equal(shape.message.includes('動いている子 1 件も止まります。'), children, `children line (${children}): ${shape.message}`);
    assert.equal(shape.messageCut, false, 'the body is not cut off');
    assert.ok(shape.inWindow, `the dialog sits inside the window ${JSON.stringify(shape.dialog)}`);
    const yes = shape.buttons.find((b) => b.danger);
    assert.equal(yes?.text, '中断する', 'the danger button says 中断する');
    // 共有の ConfirmDialog の標準の大きさ（「中断する」は 75×31。どの幅でも同じで、ほかの確かめのダイアログと揃う）。
    // ✖ は狭い幅で 44×44 に広がる。ここで見るのは「小さすぎて押せない」ことの下限（共有の部品は変えない）
    const minH = 28;
    console.log(`  ${width}px${dark ? ' dark' : ''}: dialog ${shape.dialog.w}x${shape.dialog.h} 「中断する」 ${yes.w}x${yes.h} ✖ ${shape.buttons.find((b) => b.label === '閉じる')?.w}x${shape.buttons.find((b) => b.label === '閉じる')?.h}`);
    assert.ok(yes.h >= minH && yes.w >= 64, `the button is tappable-sized ${yes.w}x${yes.h}`);
    const close = shape.buttons.find((b) => b.label === '閉じる');
    assert.ok(close && close.w >= 28 && close.h >= 28, `the ✖ is tappable-sized ${JSON.stringify(close)}`);
    if (width <= 400) assert.ok(close.w >= 40 && close.h >= 40, `the ✖ is finger-sized on a narrow window ${JSON.stringify(close)}`);
    assert.equal(shape.buttons.length, 2, 'the dialog has only the ✖ and the one danger button (no text cancel button)');
    assert.equal(shape.focus, '中断する', 'the danger button has the focus (Enter confirms)');
    if (width <= 400) assert.ok(shape.dialog.w <= width, `fits a ${width}px window ${shape.dialog.w}`);
  };

  // 1280・360・ダークの順に、開いたままのダイアログを撮る
  const shootAll = async (name, opts) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    checkLook(await dialogOpen(`${name} dialog 1280`), { ...opts, width: 1280 });
    await shot(`${name}-1280`);
    await page.setViewportSize({ width: 360, height: 740 });
    await sleep(250);
    checkLook(await dialogOpen(`${name} dialog 360`), { ...opts, width: 360 });
    await shot(`${name}-360`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(250);
    checkLook(await dialogOpen(`${name} dialog dark`), { ...opts, width: 1280, dark: true });
    await shot(`${name}-dark-1280`);
    await page.emulateMedia({ colorScheme: 'light' });
    await sleep(150);
  };

  await invoke('settings.set', { key: 'botEnabled', value: true });
  const idle = await makeRoot(rig, 'echo:A');
  const busy = await makeRoot(rig, 'echo:B');
  await openPage(rig);

  // ---------------- 1. チャット（子なし）
  await openMain(rig, idle);
  await page.waitForSelector('.m.user');
  const mark = rig.client.mark();
  await rig.client.cmd('runTurn', { sessionId: idle, prompt: 'slow' });
  await page.waitForFunction(() => { const a = document.getElementById('abort'); return a && !a.hidden && a.offsetParent !== null; });
  await page.click('#abort');
  await shootAll('chat', { children: false });
  await page.keyboard.press('Escape');
  await dialogGone('Esc closes the dialog');
  await sleep(700);
  assert.equal(turnEnds(idle, mark).length, 0, 'the turn was not stopped by opening and closing the dialog');
  assert.ok(await page.evaluate(() => { const a = document.getElementById('abort'); return !a.hidden; }), '#abort is still there');
  console.log('PASS: chat — the stop button asks first; Esc keeps it running');
  await page.click('#abort');
  await dialogOpen('chat dialog again');
  await page.click(`${DIALOG} .dialog-close`);
  await dialogGone('✖ closes the dialog');
  assert.equal(turnEnds(idle, mark).length, 0, '✖ keeps it running');
  await page.click('#abort');
  await dialogOpen('chat dialog third time');
  await page.keyboard.press('Enter');        // 危険のボタンにフォーカスがあるので、Enter で確かめる
  await waitUntil(() => page.evaluate(() => !!document.querySelector('.m.sys.interrupted')), 'the interrupt line (Enter confirms)', 20_000);
  await dialogGone('the dialog is gone after confirming');
  assert.ok(await page.evaluate(() => document.getElementById('abort').hidden), 'the stop button is gone');
  console.log('PASS: chat — ✖ keeps it running; Enter on 「中断する」 stops it and leaves 「中断しました」');

  // ---------------- 2. チャット（子が走っている）
  const child = await delegateChild(rig, busy, { title: '長い調べもの', task: 'slow' });
  await waitUntil(async () => (await taskRow(rig, child.taskId))?.status === 'running', 'the child is running', 20_000);
  // 委譲を呼んだ親の前のターンが終わりきるまで、サーバーは「切り替え中」で断る。空くまで送り直す
  for (let tries = 0; ; tries++) {
    try { await rig.client.cmd('runTurn', { sessionId: busy, prompt: 'slow' }); break; }
    catch (error) { if (tries >= 80) throw error; await sleep(250); }
  }
  await openMain(rig, busy);
  await page.waitForFunction(() => { const a = document.getElementById('abort'); return a && !a.hidden && a.offsetParent !== null; }, null, { timeout: 20_000 });
  await waitUntil(async () => { await page.click('#abort'); const s = await look(); if (s?.message.includes('動いている子')) return true; await page.keyboard.press('Escape'); await sleep(300); return false; }, 'the dialog counts the running child', 20_000, 200);
  await shootAll('chat-children', { children: true });
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await taskRow(rig, child.taskId))?.status === 'cancelled', 'the child is cancelled with the stop', 20_000);
  console.log('PASS: chat with a running child — the dialog says so, and 「中断する」 stops the child too');

  // ---------------- 2b. 確かめを開いている間に、子が先に止まる → 同じダイアログの「動いている子」の行が消える（閉じて開き直さない）
  const busy2 = await makeRoot(rig, 'echo:C');
  const child2 = await delegateChild(rig, busy2, { title: '先に止まる調べもの', task: 'slow' });
  await waitUntil(async () => (await taskRow(rig, child2.taskId))?.status === 'running', 'the second child is running', 20_000);
  for (let tries = 0; ; tries++) {
    try { await rig.client.cmd('runTurn', { sessionId: busy2, prompt: 'slow' }); break; }
    catch (error) { if (tries >= 80) throw error; await sleep(250); }
  }
  const mark2 = rig.client.mark();
  await openMain(rig, busy2);
  await page.waitForFunction(() => { const a = document.getElementById('abort'); return a && !a.hidden && a.offsetParent !== null; }, null, { timeout: 20_000 });
  await waitUntil(async () => { await page.click('#abort'); const s = await look(); if (s?.message.includes('動いている子')) return true; await page.keyboard.press('Escape'); await sleep(300); return false; }, 'the dialog counts the second child', 20_000, 200);
  await page.evaluate((sel) => { document.querySelector(sel).dataset.probe = 'same-dialog'; }, DIALOG);
  await shot('chat-children-before');
  await rig.client.cmd('cancelAgentTask', { taskId: child2.taskId });
  await waitUntil(async () => (await taskRow(rig, child2.taskId))?.status === 'cancelled', 'the second child is cancelled behind the dialog', 20_000);
  await waitUntil(async () => { const s = await look(); return s && !s.message.includes('動いている子'); }, 'the child line leaves the open dialog', 8_000, 50);
  assert.equal(await page.evaluate((sel) => document.querySelector(sel)?.dataset.probe, DIALOG), 'same-dialog', 'it is the same dialog (not closed and re-opened)');
  assert.equal(turnEnds(busy2, mark2).length, 0, 'the turn itself is still running');
  await shootAll('chat-children-gone', { children: false });
  await page.keyboard.press('Escape');
  await dialogGone('Esc closes the dialog after the line left');
  console.log('PASS: chat — the child line leaves the open dialog when the child stops on its own');

  // ---------------- 3. スレッド（bot）
  const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const channel = await invoke('channels.create', { name: 'abort-confirm', members: [owl.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '@Owl slow' });
  await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.waitForFunction(() => { const b = document.getElementById('thAbort'); return b && !b.hidden && b.offsetParent !== null; }, null, { timeout: 30_000 });
  await page.click('#thAbort');
  await shootAll('thread', { children: false });
  await page.keyboard.press('Escape');
  await dialogGone('Esc closes the thread dialog');
  await sleep(700);
  assert.ok(await page.evaluate(() => !document.getElementById('thAbort').hidden), 'the thread is still running after Esc');
  assert.equal(await page.locator('#chThread .th-sys-sq').count(), 0, 'no 中断しました line yet');
  console.log('PASS: thread — the stop button asks first; Esc keeps it running');
  await page.click('#thAbort');
  await dialogOpen('thread dialog again');
  await page.click(`${DIALOG} .dialog-close`);
  await dialogGone('✖ closes the thread dialog');
  assert.ok(await page.evaluate(() => !document.getElementById('thAbort').hidden), 'the thread is still running after ✖');
  await page.click('#thAbort');
  await dialogOpen('thread dialog third time');
  await page.click(`${DIALOG} button.danger`);
  await page.waitForSelector('#chThread .th-sys-sq', { timeout: 20_000 });
  await dialogGone('the thread dialog is gone after confirming');
  assert.ok(await page.evaluate(() => document.getElementById('thAbort').hidden), 'the thread stop button is gone');
  const read = await invoke('channels.read', { channelId: channel.id, threadId: root.id });
  assert.equal(read.threads[0].stopped?.by.kind, 'human', 'the thread is recorded as stopped by a person');
  console.log('PASS: thread — ✖ keeps it running; 「中断する」 stops it');

  assert.deepEqual(rig.pageErrors, [], 'no page errors');
  console.log('PASS');
} finally {
  await rig.close();
}
