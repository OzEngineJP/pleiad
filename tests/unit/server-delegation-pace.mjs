// 委譲の期限と速さ（Issue #583）を、サーバー全体を通して確かめる。LLM もネットワークも要らない（PLEIAD_BACKENDS=fake）。
//   - pleiad_delegate に deadline・pace を渡すと、子の会話の記録（delegation）に期限と速さが残る
//   - 子のターンの先頭の予算の行に、期限（開始から何分）と「早く終える」が載る（渡さない子は期限なし・資源を使ってよい）
//   - pleiad_task_status・pleiad_task_list に、経過と期限が並ぶ
//   - 引数が不正なら、子を作らずに断る
// 他の試験は PLEIAD_TEST_NO_BUDGET_NOTE=1 で予算の行を足さずに走る。この試験だけ外す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { readSessions } from '../lib/data-store.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-delegation-pace';
export const title = '委譲の期限と速さ: 子の予算の行に載り、状態・一覧に経過と期限が並ぶ';
const prompt = (toolName, args) => 'ply:' + JSON.stringify({ name: toolName, arguments: args });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export default async function(t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-delegation-pace-')));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_TEST_NO_BUDGET_NOTE: '' }, dataDir: scratch, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token, onEvent: async (ev, api) => {
    // 親より強い子の承認カードが出たら許可する（止まったままだと委譲が始まらない）
    if (ev.type === 'permission') await api.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
  } });
  const callTool = async (sessionId, toolName, args) => {
    const from = c.mark();
    // 子の完了通知で親のターンを準備中なら、開始を断られた依頼だけ再送する。
    const end = Date.now() + 20_000;
    let turn;
    while (!turn) {
      try { turn = await c.runTurn({ sessionId, backend: 'fake', cwd: ROOT, prompt: prompt(toolName, args) }); }
      catch (e) {
        if (!sessionId || !e.message.includes('切り替え中') || Date.now() >= end) throw e;
        await sleep(50);
      }
    }
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === turn.sessionId, { from, ms: 60000 });
    return { sessionId: turn.sessionId, text: ev.text };
  };
  const awaitTasks = async fn => {
    const end = Date.now() + 60_000;
    let rows;
    while (Date.now() < end) { rows = await c.cmd('agentTasks'); if (fn(rows)) return rows; await sleep(50); }
    throw new Error('task timeout');
  };
  const budgetOf = async sessionId => {
    const loaded = await c.cmd('loadSession', { sessionId });
    return loaded.messages.filter(m => m.role === 'system' && /^実行の予算: /.test(m.body ?? m.text ?? '')).map(m => m.body ?? m.text);
  };
  try {
    // ---- 期限と速さを付けた子と、付けない子
    const first = await callTool(null, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:PACED', title: '期限つき', deadline: 45, pace: 'fast' });
    const parent = first.sessionId;
    const reply = JSON.parse(first.text);
    const plain = JSON.parse((await callTool(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:PLAIN', title: '期限なし' })).text);
    const rows = await awaitTasks(rs => rs.length === 2 && rs.every(r => r.status === 'completed'));
    const pacedRow = rows.find(r => r.taskId === reply.taskId);
    const plainRow = rows.find(r => r.taskId === plain.taskId);

    const meta = readSessions(scratch)[pacedRow.sessionId]?.delegation;
    t.ok('子の会話の記録に期限（ms）と速さが残る', Number.isFinite(meta?.deadlineAtMs) && meta.pace === 'fast' && meta.taskId === reply.taskId, JSON.stringify(meta));
    t.ok('渡さない子の記録には足さない', !('deadlineAtMs' in (readSessions(scratch)[plainRow.sessionId]?.delegation ?? {})) && !('pace' in (readSessions(scratch)[plainRow.sessionId]?.delegation ?? {})));
    t.ok('期限は依頼から指定の分（45 分）あと', Math.abs(meta.deadlineAtMs - pacedRow.createdAt - 45 * 60_000) < 30_000, `${meta.deadlineAtMs - pacedRow.createdAt}`);

    const pacedBudget = (await budgetOf(pacedRow.sessionId))[0] ?? '';
    t.ok('子の予算の行に期限（開始から 45 分に近い値）と「早く終える」が載る', /期限 .+（開始から 4[345] 分）/.test(pacedBudget) && pacedBudget.includes('早く終える') && !pacedBudget.includes('期限なし'), pacedBudget);
    const plainBudget = (await budgetOf(plainRow.sessionId))[0] ?? '';
    t.ok('渡さない子は期限なし・資源を使ってよい', plainBudget.includes('期限なし') && plainBudget.includes('資源を使ってよい'), plainBudget);

    // ---- 状態と一覧に、経過と期限が並ぶ
    const status = JSON.parse((await callTool(parent, 'pleiad_task_status', { taskId: reply.taskId })).text);
    t.ok('状態に経過・期限・速さが並ぶ（止まった子なので残りは出さない）', status.elapsedMinutes === 0 && status.deadlineMinutes === 45 && typeof status.deadlineAt === 'string' && status.pace === 'fast'
      && status.overdue === false && !('deadlineLeftMinutes' in status) && !('deadlineAtMs' in status), JSON.stringify(status).slice(0, 400));
    const list = JSON.parse((await callTool(parent, 'pleiad_task_list', {})).text);
    const listed = list.tasks.find(x => x.taskId === reply.taskId);
    t.ok('一覧にも並ぶ', listed?.deadlineMinutes === 45 && listed.pace === 'fast' && listed.elapsedMinutes === 0, JSON.stringify(listed));
    t.ok('期限の無い子は経過だけ', list.tasks.find(x => x.taskId === plain.taskId)?.elapsedMinutes === 0 && !('deadlineAt' in list.tasks.find(x => x.taskId === plain.taskId)));

    // ---- 不正な引数は、子を作らずに断る
    const before = (await c.cmd('agentTasks')).length;
    const bad = await callTool(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:BAD', deadline: 0 });
    const bad2 = await callTool(parent, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:BAD', pace: 'slow' });
    t.ok('不正な期限・速さは断る', bad.text.includes('deadline') && bad2.text.includes('pace'), `${bad.text} / ${bad2.text}`);
    t.ok('断ったときは子を作らない', (await c.cmd('agentTasks')).length === before);
  } finally {
    c.close?.();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
