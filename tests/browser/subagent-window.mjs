// 作業の詳細のサブエージェントの筋（長い子）を、本物のブラウザーで確かめる。発言 200 件の走っている子を親の会話のカードから開き、
//   1. 開くと最新の発言が見え、描くのは末尾の窓だけ（全部の行は作らない）。開いた直後に手前（older）を読まない
//   2. 子の発言が増えたら、増えた行だけを足す（前からある行は同じ DOM のまま。開いていた所が閉じない）
//   3. 窓の中の発言に後からツールの結果が付いたら、その行が新しい結果になる（ほかの行はそのまま）
//   4. プログラムで先頭まで巻いても手前を読まない。人が上へ巻く（ホイール）と手前を足し、見ていた行の位置は動かない
// サーバーの頼みと返事の形は tests/unit/server-subagent-window.mjs
// 実行: node tests/browser/subagent-window.mjs（PW_CHROMIUM に Chromium の実行ファイルを渡せる）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・空いている別ポート）だけと話す。待ちは状態を待つ（上限つき）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/server.mjs';
import { startRig, openPage, openMain, makeRoot, runScript, writeScript, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

const seedDir = fs.mkdtempSync(path.join(ROOT, 'temporary', 'subagent-window-seed-'));
const seedFile = path.join(seedDir, 'fake-subagents.json');
fs.writeFileSync(seedFile, '{}');
const start = Date.parse('2026-11-20T09:00:00+09:00');
/** 長い子の記録。ツールだけの発言と本文の発言が交互（ネイティブのサブエージェントの形） */
const nativeMessages = (n, from = 0) => Array.from({ length: n }, (_, k) => {
  const i = from + k, at = new Date(start + i * 1000).toISOString();
  return i % 2 === 0
    ? { role: 'assistant', text: '', at, toolCalls: [{ id: `t${i}`, name: 'Bash', input: { command: `grep -n 項目${i} src/file${i}.mjs` }, result: { text: `行 ${i}\n`.repeat(6), isError: false } }] }
    : { role: 'assistant', text: `記録 ${i} を読みました。${'調べた内容の説明です。'.repeat(8)}`, at };
});

const rig = await startRig({ tag: 'subagent-window', env: { AGENT_HOST_FAKE_SUBAGENTS: seedFile } });
const { page } = rig;
// 画面が送った loadSubagent の頼み（引数）を、CDP で控える
const asks = [];
rig.cdp.on('Network.webSocketFrameSent', ({ response }) => {
  try { const m = JSON.parse(String(response?.payloadData ?? '')); if (m?.command === 'loadSubagent') asks.push(m.args ?? {}); } catch { /* JSON でない */ }
});
const olderAsks = () => asks.filter((a) => a.window?.older).length;
try {
  console.log(`fake server pid=${rig.server.child.pid} port=${rig.server.port}`);
  // 親の会話: サブエージェントを呼んだカード 1 枚
  const parent = await makeRoot(rig, 'echo:サブエージェントの親');
  const agentScript = writeScript(rig.base, 'agent', { steps: [
    { tool: 'Agent', input: { description: '長い調査', prompt: '過去の記録を全部読み、遅い原因を調べてください。', subagent_type: 'general-purpose' }, result: '裏で始めました', ms: 5 },
    { text: 'サブエージェントに調べてもらいます。' },
  ] });
  await runScript(rig, parent, agentScript, { ms: 60_000 });
  const loaded = await rig.client.cmd('loadSession', { sessionId: parent });
  const callId = (loaded.messages ?? []).flatMap((m) => m.toolCalls ?? []).find((c) => c.name === 'Agent')?.id;
  assert.ok(callId, 'the parent has an Agent call');
  let raw = nativeMessages(200);
  const seed = () => fs.writeFileSync(seedFile, JSON.stringify({ [parent]: [{ id: 'agent-long', toolUseId: callId, status: 'running', startedAt: new Date(start).toISOString(), endedAt: null, messages: raw }] }));
  seed();
  // 子が動いたことを親の会話の出来事で知らせる（ネイティブのサブエージェントは親の道具・活動の出来事で読み直す）
  const nudge = writeScript(rig.base, 'nudge', { steps: [{ tool: 'Bash', input: { command: 'echo 親の作業' }, result: 'ok', ms: 5 }, { text: '続けます。' }] });

  await openPage(rig);
  await openMain(rig, parent);
  const card = `.tc[data-id="${callId}"] .tc-go`;
  await page.waitForSelector(card, { timeout: 30_000 });
  await page.evaluate((s) => document.querySelector(s).click(), card);
  const body = (fn, arg) => page.evaluate(fn, arg);
  await waitUntil(() => body(() => document.getElementById('workDialog').open && document.getElementById('workBody').dataset.paneKind === 'subagent'
    && document.getElementById('workBody').textContent.includes('記録 199 を')), 'the subagent pane shows the latest message', 30_000, 50);

  // ---------------------------------------------------------------- 1. 開くと最新が見え、末尾の窓だけを描く
  const opened = await body(() => {
    const b = document.getElementById('workBody'), box = b.getBoundingClientRect();
    const rows = [...b.querySelectorAll('[data-key^="m:"]')];
    const lastText = [...b.querySelectorAll('.m.ai')].findLast((n) => n.textContent.includes('記録 199 を'));
    const r = lastText?.getBoundingClientRect();
    return { rows: rows.length, first: Math.min(...rows.map((n) => Number(n.dataset.key.slice(2)))), visible: Boolean(r && r.bottom > box.top && r.top < box.bottom),
      hasOld: b.textContent.includes('記録 1 を'), found: Boolean(lastText), top: r?.top, bottom: r?.bottom, box: [box.top, box.bottom],
      scroll: [b.scrollTop, b.scrollHeight, b.clientHeight] };
  });
  console.log('opened', JSON.stringify(opened));
  assert.ok(opened.visible, 'the latest message is in view right after opening');
  assert.ok(opened.first > 0 && !opened.hasOld && opened.rows < 60, `only the tail window is drawn (rows=${opened.rows}, first key=${opened.first})`);
  await sleep(1500);
  assert.equal(olderAsks(), 0, 'no older read right after opening');
  console.log('PASS 1: the latest shows and only the tail window is drawn; no older read on open');

  // ---------------------------------------------------------------- 2. 増えた発言だけを足す（前からある行は同じ DOM のまま）
  const markRows = () => body(() => { for (const n of document.querySelectorAll('#workBody [data-key^="m:"]')) n.__kept = n.dataset.key; });
  const keptCount = () => body(() => { const rows = [...document.querySelectorAll('#workBody [data-key^="m:"]')]; return { rows: rows.length, kept: rows.filter((n) => n.__kept === n.dataset.key).length }; });
  await markRows();
  const before2 = await keptCount();
  raw = [...raw, ...nativeMessages(4, 200)];
  seed();
  await runScript(rig, parent, nudge, { ms: 60_000 });
  await waitUntil(() => body(() => document.getElementById('workBody').textContent.includes('記録 203 を')), 'the added messages appear', 30_000, 50);
  const after2 = await keptCount();
  console.log('added', JSON.stringify({ before2, after2 }));
  // 末尾の行（記録 199 から始まるまとまり）は、ツールの発言が足されて変わるので作り直す。それ以外は残る
  assert.ok(after2.kept >= before2.rows - 1 && after2.rows === before2.rows + 2, `earlier rows stay the same DOM (kept ${after2.kept} of ${before2.rows}, now ${after2.rows})`);
  console.log('PASS 2: added messages appear and the earlier rows are kept as they were');

  // ---------------------------------------------------------------- 3. 後から付いたツールの結果が、その行に届く
  const late = 190;
  await markRows();
  const before3 = await keptCount();
  raw = raw.map((m, i) => i === late ? { ...m, toolCalls: m.toolCalls.map((c) => ({ ...c, result: { text: '後から届いた失敗の結果', isError: true } })) } : m);
  seed();
  await runScript(rig, parent, nudge, { ms: 60_000 });
  await waitUntil(() => body((id) => document.querySelector(`#workBody .tc[data-id="${id}"]`)?.classList.contains('tc-error'), `t${late}`), 'the late tool result reaches its row', 30_000, 50);
  const after3 = await keptCount();
  const lateRow = await body((id) => { const card = document.querySelector(`#workBody .tc[data-id="${id}"]`); return { text: card?.toolResultText ?? null }; }, `t${late}`);
  console.log('late result', JSON.stringify({ before3, after3, lateRow }));
  assert.equal(lateRow.text?.includes('後から届いた失敗の結果'), true, 'the late result text is on the card');
  assert.ok(after3.kept >= before3.rows - 2 && after3.rows === before3.rows, `only the changed row is rebuilt (kept ${after3.kept} of ${before3.rows})`);
  console.log('PASS 3: a tool result that arrives later reaches its row; other rows are kept');

  // ---------------------------------------------------------------- 4. 上へ巻いたら手前を足し、見ていた行の位置を保つ
  await body(() => { document.getElementById('workBody').scrollTop = 0; });
  await sleep(800);
  assert.equal(olderAsks(), 0, 'scrolling to the top by script (not by the person) does not read older messages');
  const anchor = await body(() => {
    const b = document.getElementById('workBody'), top = b.getBoundingClientRect().top;
    const row = [...b.querySelectorAll('[data-key^="m:"]')].find((n) => n.getBoundingClientRect().bottom > top);
    return { key: row.dataset.key, offset: row.getBoundingClientRect().top - top, rows: b.querySelectorAll('[data-key^="m:"]').length };
  });
  await markRows();
  const box = await page.locator('#workBody').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await waitUntil(async () => olderAsks() > 0 && (await body((n) => document.querySelectorAll('#workBody [data-key^="m:"]').length > n, anchor.rows)), 'older rows are added after the person scrolls up', 15_000, 50);
  await sleep(300);
  const held = await body((key) => {
    const b = document.getElementById('workBody'), top = b.getBoundingClientRect().top;
    const row = b.querySelector(`[data-key="${key}"]`);
    const rows = [...b.querySelectorAll('[data-key^="m:"]')];
    return { offset: row ? row.getBoundingClientRect().top - top : null, scrollTop: b.scrollTop, rows: rows.length, first: Math.min(...rows.map((n) => Number(n.dataset.key.slice(2)))),
      kept: rows.filter((n) => n.__kept === n.dataset.key).length,
      rebuilt: rows.filter((n) => n.__kept !== n.dataset.key && Number(n.dataset.key.slice(2)) >= 130).map((n) => n.dataset.key) };
  }, anchor.key);
  console.log('older', JSON.stringify({ anchor, held, olderAsks: olderAsks() }));
  assert.ok(held.first < opened.first && held.rows > anchor.rows, `older rows are added above (first key ${opened.first} -> ${held.first})`);
  // 手前を足しても、前からある行は同じ DOM のまま（まとまりの境目がずれて全部を作り直さない。開いていたツールの詳細が閉じない）。
  // 作り直すのは前の先頭の行（続きの見出しになる）と、その次の行（直前の行の中身を署名に持つ）だけ
  assert.ok(held.kept >= anchor.rows - 2, `the rows that were there stay the same DOM (kept ${held.kept} of ${anchor.rows}, rebuilt ${held.rebuilt})`);
  assert.equal(olderAsks(), 1, 'one scroll-up reads one older chunk (the view does not stay at the top and keep reading)');
  assert.ok(held.offset !== null && Math.abs(held.offset - anchor.offset) <= 4 && held.scrollTop > 100, `the row in view stays where it was (offset ${anchor.offset} -> ${held.offset}, scrollTop ${held.scrollTop})`);
  console.log('PASS 4: scrolling up adds older rows and the row in view stays in place');

  assert.deepEqual(rig.pageErrors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await rig.close();
  fs.rmSync(seedDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
