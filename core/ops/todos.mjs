// todos.*: 会話の ToDo（本体は core/todos.mjs、handler は ctx.todos（core/server.mjs の opsDeps）を呼ぶ）。
// 画面（会話の ToDo のパネル）と AI（pleiad_control の list_ops / call_op）が同じ操作を使う。
// ToDo の項目と rev の読み書き。利用のしかたはこのツール自体の説明と、利用者が足した指示に委ねる。
// ここの summary（web/locales/*/agent.json の ops.todos.*）は、各欄の意味と画面での出方だけにする。
//
// 危険度: 書く操作は write。会話の中の自分用のメモで、送る・消える・権限が広がることは無い（会話を消せば一緒に消える）。
// AI は sessionId を省けば自分の会話。ほかの会話の ToDo も、題や状態と同じく人と同じ扱いで書ける。
import { z } from 'zod';
import { TASK_ID_RE } from '../legacy-names.mjs';
import { agentT } from '../i18n.mjs';
import { defineOp, OpError } from './registry.mjs';
import { byAgent } from './redact.mjs';
import { TODO_LINKS_MAX, TODO_PATH_MAX, TODO_STATUSES, TODO_LINK_TITLE_MAX, TODO_URL_MAX, LINK_KINDS, todoCounts } from '../todos.mjs';
import { todoScopeOf } from '../bots/todo-scope.mjs';

const D = (id, key) => `agent:ops.todos.${id}.${key}`;
const RISK_REASON = "A to-do item is a note inside one conversation. Writing it sends nothing, deletes no work and widens no permission; it is removed together with the conversation. A human can edit another conversation's to-dos too, so an agent is treated the same";

const sessionId = id => z.string().min(1).max(200).optional().describe(D(id, 'sessionId'));
const botId = id => z.string().min(1).max(200).optional().describe(D(id, 'botId'));
const ifRev = id => z.number().int().min(0).optional().describe(D(id, 'ifRev'));
const linkInput = id => z.object({
  kind: z.enum(LINK_KINDS).optional(),
  path: z.string().max(TODO_PATH_MAX).optional(),
  url: z.string().max(TODO_URL_MAX).optional(),
  title: z.string().max(TODO_LINK_TITLE_MAX).optional(),
}).describe(D(id, 'link'));
const status = id => z.enum(TODO_STATUSES).optional().describe(D(id, 'status'));
const after = id => z.array(z.string().min(1).max(80)).optional().describe(D(id, 'after'));
const resultMode = id => z.enum(['changed', 'all']).optional().describe(D(id, 'result'));
const links = id => z.array(linkInput(id)).max(TODO_LINKS_MAX).optional().describe(D(id, 'links'));

const details = id => ({
  assignee: z.string().trim().min(1).nullable().optional().describe(D(id, 'assignee')),
  humanWaiting: z.boolean().optional().describe(D(id, 'humanWaiting')),
  taskId: z.string().regex(TASK_ID_RE).nullable().optional().describe(D(id, 'taskId')),
});

const linkOut = z.object({ id: z.string(), kind: z.enum(LINK_KINDS), path: z.string().optional(), url: z.string().optional(), title: z.string().optional() });
const byOut = z.object({ kind: z.enum(['user', 'agent']), backend: z.string().optional() }).nullable();
const itemOut = z.object({
  id: z.string(), title: z.string().nullable(), text: z.string(), status: z.enum(TODO_STATUSES), waiting: z.boolean(), after: z.array(z.string()), links: z.array(linkOut),
  assignee: z.string().nullable(), humanWaiting: z.boolean(), taskId: z.string().nullable(),
  taskIssue: z.enum(['failed', 'cancelled', 'interrupted']).nullable(),
  origin: z.object({ sessionId: z.string() }).nullable(),
  followUp: z.object({ type: z.string() }).passthrough().nullable().optional(),
  order: z.number(), by: byOut, updatedBy: byOut, createdAt: z.number().nullable(), updatedAt: z.number().nullable(),
});
const countsOut = z.object({ total: z.number().int(), todo: z.number().int(), doing: z.number().int(), done: z.number().int(), waiting: z.number().int() });
const listOut = z.object({
  sessionId: z.string().optional(), botId: z.string().optional(), scopeKind: z.enum(['session','thread','bot']).optional(), scopeId: z.string().optional(), rev: z.number().int(), items: z.array(itemOut),
  counts: countsOut.optional(), matched: z.number().int().optional(), nextOffset: z.number().int().optional(),
});
/**
 * 書く操作の返り値。returned: 'changed' は変わった・増えた項目だけ（items）と消えた ID（removed）、'all' は全件。
 * 名前を result にしないのは、invoke の包み（{ result }）を剥がす使い手（response.result ?? response）と取り違えないため
 */
const writeOut = z.object({
  sessionId: z.string().optional(), botId: z.string().optional(), scopeKind: z.enum(['session','thread','bot']).optional(), scopeId: z.string().optional(), rev: z.number().int(), returned: z.enum(['changed', 'all']), items: z.array(itemOut),
  removed: z.array(z.string()).optional(), counts: countsOut,
});

/**
 * AI は sessionId を省けば自分の会話。画面は sessionId か botId を渡す。botId なら scope kind 'bot'。
 * botId: 'self' は、bot の会話から自分の bot（memory の layer: 'self' と同じ）。bot でない会話では断る。
 * 会話の持ち主は core/bots/todo-scope.mjs の 1 つの関数で決める（bot のスレッドの会話は「bot とスレッド」）。
 * anchor は呼ばれた会話の sessionId（スレッドの持ち主でも、存在の確認と画面の照合はこの会話で行う）
 */
async function targetScope(ctx, given, bot) {
  if (given && bot) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'sessionId and botId cannot be used together' }));
  if (bot === 'self') {
    const own = ctx.actor?.sessionId ? await ctx.botOfSession?.(ctx.actor.sessionId) : null;
    if (!own?.botId) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: "botId 'self' is only for a bot's own conversation" }));
    return { kind: 'bot', id: own.botId };
  }
  if (bot) return { kind: 'bot', id: bot };
  const id = given ?? (byAgent(ctx) ? ctx.actor?.sessionId : null);
  if (!id) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  let own = null;
  try { own = (await ctx.botOfSession?.(id)) ?? null; } catch { /* 読めなければ会話ごと */ }
  return { ...todoScopeOf(id, own), anchor: id };
}
const scopeOut = scope => {
  if (scope.kind === 'bot') return { botId: scope.id, scopeKind: 'bot', scopeId: scope.id };
  if (scope.kind === 'thread') return { sessionId: scope.anchor ?? scope.id, scopeKind: 'thread', scopeId: scope.id };
  return { sessionId: scope.id, scopeKind: 'session', scopeId: scope.id };
};
const missing = (ctx, id) => new OpError('SESSION_NOT_FOUND', agentT(ctx.locale, 'ops.errors.SESSION_NOT_FOUND', { id }));
async function requireScope(ctx, { kind, id, anchor }) {
  if (kind === 'bot') {
    if (!(await ctx.bots.get({ botId: id }))) throw new OpError('BOT_NOT_FOUND', agentT(ctx.locale, 'ops.errors.BOT_NOT_FOUND', { id }));
  } else if (!(await ctx.sessions.get(anchor ?? id))) throw missing(ctx, anchor ?? id);
}
/** 書いた人。AI は自分の会話のエージェント（画面の「Claude が完了」の名前に使う） */
async function byOf(ctx) {
  if (!byAgent(ctx)) return { kind: 'user' };
  const own = ctx.actor?.sessionId ? await ctx.sessions.get(ctx.actor.sessionId).catch(() => null) : null;
  const backend = own?.row?.backend; // ctx.sessions.get は { row, children, history }
  return backend ? { kind: 'agent', backend: String(backend) } : { kind: 'agent' };
}
/** core/todos.mjs の TodoError を、AI が読み分けられる OpError に */
function opError(ctx, e) {
  if (!e?.code || !['INVALID', 'NOT_FOUND', 'CONFLICT', 'CYCLE', 'TASK_OWNER'].includes(e.code)) return e;
  if (e.code === 'TASK_OWNER') return new OpError('TODO_TASK_OWNER', agentT(ctx.locale, 'ops.errors.TODO_TASK_OWNER', { taskId: e.detail?.taskId ?? '', sessionId: e.detail?.sessionId ?? '' }));
  if (e.code === 'INVALID') return new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: e.message }));
  if (e.code === 'NOT_FOUND') return new OpError('TODO_NOT_FOUND', agentT(ctx.locale, 'ops.errors.TODO_NOT_FOUND', { id: e.detail?.id ?? '' }));
  if (e.code === 'CONFLICT') return new OpError('TODO_CONFLICT', agentT(ctx.locale, 'ops.errors.TODO_CONFLICT', { rev: e.detail?.rev ?? '' }));
  return new OpError('TODO_CYCLE', agentT(ctx.locale, 'ops.errors.TODO_CYCLE', { id: e.detail?.id ?? '' }));
}
/**
 * 書いた結果を返す形にする。既定は AI へは 'changed'（変わった項目・消えた ID・数だけ。並びが長くても文脈が膨らまない）、
 * 画面（人）へは 'all'（パネルが返り値の全件で描き直す）
 */
export function writeResult(ctx, mode, { touched = [], removed = [], ...out }) {
  const returned = mode ?? (byAgent(ctx) ? 'changed' : 'all');
  const counts = todoCounts(out.items);
  if (returned === 'all') return { ...out, returned, counts };
  const keep = new Set(touched);
  const { items, ...rest } = out;
  return { ...rest, returned, items: items.filter(t => keep.has(t.id)), removed, counts };
}
/** 書く前に会話または bot があるか確かめ、決まった形で返す */
async function write(ctx, given, mode, fn, bot) {
  const scope = await targetScope(ctx, given, bot);
  await requireScope(ctx, scope);
  const by = await byOf(ctx);
  try { return writeResult(ctx, mode, { ...scopeOut(scope), ...await fn(scope, by) }); }
  catch (e) { throw opError(ctx, e); }
}
/** list の絞り込み（何も渡さなければ undefined = 今までどおり全件） */
function filtersOf({ includeDone, countsOnly, offset, limit }) {
  if (includeDone === undefined && countsOnly === undefined && offset === undefined && limit === undefined) return undefined;
  return { includeDone, countsOnly, offset, limit };
}
// 一覧は、画面が裏で読む形（transport の options.background）は起こさず、人が開いた形は起こしてから読む
export const LIST_WHEN_STOPPED = { human: 'wake', background: 'background', backgroundWhen: { option: 'background' } };

const listFilters = id => ({
  includeDone: z.boolean().optional().describe(D(id, 'includeDone')),
  countsOnly: z.boolean().optional().describe(D(id, 'countsOnly')),
  offset: z.number().int().min(0).optional().describe(D(id, 'offset')),
  limit: z.number().int().min(1).max(1000).optional().describe(D(id, 'limit')),
});

export const todoOps = [
  defineOp({
    whenStopped: LIST_WHEN_STOPPED,
    id: 'todos.list', summary: D('list', 'summary'), risk: 'read', scope: 'session',
    input: z.object({ sessionId: sessionId('list'), botId: botId('list'), ...listFilters('list') }),
    output: listOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['todos', 'list'], positional: ['sessionId'] } },
    handler: async (ctx, { sessionId: given, botId: bot, ...filters }) => {
      const scope = await targetScope(ctx, given, bot);
      // 画面は開いている会話や bot を読む。対象の存在は AI のときだけ確かめる。
      if (byAgent(ctx)) await requireScope(ctx, scope);
      try { return { ...scopeOut(scope), ...ctx.todos.list(scope, filtersOf(filters)) }; }
      catch (e) { throw opError(ctx, e); }
    },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todos.add', summary: D('add', 'summary'), risk: 'write', riskReason: RISK_REASON, scope: 'session',
    input: z.object({
      sessionId: sessionId('add'),
      botId: botId('add'),
      items: z.array(z.object({
        title: z.string().optional().describe(D('add', 'title')),
        text: z.string().optional().describe(D('add', 'text')),
        ...details('add'),
        status: status('add'), after: after('add'), links: links('add'),
        ref: z.string().min(1).max(40).optional().describe(D('add', 'ref')),
      })).min(1).describe(D('add', 'items')),
      before: z.string().min(1).max(80).optional().describe(D('add', 'before')),
      ifRev: ifRev('add'),
      result: resultMode('add'),
    }),
    output: writeOut,
    surfaces: { ui: true, mcp: 'catalog', cli: true },
    // 足した会話（external.origin）: AI は自分の会話、画面は開いている会話（anchor）。画面から bot の一覧へ足したときは無し
    handler: (ctx, { sessionId: given, botId: bot, items, before, ifRev: rev, result }) =>
      write(ctx, given, result, (scope, by) => ctx.todos.add(scope, {
        entries: items, before, ifRev: rev, by, origin: (byAgent(ctx) ? ctx.actor?.sessionId : scope.anchor) ?? null,
      }), bot),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todos.update', summary: D('update', 'summary'), risk: 'write', riskReason: RISK_REASON, scope: 'session',
    input: z.object({
      sessionId: sessionId('update'),
      botId: botId('update'),
      items: z.array(z.object({
        id: z.string().min(1).max(80).describe(D('update', 'id')),
        title: z.string().nullable().optional().describe(D('update', 'title')),
        text: z.string().optional().describe(D('update', 'text')),
        ...details('update'),
        status: status('update'), after: after('update'), links: links('update'),
        addLinks: z.array(linkInput('update')).max(TODO_LINKS_MAX).optional().describe(D('update', 'addLinks')),
        removeLinks: z.array(z.string().max(TODO_URL_MAX)).max(TODO_LINKS_MAX).optional().describe(D('update', 'removeLinks')),
        before: z.string().min(1).max(80).nullable().optional().describe(D('update', 'before')),
      })).min(1).describe(D('update', 'items')),
      ifRev: ifRev('update'),
      result: resultMode('update'),
    }),
    output: writeOut,
    surfaces: { ui: true, mcp: 'catalog', cli: true },
    handler: (ctx, { sessionId: given, botId: bot, items, ifRev: rev, result }) =>
      write(ctx, given, result, (scope, by) => ctx.todos.update(scope, { changes: items, ifRev: rev, by }), bot),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todos.remove', summary: D('remove', 'summary'), risk: 'write', riskReason: RISK_REASON, scope: 'session',
    input: z.object({
      sessionId: sessionId('remove'),
      botId: botId('remove'),
      ids: z.array(z.string().min(1).max(80)).min(1).describe(D('remove', 'ids')),
      items: z.array(z.object({
        id: z.string().min(1).max(80).describe(D('update', 'id')),
        after: after('update'),
        before: z.string().min(1).max(80).nullable().optional().describe(D('update', 'before')),
      })).optional().describe(D('remove', 'items')),
      ifRev: ifRev('remove'),
      result: resultMode('remove'),
    }),
    output: writeOut,
    surfaces: { ui: true, mcp: 'catalog', cli: true },
    handler: (ctx, { sessionId: given, botId: bot, ids, items, ifRev: rev, result }) =>
      write(ctx, given, result, (scope, by) => ctx.todos.remove(scope, { ids, changes: items ?? [], ifRev: rev, by }), bot),
  }),
  defineOp({
    whenStopped: 'background',
    paging: { fixed: 'Link checks for one task' },
    id: 'todos.checkLinks', summary: D('checkLinks', 'summary'), risk: 'read', scope: 'session',
    input: z.object({ sessionId: sessionId('checkLinks'), botId: botId('checkLinks'), id: z.string().min(1).max(80).describe(D('checkLinks', 'id')) }),
    output: z.object({ links: z.array(z.object({ id: z.string(), exists: z.boolean() })) }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { sessionId: given, botId: bot, id }) => {
      const scope = await targetScope(ctx, given, bot);
      try { return ctx.todos.checkLinks(scope, { id }); }
      catch (e) { throw opError(ctx, e); }
    },
  }),
];

const listId = z.uuid();
const namedList = z.object({ id: listId, name: z.string() });
const uiOnly = { ui: true, mcp: false, cli: false };
const listWriteReason = 'Edits a local standalone ToDo list from the human interface.';

export const todoListOps = [
  defineOp({
    whenStopped: 'wake',
    id: 'todoLists.catalog', summary: 'agent:ops.todoLists.catalog.summary', risk: 'read',
    input: z.object({}), output: z.object({ lists: z.array(namedList) }), surfaces: uiOnly,
    handler: ctx => ({ lists: ctx.todos.lists() }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'todoLists.create', summary: 'agent:ops.todoLists.create.summary', risk: 'write', riskReason: listWriteReason,
    input: z.object({ name: z.string().trim().min(1).max(80).describe('agent:ops.todoLists.create.name') }), output: namedList, surfaces: uiOnly,
    handler: (ctx, { name }) => ctx.todos.createList(name),
  }),
  ...todoOps.map(({ id, risk, input, output }) => {
    const verb = id.split('.')[1];
    const opId = `todoLists.${verb}`;
    // 一覧は、画面が裏で読む形と人が開いた形で分ける（todos.list と同じ）
    const whenStopped = verb === 'list' ? LIST_WHEN_STOPPED : verb === 'checkLinks' ? 'background' : 'wake';
    const description = key => `agent:ops.${opId}.${key}`;
    // 単独の一覧は画面だけが使う（返り値はいつも全件。result は持たない）
    const args = input.omit({ sessionId: true, botId: true, ...('result' in input.shape && { result: true }) }).extend({
      listId: listId.describe(description('listId')),
      ...('ifRev' in input.shape && { ifRev: input.shape.ifRev.describe('agent:ops.todoLists.ifRev') }),
    });
    const response = verb === 'checkLinks' ? output
      : (verb === 'list' ? listOut : writeOut).omit({ sessionId: true, botId: true, scopeKind: true, scopeId: true }).extend({ name: z.string() });
    return defineOp({
      whenStopped,
      paging: verb === 'checkLinks' ? { fixed: 'Link checks for one list item' } : undefined,
      id: opId, summary: description('summary'), risk, riskReason: listWriteReason,
      input: ['add', 'update'].includes(verb) ? args.extend({
        items: z.array(input.shape.items.element.omit({ taskId: true })).min(1).describe(description('items')),
      }) : args,
      output: response, surfaces: uiOnly,
      handler: (ctx, { listId: id, items, ifRev, ...rest }) => {
        const name = ctx.todos.listName(id);
        if (name === undefined) throw new OpError('TODO_LIST_NOT_FOUND', 'ToDo list not found');
        const scope = { kind: 'list', id };
        const by = { kind: 'user' };
        const all = out => ({ name, ...writeResult(ctx, 'all', out) });
        try {
          switch (verb) {
            case 'list': return { name, ...ctx.todos.list(scope, filtersOf(rest)) };
            case 'add': return all(ctx.todos.add(scope, { before: rest.before, entries: items, ifRev, by }));
            case 'update': return all(ctx.todos.update(scope, { changes: items, ifRev, by }));
            case 'remove': return all(ctx.todos.remove(scope, { ids: rest.ids, changes: items ?? [], ifRev, by }));
            case 'checkLinks': return ctx.todos.checkLinks(scope, rest);
          }
        } catch (error) { throw opError(ctx, error); }
      },
    });
  }),
];
