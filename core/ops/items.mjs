// items.*: 中継側の正本（relay/items/contract.mjs の Place）を、このホストにつながっている画面から読み書きする口。
// PC の中の置き場には HTTP の口が無いので、画面はこの操作で同じ口を使う。本体は `ctx.items`（下の createItemViews。/ws の接続ごと）。
// 変化の合図は一覧の行と同じで、rows.watch を頼んだ接続へ送る。AI には出さない（bot の記憶を持ち主の区切りごと読めるため）。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { OpError, defineOp } from './registry.mjs';
import { ItemError, LIMITS, parseRead, parseWrite } from '../../relay/items/contract.mjs';

/**
 * つながっている画面に、置き場を見せる。どのワークスペースの置き場を開くかは、呼び出しごとに決まる。
 * @param {object} o
 * @param {(workspaceId: string|null) => { place: import('../../relay/items/contract.mjs').Place,
 *   scope: import('../../relay/items/contract.mjs').Scope, viewer: import('../../relay/items/contract.mjs').Viewer } | null} o.open
 *   そのワークスペースの置き場と、区切りと、読み書きする人。置き場が無ければ null
 */
export function createItemViews({ open }) {
  const watched = new WeakMap(); // 接続 → { workspaceId, stop: Promise<やめる> }

  function release(connection) {
    const held = watched.get(connection);
    if (!held) return;
    watched.delete(connection);
    void held.stop.then(stop => stop());
  }

  return {
    release,
    /**
     * 接続の口。
     * @param {object} connection 接続の印
     * @param {() => void} notify 変化の合図を送る
     */
    for: (connection, notify) => ({
      view(workspaceId) {
        const at = open(workspaceId);
        const need = () => { if (!at) throw new ItemError('NO_STORAGE'); return at; };
        return {
          async read(query) {
            const { place, scope, viewer } = need();
            return place.read(scope, viewer, parseRead(query));
          },
          async write(items) {
            const { place, scope, viewer } = need();
            return place.write(scope, viewer, parseWrite({ items }, scope));
          },
          async watch(on) {
            if (!on || !at) return release(connection);
            if (watched.get(connection)?.workspaceId === workspaceId) return;
            release(connection);
            const stop = at.place.watch(at.scope, at.viewer, notify);
            watched.set(connection, { workspaceId, stop });
            await stop;
          },
        };
      },
    }),
  };
}

const D = (id, key) => `agent:ops.items.${id}.${key}`;
const surfaces = { ui: true, mcp: false, cli: false };
const number = z.number().int().nonnegative();
const mark = { kind: z.string(), id: z.string(), rev: number };
const marks = z.array(z.object(mark));

/** 置き場の断り（ItemError）は、code をそのまま画面へ返す。文には欄の名前だけが入る */
async function call(ctx, fn) {
  if (!ctx.items) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'items' }));
  try {
    return await fn(ctx.items.view(ctx.actorWorkspaceId ?? null));
  } catch (error) {
    if (error instanceof ItemError) throw new OpError(error.code, error.message);
    throw error;
  }
}

export const itemOps = [
  defineOp({
    whenStopped: 'background',
    id: 'items.read', summary: D('read', 'summary'), risk: 'read',
    input: z.object({
      kinds: z.array(z.string()).nullable().default(null).describe(D('read', 'kinds')),
      epoch: z.string().nullable().default(null).describe(D('read', 'epoch')),
      since: number.default(0).describe(D('read', 'since')),
      limit: number.min(1).max(LIMITS.readMax).default(LIMITS.readDefault).describe(D('read', 'limit')),
    }),
    output: z.union([
      z.object({ reset: z.literal(true) }),
      z.object({ epoch: z.string(), seq: number, items: z.array(z.object({ ...mark, data: z.record(z.string(), z.unknown()) })), removed: marks, more: z.boolean() }),
    ]),
    surfaces,
    handler: (ctx, query) => call(ctx, view => view.read(query)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'items.write', summary: D('write', 'summary'), risk: 'write',
    riskReason: 'The person edits their own channels, bots, memory, headings, routines and bot ToDos from the screen. All or nothing, and a write on a stale version is refused.',
    input: z.object({ items: z.array(z.unknown()).min(1).max(LIMITS.writeItems).describe(D('write', 'items')) }),
    output: z.union([z.object({ seq: number, revs: z.array(number) }), z.object({ conflicts: marks })]),
    surfaces,
    handler: (ctx, { items }) => call(ctx, view => view.write(items)),
  }),
];
