// agents.*: 選べるもの（エージェント・モデル・承認モードの一覧・思考の強さ・ログインの状態）を読む操作。
// 画面の WS コマンド（backends・models・modes・efforts・authStatus）の中身。変える側は sessions.setTurnSettings・settings.set で、ここで変えるのは実行ファイルの更新（updateCli）だけ。
// 返り値は AI が読める形（配列。一覧は limit / cursor。ログインはメールアドレスなどを返さない）。画面（人）には uiHandler で、画面が読む従来の形を返す。
// 本体はサーバーが ctx.agents で渡す（core/server.mjs の opsAgents）。
import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { clipText, fromHost, pageOf, PAGE_MAX } from './host.mjs';

const D = (id, key) => `agent:ops.agents.${id}.${key}`;
const backend = (id) => z.string().max(40).optional().describe(D(id, 'backend'));
const cwd = (id) => z.string().max(8192).optional().describe(D(id, 'cwd'));

/** 語彙の 1 行（id と、人が読む名前・注）。モデル・承認モード・思考の強さに共通 */
const choice = z.object({ id: z.string(), label: z.string(), note: z.string().optional(), resolvesTo: z.string().optional() });
const choiceOf = ctx => ([id, v]) => ({ id, label: String(v?.label ?? id), ...(v?.note ? { note: clipText(ctx, v.note, 200).text } : {}), ...(v?.resolvesTo ? { resolvesTo: String(v.resolvesTo) } : {}) });

export const agentOps = [
  defineOp({
    // 止まっているクラウドは、Pleiad エージェント 1 つだけの一覧を返す（web/stopped-cloud-read.mjs。クラウドが選べるのはこれだけ。起こしたら本物の答えで置き換わる）。
    // モデル・承認モード・思考の強さは、ホストに聞かないと分からないので unavailable のまま
    whenStopped: 'read',
    paging: { fixed: 'Supported backend implementations' },
    id: 'agents.list',
    summary: 'agent:ops.agents.list.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({ agents: z.array(z.object({ id: z.string(), label: z.string(), description: z.string(), features: z.array(z.string()) })) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'list'] } },
    legacyCommand: 'backends',
    handler: async (ctx) => ({ agents: (await fromHost(() => ctx.agents.list())).map((a) => ({ id: a.id, label: a.label, description: clipText(ctx, a.description, 200).text,
      // compact は 'prompt'（Pleiad が /compact を発言として送る）も対応。ほかの印は true だけを「できること」に出す
      features: Object.entries(a.capabilities ?? {}).filter(([, on]) => on === true || on === 'prompt').map(([name]) => name) })) }),
    uiHandler: (ctx) => fromHost(() => ctx.agents.list()),
  }),

  defineOp({
    whenStopped: 'unavailable',
    id: 'agents.models',
    summary: 'agent:ops.agents.models.summary',
    risk: 'read',
    input: z.object({
      backend: backend('models'), cwd: cwd('models'), account: z.string().max(40).optional().describe(D('models', 'account')),
      limit: z.number().int().min(1).max(PAGE_MAX).optional().describe(D('models', 'limit')),
      cursor: z.string().max(400).optional().describe(D('models', 'cursor')),
    }),
    output: z.object({ backend: z.string(), total: z.number().int(), models: z.array(choice), next: z.string().nullable() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'models'] } },
    legacyCommand: 'models',
    handler: async (ctx, { backend: id, cwd: dir, account, ...page }) => {
      const got = await fromHost(() => ctx.agents.models(id, dir, account));
      const { total, items, next } = pageOf(ctx, Object.entries(got.models).map(choiceOf(ctx)), page);
      return { backend: got.backend, total, models: items, next };
    },
    uiHandler: async (ctx, { backend: id, cwd: dir, account }) => (await fromHost(() => ctx.agents.models(id, dir, account))).models,
  }),

  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Available permission modes for a backend' },
    id: 'agents.modes',
    summary: 'agent:ops.agents.modes.summary',
    risk: 'read',
    input: z.object({ backend: backend('modes') }),
    output: z.object({ backend: z.string(), modes: z.array(choice) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'modes'] } },
    legacyCommand: 'modes',
    handler: async (ctx, { backend: id }) => {
      const got = await fromHost(() => ctx.agents.modes(id));
      return { backend: got.backend, modes: Object.entries(got.modes).map(choiceOf(ctx)) };
    },
    uiHandler: async (ctx, { backend: id }) => (await fromHost(() => ctx.agents.modes(id))).modes,
  }),

  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Supported effort levels for a model' },
    id: 'agents.efforts',
    summary: 'agent:ops.agents.efforts.summary',
    risk: 'read',
    input: z.object({ backend: backend('efforts'), model: z.string().max(200).optional().describe(D('efforts', 'model')), cwd: cwd('efforts'),
      endpoint: z.string().max(200).optional().describe(D('efforts', 'endpoint')),
      account: z.string().max(40).optional().describe(D('efforts', 'account')) }),
    output: z.object({ backend: z.string(), efforts: z.array(choice) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'efforts'] } },
    legacyCommand: 'efforts',
    handler: async (ctx, args) => {
      const got = await fromHost(() => ctx.agents.efforts(args));
      return { backend: got.backend, efforts: Object.entries(got.efforts).map(choiceOf(ctx)) };
    },
    uiHandler: async (ctx, args) => (await fromHost(() => ctx.agents.efforts(args))).efforts,
  }),

  // ログインしているかだけ。メールアドレス・トークン・資格情報は返さない（ログイン・ログアウトは画面だけ）
  defineOp({
    whenStopped: 'background',
    id: 'agents.authStatus',
    summary: 'agent:ops.agents.authStatus.summary',
    risk: 'read',
    input: z.object({ backend: backend('authStatus'), probe: z.boolean().optional().describe('agent:ops.agents.authStatus.probe') }),
    output: z.object({ backend: z.string(), supported: z.boolean(), installed: z.boolean().optional(), loggedIn: z.boolean().optional(), pending: z.boolean().optional(), unconfirmed: z.boolean().optional(),
      // Claude だけ: Agent SDK を取り終えているか（配布物は SDK を持たず、人が設定で取得を押す）
      sdkReady: z.boolean().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'auth'] } },
    legacyCommand: 'authStatus',
    handler: async (ctx, { backend: id, probe }) => {
      const got = await fromHost(() => ctx.agents.authStatus(id, probe === true && ctx.principal?.by === 'human'));
      const s = got.status;
      return { backend: got.backend, supported: s.supported === true, ...(typeof s.installed === 'boolean' ? { installed: s.installed } : {}),
        ...(typeof s.loggedIn === 'boolean' ? { loggedIn: s.loggedIn } : {}), ...(s.pending === true ? { pending: true } : {}), ...(s.unconfirmed === true ? { unconfirmed: true } : {}),
        ...(typeof s.sdk?.ready === 'boolean' ? { sdkReady: s.sdk.ready } : {}) };
    },
    uiHandler: async (ctx, { backend: id, probe }) => (await fromHost(() => ctx.agents.authStatus(id, probe === true))).status,
  }),

  // 今使っている実行ファイルの更新（設定の版の行の［更新］）。渡せるのはエージェントの id だけで、コマンド・パス・引数は受け取らない
  defineOp({
    whenStopped: 'unavailable',
    id: 'agents.updateCli',
    summary: 'agent:ops.agents.updateCli.summary',
    // エージェントとして動く実行ファイルが入れ替わる（実行ファイルを選ぶ設定 claudeCliPath・codexCliPath と同じ強さ）
    risk: 'guarded',
    input: z.object({ backend: z.string().min(1).max(40).describe(D('updateCli', 'backend')) }),
    output: z.object({ backend: z.string(), version: z.string().nullable(), newerVersion: z.string().nullable(), state: z.enum(['done', 'running', 'denied', 'failed', 'manual', 'ready']) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['agents', 'update'], positional: ['backend'] } },
    legacyCommand: 'cliUpdate',
    confirm: (_ctx, { backend: id }) => ({ note: id, before: null }),
    handler: async (ctx, { backend: id }) => {
      const status = await fromHost(() => ctx.agents.updateCli(id));
      return { backend: id, version: status?.effective?.version ?? null, newerVersion: status?.newerVersion ?? null, state: status?.update?.state ?? 'done' };
    },
    uiHandler: (ctx, { backend: id }) => fromHost(() => ctx.agents.updateCli(id)),
  }),
];
