// 上限で断られた委譲の子が、裏の作業を止めて閉じたとき（limited の結果に backgroundStopped）は、
// 切り替えた先の続きの回に backgroundStopped を渡す（続きの文に「前の回の裏の作業は止まった」を添える）。
// 止めていないとき・次の回には渡さない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';

export const name = 'agent-tasks-limit-background';
export const title = '上限で裏の作業を止めて閉じた子は、続きの回に backgroundStopped を渡す（止めていなければ渡さない）';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 300; i++) { if (fn()) return; await sleep(10); } throw new Error('timeout'); }

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-limit-bg-'));
  const runs = [];
  let stopped = true;
  const limit = { resetsAt: null, window: 'five_hour', backend: 'claude', model: 'opus', account: null };
  const manager = await createAgentTasks({
    dataDir: dir, silenceMinutes: 0, log: () => {},
    prepare: async (_owner, _args, taskId) => ({ sessionId: `child-${taskId}`, backend: 'claude', model: 'opus',
      routing: { mode: 'auto', kind: 'trivial', target: { backend: 'claude', model: 'opus', account: null } } }),
    execute: async (task, prompt, _signal, meta) => {
      runs.push({ backend: task.backend, continuing: meta?.continuing ?? false, backgroundStopped: meta?.backgroundStopped ?? false });
      if (task.backend === 'claude') return { outcome: 'limited', text: '', touched: true, limit, ...(stopped ? { backgroundStopped: true } : {}) };
      return { outcome: 'ok', text: 'done' };
    },
    reroute: async task => ({ sessionId: task.sessionId, backend: 'codex', model: 'gpt-5.5', effort: null, mode: task.mode,
      routing: { ...task.routing, target: { backend: 'codex', model: 'gpt-5.5', account: null }, attempts: [{ target: task.routing.target, reason: 'limited', continued: true }] } }),
    deliver: async () => 'ok',
    deliverLimitSwitch: async () => 'ok',
  });
  try {
    const a = await manager.call('parent', 'pleiad_delegate', { backend: 'claude', task: 'work', title: 'Limit bg' });
    await until(() => manager.get(a.taskId)?.status === 'completed');
    t.ok('裏の作業を止めた上限は、続きの回に backgroundStopped を渡して切り替える', runs.length === 2 && runs[1].backend === 'codex'
      && runs[1].continuing === true && runs[1].backgroundStopped === true, JSON.stringify(runs));

    stopped = false; runs.length = 0;
    const b = await manager.call('parent', 'pleiad_delegate', { backend: 'claude', task: 'work 2', title: 'Limit plain' });
    await until(() => manager.get(b.taskId)?.status === 'completed');
    t.ok('裏の作業を止めていない上限では backgroundStopped を渡さない', runs.length === 2 && runs[1].continuing === true && runs[1].backgroundStopped === false, JSON.stringify(runs));
  } finally { await manager.close(); await fs.rm(dir, { recursive: true, force: true }); }
}
