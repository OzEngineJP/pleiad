// OpenAI Responses 互換の接続先が function_call_output の画像の配列を受け付けない誤りで落ちた子の任せ直し。
// LLM は呼ばない。core/agent-tasks.mjs の振り分け直しの条件だけを、差し替えた execute / reroute で確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';

export const name = 'agent-tasks-output-reroute';
export const title = '委譲の再振り分け: 互換接続先の output anyOf エラーは画像に触れた後でも新しい会話へ任せ直す';

const OUTPUT_ERROR = 'codex error: invalid_request_error: Validation failed: input/49/output: must be string; input/49/output: must be array; must match a schema in anyOf';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(20); } throw new Error('timeout'); }

async function runCase({ endpoint = 'ep-bad', mode = 'auto', error = OUTPUT_ERROR, succeedAfterReroute = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-output-reroute-'));
  let seq = 0;
  const executions = [], reroutes = [];
  const target = (model, endpointId) => ({ backend: 'codex', model, account: null, ...(endpointId ? { endpoint: endpointId } : {}) });
  const manager = await createAgentTasks({
    dataDir: dir, log: () => {},
    prepare: async () => ({ sessionId: `child-${++seq}`, backend: 'codex', model: 'bad', cwd: '/repo', mode: 'default',
      routing: { mode, target: target('bad', endpoint) } }),
    execute: async r => {
      executions.push(r.sessionId);
      if (succeedAfterReroute && r.sessionId !== 'child-1') return { outcome: 'ok', text: 'done' };
      return { outcome: 'error', error, touched: true };
    },
    reroute: async (task, failed) => {
      reroutes.push({ task, failed });
      const nextSeq = ++seq;
      return { sessionId: `child-${nextSeq}`, backend: 'codex', model: `good-${nextSeq}`, effort: null, cwd: task.cwd, mode: task.mode,
        routing: { mode: 'auto', target: target(`good-${nextSeq}`, `ep-good-${nextSeq}`) } };
    },
    deliver: async () => 'ok',
  });
  try {
    const job = await manager.call('parent', 'pleiad_delegate', { backend: 'codex', task: 'image task' });
    await until(() => ['completed', 'failed'].includes(manager.get(job.taskId)?.status));
    return { row: manager.get(job.taskId), executions, reroutes };
  } finally {
    await manager.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export default async function (t) {
  const image = await runCase();
  t.ok('画像の output anyOf エラーは、ツールに触れた後でも次の候補の新しい会話へ任せ直す',
    image.row.status === 'completed' && image.row.sessionId === 'child-2' && image.executions.join() === 'child-1,child-2' && image.reroutes.length === 1,
    JSON.stringify({ status: image.row.status, sessionId: image.row.sessionId, executions: image.executions, reroutes: image.reroutes.length }));
  t.ok('任せ直しの判断には invalid_request_error・input/N/output・anyOf を揃えて見る',
    image.reroutes[0]?.failed?.outcome === 'error' && image.reroutes[0].failed.error === OUTPUT_ERROR,
    JSON.stringify(image.reroutes[0]?.failed));

  const official = await runCase({ endpoint: null });
  t.ok('互換の接続先でない候補の同じ文面は任せ直さない',
    official.row.status === 'failed' && official.executions.join() === 'child-1' && official.reroutes.length === 0,
    JSON.stringify({ status: official.row.status, executions: official.executions, reroutes: official.reroutes.length }));

  const other = await runCase({ error: 'invalid_request_error: input/49/output: must be string' });
  t.ok('anyOf を欠く output の誤りは任せ直さない',
    other.row.status === 'failed' && other.executions.join() === 'child-1' && other.reroutes.length === 0,
    JSON.stringify({ status: other.row.status, executions: other.executions, reroutes: other.reroutes.length }));

  const pinned = await runCase({ mode: 'pinned' });
  t.ok('固定の委譲は、この誤りでも任せ直さない',
    pinned.row.status === 'failed' && pinned.executions.join() === 'child-1' && pinned.reroutes.length === 0,
    JSON.stringify({ status: pinned.row.status, executions: pinned.executions, reroutes: pinned.reroutes.length }));

  const capped = await runCase({ succeedAfterReroute: false });
  t.ok('任せ直しは既存の上限（2 回 = 3 候補）で止まる',
    capped.row.status === 'failed' && capped.executions.join() === 'child-1,child-2,child-3' && capped.reroutes.length === 2,
    JSON.stringify({ status: capped.row.status, executions: capped.executions, reroutes: capped.reroutes.length }));
}
