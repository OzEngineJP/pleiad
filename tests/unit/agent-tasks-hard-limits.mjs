// 委譲の最後の歯止め（Issue #583）。通常の使い方では当たらない値で、暴走（子が子を作り続ける・1 会話から作り続ける）だけを断る。
//   - 深さ MAX_DELEGATION_DEPTH までは作れ、その次の段は断る（何も作らない）
//   - 動いている子 MAX_ACTIVE_CHILDREN までは作れ、その次は断る。終わった子・取り消した子は数えず、ほかの会話の子も数えない
//   - 断る文に上限の値が入る（日本語・英語）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { LEDGER, MAX_ACTIVE_CHILDREN, MAX_DELEGATION_DEPTH } from '../../core/execution-limits.mjs';

export const name = 'agent-tasks-hard-limits';
export const title = '委譲の最後の歯止め: 深さと動いている子の数の上限で断る（何も作らない）。通常の件数・深さでは断らない';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await sleep(15); } throw new Error('timeout'); }

export default async function(t) {
  t.ok('台帳に最後の歯止めとして登録されている', LEDGER.MAX_ACTIVE_CHILDREN?.lastResort === true && LEDGER.MAX_DELEGATION_DEPTH?.lastResort === true
    && LEDGER.MAX_ACTIVE_CHILDREN.value === MAX_ACTIVE_CHILDREN && LEDGER.MAX_DELEGATION_DEPTH.value === MAX_DELEGATION_DEPTH);
  // 実データの最大（深さ 4・同時に動く子の見積もりの最大 236）より大きいこと。通常の使い方で当たらない
  t.ok('実データの最大より余裕がある（深さ 4 の 2 倍・動く子 236 の上）', MAX_DELEGATION_DEPTH >= 8 && MAX_ACTIVE_CHILDREN > 236, `${MAX_DELEGATION_DEPTH}/${MAX_ACTIVE_CHILDREN}`);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-task-hard-limits-'));
  let seq = 0;
  const manager = await createAgentTasks({
    dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
    prepare: async (_owner, a) => ({ sessionId: `child-${++seq}`, backend: a.backend }),
    // 取り消されるまで走り続ける（動いている子として数えられる）。'quick' はすぐ終わる
    execute: async (_task, prompt, signal) => {
      if (!prompt.startsWith('quick')) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { outcome: signal.aborted ? 'aborted' : 'ok', text: `result:${prompt}` };
    },
    ready: async () => false,
    deliver: async () => 'requeue',
  });
  const delegate = (owner, prompt, locale) => manager.call(owner, 'pleiad_delegate', { backend: 'fake', task: prompt }, undefined, locale);
  const refusal = async (owner, prompt, locale) => { try { await delegate(owner, prompt, locale); return null; } catch (e) { return String(e.message); } };
  try {
    // ---- 深さ: 会話 → 子(1) → 孫(2) → … MAX_DELEGATION_DEPTH 段目まで作れて、その次は断る
    let owner = 'root';
    const chain = [];
    for (let depth = 1; depth <= MAX_DELEGATION_DEPTH; depth++) {
      const row = await delegate(owner, `chain-${depth}`);
      chain.push(row);
      owner = manager.get(row.taskId).sessionId;
    }
    t.ok(`深さ ${MAX_DELEGATION_DEPTH} までは作れる`, chain.length === MAX_DELEGATION_DEPTH && manager.get(chain.at(-1).taskId).depth === MAX_DELEGATION_DEPTH);
    const before = manager.list ? manager.list().length : null;
    const deep = await refusal(owner, 'chain-over', 'ja');
    t.ok('次の段は断る（上限の値が文に入る）', deep && deep.includes(`${MAX_DELEGATION_DEPTH} 段`), deep);
    t.ok('何も作らない', before === null || manager.list().length === before);
    t.ok('英語でも断る', (await refusal(owner, 'chain-over', 'en'))?.includes(`${MAX_DELEGATION_DEPTH} levels`));
    await manager.cancelOwner('root');

    // ---- 件数: 動いている子 MAX_ACTIVE_CHILDREN まで作れて、その次は断る
    const made = [];
    for (let i = 0; i < MAX_ACTIVE_CHILDREN; i++) made.push(await delegate('busy', `busy-${i}`));
    t.ok(`動いている子 ${MAX_ACTIVE_CHILDREN} 件までは作れる`, made.length === MAX_ACTIVE_CHILDREN);
    const full = await refusal('busy', 'busy-over', 'ja');
    t.ok('その次は断る（上限の値が文に入る）', full && full.includes(`${MAX_ACTIVE_CHILDREN} 件`), full);
    t.ok('英語でも断る', (await refusal('busy', 'busy-over', 'en'))?.includes(`(${MAX_ACTIVE_CHILDREN})`));
    t.ok('ほかの会話の子は数えない', (await refusal('other', 'other-1')) === null);
    // 1 件取り消すと、1 件だけ作れる
    await manager.cancel(made[0].taskId);
    await until(() => manager.get(made[0].taskId).status === 'cancelled');
    t.ok('取り消した子は数えない（空いた分だけ作れる）', (await refusal('busy', 'busy-again')) === null && (await refusal('busy', 'busy-over-2')) !== null);
    // 終わった子は数えない
    const quick = await delegate('quiet', 'quick-1');
    await until(() => manager.get(quick.taskId).status === 'completed');
    t.ok('終わった子は数えない', (await refusal('quiet', 'quick-2')) === null);
  } finally {
    await manager.cancelOwner('busy').catch(() => {});
    manager.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
