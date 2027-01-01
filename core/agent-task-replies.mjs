// pleiad_agents（依頼元の AI）へ返す委譲タスクの形。記録・画面・リモートの便りは詳しい形のままにし、
// この境目だけ依頼の写しと振り分けの内訳を畳む（docs/specs/host.md）。

const clip = (value, max = 300) => typeof value === 'string' && value.length > max ? `${value.slice(0, max)}…` : value ?? null;

/** 委譲先の短い形。アカウント・互換の接続先は id と表示名を分けて残す */
export function targetSummary(target) {
  if (!target) return null;
  return {
    backend: target.backend ?? null, model: target.model ?? null,
    ...(target.account !== undefined ? { account: target.account ?? null } : {}),
    ...(target.accountLabel ? { accountLabel: target.accountLabel } : {}),
    ...(target.endpoint ? { endpoint: target.endpoint, ...(target.endpointLabel ? { endpointLabel: target.endpointLabel } : {}) } : {}),
    ...(target.effort !== undefined ? { effort: target.effort ?? null } : {}),
  };
}

/**
 * routing の要点。候補ごとの使用量・確率・飛ばした候補の一覧（skipped 配列）は返さず、
 * なぜその先になったか（種類・難しさ・段・飛ばした件数と理由の種類）と切り替えの経緯が分かる分だけにする
 */
export function routingSummary(routing) {
  if (!routing) return routing ?? null;
  const out = {};
  for (const key of ['mode', 'kind', 'kindName', 'judge', 'escalated', 'difficulty', 'baseTier', 'baseTierName', 'tier', 'tierName', 'usageAt', 'fallback',
    'effortSource', 'effortTier', 'effortTierName', 'effortAsked', 'selectedWithLowHeadroom', 'decidedBy', 'targetPinned']) {
    if (routing[key] != null) out[key] = routing[key];
  }
  if (routing.target !== undefined) out.target = targetSummary(routing.target);
  if (Array.isArray(routing.skipped) && routing.skipped.length) {
    const reasons = [...new Set(routing.skipped.map(s => s?.reason).filter(Boolean))].slice(0, 5);
    out.skippedCount = routing.skipped.length;
    if (reasons.length) out.skippedReasons = reasons;
  }
  if (Array.isArray(routing.attempts) && routing.attempts.length) {
    out.attempts = routing.attempts.map(attempt => ({
      target: targetSummary(attempt.target), outcome: attempt.outcome ?? null,
      ...(attempt.reason ? { reason: attempt.reason } : {}), ...(attempt.error ? { error: clip(attempt.error) } : {}),
      ...(attempt.continued ? { continued: true, continuedTo: targetSummary(attempt.continuedTo) } : {}),
    }));
  }
  if (Array.isArray(routing.limitSwitches) && routing.limitSwitches.length) out.limitSwitches = routing.limitSwitches.map(targetSummary);
  if (routing.changed) out.changed = { by: routing.changed.by ?? null, count: routing.changed.count ?? null, from: targetSummary(routing.changed.from) };
  if (routing.retry) out.retry = { of: routing.retry.of ?? null, by: routing.retry.by ?? null, from: targetSummary(routing.retry.from) };
  return out;
}

/** pleiad_task_list の 1 件。本文・結果・振り分けの内訳を載せず、次の操作に要る識別と委譲先だけにする */
export function taskListEntry(row) {
  const target = row?.routing?.target ?? {};
  const account = row?.account ?? target.account ?? null;
  const accountLabel = row?.accountLabel ?? target.accountLabel ?? null;
  const endpoint = row?.endpoint ?? target.endpoint ?? null;
  const endpointLabel = row?.endpointLabel ?? target.endpointLabel ?? null;
  return {
    taskId: row?.taskId ?? null, title: row?.title ?? null, status: row?.status ?? null,
    backend: row?.backend ?? target.backend ?? null, model: row?.model ?? target.model ?? null,
    ...(account !== null ? { account } : {}),
    ...(accountLabel ? { accountLabel } : {}),
    ...(endpoint ? { endpoint, ...(endpointLabel ? { endpointLabel } : {}) } : {}),
    updatedAt: row?.updatedAt ?? null,
    // 経過と期限（期限と速さは pleiad_delegate で渡したときだけ。残りは動いている間だけ）
    ...(Number.isFinite(row?.elapsedMinutes) ? { elapsedMinutes: row.elapsedMinutes } : {}),
    ...(row?.pace ? { pace: row.pace } : {}),
    ...(Number.isFinite(row?.deadlineMinutes) ? { deadlineMinutes: row.deadlineMinutes, deadlineAt: row.deadlineAt ?? null, overdue: row.overdue === true,
      ...(Number.isFinite(row.deadlineLeftMinutes) ? { deadlineLeftMinutes: row.deadlineLeftMinutes } : {}) } : {}),
    ...(row?.host ? { host: row.host?.name ?? row.host } : {}),
    // 自動圧縮の今の線（トークン）と、圧縮の回数・最後の時刻・かかった時間の合計
    ...(Number.isFinite(row?.contextLimit) ? { contextLimit: row.contextLimit } : {}),
    ...(row?.compactions ? { compactions: row.compactions } : {}),
    ...(row?.cancelPending ? { cancelPending: true } : {}),
    ...(row?.rejectionCount ? { rejectionCount: row.rejectionCount } : {}),
    ...(row?.hostOnlyApproval ? { hostOnlyApproval: row.hostOnlyApproval } : {}),
  };
}

/** pleiad_task_send の戻り。受け付けたことと子の今の状態だけ（送った文・前の結果・振り分けの内訳は返さない） */
export function taskSendReply(out) {
  if (!out || typeof out !== 'object') return out;
  return {
    taskId: out.taskId, title: out.title ?? null, status: out.status ?? null,
    backend: out.backend ?? null, model: out.model ?? null, effort: out.effort ?? null,
    pendingMessages: out.pendingMessages ?? 0,
    ...(out.instruction ? { instruction: { id: out.instruction.id ?? null, state: out.instruction.state ?? null } } : {}),
    ...(out.warning ? { warning: out.warning } : {}),
    ...(out.settings ? { settings: out.settings } : {}),
    // 線を決め直したとき: 新しい線と、いつ効くか（restart = 走っているターンを止めて同じ会話で続けた / nextTurn = 次のターンから）
    ...(out.contextLimit ? { contextLimit: out.contextLimit, contextLimitAppliesTo: out.contextLimitAppliesTo ?? null } : {}),
    ...(out.contextLimitWarning ? { contextLimitWarning: out.contextLimitWarning } : {}),
    ...(out.workspaceSummary ? { workspaceSummary: out.workspaceSummary } : {}),
    ...(out.cwd ? { cwd: out.cwd } : {}),
    ...(out.worktree ? { worktree: { branch: out.worktree.branch ?? null, path: out.worktree.path ?? null, origin: out.worktree.origin ?? null } } : {}),
    ...(out.host ? { host: out.host?.name ?? out.host } : {}),
    ...(out.hostOffline ? { hostOffline: true } : {}),
    ...(out.cancelPending ? { cancelPending: true } : {}),
    ...(out.note ? { note: out.note } : {}),
    ...(out.hostOnlyApproval ? { hostOnlyApproval: out.hostOnlyApproval } : {}),
    ...(out.storageFault ? { storageFault: out.storageFault } : {}),
  };
}

/**
 * 依頼元の AI へ返す道具の結果の調整。status は依頼の全文と結果を読む口として残す。
 * delegate・wait は依頼の全文を返さず、send・list は短い形にする。routing は要点だけにする
 */
export function agentTaskReply(name, out) {
  if (!out || typeof out !== 'object') return out;
  if (name === 'pleiad_task_list') return { ...out, tasks: (out.tasks ?? []).map(taskListEntry) };
  if (name === 'pleiad_task_send') return taskSendReply(out);
  const reply = { ...out };
  if (Object.hasOwn(reply, 'routing')) reply.routing = routingSummary(reply.routing);
  if (name === 'pleiad_task_wait' || name === 'pleiad_delegate') delete reply.task;
  if (name === 'pleiad_delegate' && Object.hasOwn(reply, 'taskId')) {
    const { taskId, ...rest } = reply;
    return { taskId, ...rest };
  }
  return reply;
}
