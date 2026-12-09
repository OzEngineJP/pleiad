// 段階 2 の 2b-4: 走っているターンの付け直し（docs/specs/host.md）。
// 通常停止した A と、A 不在中に終わった保持役の子から、B が札と記録を読み直す:
//   1. 記録の再生の道（core/adopt.mjs の replayRecord）: 印から ack までは replay、続きは普通に流して ack、uuid で冪等
//   2. B の起動復元: turnEnd・completedAt・使用量を 1 回だけ残し、A 不在中の完了を拾い直す
//   3. 付け直せない子（札が読めない）は、B が起動で止めて記録を捨てる（持ち主のいない CLI を残さない。docs/specs/host.md「記録の欠け」）
//   4. 記録が保持役の上限で欠けたターン: running に updateStops: truncated（更新の前の知らせ）が付き、更新の門は断る
//   5. 札と印は正しいが、バックエンドの adoptTurn が記録の再生で投げる子（逃がした区切りのファイルが読めない）: B が止めて記録を捨てる
//      （adoptTurn を呼んだだけでは子の始末はバックエンドへ移らない。投げたら持ち主のいない CLI として残さない）
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readSessions, readUsage } from '../lib/data-store.mjs';
import { ADOPT_TURN_MARK, replayRecord } from '../../core/adopt.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { fakeChild, isAlive, startHolder } from '../lib/holder-harness.mjs';

const { createServerLink, readLinkInfo } = createRequire(import.meta.url)('../../desktop/server-link.cjs');

export const name = 'adopt-finished';
export const title = '付け直し: A が不在の間に終わったターンを B が記録から 1 回だけ締める';

const WAIT_MS = 15_000;
const line = event => JSON.stringify(event);

export default async function (t) {
  // 1. 記録の再生の道（純関数に近い。保持役の子の見え方を真似た元で）
  {
    const lines = [
      [1, line({ type: 'session', sessionId: 's1' })],
      [2, line({ type: 'text.delta', text: 'a' })],
      [3, line({ type: 'text.end', uuid: 'u1' })],
      [4, line({ type: 'text.delta', text: 'b' })],
      [5, line({ type: 'text.end', uuid: 'u2' })],
      [6, line({ type: 'text.end', uuid: 'u2' })],
      [7, line({ type: 'text.end', uuid: 'u1' })],
      [8, line({ type: 'turnResult', outcome: 'ok' })],
    ];
    const acks = [];
    const source = {
      state: { marks: { turn: 2 }, acked: 3 },
      async replay(from, to) { return lines.filter(([seq]) => seq >= from && seq <= to); },
      async *attach(from) { for (const [seq, l] of lines) if (seq >= from) yield { seq, line: l }; yield { exit: { code: 0 } }; },
      ack(seq) { acks.push(seq); },
    };
    const seen = [];
    const result = await replayRecord({ source, normalize: l => [JSON.parse(l)], emit: (event, opts) => { seen.push([event.type, event.uuid ?? event.text ?? event.outcome, Boolean(opts?.replay)]); } });
    assert.deepEqual(seen, [
      ['text.delta', 'a', true], ['text.end', 'u1', true],
      ['text.delta', 'b', false], ['text.end', 'u2', false], ['turnResult', 'ok', false],
    ], '印（2）より前は流さず、ack（3）までは replay、重なった text.end（u2・u1）は 1 回');
    assert.deepEqual(acks, [4, 5, 6, 7, 8], '続きは流し終えた行ごとに ack（捨てた重なりの行も数える）');
    assert.deepEqual(result, { exit: { code: 0 }, replayed: 2, live: 5, acked: 8 });
    await assert.rejects(replayRecord({ source: { state: { marks: {} } }, normalize: () => [], emit: () => {} }), /no turn mark/);
    t.ok('再生の道: 印から ack までは replay・続きは ack・uuid で冪等・印が無ければ投げる', true);
  }

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-adopt-finished-'));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const sessionMeta = id => readSessions(dataDir)[id] ?? null;
  const usageOfSession = id => (readUsage(dataDir)?.records ?? []).filter(r => r.sessionId === id);
  let a = null, b = null, ca = null, cb = null, holderPid = null;
  try {
    const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_USAGE: '1', PLEIAD_RUNTIME_ROOT: root };
    const holder = await ensureHolder({ dataDir, root, mode: 'detached', idleMs: 20_000, timeoutMs: 20_000 });
    holderPid = holder.pid;
    holder.client.close();
    a = await startServer({ env, dataDir, timeoutMs: 30_000 });
    ca = await open({ port: a.port, token: a.token });
    const first = await ca.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:finished' }, { ms: WAIT_MS });
    assert.equal(first.outcome, 'ok');
    const sessionId = first.sessionId;
    const usageBefore = usageOfSession(sessionId).length;
    const mark = ca.mark();
    void ca.cmd('sendMessage', { sessionId, messageId: 'finished-after-stop', prompt: 'held:steps:' + JSON.stringify({ steps: [
      { tool: 'Read', input: { path: 'finish' }, result: 'finished while server is away', ms: 3000 },
      { text: 'final after restart' },
    ] }) }).catch(() => {});
    await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === sessionId, { ms: WAIT_MS, from: mark });
    const port = a.port, token = a.token;
    ca.close(); ca = null;
    await a.stop(); a = null;
    // 付け直せない子（札が読めない。古い版・壊れた札の代わり）を A 不在中に置く。B は起動でこれを止めて記録を捨てる（持ち主のいない CLI を残さない）
    const orphan = await connectHolder({ dataDir, root });
    const orphanId = 'orphan-unadoptable';
    const ready = new Promise(resolve => orphan.on('out', frame => { if (frame.id === orphanId) resolve(JSON.parse(frame.line)); }));
    orphan.spawn({ ...fakeChild(orphanId, 'echo'), label: { v: 999 } });
    orphan.mark(orphanId, ADOPT_TURN_MARK, 1);
    const orphanPid = (await ready).pid;
    orphan.close();
    await sleep(3500); // 偽の CLI は A 不在中に終端まで記録する

    // The fake CLI finishes while A is gone. B starts normally and replays the holder record.
    b = await startServer({ env: { ...env, PLEIAD_PORT: String(port), PLEIAD_TOKEN: token }, dataDir, timeoutMs: 30_000 });
    await b.waitLine(new RegExp(`付け直せない子を止めた（記録 ${orphanId}）`), { ms: WAIT_MS });
    assert.equal(isAlive(orphanPid), false, '付け直せない子は止まっている');
    cb = await open({ port, token });
    const end = await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { ms: WAIT_MS });
    await sleep(300);
    assert.equal(end.outcome, 'ok');
    assert.equal(cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === sessionId).length, 1);
    assert.equal(sessionMeta(sessionId).interrupted ?? null, null);
    assert.equal(sessionMeta(sessionId).turnStartedAt ?? null, null);
    assert.equal(usageOfSession(sessionId).length, usageBefore + 1);
    const loaded = await cb.cmd('loadSession', { sessionId });
    assert.equal(loaded.messages.filter(m => m.role === 'assistant' && m.text === 'final after restart').length, 1);
    assert.deepEqual(loaded.messages.flatMap(m => m.toolCalls ?? []).map(c => c.result.text), ['finished while server is away']);
    t.ok('A が通常停止した間に偽の CLI が完了したターンを B が記録から再生し、turnEnd・使用量・本文を 1 回だけ記録する', true);

    cb.close(); cb = null;
    await b.stop(); b = null;
    const after = await connectHolder({ dataDir, root });
    const left = (after.welcome?.children ?? []).some(child => child.id === orphanId);
    after.close();
    assert.equal(left, false, '付け直せない子の記録は保持役から捨てられている');
    t.ok('B は起動で、付け直せない子（札が読めない）を止めて記録を捨てる（持ち主のいない CLI を残さない）', true);
  } finally {
    ca?.close(); cb?.close();
    await a?.stop(); await b?.stop();
    if (holderPid) {
      const holder = await connectHolder({ dataDir, root }).catch(() => null);
      holder?.shutdown();
      holder?.close();
    }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  // 4. 付け直しに要る記録が保持役の上限で欠けたターン（逃がし場所の無い保持役。古い保持役と同じ答え）: running のターンに updateStops: 'truncated'
  //    （更新の前の知らせ）が付き、更新の門（update-lock）は札が置けても断る（docs/specs/host.md「記録の欠け」）
  {
    const h = await startHolder({ maxRecordBytes: 4000 });
    let s = null, c = null, link = null;
    try {
      const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: h.root, PLEIAD_HANDOVER: 'on' };
      s = await startServer({ env, dataDir: h.dataDir, timeoutMs: 30_000 });
      link = await attachMain(h.dataDir, s);
      c = await open({ port: s.port, token: s.token });
      const first = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:long' }, { ms: WAIT_MS });
      const sessionId = first.sessionId;
      const mark = c.mark();
      // 1.5 KB の行を 4 つ（記録の上限 4000 バイトを超え、印から後が捨てられる）。その後のツールで走り続ける
      const pad = 'x'.repeat(1500);
      const steps = [1, 2, 3, 4].map(n => ({ tool: 'Read', input: { path: `p${n}`, pad }, result: 'r', ms: 50 }));
      steps.push({ tool: 'Read', input: { path: 'wait' }, result: 'done', ms: 60_000 });
      void c.cmd('sendMessage', { sessionId, messageId: 'long-turn', prompt: 'held:steps:' + JSON.stringify({ steps }) }).catch(() => {});
      await c.waitFor(e => e.type === 'tool.start' && e.sessionId === sessionId && e.input?.path === 'wait', { ms: WAIT_MS, from: mark });
      const stops = async () => (await c.cmd('running')).turns.find(turn => turn.sessionId === sessionId)?.updateStops;
      const deadline = Date.now() + WAIT_MS;
      let seen;
      while ((seen = await stops()) !== 'truncated' && Date.now() < deadline) await sleep(200);   // wait: 裏の探りの答え
      assert.equal(seen, 'truncated', s.tail(10));
      const id = randomUUID();
      link.postMessage({ type: 'update-lock', id, leaseId: id, preserveTurns: true });
      const lock = await link.reply('update-lock', id);
      assert.equal(lock.ok, false);
      assert.match(String(lock.reason), /記録が上限|record limit/);
      t.ok('記録が上限で欠けたターンは、running に updateStops: truncated が付き、更新の門は理由（記録の欠け）を付けて断る', true);
    } finally {
      c?.close();
      link?.leave();
      await s?.stop();
      await h.stop();
    }
  }

  // 5. 札と印は正しく、起動の時点の記録も欠けていない（welcome の truncated は立たない）が、逃がした区切りのファイルが読めない子:
  //    fake の adoptTurn（fake-held.mjs の driveHeld）が記録の再生で投げる。B はその子を止めて記録を捨てる（review の指摘。
  //    adoptTurn を呼ぶ前に「渡した」と立てていたので、投げると購読をやめるだけで、子は持ち主なしで走り続けた）
  {
    // メモリは 4000 バイトまで、超えた分は 2000 バイトの区切りのファイルへ逃がす
    const h = await startHolder({ spool: true, maxRecordBytes: 4000, spoolSegmentBytes: 2000 });
    let a = null, b = null, c = null;
    try {
      const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_RUNTIME_ROOT: h.root };
      a = await startServer({ env, dataDir: h.dataDir, timeoutMs: 30_000 });
      c = await open({ port: a.port, token: a.token });
      const first = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'echo:spooled' }, { ms: WAIT_MS });
      const sessionId = first.sessionId;
      const mark = c.mark();
      // 1.5 KB の行を 4 つ（印から後がファイルへ逃げる）。その後のツールで、B が付け直す間も走り続ける
      const pad = 'x'.repeat(1500);
      const steps = [1, 2, 3, 4].map(n => ({ tool: 'Read', input: { path: `p${n}`, pad }, result: 'r', ms: 50 }));
      steps.push({ tool: 'Read', input: { path: 'wait' }, result: 'done', ms: 60_000 });
      void c.cmd('sendMessage', { sessionId, messageId: 'spooled-turn', prompt: 'held:steps:' + JSON.stringify({ steps }) }).catch(() => {});
      await c.waitFor(e => e.type === 'tool.start' && e.sessionId === sessionId && e.input?.path === 'wait', { ms: WAIT_MS, from: mark });
      c.close(); c = null;
      await a.stop(); a = null;

      const before = await h.connect();
      const children = (before.client.welcome?.children ?? []).filter(child => child.alive);
      before.client.close();
      assert.equal(children.length, 1, `A 不在中の保持役の子は 1 つ: ${JSON.stringify(children)}`);
      const [{ id: childId, pid }] = children;
      assert.equal(isAlive(pid), true);
      const segments = (await fs.readdir(h.spoolDir)).filter(name => name.endsWith('.seg'));
      assert.ok(segments.length > 0, '印から後の行は区切りのファイルへ逃げている');
      // 区切りのファイルを空にする（読めない区切り。保持役の replay は lost で truncated を返すが、welcome の truncated は立たない）
      for (const name of segments) await fs.truncate(path.join(h.spoolDir, name), 0);

      b = await startServer({ env, dataDir: h.dataDir, timeoutMs: 30_000 });
      await b.waitLine(new RegExp(`付け直せなかった子を止めた（${sessionId}・記録 ${childId}）`), { ms: WAIT_MS });
      assert.equal(isAlive(pid), false, 'adoptTurn が投げた子は止まっている');
      await b.stop(); b = null;
      const after = await h.connect();
      const left = (after.client.welcome?.children ?? []).some(child => child.id === childId);
      after.client.close();
      assert.equal(left, false, 'adoptTurn が投げた子の記録は保持役から捨てられている');
      t.ok('札と印は正しいが adoptTurn が記録の再生で投げる子は、B が止めて記録を捨てる（持ち主のいない CLI を残さない）', true);
    } finally {
      c?.close();
      await a?.stop(); await b?.stop();
      await h.stop();
    }
  }
}

/** 偽の main（core/main-link.mjs の口）: パイプにつなぎ、受けたメッセージを溜める */
async function attachMain(dataDir, server) {
  const deadline = Date.now() + WAIT_MS;
  let info = null;
  while (!(info = readLinkInfo(dataDir)) || info.pid !== server.child.pid) {
    if (Date.now() > deadline) throw new Error(`main-link.json が出ない\n${server.tail(15)}`);
    await sleep(25);   // wait: サーバーが main の口を書くまで
  }
  const link = createServerLink({ pipe: info.pipe, secret: info.secret, appVersion: '0.0.1' });
  const messages = [];
  link.on('message', message => {
    messages.push(message);
    // Chrome の層は無い（答えないと、ターンごとに層の準備を待たされる）
    if (message.type === 'chrome-os-ready-request') link.postMessage({ type: 'chrome-os-ready', supported: false, reason: 'platform' });
  });
  await link.connect();
  link.reply = async (type, id) => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const found = messages.find(m => m.type === type && m.id === id);
      if (found) return found;
      if (Date.now() > end) throw new Error(`${type} の答えが来ない`);
      await sleep(25);   // wait: 答えが届くまで
    }
  };
  return link;
}
