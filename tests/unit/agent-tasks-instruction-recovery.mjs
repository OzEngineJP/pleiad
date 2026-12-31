import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { buildCompletionNotice } from '../../core/task-notice-events.mjs';

export const name = 'agent-tasks-instruction-recovery';
export const title = '追加指示: 失敗の回でも待機分を次へ引き継ぎ、通知で始まるターンへ渡し、届かなかった指示を出来事に残す';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(15);
  }
  throw new Error('timeout');
}

async function setup({ execute, steerable = true, steer = async () => 'delivered', instructionMinutes = 0, instructionHold = null, ready } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-instruction-recovery-'));
  const runs = [], notices = [];
  let seq = 0, manager;
  manager = await createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0, instructionMinutes,
    prepare: async () => ({ sessionId: `child-${++seq}`, backend: 'fake' }),
    execute: async (task, prompt, signal) => execute(manager, task, prompt, signal, runs),
    deliver: async tasks => {
      notices.push(tasks.map(task => ({ taskId: task.taskId, events: structuredClone(task.events ?? []),
        text: buildCompletionNotice('ja', [task], { rejectionNotice: () => '', workspaceNotice: () => '', candidateNoticeName: () => '' }) })));
      return 'ok';
    },
    ...(ready ? { ready } : {}),
    childSteerable: async () => steerable,
    steer,
    ...(instructionHold ? { instructionHold } : {}),
  });
  const start = async prompt => {
    const job = await manager.call('p', 'pleiad_delegate', { backend: 'fake', task: prompt });
    await until(() => manager.get(job.taskId)?.status === 'running' && runs.some(x => x[0] === job.taskId));
    return job.taskId;
  };
  const send = (id, message) => manager.call('p', 'pleiad_task_send', { taskId: id, message });
  const close = async () => { await manager.close().catch(() => {}); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); };
  return { manager, runs, notices, start, send, close };
}

export default async function(t) {
  // ---- 失敗で終わった回に残った待機分は、失敗を記録したうえで次の回へ引き継ぐ
  {
    let release;
    const env = await setup({
      steerable: false,
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        if (prompt === 'hold-failure') {
          await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
          return { outcome: 'error', error: 'injected failure', text: '' };
        }
        return { outcome: 'ok', text: `result:${prompt}` };
      },
    });
    try {
      const id = await env.start('hold-failure');
      await env.send(id, 'after failure');
      release();
      await until(() => env.manager.get(id).status === 'completed');
      t.ok('失敗の回の待機分を捨てず、次の回で 1 回だけ渡す',
        JSON.stringify(env.runs.map(x => x[1])) === '["hold-failure","after failure"]'
        && env.manager.instructions(id).instructions[0]?.state === 'delivered', JSON.stringify({ runs: env.runs, instructions: env.manager.instructions(id).instructions }));
      const row = env.manager.get(id);
      const noticed = env.notices.flat().flatMap(x => x.events ?? []);
      t.ok('失敗したこと自体は出来事に残る', noticed.some(e => e.kind === 'run' && e.status === 'failed'), JSON.stringify({ events: row.events, noticed }));
    } finally { await env.close(); }
  }

  // ---- 合図の無かった途中送信は、通知で同じ実行の中に始まったターンへも渡せる
  {
    let release;
    let steerCalls = 0;
    const env = await setup({
      steerable: true,
      steer: async () => ++steerCalls === 1 ? 'pending' : 'delivered',
      execute: async (manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        if (prompt !== 'hold-notice-turn') return { outcome: 'ok', text: prompt };
        await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        await manager.settleSteers(task.sessionId);
        manager.beginChildTurn(task.sessionId);
        await manager.sendQueued(task.sessionId);
        return { outcome: 'ok', text: 'result:hold-notice-turn' };
      },
    });
    try {
      const id = await env.start('hold-notice-turn');
      await env.send(id, 'after notice');
      release();
      await until(() => env.manager.get(id).status === 'completed');
      await sleep(250);
      t.ok('通知で始まったターンでは deferred を解き、同じ回へ途中送信できる（新しい実行を増やさない）',
        env.runs.length === 1 && env.manager.instructions(id).instructions[0]?.state === 'delivered',
        JSON.stringify({ runs: env.runs, instructions: env.manager.instructions(id).instructions }));
    } finally { await env.close(); }
  }

  // ---- 後から「渡ったか分からない」と分かった指示は、自動で送り直さず出来事に残す
  {
    let release;
    const env = await setup({
      steerable: true,
      steer: async () => 'pending',
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        if (prompt === 'hold-unknown') await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        return { outcome: signal.aborted ? 'aborted' : 'ok', text: `result:${prompt}` };
      },
    });
    try {
      const id = await env.start('hold-unknown');
      await env.send(id, 'uncertain');
      const instruction = env.manager.instructions(id).instructions[0];
      await env.manager.steered(id, instruction.id, 'unknown');
      const row = env.manager.get(id);
      t.ok('結果不明の指示は dropped のまま送り直さない', env.manager.instructions(id).instructions[0]?.state === 'dropped' && env.runs.length === 1);
      t.ok('結果不明は依頼元へ届ける出来事に残る', (row.events ?? []).some(e => e.kind === 'instructions' && e.reason === 'unknown'), JSON.stringify(row.events));
      release();
      await until(() => env.manager.get(id).status === 'completed');
    } finally { await env.close(); }
  }

  // ---- 取り消しで捨てた指示は、件数と書き出しを出来事に残す
  {
    const env = await setup({
      steerable: false,
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return { outcome: 'aborted', text: '' };
      },
    });
    try {
      const id = await env.start('hold-cancel');
      await env.send(id, 'cancelled excerpt');
      await env.manager.cancel(id, { by: 'parent' });
      await until(() => env.manager.get(id).status === 'cancelled');
      const event = [...(env.manager.get(id).events ?? []), ...env.notices.flat().flatMap(x => x.events ?? [])].find(e => e.kind === 'instructions' && e.reason === 'cancelled');
      t.ok('取り消しで捨てた指示の件数と書き出しを出来事に残す',
        Boolean(event) && event.count === 1 && (event.texts ?? []).some(text => text.includes('cancelled excerpt')), JSON.stringify(env.manager.get(id).events));
    } finally { await env.close(); }
  }

  // ---- 回が失敗・例外で終わっても待機分は次の回へ引き継ぐ。開始の入力にして受け取りの合図が無いまま失敗した指示は、送り直さず「分からない」と知らせる
  for (const thrown of [true, false]) {
    let release;
    const env = await setup({
      steerable: false,
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        if (prompt === 'hold-end') await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        if (thrown) throw new Error('injected throw');
        return { outcome: 'error', error: 'injected failure', text: '' };
      },
    });
    try {
      const id = await env.start('hold-end');
      await env.send(id, 'around failure');
      release();
      await until(() => env.manager.get(id).status === 'failed' && env.manager.get(id).notification === 'sent');
      await sleep(250);
      const events = env.notices.flat().flatMap(x => x.events);
      const state = env.manager.instructions(id).instructions[0]?.state;
      const how = thrown ? '例外' : '失敗';
      t.ok(`${how}で終わった回の待機分は次の回で 1 回だけ渡し、そこで${how}しても繰り返さない`,
        JSON.stringify(env.runs.map(x => x[1])) === '["hold-end","around failure"]' && state === 'dropped', JSON.stringify({ state, runs: env.runs }));
      t.ok(`${how}した回の渡ったか分からない指示は、1 回だけ知らせる`, events.filter(e => e.kind === 'instructions' && e.reason === 'unknown').length === 1,
        JSON.stringify(events));
    } finally { await env.close(); }
  }

  // ---- 上限で失敗して次の回へ続くとき、知らせが次の回の後になっても、枠の戻る時刻が残る
  {
    let release, deliverable = false;
    const env = await setup({
      steerable: false,
      ready: async () => deliverable,
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        if (prompt !== 'hold-limit') return { outcome: 'ok', text: `result:${prompt}` };
        await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
        return { outcome: 'limited', limit: { resetsAt: Date.now() + 3 * 3600_000 }, text: '' };
      },
    });
    try {
      const id = await env.start('hold-limit');
      await env.send(id, 'after limit');
      release();
      await until(() => env.manager.get(id).status === 'completed');
      deliverable = true;
      env.manager.checkSilence();
      await until(() => env.notices.length > 0);
      const text = env.notices.flat().map(x => x.text).join('\n');
      t.ok('失敗の知らせに、枠の戻る時刻が載る', text.includes('使用量の上限で止まりました') && text.includes('に枠が戻ります'), text);
    } finally { await env.close(); }
  }

  // ---- 待機のまま一定時間渡らない指示は 1 回だけ出来事にし、status が受付時刻と理由を返す
  {
    const env = await setup({
      steerable: false,
      instructionMinutes: 0.01,
      instructionHold: async () => ({ code: 'turn_busy' }),
      execute: async (_manager, task, prompt, signal, runs) => {
        runs.push([task.taskId, prompt]);
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return { outcome: 'aborted', text: '' };
      },
    });
    try {
      const id = await env.start('hold-stalled');
      const accepted = await env.send(id, 'stalled instruction');
      t.ok('受付の返り値がある', accepted.taskId === id);
      const status = await env.manager.call('p', 'pleiad_task_status', { taskId: id, seconds: 1 });
      const pending = status.pendingInstructions?.[0];
      t.ok('pleiad_task_status に待機中の指示ごとの受付時刻と理由が出る',
        pending?.id === accepted.instruction?.id && typeof pending.acceptedAt === 'string' && pending.reason === 'turn_busy', JSON.stringify(status.pendingInstructions));
      await until(() => (env.manager.get(id).events ?? []).some(e => e.kind === 'instructionWait'), 4000);
      const waits = (env.manager.get(id).events ?? []).filter(e => e.kind === 'instructionWait');
      t.ok('5 分待っても渡らない指示は 1 回だけ出来事にする', waits.length === 1 && waits[0].count === 1, JSON.stringify(waits));
      await env.manager.cancel(id);
    } finally { await env.close(); }
  }
}
