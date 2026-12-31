// 追加の指示（pleiad_task_send）が待っている子の回の終わり方を、サーバー全体で確かめる（fake）。
//   - 人が子を止めたら、指示で勝手に再開しない
//   - 失敗した回に接続の切断があれば、失敗の知らせに含めて、指示は次の回で渡す。成功した回は切断だけを知らせる
//   - 自動の振り分けが上限で委譲先を切り替える回は、裏のジョブが終わってから切り替える
//   - 上限で終わった回に接続先を替えた指示は、裏のジョブを待たずに渡る。ジョブの終わりで再開した後の指示も渡る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'server-delegation-instruction-end';
export const title = '追加の指示が待つ子の回の終わり: 人の中断では再開しない・失敗と接続の切断・自動の切り替えは裏のジョブの後（fake）';
const ply = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const steps = list => 'steps:' + JSON.stringify({ steps: list });
const lost = { tool: 'mcp__pleiad_shell__run', result: 'ECONNRESET', error: true, ms: 1 };
const node = JSON.stringify(process.execPath.replace(/\\/g, '/'));
// ゲートのファイルができたら終わる pleiad_shell のジョブ。最後に出す行（mark を '_' でつないだもの）は終わりの知らせに載り、
// その知らせのターンの fake の動きを決める（LIMIT_TURN:<時刻> は上限、HOLD_TURN:<ゲート> は待つ）。依頼文に同じ並びが出ないよう分けて渡す
const gatedJob = (gate, mark) => {
  // wait: ジョブのプロセスがゲートのファイルを見に行く間隔
  const code = JSON.stringify(`const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(${JSON.stringify(gate.replace(/\\/g, '/'))})) { clearInterval(timer); console.log(${JSON.stringify(mark)}.join('_')); } }, 50);`);
  return { shell: { name: 'start', arguments: { command: `${node} -e ${code}` } } };
};
// 起きないことの観察
const QUIET_MS = 1000;

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-instruction-end-'));
  const gates = await createFakeGates(scratch);
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', ...gates.env } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const rowOf = async taskId => (await c.cmd('agentTasks')).find(r => r.taskId === taskId);
  const until = async (fn, label, ms = 40_000) => {
    const end = Date.now() + ms; let value;
    while (Date.now() < end) { value = await fn(); if (value) return value; await sleep(50); }
    throw new Error(`timeout: ${label} ${server.tail(30)}`);
  };
  const delegate = async args => {
    const from = c.mark();
    const { sessionId: parent, events } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: ply('pleiad_delegate', args) });
    const taskId = JSON.parse(events.find(e => e.type === 'tool.result').text).taskId;
    const task = await until(async () => { const r = await rowOf(taskId); return r?.status === 'running' && r; }, 'child running');
    return { parent, task, from };
  };
  const send = (parent, task, message) => c.runTurn({ sessionId: parent, prompt: ply('pleiad_task_send', { taskId: task.taskId, message }) });
  const instructions = async task => (await c.cmd('agentTaskInstructions', { taskId: task.taskId })).instructions;
  const stateOf = async task => (await instructions(task)).map(x => x.state).join();
  const notices = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.internalTaskNotice).map(m => m.text);
  const userTexts = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.role === 'user').map(m => m.text);
  const turnEnds = (sessionId, from) => c.since(from).filter(e => e.type === 'turnEnd' && e.sessionId === sessionId);
  const settled = taskId => until(async () => { const r = await rowOf(taskId); return ['completed', 'failed', 'cancelled'].includes(r.status) && r.notification === 'sent' && r; }, 'settled');
  try {
    // ---- 1. 人が子の会話を止めた
    {
      const { parent, task, from } = await delegate({ kind: 'mechanical', backend: 'fake', task: 'bg 1 gate:human' });
      await c.waitFor(e => e.type === 'phase' && e.sessionId === task.sessionId && e.state === 'waiting', { from, ms: 30000 });
      await send(parent, task, 'echo:STOPPED DECLINE_STEER');
      t.ok('（準備）指示は待機している', await stateOf(task) === 'queued', await stateOf(task));
      await c.cmd('abort', { sessionId: task.sessionId });
      const row = await settled(task.taskId);
      await sleep(QUIET_MS);
      t.ok('人が止めた子は、待機していた指示で再開しない', row.status === 'cancelled' && (await rowOf(task.taskId)).status === 'cancelled'
        && turnEnds(task.sessionId, from).length === 1 && !(await userTexts(task.sessionId)).some(x => x.includes('STOPPED')), row.status);
      const text = (await notices(parent)).join('\n');
      t.ok('捨てた指示は、止めた回の終わりの知らせに 1 回だけ載る', await stateOf(task) === 'dropped' && text.split('echo:STOPPED').length === 2, text);
    }

    // ---- 2. 接続の切断があった回
    for (const failed of [true, false]) {
      const gate = failed ? 'loss-failed' : 'loss-ok';
      const { parent, task } = await delegate({ kind: 'mechanical', backend: 'fake',
        task: steps([{ gate }, lost, ...(failed ? [{ fail: 'fake: lost turn' }] : [])]) });
      await send(parent, task, 'echo:AFTER_LOSS DECLINE_STEER');
      await gates.open(gate);
      const row = await settled(task.taskId);
      const all = await until(async () => { const n = await notices(parent); return n.join('\n').includes('AFTER_LOSS') && n; }, 'result notice');
      const withLoss = all.join('\n').split('pleiad_shell.run').length - 1;
      t.ok(`${failed ? '失敗' : '成功'}した回の後も、指示は次の回で 1 回だけ渡る`, row.status === 'completed' && await stateOf(task) === 'delivered'
        && (await userTexts(task.sessionId)).filter(x => x.includes('AFTER_LOSS')).length === 1, `${row.status} ${await stateOf(task)}`);
      t.ok(`${failed ? '失敗の知らせに失敗と切断の両方を載せる' : '切断を知らせる'}（1 回だけ）`,
        withLoss === 1 && (!failed || all.some(n => n.includes('fake: lost turn') && n.includes('pleiad_shell.run'))), all.join('\n----\n'));
    }

    // ---- 3. 自動の振り分けが切り替える回は、裏のジョブを待つ
    {
      await c.cmd('setDelegationRouting', { settings: { table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: ['fake:fast', 'fake:smart'] } } });
      const jobGate = path.join(scratch, 'job-done');
      const limit = Date.now() + 3_600_000;
      const { parent, task, from } = await delegate({ kind: 'trivial',
        task: steps([gatedJob(jobGate, ['LIMIT', `TURN:${limit}`]), { gate: 'switch' }, { limit }]) });
      t.ok('（準備）自動の振り分けは先頭の候補を選ぶ', task.routing?.mode === 'auto' && task.model === 'fast', JSON.stringify(task.routing));
      await send(parent, task, 'echo:SWITCHED DECLINE_STEER');
      await gates.open('switch');
      await until(async () => turnEnds(task.sessionId, from).length >= 1, 'limited turn');
      await sleep(QUIET_MS);
      const held = await rowOf(task.taskId);
      t.ok('裏のジョブが残る間は、切り替えも次の回も始めない', held.status === 'running' && held.model === 'fast'
        && turnEnds(task.sessionId, from).length === 1 && await stateOf(task) === 'queued', `${held.status} ${held.model} ${await stateOf(task)}`);
      await fs.writeFile(jobGate, '');
      const row = await settled(task.taskId);
      const texts = await userTexts(task.sessionId);
      t.ok('ジョブが終わり、終わりの知らせのターンも上限なら次の候補へ切り替えて、指示を 1 回だけ渡す', row.status === 'completed' && row.model === 'smart'
        && row.routing.attempts?.[0]?.outcome === 'limited' && await stateOf(task) === 'delivered'
        && texts.filter(x => x === 'echo:SWITCHED DECLINE_STEER').length === 1 && row.result === 'SWITCHED DECLINE_STEER',
        `${row.status} ${row.model} ${await stateOf(task)} ${JSON.stringify(texts.map(x => x.slice(0, 80)))} ${row.result}`);
    }

    // ---- 4. 上限で終わった回 → 接続先を替えた指示 → ジョブの終わりで再開 → 次の指示
    {
      const jobGate = path.join(scratch, 'job-resume');
      const { parent, task, from } = await delegate({ kind: 'mechanical', backend: 'fake', model: 'fast',
        task: steps([gatedJob(jobGate, ['HOLD', 'TURN:resume']), { gate: 'limit' }, { limit: Date.now() + 3_600_000 }]) });
      await gates.open('limit');
      await until(async () => turnEnds(task.sessionId, from).length >= 1, 'limited turn');
      await c.runTurn({ sessionId: parent, prompt: ply('pleiad_task_send', { taskId: task.taskId, model: 'smart', message: 'echo:RETARGET' }) });
      // 直す前はジョブが終わるまで待つので、ここで失敗にして先へ進む
      const early = await until(async () => await stateOf(task) === 'delivered', 'delivery before job end', 10_000).catch(() => false);
      t.ok('上限で終わった回に接続先を替えた指示を送ると、裏のジョブを待たずに次の回で渡る', early && (await rowOf(task.taskId)).status === 'running',
        `${await stateOf(task)} ${(await rowOf(task.taskId)).status}`);
      if (early) {
        await until(async () => (await notices(parent)).length >= 1 && (await rowOf(task.taskId)).notification === 'none'
          && !(await c.cmd('running')).turns.some(r => r.sessionId === parent), 'parent idle after limit notice');
      }
      const beforeResume = c.mark();
      await fs.writeFile(jobGate, '');
      await until(async () => (await userTexts(task.sessionId)).some(x => x.includes('HOLD_TURN:resume')), 'resumed by job end');
      await send(parent, task, 'echo:NEXT');
      await gates.open('resume');
      const row = await settled(task.taskId);
      const texts = await userTexts(task.sessionId);
      const at = text => texts.findIndex(x => x === text);
      t.ok('ジョブの終わりで再開した後の指示も渡り、どちらも 1 回だけ・送った順', row.status === 'completed' && await stateOf(task) === 'delivered,delivered'
        && texts.filter(x => x === 'echo:RETARGET').length === 1 && texts.filter(x => x === 'echo:NEXT').length === 1 && at('echo:RETARGET') < at('echo:NEXT'),
        `${row.status} ${await stateOf(task)} ${JSON.stringify(texts.map(x => x.slice(0, 80)))} ${turnEnds(task.sessionId, beforeResume).length}`);
    }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
