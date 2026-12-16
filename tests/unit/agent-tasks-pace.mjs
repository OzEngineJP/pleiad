// 委譲の期限と速さ（Issue #583）。pleiad_delegate の deadline・pace を、
//   - 確かめる（1 以上の整数・fast か free だけ。違えば何も作らずに断る）
//   - 子を用意する prepare に本当の期限（deadlineAtMs）を渡し、行にも残す（渡さなければ何も足さない）
//   - pleiad_task_status・pleiad_task_list に、経過と期限を並べて返す（残りは動いている間だけ。止まった子の経過は止まった時刻まで）
// を確かめる。子の予算の行に載ることは tests/unit/server-delegation-pace.mjs が確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { agentTools } from '../../core/agent-bridge.mjs';

export const name = 'agent-tasks-pace';
export const title = '委譲の期限と速さ: 引数を確かめ、prepare に渡し、状態・一覧に経過と期限を並べる';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await sleep(15); } throw new Error('timeout'); }
const MIN = 60000;

export default async function(t) {
  for (const locale of ['ja', 'en']) {
    const props = agentTools(locale).find(tool => tool.name === 'pleiad_delegate').inputSchema.properties;
    t.ok(locale + ' 期限と速さの定義に説明が付く', props.deadline.minimum === 1 && props.deadline.description
      && props.pace.enum.join() === 'fast,free' && !!props.pace.description);
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-pace-'));
  // 行の createdAt は実際の時刻。進める時間は skew で足す（now = 実際の時刻 + skew）
  let skew = 0;
  let seq = 0;
  const prepared = [];
  const manager = await createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0, now: () => Date.now() + skew,
    prepare: async (_owner, a) => { prepared.push(a); return { sessionId: `child-${++seq}`, backend: a.backend }; },
    execute: async (_task, prompt, signal) => {
      if (!prompt.startsWith('quick')) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { outcome: signal.aborted ? 'aborted' : 'ok', text: `result:${prompt}` };
    },
    ready: async () => false,
    deliver: async () => 'requeue',
  });
  const delegate = (args, locale) => manager.call('root', 'pleiad_delegate', { backend: 'fake', task: 'work', ...args }, undefined, locale);
  const refusal = async (args, locale) => { try { await delegate(args, locale); return null; } catch (e) { return String(e.message); } };
  try {
    // ---- 確かめる
    const before = prepared.length;
    for (const bad of [0, -5, 1.5, '30', null, NaN, 1e300]) {
      t.ok(`deadline ${JSON.stringify(bad)} は断る`, (await refusal({ deadline: bad }, 'ja'))?.includes('deadline'));
    }
    t.ok('pace は fast・free だけ（日本語）', (await refusal({ pace: 'slow' }, 'ja'))?.includes('fast か free'));
    t.ok('pace は fast・free だけ（英語）', (await refusal({ pace: 'slow' }, 'en'))?.includes('fast or free'));
    t.ok('断ったときは何も作らない（prepare も呼ばない）', prepared.length === before && (await manager.call('root', 'pleiad_task_list', {})).tasks.length === 0);

    // ---- 渡さなければ何も足さない
    const plain = await delegate({ task: 'plain' });
    t.ok('渡さなければ prepare にも行にも期限・速さを足さない', !('deadlineAtMs' in prepared.at(-1)) && !('pace' in prepared.at(-1))
      && !('pace' in manager.get(plain.taskId)));
    const plainStatus = await manager.call('root', 'pleiad_task_status', { taskId: plain.taskId });
    t.ok('期限が無いときは経過だけ並べる', plainStatus.elapsedMinutes === 0 && !('deadlineAt' in plainStatus) && !('deadlineLeftMinutes' in plainStatus) && !('overdue' in plainStatus), JSON.stringify(plainStatus).slice(0, 300));

    // ---- 期限と速さを渡す
    const row = await delegate({ task: 'paced', deadline: 30, pace: 'fast' });
    const deadlineAtMs = prepared.at(-1).deadlineAtMs;
    t.ok('prepare に本当の期限（今 + 分）と速さを渡す', Math.abs(deadlineAtMs - (manager.get(row.taskId).createdAt + 30 * MIN)) < 5000 && prepared.at(-1).pace === 'fast', JSON.stringify(prepared.at(-1)));
    t.ok('行に速さを残す（期限は状態の deadlineAt に出る）', manager.get(row.taskId).pace === 'fast');
    t.ok('依頼元に返す形に生の期限（ms）は載せない', !('deadlineAtMs' in row));
    const free = await delegate({ task: 'free', pace: 'free' });
    t.ok('pace だけでも渡せる（期限は足さない）', manager.get(free.taskId).pace === 'free' && !('deadlineAt' in (await manager.call('root', 'pleiad_task_status', { taskId: free.taskId }))));

    // ---- 経過と期限を並べる（動いている間）
    skew += 12 * MIN + 10_000;
    const status = await manager.call('root', 'pleiad_task_status', { taskId: row.taskId });
    t.ok('状態: 経過と期限と残りが並ぶ', status.elapsedMinutes === 12 && status.deadlineMinutes === 30 && status.deadlineLeftMinutes === 18 && status.overdue === false
      && status.deadlineAt === new Date(deadlineAtMs).toISOString() && status.pace === 'fast' && !('deadlineAtMs' in status), JSON.stringify(status).slice(0, 400));
    const list = await manager.call('root', 'pleiad_task_list', {});
    const listed = list.tasks.find(x => x.taskId === row.taskId);
    t.ok('一覧: 同じ項目が並ぶ', listed.elapsedMinutes === 12 && listed.deadlineMinutes === 30 && listed.deadlineLeftMinutes === 18 && listed.overdue === false && listed.pace === 'fast', JSON.stringify(listed));
    t.ok('一覧: 期限の無い子は経過だけ', list.tasks.find(x => x.taskId === plain.taskId).elapsedMinutes === 12 && !('deadlineAt' in list.tasks.find(x => x.taskId === plain.taskId)));

    // ---- 期限を過ぎたら、残りは 0・overdue（止めはしない）
    skew += 23 * MIN;
    const late = await manager.call('root', 'pleiad_task_status', { taskId: row.taskId });
    t.ok('過ぎたら残り 0・overdue（子は止めない）', late.deadlineLeftMinutes === 0 && late.overdue === true && late.status !== 'cancelled' && late.status !== 'failed', JSON.stringify(late).slice(0, 300));

    // ---- 止まった子の経過は止まった時刻まで（残りは出さない）
    skew = 0;
    const quick = await delegate({ task: 'quick-1', deadline: 10 });
    skew += 3 * MIN;
    await until(() => manager.get(quick.taskId).status === 'completed');
    const endedAt = manager.get(quick.taskId).endedAt ?? manager.get(quick.taskId).updatedAt;
    skew += 40 * MIN;
    const done = await manager.call('root', 'pleiad_task_status', { taskId: quick.taskId });
    t.ok('止まった子: 経過は止まった時刻まで・残りは出さない', done.elapsedMinutes === Math.floor((endedAt - manager.get(quick.taskId).createdAt) / MIN) && done.elapsedMinutes < 3
      && !('deadlineLeftMinutes' in done) && 'deadlineAt' in done, JSON.stringify({ endedAt, createdAt: manager.get(quick.taskId).createdAt, done }).slice(-700));
  } finally {
    await manager.cancelOwner('root').catch(() => {});
    manager.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
