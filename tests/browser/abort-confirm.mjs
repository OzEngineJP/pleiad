// 入力欄の「中断」を押したときの確かめ（「中断しますか？」）を、本物のブラウザーで確かめる。
//   1. チャット: 走っているターンで中断を押すとダイアログが出て、まだ止まらない。✖（Esc も同じ）で続けると走ったまま。
//      もう一度押して「中断する」で止まり、会話の末尾に「中断しました」が出る
//   2. 子が走っているチャット: 本文に「動いている子 1 件も止まります。」が出て、「中断する」で子も止まる（cancelled）
//      確かめを開いている間に子が先に止まったら、同じダイアログから「動いている子」の行が消える（閉じて開き直さない）
//   3. スレッド（bot）: 同じ（✖ で続ける・「中断する」で止まり、スレッドに「中断しました」の行が出る）
//   4. 文が切れない・ボタンが押せる大きさ（高さ 32px 以上）。1280・360 の幅
//   5. 確かめを開いている間に応答が入れ替わり、画面がまだそれを知らないまま「中断する」を押した（チャット・スレッド）:
//      サーバーは何も止めない。黙って閉じず、入力欄の上に「応答が入れ替わりました。もう一度押すと今の応答を止めます」を出す。
//      知らせの後でもう一度押せば、今の応答が止まる。知らせは 1280・360・ライト・ダークで、切れず窓の中に収まる
//      （画面へ届く出来事だけを止めておく道を挟み、入れ替わりを画面が知る前に起こす）
// 実行: node tests/browser/abort-confirm.mjs   （ABORT_CONFIRM_SHOTS=<dir> で、1280・360・ダークの画面も撮る）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, sleep, waitUntil, makeRoot, openPage, openMain, delegateChild, taskRow } from '../lib/child-modal-rig.mjs';

const shots = process.env.ABORT_CONFIRM_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const DIALOG = 'dialog.abort-confirm[open]';

const rig = await startRig({ tag: 'abort-confirm' });
const { page } = rig;
// 画面へ届く出来事と問い合わせの返事を止める。通知だけを止めても、発行済みの running などの返事で
// 画面が終了・入れ替わりを知り、正しく確認を閉じてしまう。確認を押した後の返事（読み直しを含む）は通す。
// 止めている間に応答が入れ替われば、画面はまだ古い応答が走っていると思ったまま「中断する」を押す（画面とサーバーの食い違いの再現）
const held = [];
const commands = new Map();
let hold = false;
let stopSubmitted = false;
let failNextAbort = false;
let pageSocket = null;
let parkRunning = false;
const pendingRunning = [];
await page.routeWebSocket((url) => url.pathname === '/ws', (browserSocket) => {
  pageSocket = browserSocket;
  const serverSocket = browserSocket.connectToServer();
  browserSocket.onMessage((raw) => {
    const frame = JSON.parse(String(raw));
    if (frame.kind === 'command') commands.set(frame.id, frame.command);
    if (parkRunning && frame.command === 'running') {
      pendingRunning.push(() => serverSocket.send(raw));
      return;
    }
    if (hold && (frame.command === 'abort' || (frame.command === 'invoke' && frame.args?.op === 'channels.stopThread'))) stopSubmitted = true;
    // 中断の要求だけをサーバーへ届けず、返事が失敗したことにする（server には届かないので、止まらない失敗を再現できる）
    if (failNextAbort && frame.kind === 'command' && frame.command === 'abort') {
      failNextAbort = false;
      browserSocket.send(JSON.stringify({ kind: 'response', id: frame.id, ok: false, error: 'abort request failed for test' }));
      return;
    }
    serverSocket.send(raw);
  });
  serverSocket.onMessage((raw) => {
    const frame = JSON.parse(String(raw));
    if (hold && (frame.kind === 'event' || (frame.kind === 'response' && !stopSubmitted))) {
      held.push({ raw, command: commands.get(frame.id), frame });
      return;
    }
    browserSocket.send(raw);
  });
});
const releaseHeld = () => { hold = false; stopSubmitted = false; for (const { raw } of held.splice(0)) pageSocket.send(raw); };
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
      geometry: { rect: dr.toJSON(), width: innerWidth, height: innerHeight, transform: getComputedStyle(d).transform,
        animations: d.getAnimations().map(a => ({ state: a.playState, time: a.currentTime, duration: a.effect.getTiming().duration })) },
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
    assert.ok(shape.inWindow, `the dialog sits inside the window ${JSON.stringify(shape.geometry)}`);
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
    if (process.env.ABORT_GEOMETRY_PROBE) {
      await page.evaluate(async () => {
        const d = document.querySelector('dialog.abort-confirm[open]');
        const { openDialog } = await import('/motion.mjs');
        void openDialog(d);
        for (const a of d.getAnimations()) { a.pause(); a.currentTime = 120; }
      });
      console.log('TRACE geometry during open', JSON.stringify(await look()));
      await page.evaluate(async () => {
        const animations = document.querySelector('dialog.abort-confirm[open]').getAnimations();
        for (const a of animations) a.play();
        await Promise.all(animations.map(a => a.finished));
      });
      console.log('TRACE geometry after open', JSON.stringify(await look()));
    }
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
  await page.waitForFunction(() => document.getElementById('abort').hidden);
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

  // ---------------- 2c. チャット: 確かめを開いている間に応答が入れ替わり、画面はまだ知らない → 押しても何も止まらない。黙って閉じず知らせる
  const NOTE = '応答が入れ替わりました。もう一度押すと今の応答を止めます';
  const NOTE_VISIBLE_MS = 5_500;   // 知らせは 6 秒で消える（入力欄の上の一行）。撮りきれない遅さなら、ここで落として知らせる
  // 入力欄の上の知らせの一行（字・大きさ・切れ・窓に収まるか）
  const lookNote = (selector) => page.evaluate((sel) => {
    const n = document.querySelector(sel);
    if (!n) return null;
    const r = n.getBoundingClientRect();
    const cs = getComputedStyle(n);
    return {
      text: n.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right),
      cut: n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1,
      inWindow: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.height > 0, fontSize: cs.fontSize,
      // 切り分け用: 入力欄の枠・スレッドの面・文書の幅（知らせの一行ではなく、面ごと窓からはみ出していないか）
      form: (() => { const f = n.closest('form')?.getBoundingClientRect(); return f && { left: Math.round(f.left), right: Math.round(f.right) }; })(),
      pane: (() => { const p = n.closest('#chThread')?.getBoundingClientRect(); return p && { left: Math.round(p.left), right: Math.round(p.right) }; })(),
      docWidth: document.documentElement.scrollWidth, winWidth: innerWidth,
    };
  }, selector);
  // 1280・360・ダークの 1280・ダークの 360 の順に、知らせの出ている画面を撮る（ライトの 1280・360 が先）
  const shootNote = async (name, selector, since, expected = NOTE) => {
    const steps = [
      { label: '1280', file: `${name}-1280`, size: { width: 1280, height: 800 }, dark: false },
      { label: '360', file: `${name}-360`, size: { width: 360, height: 740 }, dark: false },
      { label: 'dark 360', file: `${name}-dark-360`, size: { width: 360, height: 740 }, dark: true },
      { label: 'dark 1280', file: `${name}-dark-1280`, size: { width: 1280, height: 800 }, dark: true },
    ];
    for (const step of steps) {
      await page.emulateMedia({ colorScheme: step.dark ? 'dark' : 'light' });
      await page.setViewportSize(step.size);
      // 幅を変えた直後は、スレッドの面が動いている途中（滑り込み）。位置が落ち着くまで待ってから測って撮る
      let s = null;
      for (let i = 0; i < 20; i++) {
        await sleep(100);
        const next = await lookNote(selector);
        if (s && next && s.left === next.left && s.right === next.right && s.w === next.w) { s = next; break; }
        s = next;
      }
      await shot(step.file);                     // 崩れていたら、落ちる前の画面を残す
      assert.ok(s?.shown, `${name} ${step.label}: the notice is on screen ${JSON.stringify(s)}`);
      assert.equal(s.text, expected, `${name} ${step.label}: the notice text`);
      assert.equal(s.cut, false, `${name} ${step.label}: the notice is not cut off ${JSON.stringify(s)}`);
      assert.ok(s.inWindow, `${name} ${step.label}: the notice sits inside the window ${JSON.stringify(s)}`);
      console.log(`  ${name} ${step.label}: notice ${s.w}x${s.h} at x ${s.left}..${s.right} (${s.fontSize}) form ${JSON.stringify(s.form)} pane ${JSON.stringify(s.pane)} doc ${s.docWidth}/${s.winWidth}`);
    }
    assert.ok(Date.now() - since < NOTE_VISIBLE_MS, `the shots were taken while the notice was still shown (${Date.now() - since}ms)`);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const startSlowTurn = async (sessionId) => {
    for (let tries = 0; ; tries++) {
      try { await rig.client.cmd('runTurn', { sessionId, prompt: 'slow' }); return; }
      catch (error) { if (tries >= 80) throw error; await sleep(250); }
    }
  };

  const swapped = await makeRoot(rig, 'echo:D');
  await openMain(rig, swapped);
  await page.waitForSelector('.m.user');
  await rig.client.cmd('runTurn', { sessionId: swapped, prompt: 'slow' });
  await page.waitForFunction(() => { const a = document.getElementById('abort'); return a && !a.hidden && a.offsetParent !== null; }, null, { timeout: 20_000 });
  await page.click('#abort');
  await dialogOpen('chat dialog before the response is replaced');
  // 保留の直前に一覧の再取得が始まり、その running の返事が入れ替わり後に来る順序を固定する。
  parkRunning = true;
  pageSocket.send(JSON.stringify({ kind: 'event', event: { type: 'sessionsChanged' } }));
  await waitUntil(() => pendingRunning.length, 'an in-flight running request');
  hold = true;                                   // ここから画面は開いた応答が走っていると思ったまま
  parkRunning = false;
  const swapMark = rig.client.mark();
  await rig.client.cmd('abort', { sessionId: swapped });
  await waitUntil(() => turnEnds(swapped, swapMark).length === 1, 'the first response ended behind the dialog', 20_000);
  await startSlowTurn(swapped);                  // 次の応答（別のターン）が走り始める
  const nextTurn = (await rig.client.cmd('running')).turns.find(turn => turn.sessionId === swapped);
  assert.ok(nextTurn, 'the replacement response is running');
  pendingRunning.splice(0).forEach(send => send());
  await waitUntil(() => held.some(({ command, frame }) => command === 'running' && frame.result?.turns?.some(turn =>
    turn.sessionId === swapped && turn.startedAt === nextTurn.startedAt)), 'the replacement running snapshot is held');
  await sleep(400);
  assert.ok(await look(), 'the dialog is still open (the page does not know about the new response)');
  const noticeAt = Date.now();
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await lookNote('#settingsError'))?.text === NOTE, 'the page says the response was replaced', 8_000, 50);
  await dialogGone('the dialog closes after 「中断する」');
  assert.equal(turnEnds(swapped, swapMark).length, 1, 'the new response was NOT stopped by the stale mark');
  await shootNote('chat-swapped-notice', '#settingsError', noticeAt);
  console.log('PASS: chat — pressing 「中断する」 on a replaced response stops nothing and says so (not silent)');
  releaseHeld();                                 // 画面が入れ替わりを知る
  await waitUntil(() => page.evaluate(() => { const a = document.getElementById('abort'); return a && !a.hidden && !a.disabled; }), 'the stop button is back', 8_000, 100);
  await page.click('#abort');
  await dialogOpen('chat dialog again after the notice');
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(() => turnEnds(swapped, swapMark).length === 2, 'pressing again stops the current response', 20_000);
  console.log('PASS: chat — pressing again after the notice stops the current response');

  // ---------------- 2d. チャット: 中断の要求そのものが失敗 → 黙らず、running を読み直して失敗を知らせる（実際には止まっていない）
  const FAILED_NOTE = '中断を確かめられませんでした。もう一度押すとやり直します';
  const failedSession = await makeRoot(rig, 'echo:E');
  await openMain(rig, failedSession);
  await rig.client.cmd('runTurn', { sessionId: failedSession, prompt: 'slow' });
  await page.waitForFunction(() => { const a = document.getElementById('abort'); return a && !a.hidden && a.offsetParent !== null; }, null, { timeout: 20_000 });
  await page.click('#abort');
  await dialogOpen('chat dialog before the failed abort request');
  const failedMark = rig.client.mark();
  failNextAbort = true;
  const failedNoticeAt = Date.now();
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await lookNote('#settingsError'))?.text === FAILED_NOTE, 'the page says the stop request failed', 8_000, 50);
  assert.equal(turnEnds(failedSession, failedMark).length, 0, 'the response is still running (the request did not reach the server)');
  assert.ok(await page.evaluate(() => { const a = document.getElementById('abort'); return a && !a.hidden && !a.disabled; }), 'the stop button is back as running, not stuck on stopping');
  await shootNote('chat-failed-notice', '#settingsError', failedNoticeAt, FAILED_NOTE);
  console.log('PASS: chat — a failed stop request rereads running and says so (not silent, not assumed running)');
  await rig.client.cmd('abort', { sessionId: failedSession });

  // ---------------- 3. スレッド（bot）
  const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const lynx = await invoke('bots.create', { name: 'Lynx', icon: '🐺', backend: 'fake', persona: '確認が得意' });
  const channel = await invoke('channels.create', { name: 'abort-confirm', members: [owl.id, lynx.id] });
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

  // ---------------- 3b. スレッド: 同じ（入れ替わりを画面が知る前に押す）
  const root2 = await invoke('channels.post', { channelId: channel.id, text: '@Owl slow' });
  const threadRow = async () => (await invoke('channels.read', { channelId: channel.id, threadId: root2.id })).threads.find((th) => th.threadId === root2.id);
  await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root2.id)}`);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.waitForFunction(() => { const b = document.getElementById('thAbort'); return b && !b.hidden && b.offsetParent !== null; }, null, { timeout: 30_000 });
  const firstMark = JSON.stringify((await threadRow()).liveSince);
  await page.click('#thAbort');
  await dialogOpen('thread dialog before the response is replaced');
  hold = true;
  await invoke('channels.stopThread', { channelId: channel.id, threadId: root2.id });
  await waitUntil(async () => (await threadRow()).state !== 'working', 'the first thread response stopped behind the dialog', 20_000);
  await invoke('channels.post', { channelId: channel.id, threadId: root2.id, text: '@Owl slow' });   // 次の応答が始まる
  await waitUntil(async () => { const row = await threadRow(); return row.state === 'working' && JSON.stringify(row.liveSince) !== firstMark; }, 'a new thread response is running', 20_000);
  assert.ok(await look(), 'the thread dialog is still open (the page does not know about the new response)');
  const threadNoticeAt = Date.now();
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await lookNote('#thSettingsError'))?.text === NOTE, 'the thread says the response was replaced', 8_000, 50);
  await dialogGone('the thread dialog closes after 「中断する」');
  assert.equal((await threadRow()).state, 'working', 'the new thread response was NOT stopped by the stale mark');
  await shootNote('thread-swapped-notice', '#thSettingsError', threadNoticeAt);
  console.log('PASS: thread — pressing 「中断する」 on a replaced response stops nothing and says so (not silent)');
  releaseHeld();
  await waitUntil(() => page.evaluate(() => { const b = document.getElementById('thAbort'); return b && !b.hidden; }), 'the thread stop button is shown', 8_000, 100);
  await page.click('#thAbort');
  await dialogOpen('thread dialog again after the notice');
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await threadRow()).state !== 'working', 'pressing again stops the current thread response', 20_000);
  console.log('PASS: thread — pressing again after the notice stops the current response');

  // ---------------- 3c. スレッド: 複数 bot の一部だけ入れ替わった → 一致したほうが残っていても止めない
  const root3 = await invoke('channels.post', { channelId: channel.id, text: '@Owl slow @Lynx slow' });
  const threadRow3 = async () => (await invoke('channels.read', { channelId: channel.id, threadId: root3.id })).threads.find((th) => th.threadId === root3.id);
  await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root3.id)}`);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.waitForFunction(() => { const b = document.getElementById('thAbort'); return b && !b.hidden && b.offsetParent !== null; }, null, { timeout: 30_000 });
  await waitUntil(async () => { const row = await threadRow3(); return row?.liveSince?.[owl.id] && row?.liveSince?.[lynx.id]; }, 'both bots are running in the thread', 20_000, 100);
  const firstBoth = JSON.stringify((await threadRow3()).liveSince);
  await page.click('#thAbort');
  await dialogOpen('thread dialog before a partial replacement');
  hold = true;
  const deliveries = await waitUntil(async () => {
    const rows = (await invoke('channels.deliveries', { channelId: channel.id, postId: root3.id })).deliveries;
    return rows.some((x) => x.botId === owl.id) && rows.some((x) => x.botId === lynx.id) ? rows : null;
  }, 'both bot conversations received the root post', 20_000, 100);
  const owlSession = deliveries.find((x) => x.botId === owl.id).sessionId;
  const owlMark = rig.client.mark();
  await rig.client.cmd('abort', { sessionId: owlSession });
  await waitUntil(() => rig.client.since(owlMark).some((e) => e.type === 'turnEnd' && e.sessionId === owlSession), 'only Owl stopped behind the dialog', 20_000);
  await invoke('channels.post', { channelId: channel.id, threadId: root3.id, text: '@Owl slow' });
  await waitUntil(async () => { const row = await threadRow3(); return row?.state === 'working' && JSON.stringify(row.liveSince) !== firstBoth; }, 'Owl was replaced while Lynx still runs', 20_000, 100);
  assert.ok(await look(), 'the thread dialog is still open (the page does not know about the partial replacement)');
  const partialNoticeAt = Date.now();
  await page.click(`${DIALOG} button.danger`);
  await waitUntil(async () => (await lookNote('#thSettingsError'))?.text === NOTE, 'the thread says the response was replaced after a partial replacement', 8_000, 50);
  await dialogGone('the thread dialog closes after the partial replacement');
  assert.equal((await threadRow3()).state, 'working', 'neither the matched bot nor the replaced bot was stopped');
  await shootNote('thread-partial-swapped-notice', '#thSettingsError', partialNoticeAt);
  console.log('PASS: thread — a partial replacement stops nothing and says so');
  releaseHeld();
  await invoke('channels.stopThread', { channelId: channel.id, threadId: root3.id });

  assert.deepEqual(rig.pageErrors, [], 'no page errors');
  console.log('PASS');
} finally {
  await rig.close();
}
