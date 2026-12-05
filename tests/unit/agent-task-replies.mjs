// pleiad_agents（依頼元の AI）へ返す委譲タスクの戻り形（core/agent-task-replies.mjs）。
// 依頼文の写し・前の結果・routing の細部を落とし、画面（web/delegation-routing-view.mjs）は要点の routing でも落ちないことを確かめる
import assert from 'node:assert/strict';
import { agentTaskReply, routingSummary, targetSummary, taskListEntry, taskSendReply } from '../../core/agent-task-replies.mjs';
import { routingLine, routingFacts } from '../../web/delegation-routing-view.mjs';

export const name = 'agent-task-replies';
export const title = '委譲ツール（pleiad_agents）の AI 向け戻り形: routing 要点・send・list・status・wait・delegate と画面互換';

export default async function (t) {
  const fullRouting = {
    mode: 'auto', kind: 'implement', kindName: '実装', judge: 'perplexity/pplx-decider-v1.2', escalated: false,
    signals: { diagnose: false, choose: true, long_procedure: true, many_parts: false, writes_shared: true, security_gate: false },
    probabilities: { diagnose: 0.1, choose: 0.9, long_procedure: 0.8, many_parts: 0.2, writes_shared: 0.95, security_gate: 0.01 },
    difficulty: 'mid', baseTier: 't2', baseTierName: 'レベル 2', baseTierIndex: 1, tier: 't3', tierName: 'レベル 3', tierIndex: 2,
    target: { backend: 'codex', model: 'gpt-6-sol', account: null, effort: 'high' },
    targetWindows: [{ label: '週次', minutes: 10080, usedPercent: 25 }],
    selectedWithLowHeadroom: { reason: 'quota_high', window: { label: '週次', usedPercent: 84 }, avoidPercent: 80 },
    skipped: [
      { candidate: 'claude:sonnet', tier: 't2', reason: 'quota_high', window: { label: '週次', usedPercent: 92 } },
      { candidate: 'claude@work:sonnet', tier: 't2', reason: 'recently_limited', until: '2026-12-05T12:00:00.000Z' },
      { candidate: 'antigravity:gemini-3.8-pro-high', tier: 't2', reason: 'quota_high', window: { label: '5時間', usedPercent: 88 } },
    ],
    usageAt: '2026-12-05T06:00:00.000Z', fallback: null, effortSource: 'tier', effortTier: 't3', effortTierName: 'レベル 3',
    attempts: [{ target: { backend: 'antigravity', model: 'gemini-3.8-flash-high', account: null }, sessionId: 'child-1', outcome: 'limited', reason: 'rate_limit', error: 'e'.repeat(400), continued: true, continuedTo: { backend: 'codex', model: 'gpt-6-sol', account: null } }],
    limitSwitches: [{ backend: 'codex', model: 'gpt-6-sol', account: null }],
    changed: { by: 'parent', at: '2026-12-05T06:05:00.000Z', count: 1, from: { backend: 'claude', model: 'sonnet', account: 'acct-1', accountLabel: 'Work' } },
  };

  // ---- routingSummary: 細部を落とし、要点と経緯だけを残す
  const summary = routingSummary(fullRouting);
  t.ok('routingSummary は skipped 配列・signals・probabilities・targetWindows を返さない',
    !('skipped' in summary) && !('signals' in summary) && !('probabilities' in summary) && !('targetWindows' in summary), JSON.stringify(summary));
  t.ok('routingSummary は選んだ委譲先・理由・飛ばした件数と理由の種類・切り替えの経緯を残す',
    summary.mode === 'auto' && summary.kind === 'implement' && summary.difficulty === 'mid' && summary.tier === 't3'
    && summary.target?.backend === 'codex' && summary.target?.model === 'gpt-6-sol' && summary.target?.effort === 'high'
    && summary.skippedCount === 3 && summary.skippedReasons?.join(',') === 'quota_high,recently_limited'
    && summary.attempts?.length === 1 && summary.attempts[0].error.length === 301 && summary.attempts[0].continued === true
    && summary.limitSwitches?.length === 1 && summary.changed?.from?.accountLabel === 'Work', JSON.stringify(summary));
  const pinned = routingSummary({ mode: 'pinned', kind: 'review', judge: null, signals: null, probabilities: null, difficulty: null, tier: null, target: { backend: 'fake', model: 'fast', account: null }, skipped: [], usageAt: null, fallback: null });
  t.ok('固定の routingSummary は null や空の skipped を膨らませない',
    pinned.mode === 'pinned' && pinned.kind === 'review' && pinned.target?.model === 'fast'
    && !('judge' in pinned) && !('skippedCount' in pinned) && !('skipped' in pinned), JSON.stringify(pinned));
  t.ok('画面の描画関数（routingLine・routingFacts）は要点の routingSummary を渡されても例外を出さない',
    routingLine(summary).includes('gpt-6-sol') && routingFacts(summary).candidates.length === 1);

  // ---- taskSendReply: 受付と今の状態だけ
  const rawSend = {
    taskId: 'ply-task-11111111-1111-4111-8111-111111111111', title: '設計の確認', status: 'running',
    backend: 'codex', model: 'gpt-6-sol', effort: 'high', pendingMessages: 1,
    task: '長い元の依頼文'.repeat(300), result: '前の回の大きな結果'.repeat(500), routing: fullRouting,
    instruction: { id: 'ins-1', text: '送った追加指示の全文'.repeat(200), at: 12345, state: 'queued' },
    warning: '途中送信の結果が不明です', cwd: 'D:/work/wt',
    worktree: { id: 'wt-1', branch: 'pleiad/wt-1', path: 'D:/work/wt', origin: 'D:/work', extra: 'ignore' },
  };
  const sendOut = agentTaskReply('pleiad_task_send', rawSend);
  t.ok('pleiad_task_send の戻りは受付と今の状態だけで、依頼文・前の結果・routing・送った文を返さない',
    sendOut.taskId === rawSend.taskId && sendOut.title === '設計の確認' && sendOut.status === 'running'
    && sendOut.pendingMessages === 1 && sendOut.instruction?.id === 'ins-1' && sendOut.instruction?.state === 'queued'
    && !('text' in sendOut.instruction) && sendOut.warning === '途中送信の結果が不明です'
    && sendOut.worktree?.branch === 'pleiad/wt-1' && !('task' in sendOut) && !('result' in sendOut) && !('routing' in sendOut),
    JSON.stringify(sendOut));
  t.ok('設定変更だけ（instruction なし）の pleiad_task_send は instruction を付けず settings を返す',
    !('instruction' in taskSendReply({ taskId: 'ply-task-1', status: 'completed', settings: { backend: 'codex', appliesTo: 'nextTurn' } }))
    && taskSendReply({ taskId: 'ply-task-1', status: 'completed', settings: { backend: 'codex', appliesTo: 'nextTurn' } }).settings?.backend === 'codex');

  // ---- taskListEntry: 1 子 1 件の短い行
  const rawList = {
    tasks: [{
      taskId: 'ply-task-22222222-2222-4222-8222-222222222222', title: '仕様の調査', status: 'waiting',
      backend: 'claude', model: 'sonnet', account: 'acct-work', updatedAt: 1700000000000,
      task: '長い依頼'.repeat(500), routing: { ...fullRouting, target: { backend: 'claude', model: 'sonnet', account: 'acct-work', accountLabel: 'Work' } },
      host: { hostId: 'h1', name: 'studio' }, hostOnlyApproval: 'ホストで承認してください',
    }],
    storageFault: { code: 'ENOSPC' },
  };
  const listOut = agentTaskReply('pleiad_task_list', rawList);
  const row = listOut.tasks[0];
  t.ok('pleiad_task_list は 1 子 1 件の短い形（承認待ちは waiting、本文・routing なし、storageFault は維持）',
    listOut.tasks.length === 1 && row.taskId === rawList.tasks[0].taskId && row.title === '仕様の調査'
    && row.status === 'waiting' && row.backend === 'claude' && row.model === 'sonnet'
    && row.account === 'acct-work' && row.accountLabel === 'Work' && row.updatedAt === 1700000000000
    && row.host === 'studio' && row.hostOnlyApproval === 'ホストで承認してください'
    && !('task' in row) && !('routing' in row) && !('result' in row) && listOut.storageFault?.code === 'ENOSPC',
    JSON.stringify(listOut));

  // ---- status / wait / delegate
  const baseTask = { status: 'completed', taskId: 'ply-task-33333333-3333-4333-8333-333333333333', title: '実装', task: '全文の依頼', result: '子の結果', routing: fullRouting };
  const statusOut = agentTaskReply('pleiad_task_status', baseTask);
  t.ok('pleiad_task_status は依頼の全文と結果をそのまま返し、routing は要点だけにする',
    statusOut.task === '全文の依頼' && statusOut.result === '子の結果' && !('skipped' in statusOut.routing) && statusOut.routing.skippedCount === 3,
    JSON.stringify(statusOut));
  const waitOut = agentTaskReply('pleiad_task_wait', baseTask);
  t.ok('pleiad_task_wait は結果を返すが依頼の全文と routing の細部は返さない',
    !('task' in waitOut) && waitOut.result === '子の結果' && !('skipped' in waitOut.routing) && waitOut.routing.skippedCount === 3,
    JSON.stringify(waitOut));
  const delegateOut = agentTaskReply('pleiad_delegate', baseTask);
  t.ok('pleiad_delegate はローカルでもリモートでも taskId を先頭にし、依頼の全文と routing の細部を返さない',
    Object.keys(delegateOut)[0] === 'taskId' && !('task' in delegateOut) && !('skipped' in delegateOut.routing) && delegateOut.routing.skippedCount === 3,
    JSON.stringify(delegateOut));

  // ---- targetSummary: 互換の接続先
  const compat = targetSummary({ backend: 'claude', model: 'z-ai/glm-4.6', endpoint: 'ep-1', endpointLabel: 'OpenRouter' });
  assert.deepEqual(compat, { backend: 'claude', model: 'z-ai/glm-4.6', endpoint: 'ep-1', endpointLabel: 'OpenRouter' });
  t.ok('targetSummary は互換の接続先の id と表示名を残す', true);
}
