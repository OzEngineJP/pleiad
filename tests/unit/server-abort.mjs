// 中断（WS の abort）の順序。実際の中断を先に同期的に行い、Pleiad タスクの停止・送信待ちの保留（ディスクへの書き込み）は後。
// fake バックエンドだけで、LLM は呼ばない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { readSessions, writeAgentTasks } from '../lib/data-store.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const name = 'server-abort';
export const title = '中断は委譲タスクの数によらず先に効き、受け付けたことをすぐ知らせる';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-abort-'));
  const dataDir = path.join(scratch, 'data');
  const gates = await createFakeGates(scratch);
  let server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir });
  let c = await open(server);
  try {
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    c.close(); await server.stop();
    // この会話が作った Pleiad タスクを多めに置く。終わって通知も済んだもの（abort で通知を抑える＝書き換えが要る）と、
    // もう抑えてあるもの（書き換えが要らない）を混ぜる
    const now = Date.now();
    const records = {};
    for (let i = 0; i < 40; i++) {
      const taskId = `ply-task-seed-${i}`;
      records[taskId] = { taskId, sessionId: `child-${i}`, parentSessionId: sessionId, backend: 'fake', manager: 'ply', depth: 1,
        task: `t${i}`, createdAt: now, updatedAt: now, status: 'completed', notification: i % 2 ? 'suppressed' : 'sent',
        result: 'done', error: null, queue: [] };
    }
    writeAgentTasks(dataDir, records);
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir });
    c = await open(server);

    const from = c.mark();
    await c.cmd('runTurn', { sessionId, prompt: 'slow' });
    await c.waitFor(e => e.type === 'activity' && e.sessionId === sessionId, { from, ms: 5000 });
    const before = c.mark();
    const stopped = await c.cmd('abort', { sessionId });
    // 応答が返った時点で、バックエンドはもう中断を見て turnResult を出している（以前は書き込みを全部待ってから中断した）
    const atReply = c.since(before);
    t.ok('中断できる', stopped.aborted === 1, JSON.stringify(stopped));
    t.ok('(f) 委譲タスクの後始末より先に中断が効く（応答より先に turnResult aborted が届く）',
      atReply.some(e => e.type === 'turnResult' && e.outcome === 'aborted' && e.sessionId === sessionId),
      JSON.stringify(atReply.map(e => e.type)));
    t.ok('受け付けた時点で「中断している」の activity を出す',
      atReply.some(e => e.type === 'activity' && e.state === 'stopping' && e.sessionId === sessionId));
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: before, ms: 5000 });
    // 受け付けたときに配る running には、止め終えるまでのターン行に stopping が乗る
    t.ok('running のターン行に stopping が立つ', c.since(before).some(e => e.type === 'running'
      && e.turns?.some(x => x.sessionId === sessionId && x.stopping === true)));
    const rows = await c.cmd('agentTasks', { sessionId });
    // 人が会話を止めても子の終了通知は止めない。終わって通知も届いた（止めるものも渡すものも無い）子は触らない
    t.ok('終わって通知の済んだ Pleiad タスクの通知はそのまま', rows.length === 40
      && rows.filter(r => r.notification === 'sent').length === 20 && rows.filter(r => r.notification === 'suppressed').length === 20,
      JSON.stringify(rows.map(r => r.notification)));
    t.ok('止めるものも渡すものも無い分は書き換えない', rows.filter(r => r.revision).length === 0, String(rows.filter(r => r.revision).length));

    const contextScript = `steps:${JSON.stringify({ finalContextWindow: false, steps: [{ contextWindow: 120000 }, { gate: 'context-window-hold' }, { text: 'done' }] })}`;
    const contextFrom = c.mark();
    const beforeStoredContext = readSessions(dataDir)[sessionId]?.contextWindow ?? null;
    await c.cmd('runTurn', { sessionId, prompt: contextScript });
    await c.waitFor(e => e.type === 'contextWindow' && e.sessionId === sessionId && e.usedTokens === 120000, { from: contextFrom, ms: 5000 });
    const duringLiveContext = (await c.cmd('loadSession', { sessionId })).contextWindow;
    const duringStoredContext = readSessions(dataDir)[sessionId]?.contextWindow ?? null;
    await c.cmd('abort', { sessionId });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: contextFrom, ms: 5000 });
    const interruptedContext = (await c.cmd('loadSession', { sessionId })).contextWindow;
    t.ok('ターンの途中の文脈量は開いている会話の読み込みに載る',
      duringLiveContext?.usedTokens === 120000 && duringLiveContext?.windowTokens === 200000, JSON.stringify(duringLiveContext));
    t.ok('途中の文脈量は要求ごとに保存せず、中断したターンの終わりに届いていた値を保存する',
      JSON.stringify(duringStoredContext) === JSON.stringify(beforeStoredContext) && interruptedContext?.usedTokens === 120000 && interruptedContext?.windowTokens === 200000,
      JSON.stringify({ beforeStoredContext, duringStoredContext, interruptedContext }));

    // ---- 中断の確かめを開いている間に応答が替わった: 印（turn = 確かめを開いた時の応答の開始時刻）を添えた abort は、今の応答と違えば何もしない
    const turnMarkOf = async (fromMark) => (await c.waitFor(e => e.type === 'running' && e.turns?.some(x => x.sessionId === sessionId), { from: fromMark, ms: 5000 }))
      .turns.find(x => x.sessionId === sessionId).startedAt;
    const m1 = c.mark();
    await c.cmd('runTurn', { sessionId, prompt: 'slow' });
    const markOld = await turnMarkOf(m1);
    t.ok('走っている応答は、開始時刻（running の turns[].startedAt）を持つ', typeof markOld === 'string' && markOld.length > 0, String(markOld));
    await c.cmd('abort', { sessionId });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: m1, ms: 5000 });
    // 次の応答が始まる（確かめを開いた時の応答は終わり、別の応答に替わった）
    await sleep(20);
    const m2 = c.mark();
    await c.cmd('runTurn', { sessionId, prompt: 'slow' });
    const markNew = await turnMarkOf(m2);
    t.ok('次の応答の開始時刻は前の応答のものと違う', markNew !== markOld, `${markOld} / ${markNew}`);
    const m3 = c.mark();
    const stale = await c.cmd('abort', { sessionId, turn: markOld }).catch((e) => ({ error: String(e?.message ?? e) }));
    await sleep(300);
    const afterStale = c.since(m3);
    t.ok('前の応答の印を添えた abort は何も止めず、成功（aborted 0・stale）を返す', stale.aborted === 0 && stale.stale === true && !stale.error, JSON.stringify(stale));
    t.ok('印が違う abort は、新しい応答を止めない（turnResult も turnEnd も stopping も出ない）', !afterStale.some(e => (e.type === 'turnResult' || e.type === 'turnEnd') && e.sessionId === sessionId)
      && !afterStale.some(e => e.type === 'activity' && e.state === 'stopping' && e.sessionId === sessionId), JSON.stringify(afterStale.map(e => e.type)));
    const m4 = c.mark();
    const matched = await c.cmd('abort', { sessionId, turn: markNew }).catch((e) => ({ error: String(e?.message ?? e) }));
    t.ok('今の応答の印を添えた abort は止める', matched.aborted === 1 && !matched.stale && !matched.error, JSON.stringify(matched));
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: m4, ms: 5000 });
    // 走っているものが無い会話への印付きの abort は、何も起こさず成功を返す（確かめている間に終わっていた）
    const idle = await c.cmd('abort', { sessionId, turn: markNew }).catch((e) => ({ error: String(e?.message ?? e) }));
    t.ok('止めるものが無い会話への印付きの abort も成功（aborted 0）で、エラーにならない', idle.aborted === 0 && !idle.error, JSON.stringify(idle));
    t.ok('何も止まらなかった返事は、ターン・委譲の子・保留の数が全部 0 と分かる', idle.aborted === 0 && idle.tasks === 0 && idle.pausedMessages === 0, JSON.stringify(idle));

    // ターンは終わっていて委譲の子だけが残っている会話: aborted は 0 でも、返事で子を止めたことが分かる
    const delegatePrompt = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', task: 'slow', title: 'child only' } });
    await c.runTurn({ sessionId, prompt: delegatePrompt });
    const childRow = await (async () => {
      for (let i = 0; i < 200; i++) {
        const row = (await c.cmd('agentTasks')).find((x) => x.parentSessionId === sessionId && ['queued', 'running', 'cancelling', 'waiting'].includes(x.status));
        if (row) return row;
        await sleep(50);
      }
      return null;
    })();
    t.ok('委譲の子が残っている前提', Boolean(childRow), JSON.stringify(childRow));
    const childOnly = await c.cmd('abort', { sessionId }).catch((e) => ({ error: String(e?.message ?? e) }));
    t.ok('ターン 0 でも委譲の子を止めた返事は tasks で区別できる（何も止まらなかった扱いにしない）', childOnly.aborted === 0 && childOnly.tasks === 1 && !childOnly.error, JSON.stringify(childOnly));
  } finally {
    c.close(); await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
