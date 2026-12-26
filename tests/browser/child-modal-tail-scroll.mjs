// 委譲した子の会話をモーダル（#workDialog）で開いたとき、末尾から読み、上へ巻き戻すと前を遅延ロードし、
// ライブの追記が末尾に追従することを実ブラウザーで確かめる。
// 実行: node tests/browser/child-modal-tail-scroll.mjs
import assert from 'node:assert/strict';
import {
  startRig, openPage, makeRoot, delegateChild, waitChildDone, writeScript, historyScript, tailScript, startScript, runScript, openChildModal, closeChildModal, waitUntil,
} from '../lib/child-modal-rig.mjs';
import { WINDOW_BYTES } from '../../web/history-sync.mjs';
import { screenCount } from '../../web/history-page.mjs';

const rig = await startRig({ tag: 'child-modal-tail' });
const { page } = rig;
try {
  console.log(`fake server pid=${rig.server.child.pid} port=${rig.server.port}`);
  const loadCalls = [];
  const loadReplies = new Map();
  // holdOlder の間は、手前の読み足しの返事を画面へ届けずに止める。止めないと、基準の行を採る時点が描き足しの前か後かが
  // 返事の速さで変わり、後で採った回は何も比べない
  let holdOlder = false;
  const held = [];
  await page.routeWebSocket((url) => url.pathname === '/ws', (browserSocket) => {
    const serverSocket = browserSocket.connectToServer();
    const olderIds = new Set();
    browserSocket.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.command === 'loadSession') {
        loadCalls.push({ id: String(m.id), args: m.args ?? {}, bulk: m.bulk === true });
        if (m.args?.older) olderIds.add(String(m.id));
      }
      serverSocket.send(raw);
    });
    serverSocket.onMessage((raw) => {
      const text = String(raw);
      const m = JSON.parse(text);
      if (m.kind === 'response' && m.id != null && m.result?.messages) {
        loadReplies.set(String(m.id), {
          base: m.result.base, total: m.result.total, len: m.result.messages.length, bytes: Buffer.byteLength(text),
        });
      }
      if (holdOlder && m.kind === 'response' && olderIds.has(String(m.id))) held.push(() => browserSocket.send(raw));
      else browserSocket.send(raw);
    });
  });
  // ResizeObserver の知らせまで含めて、描画が済むのを待つ。scrollTop が数コマ変わらないことも見る
  const settleFrames = () => page.evaluate(() => new Promise((resolve) => {
    const b = document.getElementById('workBody');
    let last = b.scrollTop, calm = 0;
    const tick = () => {
      calm = b.scrollTop === last ? calm + 1 : 0;
      last = b.scrollTop;
      if (calm >= 3) resolve(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));

  const parent = await makeRoot(rig, 'echo:Tail親');
  await openPage(rig);
  const histA = writeScript(rig.base, 'histA', historyScript({ messages: 300, tools: 40, tag: '長子A' }));
  const childA = await delegateChild(rig, parent, { title: '長い子A', task: `steps:@${histA}` });
  await waitChildDone(rig, childA.taskId, 180_000);

  // ---- 1. 300 件の子を開いた直後に最新が見えており、初回は末尾の 1 ページだけを読む ----
  const tOpen0 = Date.now();
  await openChildModal(rig, parent, childA.taskId);
  await waitUntil(() => page.evaluate(() => document.getElementById('workBody').textContent.includes('長子A 299:')), 'latest message visible in modal', 30_000, 30);
  const latestMs = Date.now() - tOpen0;

  // backfill 完了後に末尾にいることも待つ
  await waitUntil(() => page.evaluate(() => {
    const b = document.getElementById('workBody');
    return b.scrollHeight > b.clientHeight && (b.scrollHeight - b.scrollTop - b.clientHeight) <= 4;
  }), 'tail window settled at bottom', 15_000, 50);

  const initialState = await page.evaluate(() => {
    const b = document.getElementById('workBody');
    const br = b.getBoundingClientRect();
    const rows = [...b.querySelectorAll('.thread > .mw[data-key]')];
    const last = rows.at(-1);
    const lr = last?.getBoundingClientRect();
    return {
      gap: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight),
      rowCount: rows.length, height: b.clientHeight,
      hasOld0: b.textContent.includes('長子A 0:'),
      hasLatest: b.textContent.includes('長子A 299:'),
      lastInView: lr ? (lr.top < br.bottom + 2 && lr.bottom > br.top) : false,
    };
  });
  assert.ok(initialState.hasLatest && initialState.lastInView && initialState.gap <= 4, `modal opened at tail: ${JSON.stringify(initialState)}`);
  assert.ok(!initialState.hasOld0, `earliest history is NOT loaded on initial open: ${JSON.stringify(initialState)}`);

  const childAInitial = loadCalls.filter(c => c.args.sessionId === childA.childId && !c.args.older);
  assert.equal(childAInitial.length, 1, `only 1 initial loadSession call (${childAInitial.length})`);
  assert.equal(childAInitial[0].args.tail, screenCount(initialState.height), 'initial tail matches the modal height');
  assert.equal(childAInitial[0].args.exact, true);
  assert.equal(childAInitial[0].args.lazy, true, 'initial lazy=true');
  const firstReply = loadReplies.get(childAInitial[0].id);
  assert.ok(firstReply?.bytes <= WINDOW_BYTES, 'the initial response fits the byte budget');
  assert.ok(firstReply && firstReply.base > 200 && firstReply.len === childAInitial[0].args.tail && firstReply.total >= 300,
    `only 1 tail page fetched on open: ${JSON.stringify(firstReply)}`);
  console.log(`PASS 1: 300-msg child opened at tail in ${latestMs}ms (base=${firstReply.base}, len=${firstReply.len}, total=${firstReply.total})`);

  // ---- 2. 上へ巻き戻すと前を少しずつ遅延ロードし、位置が飛ばない ----
  // 手前は人が上へ巻いたときだけ読む（web/pull-up.mjs）。プログラムで scrollTop を変えるのでなく、ホイールで先頭まで巻く
  const bodyBox = await page.locator('#workBody').boundingBox();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  // 巻ける量が「末尾と見なす」幅（40px）より短い窓から始める。一番上まで巻いても末尾扱いになり、
  // 読み足した後に末尾へ戻していた（読んでいる行が、巻ける量だけ上へ飛ぶ）。フォントで行の高さが違っても同じ形になるように、窓の高さで合わせる
  const range = await page.evaluate(() => {
    const b = document.getElementById('workBody');
    b.style.boxSizing = 'border-box';
    b.style.flex = 'none';
    b.style.height = `${b.offsetHeight + b.scrollHeight - b.clientHeight - 20}px`;
    b.scrollTop = b.scrollHeight;
    return b.scrollHeight - b.clientHeight;
  });
  assert.ok(range > 0 && range < 40, `the first older load starts from a barely scrollable window (${range})`);
  holdOlder = true;
  let olderLoads = 0;
  for (let i = 0; i < firstReply.base; i++) {
    const rowsBefore = await page.evaluate(() => document.querySelectorAll('#workBody .thread > .mw[data-key]').length);
    await page.mouse.wheel(0, -100_000);
    const trigger = await waitUntil(async () => {
      if (held.length) return 'held';
      if (await page.evaluate(() => document.getElementById('workBody').textContent.includes('長子A 0:'))) return 'all-loaded';
      return false;
    }, `older page #${i}`, 10_000, 20);
    if (trigger === 'all-loaded') break;
    // 返事を止めたまま、巻き終わって読み込み中の表示が出た画面で基準の行を採る。
    // ホイールの巻きが表示の差し込みより後に効くと scrollTop が 0 になり、読み足した分が表示より低ければ
    // 上に場所が無いので位置は保てない。いつも「表示のすぐ下を読んでいる」位置から測る
    await settleFrames();
    await page.evaluate(() => {
      const b = document.getElementById('workBody');
      b.scrollTop = Math.max(b.scrollTop, b.querySelector('.older-load').offsetHeight);
    });
    await settleFrames();
    const anchor = await waitUntil(() => page.evaluate(() => {
      const b = document.getElementById('workBody');
      const line = b.getBoundingClientRect().top + 80;
      const rows = [...b.querySelectorAll('.thread > .mw[data-key]')];
      const target = rows.slice(1).find(r => r.dataset.key?.startsWith('m:') && r.classList.contains('height-ready') && r.getBoundingClientRect().bottom > line);
      return target ? { key: target.dataset.key, top: target.getBoundingClientRect().top } : null;
    }), `reading anchor settled #${i}`, 5_000, 10);
    olderLoads++;
    for (const release of held.splice(0)) release();
    await waitUntil(() => page.evaluate((count) => document.querySelectorAll('#workBody .thread > .mw[data-key]').length > count, rowsBefore),
      `older rows painted #${i}`, 10_000, 30);
    await settleFrames();
    const after = await page.evaluate((key) => {
      const b = document.getElementById('workBody');
      const r = b.querySelector(`.thread > .mw[data-key="${key}"]`);
      return {
        top: r ? r.getBoundingClientRect().top : null,
        scrollTop: Math.round(b.scrollTop),
        hasOld0: b.textContent.includes('長子A 0:'),
      };
    }, anchor.key);
    assert.ok(after.top != null, `anchor ${anchor.key} remained connected after older load`);
    const drift = Math.abs(after.top - anchor.top);
    assert.ok(drift <= 12, `scroll position preserved without jumping on older load #${i}: drift=${drift.toFixed(1)}px anchor=${JSON.stringify(anchor)} after=${JSON.stringify(after)}`);
    assert.ok(after.scrollTop > 0, `scrollTop shifted down to hold reading position (${after.scrollTop})`);
    if (after.hasOld0) break;
  }
  holdOlder = false;
  assert.ok(olderLoads >= 2, `lazy-loaded multiple older pages (${olderLoads})`);
  assert.ok(await page.evaluate(() => document.getElementById('workBody').textContent.includes('長子A 0:')), 'reached earliest message after scrolling up');
  console.log(`PASS 2: lazy-loaded ${olderLoads} older pages up to base=0 with preserved scroll position`);

  await closeChildModal(rig);

  // ---- 3. ライブの子: 末尾で見ていると追従し、上に巻き戻している間は飛ばない ----
  const histB = writeScript(rig.base, 'histB', historyScript({ messages: 140, tools: 15, tag: '進行子B' }));
  const childB = await delegateChild(rig, parent, { title: '進行中の子B', task: `steps:@${histB}` });
  await waitChildDone(rig, childB.taskId, 180_000);
  await openChildModal(rig, parent, childB.taskId);
  await waitUntil(() => page.evaluate(() => {
    const b = document.getElementById('workBody');
    return b.textContent.includes('進行子B 139:') && (b.scrollHeight - b.scrollTop - b.clientHeight) <= 4;
  }), 'child B settled at bottom');

  const liveFile1 = writeScript(rig.base, 'liveB1', tailScript({ rounds: 3, tag: 'ライブ追記' }));
  const waitTurn1 = await startScript(rig, childB.childId, liveFile1);
  await waitUntil(() => page.evaluate(() => document.getElementById('workBody').textContent.includes('ライブ追記 2:')), 'live stream appended in modal', 30_000, 50);
  await waitTurn1();
  await waitUntil(() => page.evaluate(() => {
    const b = document.getElementById('workBody');
    return b.textContent.includes('ライブ追記 2:') && (b.scrollHeight - b.scrollTop - b.clientHeight) <= 8;
  }), 'auto-scrolled to bottom on live append', 10_000, 50);
  console.log('PASS 3a: live stream appended and auto-scrolled at bottom');

  // 上へ離れてから次のターンを流す（読んでいる行が飛ばない）
  const beforeMid = await page.evaluate(() => {
    const b = document.getElementById('workBody');
    b.scrollTop = Math.max(40, b.scrollHeight - b.clientHeight - 700);
    const br = b.getBoundingClientRect();
    const vis = [...b.querySelectorAll('.thread > .mw[data-key]')].find(r => r.getBoundingClientRect().top >= br.top);
    return { key: vis?.dataset.key, top: vis?.getBoundingClientRect().top, gap: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight) };
  });
  assert.ok(beforeMid.gap > 200 && beforeMid.key, `scrolled away from bottom: ${JSON.stringify(beforeMid)}`);

  const liveFile2 = writeScript(rig.base, 'liveB2', tailScript({ rounds: 2, tag: '離脱追伸' }));
  await runScript(rig, childB.childId, liveFile2);
  await waitUntil(() => page.evaluate(() => document.getElementById('workBody').textContent.includes('離脱追伸 1:')), 'second turn synced in background', 15_000, 50);
  const afterMid = await page.evaluate((key) => {
    const b = document.getElementById('workBody');
    const r = b.querySelector(`.thread > .mw[data-key="${key}"]`);
    return {
      top: r ? r.getBoundingClientRect().top : null,
      gap: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight),
    };
  }, beforeMid.key);
  assert.ok(afterMid.gap > 200, `did not jump to bottom while reading older messages: gap=${afterMid.gap}`);
  assert.ok(afterMid.top != null && Math.abs(afterMid.top - beforeMid.top) <= 12,
    `reading position preserved across turnEnd: ${beforeMid.top?.toFixed(1)} -> ${afterMid.top?.toFixed(1)}`);
  console.log('PASS 3b: reading position preserved when live turn ends while scrolled up');

  assert.deepEqual(rig.pageErrors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await closeChildModal(rig).catch(() => {});
  await rig.close();
}
