// 委譲の子の完了通知のうち、出来事の行と「結果」「エラー」の段落を組む。
// core/server.mjs の completionNotice が使う。サーバーを立てずに文を確かめられるよう分けている（tests/unit/task-notice-events.mjs）
import { agentT } from './i18n.mjs';
import { limitResetsAt, clockText } from './limit-resume.mjs';

// 子の回が再び動いたきっかけの文の鍵
// i18n-dynamic: agent:delegation.wake
const WAKE_NOTICE_KEYS = { parent: 'delegation.wakeParent', human: 'delegation.wakeHuman', handoff: 'delegation.wakeHandoff', resume: 'delegation.wakeResume', relay: 'delegation.wakeRelay' };
// 子の回の終わり方の文の鍵。止めた側（stoppedBy）が分からない取り消しは「取り消された」
// i18n-dynamic: agent:delegation.eventEnd
const EVENT_END_KEYS = { completed: 'delegation.eventEndCompleted', failed: 'delegation.eventEndFailed', human: 'delegation.eventEndHuman', parent: 'delegation.eventEndParent', owner: 'delegation.eventEndOwner', cancelled: 'delegation.eventEndCancelled' };
const TASK_ACTIVE = new Set(['queued', 'running', 'cancelling']);
const STOPPERS = new Set(['human', 'parent', 'owner']);
// 待機中の追加指示が今渡れない理由の文の鍵。前半は server の判定（childTarget）、後半は agent-tasks の事情
// i18n-dynamic: agent:tasks.hold
const HOLD_KEYS = { turn_unavailable: 'tasks.hold.turnUnavailable', steer_unsupported: 'tasks.hold.steerUnsupported', outbox: 'tasks.hold.outbox',
  compacting: 'tasks.hold.compacting', settings_next_turn: 'tasks.hold.settingsNextTurn', stopping: 'tasks.hold.stopping', queued: 'tasks.hold.queued',
  turn_settling: 'tasks.hold.turnSettling', next_turn: 'tasks.hold.nextTurn', behind: 'tasks.hold.behind', turn_busy: 'tasks.hold.turnBusy',
  sending_soon: 'tasks.hold.sendingSoon' };
/** 理由のコードの形か（ホストの便りの値を取り込むときの検査。知らないコードは文だけ「その他」にする） */
export const isHoldCode = code => typeof code === 'string' && /^[a-z_]{1,40}$/.test(code);
/** 理由のコードを、AI が読む短い文にする */
export const holdReasonText = (lng, code) => agentT(lng, Object.hasOwn(HOLD_KEYS, code) ? HOLD_KEYS[code] : 'tasks.hold.other');

/**
 * 通知に載せる出来事。出来事を持たない古い行（版を上げる前に積まれた通知）は、状態と止めた側から回の終わりを 1 つ組み立てる（legacy）
 */
export function noticeEvents(task) {
  const active = TASK_ACTIVE.has(task.status);
  const events = Array.isArray(task.events) ? task.events : [];
  // 次の回へ続いた失敗（continued）は、今の状態の回の終わりではない
  if (!active && !events.some(e => e.kind === 'run' && !e.continued) && ['completed', 'failed', 'cancelled'].includes(task.status)) {
    const run = { kind: 'run', status: task.status, stoppedBy: task.stoppedBy, cause: task.wake?.kinds ?? [], result: '' };
    return { active, legacy: true, events: events.some(e => e.kind === 'run') ? [...events, run] : [run, ...events] };
  }
  return { active, legacy: false, events };
}

/**
 * 通知の「結果」「エラー」の段落を出すか。row.result・row.error は、結果を書いた最後の回のもの。
 * - 子が動いている（次の回が始まった）: 出さない。終わった回の返答・エラーは出来事の行に載る（同じ返答を 2 度載せない）
 * - 止まっている: 最後の回の終わりの出来事に返答かエラーがあるときだけ出す。結果を書かずに止まった回（始まる前・取り直しの途中で止めた）に、
 *   前の回の古い結果を今の結果として見せない。出来事の無い古い行・回の終わりが無い行は今までどおり出す
 */
export function noticeOwnsResult(task) {
  const { active, legacy, events } = noticeEvents(task);
  if (active) return { result: false, error: false };
  const last = events.findLast(e => e.kind === 'run');
  if (legacy || !last) return { result: true, error: true };
  return { result: Boolean(last.result), error: Boolean(last.error) };
}

/**
 * 完了通知の「これまでの出来事」。agent-tasks が残した、まだ届けていない出来事（task.events）を起きた順に 1 行ずつ並べ、
 * 届ける時点の子の状態を添える。子が止まっているときの最後の回の返答・エラーは、通知の「結果」「エラー」の段落に載るので行には載せない。
 * 子が動いているときは「結果」の段落を出さないので（noticeOwnsResult）、どの回の返答も行に載せる
 */
export function eventsNotice(lng, task) {
  const { active, events } = noticeEvents(task);
  if (!events.length) return '';
  const lastRun = events.findLastIndex(e => e.kind === 'run');
  const lines = [];
  if (task.eventsDropped > 0) lines.push(agentT(lng, 'delegation.eventsDropped', { count: task.eventsDropped }));
  events.forEach((e, i) => {
    const then = i ? agentT(lng, 'delegation.eventThen') : '';
    if (e.kind === 'instructions' || e.kind === 'instructionWait') {
      // i18n-dynamic: agent:delegation.eventInstruction
      const keys = e.kind === 'instructionWait' ? { wait: 'delegation.eventInstructionWait' } : {
        cancelled: 'delegation.eventInstructionsCancelled', unknown: 'delegation.eventInstructionsUnknown',
        error: 'delegation.eventInstructionsError', interrupted: 'delegation.eventInstructionsInterrupted' };
      const key = e.kind === 'instructionWait' ? keys.wait : keys[e.reason] ?? keys.error;
      const texts = (e.texts ?? []).filter(Boolean).join(agentT(lng, 'delegation.wakeSeparator'));
      const more = Math.max(0, (e.count ?? 0) - (e.texts ?? []).length);
      const why = (e.reasons ?? []).map(code => holdReasonText(lng, code)).join(agentT(lng, 'delegation.wakeSeparator'));
      lines.push(agentT(lng, key, { then, count: e.count ?? 0, minutes: e.minutes ?? 0,
        texts, more: more ? agentT(lng, 'delegation.eventInstructionsMore', { count: more }) : '',
        why: why ? agentT(lng, 'delegation.eventInstructionWhy', { why }) : '' }));
      return;
    }
    if (e.kind === 'human') {
      lines.push(agentT(lng, 'delegation.eventHuman', { then, text: e.text ?? '',
        attachments: e.attachments > 0 ? agentT(lng, 'delegation.eventAttachments', { count: e.attachments }) : '' }));
      return;
    }
    if (e.kind === 'toolLoss') {
      const separator = agentT(lng, 'delegation.wakeSeparator');
      const jobs = e.jobs.join(separator);
      lines.push(agentT(lng, 'delegation.eventToolLoss', { then,
        reason: agentT(lng, 'delegation.toolLossError', { calls: e.calls.join(separator) }),
        jobs: jobs ? agentT(lng, 'delegation.eventToolLossJobs', { jobs }) : '' }));
      return;
    }
    // 圧縮が空回りして線を自動で広げた（agent-tasks の lineWidened）。広げたことだけを、次の知らせに添える
    if (e.kind === 'line') {
      // i18n-dynamic: agent:delegation.eventLine
      lines.push(agentT(lng, e.atModelLength ? 'delegation.eventLineMax' : 'delegation.eventLine', { then, from: e.from, to: e.to, minutes: e.intervalMinutes }));
      return;
    }
    const how = e.status === 'cancelled' ? (STOPPERS.has(e.stoppedBy) ? e.stoppedBy : 'cancelled') : e.status;
    const causes = (e.cause ?? []).filter(kind => WAKE_NOTICE_KEYS[kind]).map(kind => agentT(lng, WAKE_NOTICE_KEYS[kind]));
    const shown = active || i !== lastRun;
    // i18n-dynamic: agent:delegation.eventPartial
    // i18n-dynamic: agent:delegation.eventReply
    lines.push(agentT(lng, 'delegation.eventRun', { then,
      how: EVENT_END_KEYS[how] ? agentT(lng, EVENT_END_KEYS[how]) : how,
      cause: causes.length ? agentT(lng, 'delegation.eventCause', { causes: causes.join(agentT(lng, 'delegation.wakeSeparator')) }) : '',
      reply: shown && e.result ? agentT(lng, e.status === 'cancelled' ? 'delegation.eventPartial' : 'delegation.eventReply', { text: e.result }) : '',
      // 上限の段落（task.limit）が無くなった後に届ける失敗は、行に枠の戻る時刻を添える
      error: (shown && e.error ? agentT(lng, 'delegation.eventError', { text: e.error }) : '') + (e.limit && !task.limit ? limitNotice(lng, e.limit).trimEnd() : '') }));
  });
  const hint = (events.some(e => e.kind === 'run' && e.status === 'cancelled') ? agentT(lng, 'delegation.eventStopHint') : '')
    + (events.some(e => e.kind === 'human') ? agentT(lng, 'delegation.eventHumanHint') : '');
  // i18n-dynamic: agent:delegation.eventStateRunning
  // i18n-dynamic: agent:delegation.eventStateStopped
  return agentT(lng, 'delegation.noticeEvents', { lines: lines.join(''),
    state: agentT(lng, active ? 'delegation.eventStateRunning' : 'delegation.eventStateStopped'), hint });
}

/**
 * 通知の「結果」「エラー」の段落（completionNotice の result・error）。出さないときは空。結果は limit 字まで（切った分は pleiad_task_status の offset で読める）
 */
export function noticeResultParts(lng, task, limit) {
  const own = noticeOwnsResult(task);
  const result = String(task.result ?? '');
  return {
    result: own.result ? agentT(lng, 'delegation.noticeResult', { text: result.slice(0, limit),
      more: result.length > limit ? agentT(lng, 'delegation.noticeMore', { offset: limit }) : '' }) : '',
    error: own.error ? task.error ?? '' : '',
  };
}

/**
 * 使用量の上限で止まった子の段落（completionNotice の limited）。枠が戻る時刻（分からなければ分からない旨）と、
 * 親が次にすること（戻ったあとの pleiad_task_send、または別の backend への任せ直し）。1 行だけの知らせにはしない
 */
export function limitNotice(lng, limit) {
  const resetsAt = limitResetsAt(limit?.resetsAt);
  const line = resetsAt ? agentT(lng, 'delegation.noticeLimit', { time: clockText(resetsAt) }) : agentT(lng, 'delegation.noticeLimitUnknown');
  return `${line}${agentT(lng, 'delegation.noticeLimitNext')}\n`;
}

/**
 * 完了通知の出口の決まり: どの知らせも taskId 付きの見出しを持つ。見出しの無い 1 行だけの知らせは、
 * 受け取った親が誰宛てか分からず黙る（2026-12-09 の調査）。どの分岐で組んでも、taskId が本文に無ければ見出しを前に足す
 */
export function withNoticeHeading(lng, text, taskIds) {
  const missing = taskIds.filter(taskId => !String(text).includes(taskId));
  return missing.length ? `${missing.map(taskId => agentT(lng, 'delegation.noticeHeading', { taskId })).join('\n')}\n${text}` : text;
}

/**
 * 完了通知の本文。1 件は今までの文。2 件以上は 1 つにまとめ、taskId ごとの節を完了の早い順に並べる。
 * 結果は 1 件 16000 字まで（まとめたときは全体で 16000 字ほどに分ける。切った分は pleiad_task_status の offset で読める）
 */
export function buildCompletionNotice(lng, tasks, { rejectionNotice, workspaceNotice, candidateNoticeName }) {
  const limit = tasks.length > 1 ? Math.max(2000, Math.floor(16000 / tasks.length)) : 16000;
  const parts = [...tasks].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0)).map(task => ({
    taskId: task.taskId, backend: task.backend, status: task.status, task: task.title || task.taskId,
    // 「結果」「エラー」の段落は、子が止まっていて最後の回がその結果を書いたときだけ
    ...noticeResultParts(lng, task, limit),
    // 人が委譲先を変えてやり直したタスクは、依頼元のエージェントが作ったものではないので一行添える
    retry: task.routing?.retry?.of ? agentT(lng, 'delegation.noticeRetry', { of: task.routing.retry.of }) : '',
    // 仕事を始める前に断られた委譲先を自動で替えたなら、元の委譲先と理由・実際に走った委譲先を 1 行ずつ添える
    // i18n-dynamic: agent:delegation.noticeRerouted
    rerouted: (task.routing?.attempts ?? []).flatMap((attempt, i, all) => attempt.continued ? [] : [agentT(lng,
      attempt.outcome === 'limited' ? 'delegation.noticeReroutedLimited' : 'delegation.noticeReroutedError',
      { from: candidateNoticeName(attempt.target), to: candidateNoticeName(all[i + 1]?.target ?? task.routing.target) })]).join(''),
    rejections: rejectionNotice(lng, task.rejections),
    // まだ届けていない出来事（子の回の終わり・人が子へ直接送った指示）を起きた順に並べ、今の子の状態を添える
    events: eventsNotice(lng, task),
    // 子の worktree の 1 行（ブランチの差・ファイル数）。worktree を切らない子には何も載せない
    workspace: workspaceNotice(lng, task),
    // 使用量の上限で止まった子は、枠が戻る時刻と親が次にすることを 1 つの段落で添える（1 行だけの知らせにしない）
    limited: task.limit ? limitNotice(lng, task.limit) : '',
  }));
  const text = parts.length === 1 ? agentT(lng, 'delegation.notice', parts[0])
    : agentT(lng, 'delegation.noticeBatch', { count: parts.length, sections: parts.map(part => agentT(lng, 'delegation.noticeSection', part)).join('') });
  return withNoticeHeading(lng, text, parts.map(part => part.taskId));
}
