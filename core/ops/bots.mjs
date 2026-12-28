// bot の定義（S2）の操作（`bots.*`）。操作の一覧の正本。id・危険度・口・引数と返りの形の契約は docs/specs/host.md。
// handler は `ctx.bots`（core/bots-host.mjs の BotHost.opsDeps → core/bots/service.mjs）を呼ぶ。直のツール（mcp: 'direct'）は足さない（tests/unit/ops-surface.mjs の T4）。
//
// どの操作も、呼ばれたホストから見た bot を返し、そのホストの動かし方を変える。ほかのホストの動かし方は、そのホストに対して呼ぶ。
//
// 危険度（human-only は承認モード・秘密の値・アカウント・接続先の既定・リモートのペアリングの 5 つだけ）:
//   bots.list / get      read
//   bots.create          write。agent（AI）が作るときは riskOf で guarded（承認カード。作られる承認モードの行つき。backend の既定が弱くなければ loosens）
//   bots.update          write。権限を広げる向き（フォルダーを足す・rw にする・他の会話へ送るを ON にする・backend を変えて承認モードが強くなる）と、
//                        agent が人格を変える（bot 自身の人格を含む。外から来た文に押された bot が人格を書き換える足場になる）のは riskOf で guarded。
//                        名前・アイコン・人の人格の変更・モデル・エフォート・狭める向きは write
//   bots.setMode         human-only。承認モード。AI には存在しないのと同じに見える
//   bots.setAccount      human-only。bot の接続先（アカウント・互換の接続先）。bots.update では変えられない。AI には存在しないのと同じに見える
//   bots.setHost         human-only。このホストでの動かし方（専用にする・メインのホストと同じに戻す・メインのホストにする）。承認モードと接続先が替わるため
//   bots.delete          guarded（消す操作）。bot の会話は残り（Chats の一覧に戻る）、DM のチャンネルは archive
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { defineOp, OpError } from './registry.mjs';
import { BotStoreError } from '../bots/store.mjs';
import { ItemError } from '../../relay/items/contract.mjs';

const D = (id, key) => `agent:ops.bots.${id}.${key}`;

/** BotStoreError を OpError にする（保存の側の失敗の code を、辞書にある code に写す）。ほかの例外はそのまま投げる */
function asOpError(ctx, err) {
  if (err instanceof ItemError && err.code === 'OFFLINE') return new OpError('OFFLINE', agentT(ctx.locale, 'ops.errors.PLACE_OFFLINE'));
  if (!(err instanceof BotStoreError)) return err;
  if (err.code === 'CANNOT_DELETE') return new OpError('CANNOT_DELETE', err.message);
  if (err.code === 'BOT_NOT_FOUND') return new OpError('BOT_NOT_FOUND', agentT(ctx.locale, 'ops.errors.BOT_NOT_FOUND', { id: err.id ?? '' }));
  if (err.code === 'CHANNEL_NOT_FOUND') return new OpError('CHANNEL_NOT_FOUND', agentT(ctx.locale, 'ops.errors.CHANNEL_NOT_FOUND', { id: err.id ?? '' }));
  if (err.code === 'BOT_NAME_TAKEN') return new OpError('BOT_NAME_TAKEN', agentT(ctx.locale, 'ops.errors.BOT_NAME_TAKEN', { name: err.name ?? '' }));
  if (err.code === 'BOT_FOLLOWS_MAIN') return new OpError('BOT_FOLLOWS_MAIN', agentT(ctx.locale, 'ops.errors.BOT_FOLLOWS_MAIN'));
  if (err.code === 'STALE_SETTINGS') return new OpError('STALE_SETTINGS', agentT(ctx.locale, 'server:routing.settings.stale'));
  return new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: err.detail ?? err.message }));
}
const guarded = (fn) => async (ctx, args) => { try { return await fn(ctx, args); } catch (e) { throw asOpError(ctx, e); } };

const folder = z.object({
  path: z.string().min(1).max(1000).describe(D('update', 'folderPath')),
  access: z.enum(['rw', 'ro']).optional().describe(D('update', 'folderAccess')),
});

const botShape = {
  id: z.string(), name: z.string(), icon: z.string(), iconImage: z.string(), persona: z.string(),
  backend: z.string(), model: z.string(), effort: z.string(), mode: z.string(), account: z.string(), endpoint: z.string().optional(),
  folders: z.array(z.object({ path: z.string(), access: z.enum(['rw', 'ro']) })),
  sendToOthers: z.boolean(),
  pulse: z.object({ on: z.boolean(), everyMin: z.number(), backend: z.string(), model: z.string(), channelId: z.string() }),
  memory: z.object({ autoLearn: z.boolean(), paused: z.boolean(), at: z.string(), backend: z.string(), since: z.number() }).optional(),
  dmChannelId: z.string(),
  createdAt: z.number(), updatedAt: z.number(),
  plain: z.boolean().optional(),   // 組み込みの bot（チャンネルのスレッドの「bot なし」）
  deletionPending: z.boolean().optional(),
  usualHostId: z.string().nullable().optional(),   // メインのホスト（組み込みの bot には無い。下の 2 つも同じ）
  onMainHost: z.boolean().optional(),              // このホストがメインか
  ownRun: z.boolean().optional(),                  // このホスト専用の動かし方か。どちらも false なら、メインのホストと同じ
  workspaceId: z.string().optional(),   // 作ったワークスペース（組織・共有された所の tenant の id。個人は無し）
};
const botRow = z.object({
  ...botShape,
  state: z.enum(['idle', 'working', 'waiting']),
  // 脇の Bots の行の状態（あなた待ちは DM のスレッドだけ。web/channels/side-model.mjs の botRowState）
  rowState: z.enum(['idle', 'working', 'waiting']).optional(),
  // bots.get だけ。この bot の設定のあるホストと、メインのホスト・このホスト。main と own のどちらでもないホストは、メインのホストと同じ
  hosts: z.array(z.object({ hostId: z.string(), main: z.boolean(), own: z.boolean() })).optional(),
  deletion: z.object({ conversations: z.number(), routines: z.number(), blockedReason: z.string().nullable() }).optional(),
});

/** agent（bot 自身を含む AI）が人格を変えようとしているか。人格は毎ターン指示の最後に入るので、書き換えは権限を広げるのと同じ重さで承認にする */
const personaByAgent = (ctx, plan) => ctx.principal?.by === 'agent' && plan.rows.some((r) => r.path === 'persona' || r.path === 'iconImage');

/** 承認カードの bot の頭（受領証の元の before にも使う） */
const clip = (s, n = 80) => { const a = [...String(s ?? '')]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };

export const botOps = [
  defineOp({
    whenStopped: 'unavailable',
    id: 'bots.enabled',
    summary: 'agent:ops.bots.enabled.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({ value: z.boolean() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async ctx => ({ value: (await ctx.botEnablement.load()).enabled })),
  }),
  defineOp({
    whenStopped: 'read',
    id: 'bots.list',
    summary: 'agent:ops.bots.list.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({ bots: z.array(botRow) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['bots', 'list'] } },
    // 主体のワークスペースの bot だけ（組み込みの bot は全員に）。画面の呼び出しも、AI も同じ
    handler: guarded(async (ctx) => {
      const rows = await ctx.bots.overview();
      return { bots: ctx.workspaceScope ? rows.filter(ctx.workspaceScope.botVisible) : rows };
    }),
  }),

  defineOp({
    whenStopped: 'cloudWake',
    paging: { fixed: 'One bot definition' },
    id: 'bots.get',
    summary: 'agent:ops.bots.get.summary',
    risk: 'read',
    input: z.object({ botId: z.string().min(1).max(100).describe(D('get', 'botId')) }),
    output: botRow,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['bots', 'get'], positional: ['botId'] } },
    handler: guarded(async (ctx, { botId }) => (await ctx.bots.overview({ botId }))[0]),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'bots.create',
    summary: 'agent:ops.bots.create.summary',
    risk: 'write',
    riskReason: 'A new bot starts in the starting approval mode of its backend (Bypass: it can write anywhere and does not ask) with no folders; only a person can change the mode (bots.setMode). It also starts with the nightly memory auto-organize ON unless memory.autoLearn is false (the bot then learns from its own conversations every night). When an AI creates one, riskOf raises it to guarded so the user approves it first, and the card shows the mode it will start in and that the memory auto-organize is ON',
    input: z.object({
      name: z.string().min(1).max(64).describe(D('create', 'name')),
      icon: z.string().max(32).optional().describe(D('create', 'icon')),
      color: z.number().int().min(1).max(8).optional().describe(D('create', 'color')),
      iconImage: z.string().max(2000).optional().describe(D('create', 'iconImage')),
      persona: z.string().max(12000).optional().describe(D('create', 'persona')),
      backend: z.string().max(40).optional().describe(D('create', 'backend')),
      model: z.string().max(200).optional().describe(D('create', 'model')),
      effort: z.string().max(40).optional().describe(D('create', 'effort')),
      memory: z.object({
        autoLearn: z.boolean().optional().describe(D('create', 'memoryAutoLearn')),
        paused: z.boolean().optional().describe(D('create', 'memoryPaused')),
        at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe(D('create', 'memoryAt')),
        backend: z.string().max(40).optional().describe(D('create', 'memoryBackend')),
      }).optional().describe(D('create', 'memory')),
      reason: z.string().max(500).optional().describe(D('create', 'reason')),
    }),
    riskOf: (ctx) => (ctx.principal?.by === 'agent' ? 'guarded' : 'write'),
    // 承認カードに、作られる承認モード（backend の既定）も出す。弱くないモード（Antigravity の yolo など）なら loosens
    confirm: async (ctx, args) => {
      const plan = await ctx.bots.planCreate(args).catch(() => null);
      return {
        before: null, loosens: Boolean(plan?.loosens),
        rows: [{ path: 'name', before: null, after: args.name }, { path: 'icon', before: null, after: args.icon ?? '' },
          ...(args.color ? [{ path: 'color', before: null, after: String(args.color) }] : []),
          ...(args.backend ? [{ path: 'backend', before: null, after: args.backend }] : []),
          ...(plan ? [{ path: 'mode', before: null, after: plan.label }] : []),
          { path: 'memory', before: null, after: (args.memory?.autoLearn ?? true) ? 'on' : 'off' },
          ...(args.persona ? [{ path: 'persona', before: null, after: clip(args.persona) }] : [])],
      };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['bots', 'create'] } },
    handler: guarded(async (ctx, { reason: _reason, ...input }) => {
      // 作った主体のワークスペースに付ける（入力の欄ではない。関所が決めた ctx.actorWorkspaceId。個人は付けない）
      const workspace = typeof ctx.actorWorkspaceId === 'string' && ctx.actorWorkspaceId ? { workspaceId: ctx.actorWorkspaceId } : {};
      const author = ctx.principal?.by === 'agent'
        ? { kind: 'agent', sessionId: ctx.actor?.sessionId ?? '' }
        : { kind: 'human', uid: ctx.actorUid };
      const bot = await ctx.bots.create({ ...input, ...workspace }, author);
      return (await ctx.bots.overview({ botId: bot.id }))[0];
    }),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'bots.update',
    summary: 'agent:ops.bots.update.summary',
    risk: 'write',
    riskReason: 'Changing the name, emoji icon, model or effort, or narrowing the folders, only changes a bot definition. Widening what a bot can touch (adding a folder, turning send-to-others on, a backend with a stronger approval mode), turning the heartbeat on or making it more frequent (the bot then acts by itself), turning the memory auto-organize on or changing the agent that organizes it, and an AI changing a persona or image icon (its own included) are raised to guarded by riskOf',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('update', 'botId')),
      name: z.string().min(1).max(64).optional().describe(D('update', 'name')),
      icon: z.string().max(32).optional().describe(D('update', 'icon')),
      color: z.number().int().min(1).max(8).optional().describe(D('update', 'color')),
      iconImage: z.string().max(2000).nullable().optional().describe(D('update', 'iconImage')),
      persona: z.string().max(12000).optional().describe(D('update', 'persona')),
      backend: z.string().max(40).optional().describe(D('update', 'backend')),
      model: z.string().max(200).optional().describe(D('update', 'model')),
      effort: z.string().max(40).optional().describe(D('update', 'effort')),
      folders: z.array(folder).max(20).optional().describe(D('update', 'folders')),
      sendToOthers: z.boolean().optional().describe(D('update', 'sendToOthers')),
      pulse: z.object({
        on: z.boolean().optional().describe(D('update', 'pulseOn')),
        everyMin: z.number().int().min(5).max(60).optional().describe(D('update', 'pulseEveryMin')),
        backend: z.string().max(40).optional().describe(D('update', 'pulseBackend')),
        model: z.string().max(200).optional().describe(D('update', 'pulseModel')),
        channelId: z.string().max(100).optional().describe(D('update', 'pulseChannelId')),
      }).optional().describe(D('update', 'pulse')),
      memory: z.object({
        autoLearn: z.boolean().optional().describe(D('update', 'memoryAutoLearn')),
        paused: z.boolean().optional().describe(D('update', 'memoryPaused')),
        at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe(D('update', 'memoryAt')),
        backend: z.string().max(40).optional().describe(D('update', 'memoryBackend')),
      }).optional().describe(D('update', 'memory')),
      reason: z.string().max(500).optional().describe(D('update', 'reason')),
    }),
    riskOf: async (ctx, args) => {
      try {
        const plan = await ctx.bots.planUpdate(args);
        return plan.loosens || personaByAgent(ctx, plan) ? 'guarded' : 'write';
      } catch (e) { throw asOpError(ctx, e); }
    },
    confirm: async (ctx, args) => {
      try { const plan = await ctx.bots.planUpdate(args); return { before: plan.before, rows: plan.rows, loosens: plan.loosens || personaByAgent(ctx, plan) }; }
      catch (e) { throw asOpError(ctx, e); }
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['bots', 'update'], positional: ['botId'] } },
    handler: guarded(async (ctx, { reason: _reason, ...input }) => {
      const bot = await ctx.bots.update(input, ctx.principal?.by === 'agent' ? { kind: 'agent', sessionId: ctx.actor?.sessionId ?? '' } : { kind: 'human' });
      return (await ctx.bots.overview({ botId: bot.id }))[0];
    }),
  }),

  // 候補と接続先の設定は人だけが扱う
  defineOp({
    whenStopped: { human: 'wake', background: 'background', backgroundWhen: { option: 'background' } },
    id: 'bots.routing',
    summary: 'agent:ops.bots.routing.summary',
    risk: 'human-only',
    input: z.object({ botId: z.string().min(1).max(100).describe(D('routing', 'botId')) }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async (ctx, args) => ctx.bots.routingView(args)),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'bots.setRouting',
    summary: 'agent:ops.bots.setRouting.summary',
    risk: 'human-only',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('setRouting', 'botId')),
      settings: z.object({
        levels: z.array(z.object({ id: z.string(), name: z.string() })).max(10),
        tiers: z.record(z.string(), z.array(z.string()).max(20)),
        efforts: z.record(z.string(), z.record(z.string(), z.string())),
        contexts: z.record(z.string(), z.record(z.string(), z.number().int())).optional(),
      }).describe(D('setRouting', 'settings')),
      version: z.string().max(80).optional().describe(D('setRouting', 'version')),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async (ctx, args) => {
      const bot = await ctx.bots.setRouting(args, { actor: ctx.actor });
      return { ...(await ctx.bots.overview({ botId: bot.id }))[0], routingVersion: String(bot.updatedAt ?? 0) };
    }),
  }),

  // 承認モードは人だけが決める
  defineOp({
    whenStopped: 'wake',
    id: 'bots.setMode',
    summary: 'agent:ops.bots.setMode.summary',
    risk: 'human-only',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('setMode', 'botId')),
      mode: z.string().min(1).max(40).describe(D('setMode', 'mode')),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async (ctx, { botId, mode }) => {
      const bot = await ctx.bots.setMode({ botId, mode }, { kind: 'human' });
      return (await ctx.bots.overview({ botId: bot.id }))[0];
    }),
  }),

  // このホストでの動かし方。own: true は専用（初めてなら今のメインの写しから。前に専用だったなら、その時の物）、false はメインのホストと同じ。main: true でこのホストをメインにする
  defineOp({
    whenStopped: 'wake',
    id: 'bots.setHost',
    summary: 'agent:ops.bots.setHost.summary',
    risk: 'human-only',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('setHost', 'botId')),
      own: z.boolean().optional().describe(D('setHost', 'own')),
      main: z.literal(true).optional().describe(D('setHost', 'main')),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async (ctx, args) => {
      const bot = await ctx.bots.setHost(args);
      return (await ctx.bots.overview({ botId: bot.id }))[0];
    }),
  }),

  // どの接続先（＝誰の使用枠・請求）で動くかも人だけが決める。account '' = CLI のログイン。endpoint は互換の接続先（'' = 公式）。
  // bot のエージェントに登録の無い id・使えない（トークン・資格情報の無い）アカウント・登録の無い接続先は INVALID。アカウントを持てない backend の bot は '' だけ
  defineOp({
    whenStopped: 'wake',
    id: 'bots.setAccount',
    summary: 'agent:ops.bots.setAccount.summary',
    risk: 'human-only',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('setAccount', 'botId')),
      account: z.string().max(100).describe(D('setAccount', 'account')),
      endpoint: z.string().max(100).optional().describe(D('setAccount', 'endpoint')),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: guarded(async (ctx, { botId, account, endpoint }) => {
      const bot = await ctx.bots.setAccount({ botId, account, ...(endpoint !== undefined ? { endpoint } : {}) }, { kind: 'human' });
      return (await ctx.bots.overview({ botId: bot.id }))[0];
    }),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'bots.delete',
    summary: 'agent:ops.bots.delete.summary',
    risk: 'guarded',
    input: z.object({
      botId: z.string().min(1).max(100).describe(D('delete', 'botId')),
      reason: z.string().max(500).optional().describe(D('delete', 'reason')),
    }),
    confirm: async (ctx, { botId }) => {
      const bot = await ctx.bots.get({ botId });
      return { before: bot ? { id: bot.id, name: bot.name } : null, loosens: false, rows: [{ path: 'bot', before: bot ? `${bot.icon} ${bot.name}` : botId, after: null }] };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['bots', 'delete'], positional: ['botId'] } },
    handler: guarded(async (ctx, { botId }) => {
      await ctx.bots.remove({ botId }, ctx.principal?.by === 'agent' ? { kind: 'agent', sessionId: ctx.actor?.sessionId ?? '' } : { kind: 'human' });
      return { botId, deleted: true };
    }),
  }),
];
