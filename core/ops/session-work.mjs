// sessions.* のうち、会話の中で動いているもの（バックグラウンドの処理・サブエージェント）を読む・止める操作と、
// エージェントの切り替え・グループの外し方。画面の WS コマンド（loadBackground・stopBackground・loadSubagent・findSubagent・
// switchBackend・setGrouped）はこの操作を呼ぶ薄い外側。本体はサーバーが ctx.sessionWork で渡す（core/server.mjs の opsSessionWork）。
// 画面（人）には今までの形を返し（uiHandler）、AI・CLI には一覧を limit / cursor で区切り、本文と出力を切った形を返す。
//
// 危険度:
//   switchBackend は guarded。sessions.setTurnSettings の backend（次のターンからの切り替え）と同じ理由（承認モードの掛かる範囲と既定のモードが変わる）で、
//   こちらだけ緩めると抜け道になる。切り替え先の最初の承認モードが今より緩くなる（例: Antigravity は全自動）切り替えは、AI からは NEEDS_UI で断る
//   （承認モードは人だけが決める）。
//   stopBackground は write（裏の処理を 1 本止めるだけ。会話もターンも消えない）。他の会話のものも止められるので、読み取りの会話からは断る（sessions.abort と同じ）。
//   setGrouped は write（一覧の見え方だけ）。
import { z } from 'zod';
import { CHILD_LIST_PAGE, CHILD_ROWS_PER_PARENT } from '../../web/background-model.mjs';
import { agentT, t } from '../i18n.mjs';
import { modePosition, scopeRank, autonomyRank } from '../modes.mjs';
import { defineOp, OpError } from './registry.mjs';
import { clipText, FAILED, pageOf, PAGE_MAX } from './host.mjs';
import { byAgent, maskTree, run } from './redact.mjs';

const D = (id, key) => `agent:ops.sessions.${id}.${key}`;

/** 本文・出力の字数（既定・上限） */
export const WORK_CHARS_DEFAULT = 2_000;
export const WORK_OUTPUT_DEFAULT = 8_000;
export const WORK_CHARS_MAX = 20_000;

const sessionId = (id) => z.string().min(1).max(200).optional().describe(D(id, 'sessionId'));
const limit = (id) => z.number().int().min(1).max(PAGE_MAX).optional().describe(D(id, 'limit'));
const cursor = (id) => z.string().max(400).optional().describe(D(id, 'cursor'));
const maxChars = (id) => z.number().int().min(100).max(WORK_CHARS_MAX).optional().describe(D(id, 'maxChars'));

// 画面への今までの断りの文
const sessionRequired = () => t('session.required');
const idsRequired = () => t('background.idsRequired');
const agentIdsRequired = () => t('background.agentIdsRequired');

/** AI は sessionId を省けば自分の会話。画面は省けない（今までの文で断る） */
function target(ctx, given, humanText = sessionRequired) {
  if (given) return given;
  if (!byAgent(ctx)) throw new OpError(FAILED, humanText());
  if (!ctx.actor?.sessionId) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  return ctx.actor.sessionId;
}
/** 画面の読み取りは id が揃っていなければ今までの文で断る */
const need = (ok, text) => { if (!ok) throw new OpError(FAILED, text()); };
/** 切り替え先の最初の承認モードが、今のモードよりどれかの軸で緩いか（範囲が広い・聞く回数が少ない） */
export function loosens(from, to) {
  const a = modePosition(from), b = modePosition(to);
  return scopeRank(b.scope) > scopeRank(a.scope) || autonomyRank(b.autonomy) > autonomyRank(a.autonomy);
}

export const sessionWorkOps = [
  defineOp({
    whenStopped: 'wake',
    id: 'sessions.switchBackend',
    summary: 'agent:ops.sessions.switchBackend.summary',
    risk: 'guarded',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('switchBackend'), backend: z.string().min(1).max(40).describe(D('switchBackend', 'backend')),
      reason: z.string().max(500).optional().describe(D('switchBackend', 'reason')),
    }),
    output: z.object({ sessionId: z.string(), backend: z.string() }),
    // AI から: 無い会話・知らないエージェントは承認カードの前に断り、承認モードが緩くなる切り替えは人の画面へ（NEEDS_UI）
    riskOf: async (ctx, { sessionId: given, backend }) => {
      if (!byAgent(ctx)) return 'guarded';
      const plan = await ctx.sessionWork.switchPlan(target(ctx, given), backend);
      if (!plan) throw new OpError('SESSION_NOT_FOUND', agentT(ctx.locale, 'ops.errors.SESSION_NOT_FOUND', { id: given ?? ctx.actor.sessionId }));
      if (!plan.to) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: `backend: ${backend}` }));
      if (plan.from.backend !== plan.to.backend && loosens(plan.from.position, plan.to.position))
        throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: `${ctx.op.id} (mode: ${plan.from.mode} → ${plan.to.mode})` }));
      return 'guarded';
    },
    approvalWords: 'switchBackend',
    // ⚠（loosens）は付けない: 承認モードが緩くなる切り替えは riskOf が NEEDS_UI で断るので、カードに来るのは緩くならない切り替えだけ
    confirm: async (ctx, { sessionId: given, backend }) => {
      const id = target(ctx, given);
      const plan = await ctx.sessionWork.switchPlan(id, backend);
      return { key: null, before: { sessionId: id, backend: plan?.from.backend ?? null, mode: plan?.from.mode ?? null },
        rows: [{ path: 'backend', before: JSON.stringify(plan?.from.backend ?? null), after: JSON.stringify(backend) }, { path: 'mode', before: JSON.stringify(plan?.from.mode ?? null), after: JSON.stringify(plan?.to?.mode ?? null) }],
        note: t('opsApproval.switchBackend', { title: plan?.title || id, backend: plan?.to?.label ?? backend }), loosens: false };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'switch-backend'], positional: ['backend'] } },
    legacyCommand: 'switchBackend',
    handler: (ctx, { sessionId: given, backend }) => run(ctx, () => ctx.sessionWork.switchBackend(target(ctx, given), backend)),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'sessions.setGrouped',
    summary: 'agent:ops.sessions.setGrouped.summary',
    risk: 'write',
    riskReason: 'Only takes a conversation out of its group in the list (or puts it back); nothing in the conversation changes',
    scope: 'session',
    input: z.object({ sessionId: sessionId('setGrouped'), ungrouped: z.boolean().describe(D('setGrouped', 'ungrouped')) }),
    output: z.object({ sessionId: z.string(), ungrouped: z.boolean() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'set-grouped'], positional: ['ungrouped'] } },
    legacyCommand: 'setGrouped',
    handler: (ctx, { sessionId: given, ungrouped }) => run(ctx, () => ctx.sessionWork.setGrouped(target(ctx, given), ungrouped)),
  }),

  // ---- バックグラウンドの処理（端末・裏のエージェント）
  defineOp({
    whenStopped: 'background',
    id: 'sessions.background',
    summary: 'agent:ops.sessions.background.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('background'),
      taskId: z.string().min(1).max(200).optional().describe(D('background', 'taskId')),
      maxChars: maxChars('background'),
    }),
    output: z.object({ tasks: z.array(z.record(z.string(), z.unknown())).optional(), task: z.record(z.string(), z.unknown()).nullable().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'background'] } },
    legacyCommand: 'loadBackground',
    uiHandler: (ctx, { sessionId: id, taskId }) => { need(id && taskId, idsRequired); return ctx.sessionWork.background(id, taskId); },
    handler: (ctx, { sessionId: given, taskId, maxChars: chars = WORK_OUTPUT_DEFAULT }) => run(ctx, async () => {
      const id = target(ctx, given);
      if (!taskId) return maskTree({ tasks: await ctx.sessionWork.backgroundTasks(id) });
      const { task } = await ctx.sessionWork.background(id, taskId);
      if (!task) return { task: null };
      // 出力は末尾を残す。長さを判定する前に伏せる。
      const shown = Object.entries(ctx.secretMask ? ctx.secretMask.deep(task) : task);
      const cut = Object.fromEntries(shown.map(([k, v]) => [k, typeof v === 'string' && v.length > chars ? v.slice(-chars) : v]));
      const long = shown.some(([, v]) => typeof v === 'string' && v.length > chars);
      return maskTree({ task: { ...cut, ...(long ? { truncated: true } : {}) } });
    }),
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.stopBackground',
    summary: 'agent:ops.sessions.stopBackground.summary',
    risk: 'write',
    riskReason: 'Only stops one background task (a terminal or a background agent) of a conversation; the conversation and its turns stay. It can stop another conversation\'s task, so it follows the caller\'s approval mode (refused in read-only), like sessions.abort',
    scope: 'session',
    input: z.object({ sessionId: sessionId('stopBackground'), taskId: z.string().min(1).max(200).describe(D('stopBackground', 'taskId')) }),
    output: z.object({ stopped: z.boolean() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'stop-background'], positional: ['taskId'] } },
    legacyCommand: 'stopBackground',
    handler: (ctx, { sessionId: given, taskId }) => run(ctx, () => ctx.sessionWork.stopBackground(target(ctx, given, idsRequired), taskId)),
  }),

  // ---- サブエージェント（会話の中の委譲ツールが生んだ子）
  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.subagents',
    summary: 'agent:ops.sessions.subagents.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('subagents'),
      toolId: z.string().min(1).max(200).optional().describe(D('subagents', 'toolId')),
      limit: limit('subagents'), cursor: cursor('subagents'),
    }),
    output: z.object({ agentId: z.string().nullable().optional(), subagents: z.array(z.record(z.string(), z.unknown())).optional() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'subagents'] } },
    legacyCommand: 'findSubagent',
    // toolId があればその子だけ（今までの形）。無ければ会話の子の一覧（委譲した子の会話が生んだ孫を、画面がターンの後も引き直す）
    uiHandler: async (ctx, { sessionId: id, toolId }) => {
      need(id, agentIdsRequired);
      return toolId ? ctx.sessionWork.findSubagent(id, toolId) : { subagents: await ctx.sessionWork.subagents(id) };
    },
    handler: (ctx, { sessionId: given, toolId, limit: n, cursor: c }) => run(ctx, async () => {
      const id = target(ctx, given, agentIdsRequired);
      if (toolId) return ctx.sessionWork.findSubagent(id, toolId);
      const page = pageOf(ctx, await ctx.sessionWork.subagents(id, ctx.secretMask), { limit: n, cursor: c });
      return { total: page.total, subagents: maskTree(page.items), next: page.next };
    }),
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.subagentPage',
    summary: 'agent:ops.sessions.subagentPage.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionIds: z.array(z.string().min(1).max(200)).max(CHILD_LIST_PAGE).describe(D('subagentPage', 'sessionIds')),
      offsets: z.record(z.string().min(1).max(200), z.number().int().min(0).max(100_000)).optional().describe(D('subagentPage', 'offsets')),
    }),
    output: z.object({ parents: z.array(z.object({ sessionId: z.string(), total: z.number(), children: z.array(z.object({
      agentId: z.string(), origin: z.string().nullable(), description: z.string().nullable(),
      status: z.string().nullable(), startedAt: z.unknown(), endedAt: z.unknown(),
      accountKind: z.enum(['named', 'cli', 'unknown']).optional(), accountLabel: z.string().nullable().optional(),
    })) })) }),
    surfaces: { ui: true, mcp: false, cli: false },
    // 読むのは、親 CHILD_LIST_PAGE 件 × 子 CHILD_ROWS_PER_PARENT 件の行の見出し・状態・origin まで（本文は読まない）。
    // offsets は親ごとの続きの位置（読み込んだ最後の子の行が画面に入ったときに、次の CHILD_ROWS_PER_PARENT 件を読む）
    handler: async (ctx, { sessionIds, offsets }) => ({
      parents: await Promise.all([...new Set(sessionIds)].map(async id => {
        const { total, children } = await ctx.sessionWork.subagentPage(id, CHILD_ROWS_PER_PARENT, offsets?.[id] ?? 0);
        return { sessionId: id, total, children: children.map(({ agentId, origin, description, status, startedAt, endedAt, accountKind, accountLabel }) => ({
          agentId, origin: origin ?? null, description: description ?? null, status: status ?? null, startedAt: startedAt ?? null, endedAt: endedAt ?? null,
          ...(accountKind ? { accountKind } : {}), ...(accountLabel ? { accountLabel } : {}) })) };
      })),
    }),
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'sessions.readSubagent',
    summary: 'agent:ops.sessions.readSubagent.summary',
    risk: 'read',
    scope: 'session',
    input: z.object({
      sessionId: sessionId('readSubagent'),
      agentId: z.string().min(1).max(200).describe(D('readSubagent', 'agentId')),
      limit: limit('readSubagent'), cursor: cursor('readSubagent'), maxChars: maxChars('readSubagent'),
      // 画面だけが使う（末尾の窓・持っている分の続き・上へ巻いたときの遡り。会話の履歴と同じ頼み）
      window: z.record(z.string(), z.unknown()).optional().describe(D('readSubagent', 'window')),
    }),
    output: z.object({ agentId: z.string(), sessionId: z.string(), messages: z.array(z.record(z.string(), z.unknown())) }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['sessions', 'read-subagent'], positional: ['agentId'] } },
    legacyCommand: 'loadSubagent',
    uiHandler: (ctx, { sessionId: id, agentId, window }) => { need(id && agentId, agentIdsRequired); return ctx.sessionWork.readSubagent(id, agentId, window ?? null); },
    handler: (ctx, { sessionId: given, agentId, limit: n, cursor: c, maxChars: chars = WORK_CHARS_DEFAULT, window: _window }) => run(ctx, async () => {
      const id = target(ctx, given, agentIdsRequired);
      const got = await ctx.sessionWork.readSubagent(id, agentId);
      const page = pageOf(ctx, got.messages ?? [], { limit: n, cursor: c });
      return maskTree({
        agentId: got.agentId, sessionId: got.sessionId, origin: got.origin ?? null,
        prompt: got.prompt == null ? null : clipText(ctx, got.prompt, chars).text, total: page.total, next: page.next,
        messages: page.items.map((m) => {
          const { text, truncated } = clipText(ctx, m.text, chars);
          return { role: m.role, at: m.at ?? null, text, ...(truncated ? { truncated } : {}),
            ...(m.tools?.length ? { tools: m.tools } : {}), ...(m.model ? { model: m.model } : {}) };
        }),
      });
    }),
  }),
];
