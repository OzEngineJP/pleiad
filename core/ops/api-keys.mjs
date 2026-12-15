// apiKeys.*: 設定 › API キー（core/api-keys.mjs）の状態と、キーそのものの確認。
// キーの値は返さない（登録の名前・プロバイダー・確認の結果・使っている所の名前だけ）。
// キーを入れる・消す・割り当てる（setApiKey・deleteApiKey・setApiKeyUse・resolveApiKeyGuide）は human-only の WS コマンド（秘密の値）で、ここには出さない。
// 本体はサーバーが ctx.apiKeys で渡す（core/server.mjs）。
import { z } from 'zod';
import { defineOp, OpError } from './registry.mjs';
import { ApiKeyError } from '../api-keys.mjs';

const loose = z.record(z.string(), z.unknown());
const mapped = async (fn) => {
  try { return await fn(); }
  catch (e) { throw e instanceof ApiKeyError ? new OpError(e.code, e.message) : e; }
};

/** AI（会話のターン）の呼び出しだけ、組織ワークスペースの絞りを受け取る。画面の呼び出しは絞らない */
const onlyOf = async (ctx) => (ctx.principal?.by === 'agent' ? (await ctx.sharedSecretsOnly?.(ctx.actor?.sessionId)) ?? null : null);

/**
 * 組織ワークスペースの会話のターン（共有ホスト）には、そのワークスペースに登録した項目だけを見せる（only は登録した秘密情報の id の集まり。null なら絞らない）。
 * 登録外のキーの名前・使っている所、仮想キー（Pleiad Plus）と Plus の状態、割り当ての案内は返さない。
 */
export function narrowApiKeyList(list, only) {
  if (!only) return list;
  const keys = (list.keys ?? []).filter((k) => only.has(k.id));
  return {
    ...list,
    keys,
    uses: Object.fromEntries(Object.entries(list.uses ?? {}).map(([use, id]) => [use, id && only.has(id) ? id : null])),
    guide: null,
    virtual: [],
    plus: undefined,
  };
}

export const apiKeyOps = [
  // 設定 › API キーの画面と、AI が「どのキーがあり、どこで使っているか」を見るための読み取り
  defineOp({
    whenStopped: 'unavailable',
    id: 'apiKeys.list',
    summary: 'agent:ops.apiKeys.list.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({
      migration: loose,
      storage: z.object({ encrypted: z.boolean(), backend: z.string().optional(), reason: z.string().optional(), cause: z.string().optional() }).nullable(),
      keys: z.array(loose),
      uses: z.record(z.string(), z.string().nullable()),
      guide: loose.nullable(),
      virtual: z.array(loose).optional(),
      /** Pleiad Plus の状態（キーを含まない。設定 › コンピューターの操作が Plus の行を描く。core/server.mjs の plusKeyInfo） */
      plus: loose.optional(),
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['apikeys', 'list'] } },
    handler: (ctx) => mapped(async () => narrowApiKeyList(await ctx.apiKeys.list(), await onlyOf(ctx))),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'apiKeys.check',
    summary: 'agent:ops.apiKeys.check.summary',
    risk: 'write',
    riskReason: 'Sends the saved key only to its own provider (OpenRouter GET /key; keys of other providers are checked through their endpoint instead) to see whether it is accepted, and records the result. Nothing is entered, no feature starts sending, and it costs nothing; a human pressing "check" does the same',
    input: z.object({ id: z.string().min(1).max(40).describe('agent:ops.apiKeys.check.id') }),
    output: z.object({ id: z.string(), ok: z.boolean().nullable(), code: z.string().optional(), at: z.string().optional() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['apikeys', 'check'], positional: ['id'] } },
    handler: (ctx, { id }) => mapped(async () => {
      // 組織ワークスペースの会話は、登録した項目のキーだけ確かめられる（登録外は無いものとして断る）
      const only = await onlyOf(ctx);
      if (only && !only.has(id)) throw new ApiKeyError('NOT_FOUND');
      return ctx.apiKeys.check(id);
    }),
  }),
];
