import { isId } from '../channels/types.mjs';
import { threadTitle } from '../channels/threads.mjs';
// bot の記憶（S3）の操作（`memory.*`）。操作の一覧の正本。id・危険度・口・引数と返りの形の契約は docs/specs/host.md。
// handler は `ctx.memory`（core/memory/service.mjs。core/bots-host.mjs の BotHost.opsDeps）を呼ぶ。直のツール（mcp: 'direct'）は足さない（tests/unit/ops-surface.mjs の T4）。
//
// 誰がしたか: 人は { kind: 'human' }、bot の会話に束縛された AI は { kind: 'bot', botId }、それ以外の会話の AI は { kind: 'agent', sessionId }。
// 束縛されない AI（外のターミナルの CLI・外の AI の MCP）は書き手にならない（NEEDS_UI）。
// 記憶の層は bot ごとだけ（全 bot 共通の層 'user' は廃した）。bot が触れるのは自分の層だけ。層に 'self' と書けば自分の層（bot に束縛された会話だけ）。
// i18n-dynamic: agent:memory.reason.
import { z } from 'zod';
import { OpError, defineOp } from './registry.mjs';
import { agentT } from '../i18n.mjs';
import { MemoryError, QUOTE_MIN } from '../memory/guard.mjs';
import { LOOP_TEXT_MAX } from '../brain/answer.mjs';
import { slashPath } from '../git-root.mjs';
import { MEMORY_TIERS, MEMORY_USES, MEMORY_ORGS, WORKSPACE_MAX, REF_MAX, SCENE_MAX, oneLine } from '../memory/store.mjs';
import { MEMORY_KINDS, MEMORY_STATUSES, WEIGHT_MIN, WEIGHT_MAX } from '../memory/strength.mjs';
import { todoScopeOf } from '../bots/todo-scope.mjs';

const D = (id, key) => `agent:ops.memory.${id}.${key}`;

const sourceInput = z.object({
  kind: z.enum(['post', 'message']).describe(D('write', 'source.kind')),
  channelId: z.string().max(120).optional().describe(D('write', 'source.channelId')),
  postId: z.string().max(120).optional().describe(D('write', 'source.postId')),
  threadId: z.string().max(120).optional().describe(D('write', 'source.threadId')),
  sessionId: z.string().max(120).optional().describe(D('write', 'source.sessionId')),
  messageId: z.string().max(200).optional().describe(D('write', 'source.messageId')),
  quote: z.string().min(QUOTE_MIN).max(600).describe(D('write', 'source.quote')),
}).strict();

// 種類・重み・状態（どれも任意）と、今の強さ strength・薄れたか faded（list・search が付ける。保存しない）
const entryOut = z.object({
  id: z.string(), layer: z.string(), text: z.string(), why: z.string().optional(),
  sources: z.array(z.unknown()), at: z.number(), updatedAt: z.number(), by: z.unknown(), origBy: z.unknown().optional(),
  kind: z.enum(MEMORY_KINDS).optional(), weight: z.number().int().optional(), status: z.enum([...MEMORY_STATUSES, 'expired']).optional(),
  tier: z.enum(MEMORY_TIERS).optional(), workspace: z.string().optional(),
  // 別のホストで覚えた記憶にだけ付く（name は分からなければ null・id は hostId の頭 4 字）
  otherHost: z.object({ id: z.string(), name: z.string().nullable() }).optional(),
  // 使い道（use）・話の軸（org）・期日（expires）・置き場所（ref）・場面（scene）。どれも任意（無い記憶は今の段だけで扱う）
  use: z.enum(MEMORY_USES).optional(), org: z.enum(MEMORY_ORGS).optional(), expires: z.string().optional(), ref: z.string().optional(), scene: z.string().optional(),
  strength: z.number().optional(), faded: z.boolean().optional(),
  // 検索・関係する記憶として最後に使った時刻（ms。使っていなければ null）・会話の始めに渡すか・自動で消える時刻（ms。消えなければ null。画面が使う）
  lastUsedAt: z.number().nullable().optional(), handedAtStart: z.boolean().optional(), forgetAt: z.number().nullable().optional(),
});
const tagInputs = (id) => ({
  kind: z.enum(MEMORY_KINDS).optional().describe(D(id, 'kind')),
  weight: z.number().int().min(WEIGHT_MIN).max(WEIGHT_MAX).optional().describe(D(id, 'weight')),
  status: z.enum(MEMORY_STATUSES).optional().describe(D(id, 'status')),
  tier: z.enum(MEMORY_TIERS).optional().describe(D(id, 'tier')),
  workspace: z.string().max(WORKSPACE_MAX).optional().describe(D(id, 'workspace')),
  use: z.enum(MEMORY_USES).nullable().optional().describe(D(id, 'use')),
  org: z.enum(MEMORY_ORGS).nullable().optional().describe(D(id, 'org')),
  expires: z.string().max(10).nullable().optional().describe(D(id, 'expires')),
  ref: z.string().max(REF_MAX).nullable().optional().describe(D(id, 'ref')),
  scene: z.string().max(SCENE_MAX).nullable().optional().describe(D(id, 'scene')),
});
const TAG_KEYS = ['kind', 'weight', 'status', 'tier', 'workspace', 'use', 'org', 'expires', 'ref', 'scene'];
/** 種類・重み・状態・段・作業場所・ラベルのうち、今の行から変わるものがあるか（作業場所は \ と末尾の / をそろえて比べる。null は「外す」） */
const changesTags = (entry, args) => TAG_KEYS.some((key) => args[key] !== undefined
  && ((key === 'workspace' ? slashPath(args[key]) : args[key]) ?? undefined) !== entry[key]);

const learnStatusOut = z.object({
  at: z.string(), enabled: z.boolean(), summaryEnabled: z.boolean(), paused: z.boolean(), running: z.boolean(), lastRunAt: z.number().nullable(), nextAt: z.number().nullable(),
  lastResult: z.object({ at: z.number(), read: z.number(), changed: z.number(), retiered: z.number().optional(), sorted: z.number().optional(), forgotten: z.number().optional(), deferred: z.number().optional(), more: z.boolean().optional(), scoped: z.boolean().optional(), stopped: z.string().optional() }).nullable(),
  skip: z.object({ reason: z.string(), count: z.number(), at: z.number() }).nullable(),
  failure: z.object({ message: z.string(), count: z.number(), at: z.number(), retryAt: z.number() }).nullable(),
  halted: z.object({ message: z.string(), at: z.number() }).nullable(),
  // 払い先（Plus の利用枠・ワークスペース）が理由で整理を飛ばしているとき。払い先の種類ごとの数・断りのコード・飛ばし始めた時刻だけ
  // （ワークスペースの ID・投稿の本文・秘密は返さない）。nearLookback は、読む範囲（14 日）に迫った・過ぎたとき true
  billingSkipped: z.object({ count: z.number().int(), personal: z.number().int(), org: z.number().int(), codes: z.array(z.string()),
    since: z.number(), nearLookback: z.boolean() }).nullable().optional(),
});

// 渡す場面の振り分け（夜の整理の最後に 1 回 500 件まで）の様子（数・内訳・失敗の数だけ。記憶の本文は返さない）。
// status は none（まだ）・running（いま振り分け中）・going（残りがあり、次の晩に続ける）・done・failed（その晩は打ち切った。次の晩に続ける）・undone（取り消した）。nights は残りを終えるまでの晩の数
const sortStatusOut = z.object({
  status: z.enum(['none', 'running', 'going', 'done', 'failed', 'undone']),
  running: z.boolean(), untiered: z.number().int(), nights: z.number().int(), perNight: z.number().int(),
  processed: z.number().int(), left: z.number().int(), failures: z.number().int(), changed: z.number().int(), unknown: z.number().int(),
  tiers: z.object({ always: z.number().int(), workspace: z.number().int(), archive: z.number().int() }),
  startedAt: z.number().nullable(), updatedAt: z.number().nullable(),
  undone: z.object({ restored: z.number().int(), kept: z.number().int() }).nullable(),
});

// 会話の始まりに入りきらない記憶の件数（段ごと。MCP・CLI 用。設定画面は出さない）
const coreFitOut = z.object({
  layer: z.string(), workspace: z.string().nullable(),
  omitted: z.object({ untiered: z.number().int(), always: z.number().int(), workspace: z.number().int() }),
  total: z.number().int(), inactiveWorkspace: z.number().int(),
});

/** MemoryError → OpError（会話の言語の文）。ほかの例外はそのまま */
const asOpError = (ctx, err) => {
  if (!(err instanceof MemoryError)) return err;
  const reason = agentT(ctx.locale, `memory.reason.${err.reason}`);
  const message = agentT(ctx.locale, `ops.errors.${err.code}`, { reason, id: err.detail });
  return new OpError(err.code, err.reason === 'promiseTodoAdded' ? `${message} (${err.detail})` : message);
};
const guarded = async (ctx, fn) => { try { return await fn(); } catch (err) { throw asOpError(ctx, err); } };
/** 返す記憶から覚えたホストの生の ID を外す（別のホストの記憶は otherHost で分かる） */
const shown = ({ hostId: _hostId, ...entry }) => entry;

/** 呼び出した主体: { author, botId }。author が無い（書けない）主体は NEEDS_UI。read は author なしで通す */
async function whoIs(ctx, { write = true } = {}) {
  if (ctx.principal?.by === 'human') return { author: { kind: 'human' }, botId: null, sessionId: null };
  const sessionId = ctx.actor?.sessionId ?? null;
  if (!sessionId) {
    if (write) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op.id }));
    return { author: null, botId: null, sessionId: null };
  }
  const bot = await ctx.botOfSession?.(sessionId);
  return bot?.botId
    ? { author: { kind: 'bot', botId: bot.botId }, botId: bot.botId, sessionId }
    : { author: { kind: 'agent', sessionId }, botId: null, sessionId };
}

const rejectLayer = (ctx, reason = 'layer', params = {}) => new OpError('MEMORY_REJECTED', agentT(ctx.locale, 'ops.errors.MEMORY_REJECTED', { reason: agentT(ctx.locale, `memory.reason.${reason}`, params) }));

/**
 * 層の名前を決める。'self' は bot の会話の自分の層。bot は自分の層だけ。廃した共通の層 'user' は理由を添えて断る。
 * bot の会話で層が無い（省いた）・自分の層でない（"bot" など）ときは、使える値（self か自分の bot の id）を断りの文に示す（#261 の別件）
 */
function layerOf(ctx, who, layer) {
  const name = layer === 'self' ? who.botId : layer;
  if (name === 'user') throw rejectLayer(ctx, 'userLayerGone');
  if (who.botId && name !== who.botId) throw rejectLayer(ctx, 'botLayer', { botId: who.botId });
  if (!name) throw rejectLayer(ctx);
  return name;
}

/**
 * 検索の範囲。層の指定があればその層、無ければ bot は自分の層・それ以外は主体のワークスペースの bot の層（関所が狭めを渡さない呼び出しは全部）。
 * 層の指定がほかのワークスペースの bot なら、AI は関所が断る（BOT_NOT_FOUND）
 */
const scopeOf = async (ctx, who, layer) => {
  if (layer) return { layer: layerOf(ctx, who, layer) };
  if (who.botId) return { layers: [who.botId] };
  return ctx.workspaceScope ? { layers: await ctx.workspaceScope.botIds() } : {};
};

/** 名指しの id が、この主体に見える記憶か（bot は自分の層だけ。AI はほかのワークスペースの bot の層も見えない。見えないものは無いのと同じに） */
async function visibleEntry(ctx, who, id) {
  const entry = await ctx.memory.get({ id });
  if (!entry || (who.botId && entry.layer !== who.botId) || !(await layerInWorkspace(ctx, entry.layer))) {
    throw new OpError('MEMORY_NOT_FOUND', agentT(ctx.locale, 'ops.errors.MEMORY_NOT_FOUND', { id }));
  }
  return entry;
}
/** AI の呼び出しで、その層がほかのワークスペースの bot のものでないか（人は画面が並べる範囲で足りるので見ない） */
const layerInWorkspace = async (ctx, layer) => !ctx.workspaceScope?.enforce || await ctx.workspaceScope.botInWorkspace(layer);

/**
 * 記憶の出どころ（sources）の投稿のチャンネルを、主体のワークスペースのものに限る（AI の呼び出しだけ）。
 * 出どころの確かめ（core/memory/guard.mjs）は、チャンネルを全部の一覧（ワークスペースを問わない）から引くので、ここで先に狭める。
 * ほかのワークスペースのチャンネル・無いチャンネルは、どちらも CHANNEL_NOT_FOUND（ほかの op と同じ文）。#名前は見える一覧の中だけで引き、
 * 引けた id に置き換えて渡す（確かめの側で全部の一覧から引き直さない）
 */
async function scopedSources(ctx, sources) {
  const scope = ctx.workspaceScope;
  if (!scope?.enforce || !Array.isArray(sources) || !sources.some((src) => src.kind === 'post' && src.channelId)) return sources;
  const rows = (await ctx.channels?.list?.().catch(() => [])) ?? [];
  const seen = rows.filter((c) => (c.home ? scope.workspaceId === null : scope.channelVisible(c)));
  return sources.map((src) => {
    if (src.kind !== 'post' || !src.channelId) return src;
    const ref = src.channelId;
    const name = ref.replace(/^#/, '');
    const named = seen.filter((c) => c.name === name);
    const hit = isId(ref, 'channel')
      ? seen.find((c) => c.id === ref)
      : seen.find((c) => c.id === ref) ?? named.find((c) => !c.archivedAt) ?? named[0];
    if (!hit) throw new OpError('CHANNEL_NOT_FOUND', agentT(ctx.locale, 'ops.errors.CHANNEL_NOT_FOUND', { id: ref }));
    return { ...src, channelId: hit.id };
  });
}

const callCtx = async (ctx, who) => ({
  sessions: ctx.sessions, botOfSession: ctx.botOfSession, sessionId: who.sessionId, locale: ctx.locale,
  sessionCwd: who.sessionId ? (await ctx.sessionCwd?.(who.sessionId).catch(() => null)) ?? null : null,
});

async function redirectPromise(ctx, who, err, { text, sources }) {
  if (!(err instanceof MemoryError) || err.reason !== 'promiseTodo' || !who.sessionId || !ctx.todos?.add) throw err;
  const note = oneLine(text);
  if (!note || [...note].length > LOOP_TEXT_MAX) throw err;
  const backend = (await ctx.sessions?.get(who.sessionId).catch(() => null))?.row?.backend;
  const session = await ctx.botOfSession?.(who.sessionId);
  // スレッドの会話なら「bot とスレッド」の一覧へ（todos.* と同じ変換。Issue #462）
  const scope = todoScopeOf(who.sessionId, session);
  const by = backend ? { kind: 'agent', backend: String(backend) } : { kind: 'agent' };
  try {
    const existing = ctx.todos.list(scope).items.find(item => item.text === note && item.status !== 'done');
    if (existing) return { todoId: existing.id };
    const { items } = ctx.todos.add(scope, { entries: [{ text: note, followUp: { sources, taint: session?.taint ?? null } }], by });
    return { todoId: items.at(-1).id };
  } catch {
    throw err;
  }
}

export const memoryOps = [
  defineOp({
    whenStopped: { human: 'wake', background: 'background', backgroundWhen: { option: 'background' } },
    id: 'memory.list',
    summary: 'agent:ops.memory.list.summary',
    risk: 'read',
    input: z.object({ layer: z.string().min(1).max(80).describe(D('list', 'layer')) }),
    output: z.array(entryOut),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'list'], positional: ['layer'] } },
    handler: async (ctx, { layer }) => {
      const who = await whoIs(ctx, { write: false });
      const name = layerOf(ctx, who, layer);
      const entries = await ctx.memory.list({ layer: name });
      if (who.author?.kind !== 'human') return entries.filter(entry => entry.tier !== 'archive' && entry.kind !== 'promise').map(shown);
      // 画面の一覧は本物の記憶だけ。やりかけ・完了・期限を過ぎた気がかりと時刻の予約は ToDo の側で見せる（2026-12-03 承認）
      const titles = new Map();
      async function withTitle(source) {
        if (!ctx.channels || !source?.channelId || !(source.threadId || source.postId)) return source;
        const { channelId } = source;
        const threadId = source.threadId ?? source.postId;
        const key = JSON.stringify([channelId, threadId]);
        if (!titles.has(key)) {
          titles.set(key, (async () => {
            const thread = await ctx.channels.threads.get(channelId, threadId);
            if (thread?.title) return thread.title;
            const post = await ctx.channels.getPost({ channelId, postId: threadId });
            return threadTitle(post?.text);
          })().catch(() => ''));
        }
        const title = await titles.get(key);
        return title ? { ...source, threadId, threadTitle: title } : source;
      }
      return Promise.all(entries.map(async (entry) => ({
        ...shown(entry), sources: await Promise.all(entry.sources.map(withTitle)),
      })));
    },
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'memory.search',
    summary: 'agent:ops.memory.search.summary',
    risk: 'read',
    input: z.object({
      query: z.string().min(1).max(200).describe(D('search', 'query')),
      layer: z.string().min(1).max(80).optional().describe(D('search', 'layer')),
      limit: z.number().int().min(1).max(8).optional().describe(D('search', 'limit')),
      workspace: z.string().min(1).max(WORKSPACE_MAX).optional().describe(D('search', 'workspace')),
    }),
    output: z.array(entryOut),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'search'], positional: ['query'] } },
    handler: async (ctx, { query, layer, limit, workspace }) => {
      const who = await whoIs(ctx, { write: false });
      const sessionCwd = who.sessionId ? (await callCtx(ctx, who)).sessionCwd : undefined;
      const scope = await scopeOf(ctx, who, layer);
      // 層の絞り込みが空（見える bot が居ない）のとき、記憶の側は「絞らない」と読むので、検索せず空で返す
      if (scope.layers && !scope.layers.length) return [];
      return guarded(ctx, async () => (await ctx.memory.search({ query, limit: limit ?? 5, workspace, sessionCwd, ...scope })).map(shown));
    },
  }),

  // 会話の始まりに入りきらない記憶の件数（段なし・いつも・この作業場所で）。設定画面は出さない。bot は自分の層だけ。bot に束縛されない呼び出しは layer が要る
  defineOp({
    whenStopped: 'wake',
    id: 'memory.coreFit',
    summary: 'agent:ops.memory.coreFit.summary',
    risk: 'read',
    input: z.object({
      layer: z.string().min(1).max(80).optional().describe(D('coreFit', 'layer')),
      workspace: z.string().max(WORKSPACE_MAX).optional().describe(D('coreFit', 'workspace')),
    }),
    output: coreFitOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'core-fit'] } },
    handler: async (ctx, { layer, workspace }) => {
      const who = await whoIs(ctx, { write: false });
      const name = layerOf(ctx, who, layer ?? 'self');
      return guarded(ctx, () => ctx.memory.coreFit({ layer: name, workspace }));
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'memory.write',
    summary: 'agent:ops.memory.write.summary',
    risk: 'write',
    riskReason: 'Adds one short line to a bot\'s memory. The code checks it instead of an approval card: it must rest on something a human said, and it is refused if it looks like a URL, a command or an instruction, or repeats something that was forgotten. A human can edit or forget it, and it only adds a note, so it also works from read-only and plan modes',
    modeGate: false,
    input: z.object({
      // 必須として書く（説明）が、省いたときは、型の断りではなく handler が使える値（self か自分の bot の id）を示して断る（layerOf）
      layer: z.string().min(1).max(80).optional().describe(D('write', 'layer')),
      text: z.string().min(1).max(2000).describe(D('write', 'text')),
      why: z.string().max(600).optional().describe(D('write', 'why')),
      sources: z.array(sourceInput).max(8).default([]).describe(D('write', 'sources')),
      ...tagInputs('write'),
    }),
    output: z.union([entryOut, z.object({ todoId: z.string() })]),
    surfaces: { ui: true, mcp: 'catalog', cli: false },
    handler: async (ctx, args) => {
      const who = await whoIs(ctx);
      // 組み込みの bot（bot なし）は記憶を持たない
      if (who.botId && (await ctx.bots?.get({ botId: who.botId }).catch(() => null))?.plain) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'the built-in agent has no memory' }));
      const layer = layerOf(ctx, who, args.layer);
      const sources = await scopedSources(ctx, args.sources);
      const call = await callCtx(ctx, who);
      return guarded(ctx, async () => {
        try {
          return shown(await ctx.memory.write({ layer, text: args.text, why: args.why, sources, kind: args.kind, weight: args.weight, status: args.status,
            tier: args.tier, workspace: args.workspace, use: args.use, org: args.org, expires: args.expires, ref: args.ref, scene: args.scene }, who.author, call));
        } catch (err) {
          return redirectPromise(ctx, who, err, { text: args.text, sources });
        }
      });
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'memory.edit',
    summary: 'agent:ops.memory.edit.summary',
    risk: 'write',
    riskReason: 'Rewrites one line of memory. An AI is held to the same checks as when writing (it needs a human\'s words as grounds when the text changes), and the log keeps who changed it (and, when the author changes, the original author) and the old text can be read from the log. A human can edit it the same way. An AI rewriting the text of a line a person wrote is raised to guarded by riskOf, so the user approves it first',
    input: z.object({
      id: z.string().min(1).max(80).describe(D('edit', 'id')),
      text: z.string().min(1).max(2000).optional().describe(D('edit', 'text')),
      why: z.string().max(600).optional().describe(D('edit', 'why')),
      sources: z.array(sourceInput).max(8).optional().describe(D('edit', 'sources')),
      ...tagInputs('edit'),
    }),
    output: entryOut,
    // 人が書いた行の本文・種類・重み・状態・段・作業場所を AI が変えるときだけ承認（自分・ほかの AI が書いた行、理由だけの直しは write）。
    // 重みと種類は、その記憶が会話の始まりに渡るか（薄れるか）を決めるので、本文と同じに扱う。段と作業場所も渡し先を決めるので同じ
    riskOf: async (ctx, args) => {
      if (ctx.principal?.by !== 'agent' || (args.text === undefined && TAG_KEYS.every((key) => args[key] === undefined))) return 'write';
      const who = await whoIs(ctx, { write: false });
      const entry = await ctx.memory.get({ id: args.id });
      if (!entry || (who.botId && entry.layer !== who.botId)) return 'write';   // 見えない記憶は handler が MEMORY_NOT_FOUND にする
      const rewrites = (args.text !== undefined && oneLine(args.text) !== entry.text) || changesTags(entry, args);
      return entry.by?.kind === 'human' && rewrites ? 'guarded' : 'write';
    },
    confirm: async (ctx, args) => {
      await scopedSources(ctx, args.sources);
      const entry = await ctx.memory.get({ id: args.id });
      const rows = [
        ...(args.text !== undefined ? [{ path: 'text', before: entry?.text ?? null, after: oneLine(args.text) }] : []),
        ...TAG_KEYS.filter((key) => args[key] !== undefined).map((key) => ({ path: key, before: entry?.[key] ?? null, after: key === 'workspace' ? slashPath(args[key]) : args[key] })),
      ];
      return { note: agentT(ctx.locale, 'ops.memory.edit.confirm'), before: entry?.text ?? null, loosens: false, rows };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'edit'], positional: ['id'] } },
    handler: async (ctx, args) => {
      const who = await whoIs(ctx);
      await visibleEntry(ctx, who, args.id);
      const sources = await scopedSources(ctx, args.sources);
      const call = await callCtx(ctx, who);
      return guarded(ctx, async () => shown(await ctx.memory.edit({ id: args.id, text: args.text, why: args.why, sources, kind: args.kind, weight: args.weight, status: args.status,
        tier: args.tier, workspace: args.workspace, use: args.use, org: args.org, expires: args.expires, ref: args.ref, scene: args.scene }, who.author, call)));
    },
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'memory.forget',
    summary: 'agent:ops.memory.forget.summary',
    risk: 'guarded',
    input: z.object({ id: z.string().min(1).max(80).describe(D('forget', 'id')) }),
    output: entryOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'forget'], positional: ['id'] } },
    confirm: async (ctx, { id }) => {
      const entry = await ctx.memory.get({ id });
      return { note: agentT(ctx.locale, 'ops.memory.forget.confirm', { text: entry?.text ?? id }), before: entry?.text ?? null };
    },
    handler: async (ctx, { id }) => {
      const who = await whoIs(ctx);
      await visibleEntry(ctx, who, id);
      return guarded(ctx, async () => shown(await ctx.memory.forget({ id }, who.author, await callCtx(ctx, who))));
    },
  }),

  // 夜の記憶の整理の様子（最後に走った時刻・結果・次の予定・飛ばした回数と理由・失敗）。bot のページの記憶の見出しに出す
  defineOp({
    whenStopped: 'wake',
    id: 'memory.learnStatus',
    summary: 'agent:ops.memory.learnStatus.summary',
    risk: 'read',
    input: z.object({}),
    output: learnStatusOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'learn-status'] } },
    handler: async (ctx) => ctx.memoryLearner.status(),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'memory.lastChanges',
    summary: 'agent:ops.memory.lastChanges.summary',
    risk: 'read',
    input: z.object({}),
    output: z.array(z.unknown()),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx) => ctx.memoryLearner.lastChanges(),
  }),

  // 「今すぐ整理」/「もう一度」。停止（halted）を明示操作で解除してから 1 回走る。毎晩の整理が OFF のままでは動かない（skipped: 'off'）
  defineOp({
    whenStopped: 'wake',
    id: 'memory.learnNow',
    summary: 'agent:ops.memory.learnNow.summary',
    risk: 'write',
    riskReason: 'Starts one memory-organization turn on the chosen backend right now and clears a stopped state. It is explicit: the automatic switch off still skips it',
    input: z.object({}),
    output: z.object({ read: z.number().optional(), changed: z.number().optional(), retiered: z.number().optional(), sorted: z.number().optional(), forgotten: z.number().optional(), deferred: z.number().optional(), more: z.boolean().optional(), skipped: z.string().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'learn-now'] } },
    handler: async (ctx) => ctx.memoryLearner.learnNow(),
  }),

  // 渡す場面の振り分け（2026-11-26 の改訂で、夜の整理の最後に 1 回 500 件までに入れた）。段の無い記憶を AI に「いつも / この作業場所で / 保存だけ」へ振り分けてもらう。
  // 始める・止める口は無い（止め方は夜の整理のスイッチ 1 つ）。取り消しは画面だけに出す（設定 › bot。surfaces が ui だけなので AI・CLI からは見つからない）。
  // human-only は つだけなので使わず、たくさんの記憶を書き換える取り消しは guarded にする。様子は AI・CLI も読める
  defineOp({
    whenStopped: 'background',
    id: 'memory.sortStatus',
    summary: 'agent:ops.memory.sortStatus.summary',
    risk: 'read',
    input: z.object({}),
    output: sortStatusOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'sort-status'] } },
    handler: async (ctx) => ctx.memoryLearner.sortStatus(),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'memory.sortUndo',
    summary: 'agent:ops.memory.sortUndo.summary',
    risk: 'guarded',
    input: z.object({
      change: z.object({ runId: z.string().max(80), id: z.string().max(80), rev: z.number().int(), type: z.enum(['followUp']).optional() }).optional().describe(D('sortUndo', 'change')),
    }),
    output: z.object({ restored: z.number().int().optional(), kept: z.number().int().optional(), skipped: z.string().optional() }),
    confirm: async (ctx) => ({ note: agentT(ctx.locale, 'ops.memory.sortUndo.confirm'), before: null, loosens: false }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { change }) => change ? ctx.memoryLearner.undoChange(change) : ctx.memoryLearner.sortUndo(),
  }),

  // 忘れた直後の「元に戻す」。画面の「元に戻す」の帯と、AI・CLI の両方に出す（全機能は AI も使える）。誰が戻したかは変更履歴（memory_log）の by に残る
  defineOp({
    whenStopped: 'wake',
    id: 'memory.unforget',
    summary: 'agent:ops.memory.unforget.summary',
    risk: 'write',
    riskReason: 'Brings back the line of memory that was forgotten last (with its grounds) and lifts the tombstone. It only restores what was already in memory and the log records who did it, so it is a write for an AI too. A bot sees only its own layer',
    input: z.object({ id: z.string().min(1).max(80).describe(D('unforget', 'id')) }),
    output: entryOut,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['memory', 'unforget'], positional: ['id'] } },
    handler: async (ctx, { id }) => {
      const who = await whoIs(ctx);
      const gone = await ctx.memory.forgotten({ id });
      if (gone && ((who.botId && gone.layer !== who.botId) || !(await layerInWorkspace(ctx, gone.layer)))) {
        throw new OpError('MEMORY_NOT_FOUND', agentT(ctx.locale, 'ops.errors.MEMORY_NOT_FOUND', { id }));
      }
      return guarded(ctx, async () => shown(await ctx.memory.unforget({ id }, who.author, await callCtx(ctx, who))));
    },
  }),
];
