// rows.*: 一覧の行（relay/rows/contract.mjs の Place の読む側）を、このホストにつながっている画面へ返す。
// 保存先に無い行（チームの行・保存先の無い中継のホストの行）を、画面が保存先と同じ形で読むための口。
// 本体は `ctx.rows`（core/rows/views.mjs。/ws の接続ごと）。どのチャンネルのスレッドを見せるかは channels.threads と同じ判定で決める。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { OpError, defineOp } from './registry.mjs';
import { channelFilter, viewerUid } from './channels.mjs';
import { LIMITS } from '../../relay/rows/contract.mjs';

const D = (id, key) => `agent:ops.rows.${id}.${key}`;
const surfaces = { ui: true, mcp: false, cli: false };
const id = z.string().min(1).max(LIMITS.id);
const time = z.number().int().nonnegative();
const rows = z.array(z.unknown());
const hosts = z.array(z.object({ hostId: z.string(), online: z.boolean(), seenAt: z.number().nullable() }));
const cursor = z.tuple([time, id, id]);

function view(ctx) {
  if (!ctx.rows) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'rows' }));
  return ctx.rows.view({ workspaceId: ctx.actorWorkspaceId ?? null, uid: viewerUid(ctx) ?? null, visible: channelFilter(ctx) });
}

export const rowOps = [
  defineOp({
    whenStopped: 'read',
    id: 'rows.list', summary: D('list', 'summary'), risk: 'read',
    input: z.object({
      cursor: cursor.nullable().default(null).describe(D('list', 'cursor')),
      limit: z.number().int().min(1).max(LIMITS.listMax).default(LIMITS.listDefault).describe(D('list', 'limit')),
    }),
    output: z.object({ epoch: z.string(), seq: time, rows, next: cursor.nullable(), olderThan: z.number().nullable(), hosts }),
    surfaces,
    handler: (ctx, query) => view(ctx).list(query),
  }),
  defineOp({
    whenStopped: 'background',
    id: 'rows.changes', summary: D('changes', 'summary'), risk: 'read',
    input: z.object({ epoch: id.describe(D('changes', 'epoch')), since: time.describe(D('changes', 'since')) }),
    output: z.union([
      z.object({ reset: z.literal(true), hosts }),
      z.object({ epoch: z.string(), seq: time, rows, removed: z.array(z.object({ hostId: z.string(), id: z.string() })), hosts }),
    ]),
    surfaces,
    handler: (ctx, query) => view(ctx).changes(query),
  }),
  defineOp({
    whenStopped: 'background',
    id: 'rows.read', summary: D('read', 'summary'), risk: 'write',
    riskReason: 'Moves the read position of the rows the person sees forward. Nothing else changes.',
    input: z.object({ reads: z.array(z.object({ hostId: id, id, readAt: time })).max(LIMITS.readRows).describe(D('read', 'reads')) }),
    output: z.object({}),
    surfaces,
    handler: async (ctx, { reads }) => { await view(ctx).read(reads); return {}; },
  }),
  defineOp({
    whenStopped: 'background',
    id: 'rows.watch', summary: D('watch', 'summary'), risk: 'read',
    input: z.object({ on: z.boolean().describe(D('watch', 'on')) }),
    output: z.object({}),
    surfaces,
    // 正本（core/ops/items.mjs）の変化も同じ合図で知らせる
    handler: async (ctx, { on }) => { await view(ctx).watch(on); await ctx.items?.view(ctx.actorWorkspaceId ?? null).watch(on); return {}; },
  }),
];
