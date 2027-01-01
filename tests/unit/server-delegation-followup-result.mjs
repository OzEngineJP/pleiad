// 子の「結果」は、知らせる回のものにする（fake）。前の回で報告した子が、次の回で文を書かずに止まっても、前の回の報告を今の結果として見せない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'server-delegation-followup-result';
export const title = '次の回が文を書かずに終わった子の結果に、前の回の報告を載せない（fake）';
const ply = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const steps = list => 'steps:' + JSON.stringify({ steps: list });
const tool = { tool: 'Grep', result: 'found', ms: 1 };

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-followup-result-'));
  const gates = await createFakeGates(scratch);
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', ...gates.env } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const rowOf = async taskId => (await c.cmd('agentTasks')).find(r => r.taskId === taskId);
  const until = async (fn, label, ms = 40_000) => {
    const end = Date.now() + ms; let value;
    while (Date.now() < end) { value = await fn(); if (value) return value; await sleep(50); }
    throw new Error(`timeout: ${label} ${server.tail(30)}`);
  };
  const notices = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.filter(m => m.internalTaskNotice).map(m => m.text);
  const settled = (taskId, status) => until(async () => { const r = await rowOf(taskId); return r?.status === status && r.notification === 'sent' && r; }, `${status} and sent`);
  // 知らせを受けた依頼元がターンを回している間は断られるので、空くまで送り直す
  const turn = args => until(() => c.runTurn(args).catch(error => { if (/切り替え中|実行中/.test(error.message)) return null; throw error; }), 'session free');
  const call = async (parent, name, args) => {
    const { events } = await turn({ sessionId: parent, prompt: ply(name, args) });
    return JSON.parse(events.find(e => e.type === 'tool.result').text);
  };
  // 1 回目の報告を書いて終わった子を作る
  const reported = async () => {
    const { sessionId: parent, events } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: ply('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:FIRST_REPORT' }) });
    const { taskId } = JSON.parse(events.find(e => e.type === 'tool.result').text);
    const row = await settled(taskId, 'completed');
    const first = await until(async () => { const n = await notices(parent); return n.some(x => x.includes('FIRST_REPORT')) && n; }, 'first notice');
    return { parent, task: row, seen: first.length };
  };
  // 次の回が終わった知らせを待ち、行・依頼元に届いた新しい知らせ・pleiad_task_status を返す
  const outcome = async ({ parent, task, seen }, status) => {
    // 行は前の回も終わった状態なので、次の知らせが届いてから読む
    const added = await until(async () => { const n = await notices(parent); return n.length > seen && n.slice(seen); }, 'next notice');
    const row = await settled(task.taskId, status);
    const reply = await call(parent, 'pleiad_task_status', { taskId: task.taskId });
    return { row, notice: added.join('\n----\n'), reply };
  };
  const check = (label, { row, notice, reply }, result) => t.ok(label,
    (row.result ?? '') === result && (reply.result ?? '') === result && !/^FIRST_REPORT/m.test(notice) && (!result || new RegExp(`^${result}$`, 'm').test(notice)),
    JSON.stringify({ row: row.result, status: reply.result, notice }));
  try {
    const limit = Date.now() + 3_600_000;
    for (const [label, script, status, result] of [
      ['上限で止まった回', [tool, { limit }], 'failed', ''],
      ['失敗した回', [tool, { fail: 'fake: second round' }], 'failed', ''],
      ['道具だけを使って成功した回', [tool], 'completed', ''],
      ['途中まで文を書いて上限で止まった回', [{ text: 'PARTIAL_SECOND' }, tool, { limit }], 'failed', 'PARTIAL_SECOND'],
      ['文を書いて終わった回', [tool, { text: 'SECOND_REPORT' }], 'completed', 'SECOND_REPORT'],
    ]) {
      const child = await reported();
      await call(child.parent, 'pleiad_task_send', { taskId: child.task.taskId, message: steps(script) });
      check(`依頼元の追加の指示: ${label}は、その回の結果だけを見せる`, await outcome(child, status), result);
    }

    // 依頼元が途中で取り消した回
    {
      const child = await reported();
      await call(child.parent, 'pleiad_task_send', { taskId: child.task.taskId, message: steps([tool, { gate: 'never' }]) });
      await until(async () => (await rowOf(child.task.taskId)).status === 'running', 'second round running');
      const running = await rowOf(child.task.taskId);
      t.ok('次の回が走っている間も、前の回の報告を結果にしない', !running.result, JSON.stringify(running.result));
      await call(child.parent, 'pleiad_task_cancel', { taskId: child.task.taskId });
      const row = await until(async () => { const r = await rowOf(child.task.taskId); return r.status === 'cancelled' && r; }, 'cancelled');
      t.ok('取り消した回の結果に、前の回の報告を載せない', !row.result, JSON.stringify(row.result));
    }

    // 人が子の会話へ直接送った回（依頼元を通らずに起きる）
    for (const [label, script, status, result] of [
      ['上限で止まった回', [tool, { limit }], 'failed', ''],
      ['文を書いて終わった回', [tool, { text: 'HUMAN_REPORT' }], 'completed', 'HUMAN_REPORT'],
    ]) {
      const child = await reported();
      await c.cmd('sendMessage', { sessionId: child.task.sessionId, messageId: `followup-human-${status}`, prompt: steps(script) });
      check(`人の送信で起きた回: ${label}は、その回の結果だけを見せる`, await outcome(child, status), result);
    }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
