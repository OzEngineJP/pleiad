// plus.*: Pleiad Plus の状態。ログイン・ログアウトは human-only の WS コマンド（plusLogin・plusLoginCancel・plusLogout）で、ここには無い。
// agent にはアカウントを名指しする欄（uid・account.uid・account.email）を伏せる。トークン・apiKey はどの口にも出さない。
// Plus の行を混ぜて返すほかの操作（delegation.routing の plus）も plusIdentityShown を通す。
import { z } from 'zod';
import { defineOp, MASK } from './registry.mjs';
import { byAgent, run } from './redact.mjs';

const loose = z.record(z.string(), z.unknown());

const IDENTITY = ['uid', 'email'];
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** 名指しする欄のうち、値のある文字列だけを伏せる（null は「無い」のまま残す） */
const maskIdentity = (v) => (record(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, IDENTITY.includes(k) && typeof x === 'string' && x !== '' ? MASK : x])) : v);

/**
 * agent に見せる Plus の状態・Plus の行: その段と account の段の uid・email を伏せる。人（画面）には今のまま返す。
 * 状態（core/plus/session.mjs の statusShape）は上の段にも uid を持つので、account だけでは足りない
 */
export function plusIdentityShown(ctx, status) {
  if (!byAgent(ctx) || !record(status)) return status;
  const out = maskIdentity(status);
  return record(out.account) ? { ...out, account: maskIdentity(out.account) } : out;
}

export const plusOps = [
  defineOp({
    whenStopped: 'background',
    id: 'plus.status', summary: 'agent:ops.plus.status.summary', risk: 'read',
    input: z.object({ refresh: z.boolean().optional().describe('agent:ops.plus.status.refresh') }),
    output: z.object({ available: z.boolean(), signedIn: z.boolean(), account: loose.nullable() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['plus', 'status'] } },
    legacyCommand: 'plusStatus',
    handler: (ctx, { refresh } = {}) => run(ctx, async () => plusIdentityShown(ctx,(await ctx.plus?.status?.({ refresh: refresh === true })) ?? { available: false, signedIn: false, account: null })),
  }),
  // 止まったクラウドの読み取りの中継（Plus の stopped-read へ GET するだけ。起こさない）。read なので更新・再起動をふさがない
  defineOp({
    whenStopped: 'background',
    id: 'plus.cloudStoppedRead', summary: 'agent:ops.plus.cloudStoppedRead.summary', risk: 'read',
    input: z.object({
      tenantId: z.string().nullable().optional().describe('agent:ops.plus.cloudStoppedRead.tenantId'),
      hostId: z.string().nullable().optional().describe('agent:ops.plus.cloudStoppedRead.hostId'),
      kind: z.enum(['lists', 'chat', 'channel', 'people']).describe('agent:ops.plus.cloudStoppedRead.kind'),
      params: loose.optional().describe('agent:ops.plus.cloudStoppedRead.params'),
    }),
    output: loose,
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'plusCloudStoppedRead',
    handler: (ctx, input) => run(ctx, () => ctx.plus.cloudStoppedRead(input)),
  }),
  // 同期。状態は plusSyncStatus 出来事で全接続へ。内容・論理名・鍵はどの口にも出さない
  defineOp({
    whenStopped: 'unavailable',
    id: 'plus.syncStatus', summary: 'agent:ops.plus.syncStatus.summary', risk: 'read',
    input: z.object({}),
    output: z.object({ state: z.string() }).passthrough(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['plus', 'sync'] } },
    handler: (ctx) => run(ctx, async () => (await ctx.plus?.syncStatus?.()) ?? { state: 'off' }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncSetEnabled', summary: 'agent:ops.plus.syncSetEnabled.summary', risk: 'write',
    riskReason: 'Changes the account-level sync flag on the server for every PC on the account; only the settings screen on the host PC can call it (not on MCP or the CLI)',
    input: z.object({ enabled: z.boolean().describe('agent:ops.plus.syncSetEnabled.enabled') }),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx, { enabled }) => run(ctx, () => ctx.plus.syncSetEnabled(enabled)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncNow', summary: 'agent:ops.plus.syncNow.summary', risk: 'write',
    riskReason: 'Runs one sync round against the server; only the settings screen calls it (not on MCP or the CLI)',
    input: z.object({}),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx) => run(ctx, () => ctx.plus.syncNow()),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.hostReregister', summary: 'agent:ops.plus.hostReregister.summary', risk: 'write',
    riskReason: 'Registers this PC on the Plus account again after the user removed it; only the settings screen on the host PC can call it (not on MCP or the CLI)',
    input: z.object({}),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx) => run(ctx, async () => { await ctx.plus.hostReregister(); return { ok: true }; }),
  }),
  // 同期の鍵の受け渡し。許可する・始め直しに加わる・止めるは、その PC の前の人だけ
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncApprove', summary: 'agent:ops.plus.syncApprove.summary', risk: 'write',
    riskReason: 'Hands the account sync key to another PC after the person compared the confirmation code; only the host PC\'s settings screen can call it (not on MCP or the CLI)',
    input: z.object({
      hostId: z.string().min(1).max(64).describe('agent:ops.plus.syncApprove.hostId'),
      code: z.string().regex(/^\d{6}$/).describe('agent:ops.plus.syncApprove.code'),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx, { hostId, code }) => run(ctx, () => ctx.plus.syncApprove(hostId, code)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncDeny', summary: 'agent:ops.plus.syncDeny.summary', risk: 'write',
    riskReason: 'Refuses a PC that asked for the sync key; only the host PC\'s settings screen can call it (not on MCP or the CLI)',
    input: z.object({ hostId: z.string().min(1).max(64).describe('agent:ops.plus.syncApprove.hostId') }),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx, { hostId }) => run(ctx, () => ctx.plus.syncDeny(hostId)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncAcceptRestart', summary: 'agent:ops.plus.syncAcceptRestart.summary', risk: 'write',
    riskReason: 'Joins sync that another PC restarted (its previous key cannot vouch for the new one), through the approval window; only the host PC\'s settings screen can call it (not on MCP or the CLI)',
    input: z.object({ keyId: z.string().min(1).max(128).describe('agent:ops.plus.syncAcceptRestart.keyId') }),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx, { keyId }) => run(ctx, () => ctx.plus.syncAcceptRestart(keyId)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'plus.syncRecoveryStop', summary: 'agent:ops.plus.syncRecoveryStop.summary', risk: 'write',
    riskReason: 'Stops another PC\'s sync restart with a signature from the current sync key; only the host PC\'s settings screen can call it (not on MCP or the CLI)',
    input: z.object({}),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    handler: (ctx) => run(ctx, () => ctx.plus.syncRecoveryStop()),
  }),
];
