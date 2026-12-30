// delegation.*: pleiad_agents と pleiad_control が同じ関門を通る。既存の pleiad_agents の名前と返り値は橋が保つ。
// 本体はサーバーが ctx.delegation で渡す。汎用の tasks/status は本文を一覧に載せず、結果は offset で読む。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { defineOp, OpError } from './registry.mjs';
import { clipText, fromHost, humanOnlyFields, pageOf, PAGE_MAX } from './host.mjs';
import { instructionView } from '../../web/task-instructions.mjs';
import { plusIdentityShown } from './plus.mjs';
import { GROUPS, joinRecords, summarizeRecords } from '../delegation-stats.mjs';
import { CONTEXT_LIMIT_MIN } from '../compaction-settings.mjs';

const D = (id, key) => `agent:ops.delegation.${id}.${key}`;
const STATS_GROUPS = /** @type {[string, ...string[]]} */ (GROUPS);
/** 期間の端。ミリ秒か日時の文字列（ISO など）。省けば無期限 */
function statsTime(ctx, name, value) {
  if (value === undefined) return undefined;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: name }));
  return ms;
}
export const TASKS_MAX = 100;
/** delegation.instructions: 1 件の本文の字数 */
export const INSTRUCTION_CHARS = 1_000;

// changedBy: 依頼元が子の設定を替えた（pleiad_task_send の backend・model・effort）なら 'parent'
const routingOf = (r) => (r?.target ? { kind: r.kind ?? null, mode: r.mode ?? null, backend: r.target.backend ?? null, model: r.target.model ?? null, changedBy: r.changed?.by ?? null } : null);

/** 一覧の 1 行。長い本文（依頼・結果）は載せない */
// ログイン切れで失敗した子の、切れた接続先（{ backend, account, name }）。無ければ null
export const loginExpiredOf = (r) => (r?.loginExpired ? { backend: r.loginExpired.backend ?? null, account: r.loginExpired.account ?? null, name: r.loginExpired.name ?? null } : null);

export const taskRow = (r) => ({
  taskId: r.taskId, title: r.title ?? null, host: r.host?.name ?? null, status: r.status, backend: r.backend ?? null, model: r.model ?? null, cwd: r.cwd ?? null,
  parentSessionId: r.parentSessionId ?? null, sessionId: r.sessionId ?? null, createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null,
  routing: routingOf(r.routing), loginExpired: loginExpiredOf(r),
});

/**
 * 親の会話から下の階まで、記録に入った順にたどる。索引（ctx.delegation.descendants）があればそれを使う
 * （数千件の記録をなめない）。無いときだけ全件を読んで、昔と同じ順で絞る
 */
function subtree(rows, roots) {
  const byParent = new Map();
  for (const r of rows) {
    if (!byParent.has(r.parentSessionId)) byParent.set(r.parentSessionId, []);
    byParent.get(r.parentSessionId).push(r);
  }
  const keep = new Set(), seen = new Set(roots), queue = [...roots];
  while (queue.length) {
    for (const r of byParent.get(queue.shift()) ?? []) {
      keep.add(r.taskId);
      if (r.sessionId && !seen.has(r.sessionId)) { seen.add(r.sessionId); queue.push(r.sessionId); }
    }
  }
  return rows.filter((r) => keep.has(r.taskId));
}

/**
 * delegation.tasks の行を選ぶ。parentSessionId（parentSessionIds で複数）はその会話から委譲したもの、
 * tree を付けると子の会話がさらに委譲した子孫まで。taskIds はその id の行だけ（ほかの条件と重ねる）
 */
function selectTasks(ctx, { parentSessionId, parentSessionIds, tree = false, taskIds }, screenParent) {
  const roots = [...new Set([...(parentSessionIds ?? []), ...(parentSessionId ? [parentSessionId] : [])])].filter(Boolean);
  let rows;
  const d = ctx.delegation;
  if (!roots.length) rows = taskIds && d?.byIds ? d.byIds(taskIds) : d?.list(undefined) ?? [];
  else {
    const groups = screenParent && d.screenRoots ? d.screenRoots(roots) : roots.map(id => [id]);
    if (tree) {
      const parents = groups.flat();
      rows = d?.descendants?.(parents) ?? subtree(d?.list(undefined) ?? [], parents);
    } else rows = groups.flatMap(ids => d?.list(ids.length === 1 ? ids[0] : ids) ?? []);
  }
  if (taskIds) { const ids = new Set(taskIds); rows = rows.filter((r) => ids.has(r.taskId)); }
  // 権限で絞った後、ページを数える前に表示用の親へ寄せる。
  if (screenParent && (tree || roots.length || taskIds)) return rows.map(row => {
    const id = screenParent(row.parentSessionId);
    return id === row.parentSessionId ? row : { ...row, parentSessionId: id };
  });
  return rows;
}

const row = z.object({ taskId: z.string(), title: z.string().nullable(), host: z.string().nullable().optional(), status: z.string(), backend: z.string().nullable(), model: z.string().nullable(), cwd: z.string().nullable(),
  parentSessionId: z.string().nullable(), sessionId: z.string().nullable(), createdAt: z.number().nullable(), updatedAt: z.number().nullable(),
  routing: z.object({ kind: z.string().nullable(), mode: z.string().nullable(), backend: z.string().nullable(), model: z.string().nullable(), changedBy: z.string().nullable() }).nullable(),
  // ログイン切れで失敗した子の、切れた接続先（結果の行・背景の一覧の「ログイン切れ」）
  loginExpired: z.object({ backend: z.string().nullable(), account: z.string().nullable(), name: z.string().nullable() }).nullable().optional() });

// 画面の並びと同じく、実行中の根を先にし、子は親の直後に置く。
const taskWithoutResult = ({ result, resultOffset, resultLength, nextOffset, rejections, ...row }) => row;

export function taskPage(rows, roots, { offset = 0, size = 0 }) {
  const byParent = new Map();
  const live = row => ['queued', 'running', 'cancelling', 'waiting'].includes(row.status);
  for (const row of rows) {
    if (!byParent.has(row.parentSessionId)) byParent.set(row.parentSessionId, []);
    byParent.get(row.parentSessionId).push(row);
  }
  const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
  const end = start + (Number.isInteger(size) ? Math.min(100, Math.max(0, size)) : 0);
  const groups = [];
  let position = 0;
  for (const id of roots) {
    const group = { id, live: 0, ended: 0, rows: [] };
    const seen = new Set();
    const stack = [...(byParent.get(id) ?? [])].sort((a, b) => Number(live(b)) - Number(live(a)) || b.createdAt - a.createdAt).reverse();
    while (stack.length) {
      const row = stack.pop();
      if (seen.has(row.taskId)) continue;
      seen.add(row.taskId);
      if (live(row)) group.live++;
      else group.ended++;
      const children = row.sessionId && byParent.get(row.sessionId);
      if (position >= start && position < end) group.rows.push({ ...taskWithoutResult(row), childCount: children?.length ?? 0 });
      position++;
      if (children) for (const child of [...children].sort((a, b) => b.createdAt - a.createdAt).reverse()) stack.push(child);
    }
    groups.push(group);
  }
  return { groups, next: position > end ? end : null };
}

export const delegationOps = [
  defineOp({
    whenStopped: 'background',
    id: 'delegation.tasks',
    summary: 'agent:ops.delegation.tasks.summary',
    risk: 'read',
    input: z.object({
      parentSessionId: z.string().max(200).optional().describe(D('tasks', 'parentSessionId')),
      // 会話をいくつも開いている画面（スレッド）が、木を 1 回の要求で読むため（parentSessionId と同じ扱い）
      parentSessionIds: z.array(z.string().max(200)).max(TASKS_MAX).optional().describe(D('tasks', 'parentSessionIds')),
      tree: z.boolean().optional().describe(D('tasks', 'tree')),
      taskIds: z.array(z.string().max(200)).max(TASKS_MAX).optional().describe(D('tasks', 'taskIds')),
      offset: z.number().int().nonnegative().optional().describe(D('tasks', 'offset')),
      // 画面では閉じた入口に集計だけを返す（size が 0）。
      page: z.object({
        offset: z.number().int().nonnegative().optional(),
        size: z.number().int().min(0).max(TASKS_MAX),
      }).optional().describe(D('tasks', 'page')),
      outline: z.boolean().optional().describe(D('tasks', 'outline')),
      status: z.string().max(40).optional().describe(D('tasks', 'status')),
      limit: z.number().int().min(1).max(TASKS_MAX).optional().describe(D('tasks', 'limit')),
    }),
    output: z.object({ total: z.number().int(), nextOffset: z.number().int().nullable(), tasks: z.array(row) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'tasks'] } },
    legacyCommand: 'agentTasks',
    handler: (ctx, { status, limit = 20, offset = 0, ...pick }) => {
      const all = selectTasks(ctx, pick).filter((r) => !status || r.status === status).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      const end = offset + limit;
      return { total: all.length, nextOffset: end < all.length ? end : null, tasks: all.slice(offset, end).map(taskRow) };
    },
    // 画面は、依頼の本文以外の全部の欄（通知・承認・作業場所・振り分けの記録）を持つ行を、件数の上限なしで読む。
    // 会話の分（tree）・指定の行（taskIds）は委譲カードとバックグラウンドの一覧に使う形で、結果の本文と拒否の記録を載せない
    // （running は過去のタスクを配らない。docs/specs/host.md）
    uiHandler: (ctx, { status, ...pick }) => {
      const rows = selectTasks(ctx, pick, ctx.delegation?.screenParent).filter((r) => !status || r.status === status);
      if (!pick.tree && !pick.taskIds) return rows;
      // 骨組み: 親子・状態・題・時刻・エージェント・やり直し元だけ
      if (pick.tree && pick.outline && pick.parentSessionIds && pick.page) {
        return taskPage(rows, pick.parentSessionIds, pick.page);
      }
      if (pick.outline) {
        return rows.map((r) => ({
          taskId: r.taskId, title: r.title ?? null, status: r.status, backend: r.backend ?? null, host: r.host ?? null,
          parentSessionId: r.parentSessionId ?? null, sessionId: r.sessionId ?? null, remoteSessionId: r.remoteSessionId ?? null,
          createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null, ...(r.routing?.retry?.of ?? r.retryOf ? { retryOf: r.routing?.retry?.of ?? r.retryOf } : {}),
          ...(r.loginExpired ? { loginExpired: loginExpiredOf(r) } : {}),
        }));
      }
      return rows.map(taskWithoutResult);
    },
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'delegation.status',
    summary: 'agent:ops.delegation.status.summary',
    risk: 'read',
    input: z.object({
      taskId: z.string().min(1).max(200).describe(D('status', 'taskId')),
      offset: z.number().int().min(0).optional().describe(D('status', 'offset')),
    }),
    output: row.extend({ result: z.string(), resultOffset: z.number().int(), resultLength: z.number().int(), nextOffset: z.number().int().nullable() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'status'], positional: ['taskId'] } },
    handler: (ctx, { taskId, offset = 0 }) => {
      const r = ctx.delegation?.get(taskId, offset);
      if (!r) throw new OpError('TASK_NOT_FOUND', agentT(ctx.locale, 'ops.errors.TASK_NOT_FOUND', { id: taskId }));
      return { ...taskRow(r), result: r.result ?? '', resultOffset: r.resultOffset ?? 0, resultLength: r.resultLength ?? 0, nextOffset: r.nextOffset ?? null };
    },
  }),

  ...[
    { id: 'delegate', tool: 'pleiad_delegate', risk: 'write', input: z.object({
      kind: z.string().optional().describe(D('delegate', 'kind')),
      task: z.string().min(1).max(60000).describe(D('delegate', 'task')),
      title: z.string().max(200).optional().describe(D('delegate', 'title')),
      backend: z.string().optional().describe(D('delegate', 'backend')),
      context: z.string().max(60000).optional().describe(D('delegate', 'context')),
      cwd: z.string().optional().describe(D('delegate', 'cwd')),
      model: z.string().optional().describe(D('delegate', 'model')),
      effort: z.string().optional().describe(D('delegate', 'effort')),
      difficulty: z.enum(['low', 'mid', 'high']).optional().describe(D('delegate', 'difficulty')),
      isolate: z.boolean().optional().describe(D('delegate', 'isolate')),
      deadline: z.number().int().min(1).optional().describe(D('delegate', 'deadline')),
      pace: z.enum(['fast', 'free']).optional().describe(D('delegate', 'pace')),
      contextLimit: z.number().int().min(CONTEXT_LIMIT_MIN).optional().describe(D('delegate', 'contextLimit')),
      host: z.string().max(200).optional().describe(D('delegate', 'host')),
      account: z.string().max(200).optional().describe(D('delegate', 'account')),
      // 互換の接続先（id か名前。account とは一緒に書けない。確かめるのは server の requestedEndpoint）
      endpoint: z.string().max(200).optional().describe(D('delegate', 'endpoint')),
    }) },
    { id: 'taskStatus', tool: 'pleiad_task_status', risk: 'read', input: z.object({ taskId: z.string().min(1).describe(D('taskStatus', 'taskId')),
      offset: z.number().int().min(0).optional().describe(D('taskStatus', 'offset')) }) },
    { id: 'taskWait', tool: 'pleiad_task_wait', risk: 'read', input: z.object({ taskId: z.string().min(1).describe(D('taskWait', 'taskId')),
      seconds: z.number().int().min(1).max(30).optional().describe(D('taskWait', 'seconds')) }) },
    // message を省けば設定だけ替える（backend・model・effort・account・contextLimit のどれかが要る。確かめるのは server の taskSettingsPlan・taskLinePlan）
    { id: 'taskSend', tool: 'pleiad_task_send', risk: 'write', input: z.object({ taskId: z.string().min(1).describe(D('taskSend', 'taskId')),
      message: z.string().min(1).optional().describe(D('taskSend', 'message')),
      backend: z.string().min(1).max(40).optional().describe(D('taskSend', 'backend')),
      model: z.string().max(200).optional().describe(D('taskSend', 'model')),
      effort: z.string().max(40).optional().describe(D('taskSend', 'effort')),
      account: z.string().min(1).max(200).optional().describe(D('taskSend', 'account')),
      contextLimit: z.number().int().min(CONTEXT_LIMIT_MIN).optional().describe(D('taskSend', 'contextLimit')) }) },
    // 画面は、どの会話の委譲でも止められる（人の操作）。AI は自分が委譲した子だけ（pleiad_task_cancel）
    { id: 'taskCancel', tool: 'pleiad_task_cancel', risk: 'write', modeGate: false, whenStopped: 'unavailable', input: z.object({ taskId: z.string().min(1).describe(D('taskCancel', 'taskId')) }),
      legacyCommand: 'cancelAgentTask', ui: (ctx, { taskId }) => fromHost(() => ctx.delegation.cancel(taskId)) },
    { id: 'taskList', tool: 'pleiad_task_list', risk: 'read', input: z.object({}) },
    // 画面は、設定の「使用量」の 1 エージェント分（使用枠とこの PC での実績）。AI は委譲先を選ぶのに要る分だけ（pleiad_usage）
    { id: 'usage', tool: 'pleiad_usage', risk: 'read', whenStopped: 'read', input: z.object({ backend: z.string().optional().describe(D('usage', 'backend')),
      host: z.string().max(200).optional().describe(D('usage', 'host')) }),
      // 画面（設定の「使用量」）はこの PC の分だけ。host は AI の口（pleiad_usage）で読む（黙って手元の値を返さない）
      legacyCommand: 'providerUsage', ui: (ctx, { backend, host }) => {
        if (host !== undefined) throw new OpError('INVALID', agentT(ctx.locale, 'delegation.remote.usageUiNoHost'));
        return fromHost(() => ctx.delegation.providerUsage(backend));
      } },
  ].map(({ id, tool, risk, input, modeGate, legacyCommand, ui, whenStopped }) => defineOp({
    ...(ui ? { whenStopped } : {}),
    id: `delegation.${id}`, summary: D(id, 'summary'), risk,
    ...(risk === 'read' ? { output: z.unknown() } : { riskReason: id === 'taskCancel'
      ? 'Cancellation stops only a child owned by this conversation; it is allowed in read-only mode to let an agent stop its child.'
      : 'The owner can start or instruct only its own child, and the existing delegation checks still enforce mode inheritance and escalation approval.' }),
    ...(modeGate === false ? { modeGate: false } : {}),
    input, surfaces: { ui: Boolean(ui), mcp: 'catalog', cli: true },
    ...(legacyCommand ? { legacyCommand } : {}), ...(ui ? { uiHandler: ui } : {}),
    handler: (ctx, args) => {
      if (!ctx.actor.sessionId) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'delegation' }));
      return ctx.delegation.call(ctx.actor.sessionId, tool, args, ctx.locale);
    },
  })),

  // 委譲の選び方と結果の集計（Issue #583）。レベル・実行先・仕事の種類ごとに、結果・所要時間・追加の指示・出し直し・使用量を読む。
  // 表や思考の強さを変える前後の比べ、最上位のレベルが費用を増やしているだけかの確かめに使う。新しい保存は持たない
  defineOp({
    whenStopped: 'background',
    id: 'delegation.stats',
    summary: 'agent:ops.delegation.stats.summary',
    risk: 'read',
    input: z.object({
      since: z.union([z.number(), z.string().max(40)]).optional().describe(D('stats', 'since')),
      until: z.union([z.number(), z.string().max(40)]).optional().describe(D('stats', 'until')),
      groupBy: z.array(z.enum(STATS_GROUPS)).max(3).optional().describe(D('stats', 'groupBy')),
      records: z.boolean().optional().describe(D('stats', 'records')),
      limit: z.number().int().min(1).max(TASKS_MAX * 5).optional().describe(D('stats', 'limit')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'stats'] } },
    handler: async (ctx, { since, until, groupBy = ['level'], records = false, limit = 200 }) => {
      const range = { since: statsTime(ctx, 'since', since), until: statsTime(ctx, 'until', until) };
      const attempts = ctx.delegation?.attempts?.(range) ?? [];
      const sessionIds = [...new Set(attempts.filter((a) => !a.host && a.sessionId).map((a) => a.sessionId))];
      const usage = sessionIds.length ? await ctx.delegation.usageOf(sessionIds, attempts.reduce((m, a) => Math.min(m, a.createdAt ?? m), Infinity)) : [];
      const all = joinRecords(attempts, usage);
      return { since: range.since ?? null, until: range.until ?? null, groupBy, ...summarizeRecords(all, { groupBy, includeRecords: records, limit }) };
    },
  }),

  // 子への追加の指示の履歴（本文は 1,000 字まで）。新しい順
  defineOp({
    whenStopped: 'unavailable',
    id: 'delegation.instructions',
    summary: 'agent:ops.delegation.instructions.summary',
    risk: 'read',
    input: z.object({
      taskId: z.string().min(1).max(200).describe(D('instructions', 'taskId')),
      limit: z.number().int().min(1).max(PAGE_MAX).optional().describe(D('instructions', 'limit')),
      cursor: z.string().max(400).optional().describe(D('instructions', 'cursor')),
    }),
    output: z.object({ taskId: z.string(), revision: z.number().int(), total: z.number().int(), next: z.string().nullable(),
      instructions: z.array(z.object({ id: z.string(), at: z.number().nullable(), state: z.string(), text: z.string(), truncated: z.boolean() })) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'instructions'], positional: ['taskId'] } },
    legacyCommand: 'agentTaskInstructions',
    handler: (ctx, { taskId, ...page }) => {
      const r = ctx.delegation?.instructions(taskId);
      if (!r) throw new OpError('TASK_NOT_FOUND', agentT(ctx.locale, 'ops.errors.TASK_NOT_FOUND', { id: taskId }));
      const { total, items, next } = pageOf(ctx, [...r.instructions].reverse(), page);
      return { taskId: r.taskId, revision: r.revision, total, next,
        instructions: items.map((x) => ({ id: String(x.id), at: x.at ?? null, state: String(x.state ?? ''), ...clipText(ctx, x.text, INSTRUCTION_CHARS) })) };
    },
    uiHandler: (ctx, { taskId }) => {
      const r = ctx.delegation.instructions(taskId);
      if (!r) throw new OpError('TASK_NOT_FOUND', agentT(ctx.locale, 'ops.errors.TASK_NOT_FOUND', { id: taskId }));
      // 画面（作業の詳細の指示の行）へ返すのは表示契約の形（web/task-instructions.mjs の INSTRUCTION_FIELDS）
      return { taskId: r.taskId, revision: r.revision, instructions: (r.instructions ?? []).map(x => instructionView(x)) };
    },
  }),

  // ホストに任せた子の会話の経過を読む（docs/specs/remote-relay.md）。詳細を開いている画面（人）だけが呼ぶ。
  // ホストの口 /agent の view を、端末の main の橋で運ぶ。見せる範囲（この端末が任せた子とその子孫）の絞り込みはホストがする。
  // AI の道具（MCP・CLI）には出さない: 子の会話の中身は、AI には pleiad_task_status の結果の要約までしか渡さない
  defineOp({
    whenStopped: 'unavailable',
    id: 'delegation.hostView',
    summary: 'agent:ops.delegation.hostView.summary',
    risk: 'read',
    input: z.object({
      taskId: z.string().min(1).max(200).describe(D('hostView', 'taskId')),
      hostId: z.string().max(200).optional().describe(D('hostView', 'hostId')),
      cursor: z.object({ from: z.number().int().min(0), check: z.number() }).nullable().optional().describe(D('hostView', 'cursor')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx) => { throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op.id })); },
    uiHandler: (ctx, args) => {
      if (!ctx.delegation?.hostView) throw new OpError('UNAVAILABLE', agentT(ctx.locale, 'delegation.remote.unavailable'));
      return ctx.delegation.hostView(args);
    },
  }),

  // 設定の「使用量」の読み直し（人の操作）。読めない間に延ばした読む間隔と 1 分のキャッシュを待たず、すぐ全部を読み直す。
  // AI の道具には出さない（pleiad_usage は 1 分に 1 回までの共有の値を読む）
  defineOp({
    whenStopped: 'unavailable',
    id: 'delegation.usageRefresh',
    summary: 'agent:ops.delegation.usageRefresh.summary',
    risk: 'read',
    input: z.object({ backend: z.string().min(1).max(40).describe(D('usageRefresh', 'backend')) }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx) => { throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op.id })); },
    uiHandler: (ctx, { backend }) => fromHost(() => ctx.delegation.providerUsage(backend, { force: true })),
  }),

  // 別の候補で同じ依頼をやり直す（新しい子のタスクを作る）。AI は自分が委譲した子だけ。承認モードが強くなる（依頼元より強い子になる）ときの
  // 確認（approved）と、Claude のアカウントの選択（account）は人だけ: AI が渡すと、または確認が要ると NEEDS_UI で画面へ誘導する
  defineOp({
    whenStopped: 'wake',
    id: 'delegation.retry',
    summary: 'agent:ops.delegation.retry.summary',
    risk: 'write',
    riskReason: 'Starts a new child from a request the caller already made, on a candidate that is usable now. An agent can only retry its own children, the child never gets a stronger approval mode than the requester (that needs the user: NEEDS_UI), and the account choice and the escalation approval are for a person only. A human can retry any task',
    scope: 'session',
    input: z.object({
      taskId: z.string().min(1).max(200).describe(D('retry', 'taskId')),
      candidate: z.string().min(1).max(200).describe(D('retry', 'candidate')),
      stop: z.boolean().optional().describe(D('retry', 'stop')),
      account: z.string().max(200).optional().describe(D('retry', 'account')),
      approved: z.boolean().optional().describe(D('retry', 'approved')),
    }),
    output: z.object({ task: z.object({ taskId: z.string(), status: z.string(), backend: z.string().nullable(), model: z.string().nullable() }).passthrough() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'retry'], positional: ['taskId', 'candidate'] } },
    legacyCommand: 'retryAgentTask',
    handler: async (ctx, args) => {
      humanOnlyFields(ctx, args, ['account', 'approved']);
      if (!ctx.actor.sessionId) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op.id }));
      const own = ctx.delegation.get(args.taskId);
      const owned = ctx.delegation.owns ? await ctx.delegation.owns(ctx.actor.sessionId, args.taskId) : own?.parentSessionId === ctx.actor.sessionId;
      if (!own || !owned) throw new OpError('TASK_NOT_FOUND', agentT(ctx.locale, 'ops.errors.TASK_NOT_FOUND', { id: args.taskId }));
      const r = await fromHost(() => ctx.delegation.retry(args));
      if (r.confirm) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: `${ctx.op.id} (${r.confirm.mode})` }));
      return { task: taskRow(r.task) };
    },
    uiHandler: (ctx, args) => fromHost(() => ctx.delegation.retry(args)),
  }),

  // 委譲先の自動選択の今の状態（設定・使える候補・警告）。自動選択に使うキーは持たない（登録の有無だけ）。設定を変えるのは settings.set の delegationRouting
  defineOp({
    whenStopped: 'read',
    id: 'delegation.routing',
    summary: 'agent:ops.delegation.routing.summary',
    risk: 'read',
    input: z.object({
      refresh: z.boolean().optional().describe(D('routing', 'refresh')),
      limit: z.number().int().min(1).max(PAGE_MAX).optional().describe(D('routing', 'limit')),
      cursor: z.string().max(400).optional().describe(D('routing', 'cursor')),
    }),
    output: z.object({ settings: z.unknown(), warnings: z.array(z.unknown()), key: z.object({ via: z.string().nullable(), hasKey: z.boolean(), keyRef: z.string().nullable().optional(), plus: z.unknown().optional() }).nullable(), total: z.number().int(), candidates: z.array(z.unknown()), next: z.string().nullable() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['delegation', 'routing'] } },
    legacyCommand: 'delegationRouting',
    handler: async (ctx, { refresh, ...page }) => {
      const state = await fromHost(() => ctx.delegation.routing({ refresh }));
      const { total, items, next } = pageOf(ctx, state.candidates ?? [], page);
      // key.plus は Plus の行（メールを含む）。agent には名指しする欄を伏せる（core/ops/plus.mjs）
      const key = state.key && typeof state.key === 'object' ? { ...state.key, plus: plusIdentityShown(ctx, state.key.plus) } : (state.key ?? null);
      return { settings: state.settings, warnings: state.warnings ?? [], key, total, candidates: items, next };
    },
    uiHandler: (ctx, { refresh }) => fromHost(() => ctx.delegation.routing({ refresh })),
  }),
];
