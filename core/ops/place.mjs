// place.*: 個人のデータの保存先（この PC・自分のサーバー・Pleiad Plus）の状態と、移行・追加・まとめる・戻す。
// 本体は `ctx.place`（core/place/move.mjs。ホストごと）。ほかの PC の行は、画面がその PC の同じ操作に聞いて足す。
// 返り値はどれも同じ形の今の状態。移行は終わりを待たずに返り、進み具合は出来事 placeChanged の後に place.status で読む。
import { z } from 'zod';
import { OpError, defineOp } from './registry.mjs';
import { run } from './redact.mjs';
import { agentT } from '../i18n.mjs';
import { ItemError } from '../../relay/items/contract.mjs';

const D = (id, key) => `agent:ops.place.${id}.${key}`;
const surfaces = { ui: true, mcp: false, cli: false };

const count = z.number().int().nonnegative();
const kind = z.enum(['this-pc', 'server', 'plus']);
const place = z.object({ kind, name: z.string() });
const stored = place.extend({ contents: z.object({ sessions: count, channels: count, bots: count, pages: count, memories: count.optional() }) });
const target = z.enum(['plus', 'server']);
const notice = z.enum(['split', 'left']);

/** web/ui/data-location/model.ts の DataLocationState のうち、このホストが知っている欄 */
export const placeState = z.object({
  /** id は保存先の名前（plus:<uid>・server:<中継の URL>・pc…）。まだ選んでいない（ログインの画面）なら null */
  current: stored.extend({ id: z.string().nullable(), link: z.enum(['ok', 'checking', 'down']), activeBots: count, cloudSessions: count, otherHostSessions: count.nullable() }),
  left: z.array(stored.extend({ id: z.string(), online: z.boolean(), stoppedBots: count })),
  serverId: z.string().nullable().optional(), checkServer: z.boolean().optional(), outdated: z.boolean().optional(),
  unreadable: z.array(target).optional(),
  split: target.nullable(),
  ask: target.nullable(),
  restore: stored.shape.contents.nullable(),
  move: z.object({
    kind: z.enum(['move', 'add', 'merge', 'restore']), from: place, to: place, status: z.enum(['running', 'failed', 'done']),
    startedOn: z.string().optional(), failure: z.enum(['unreachable', 'other']).optional(),
    renamedBots: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  }).nullable(),
  previous: stored.extend({ whole: z.boolean() }).nullable(),
  dismissed: z.array(notice),
  /** 今入っている組織ごとに、このホストにあった物をもう Plus へ移したか。left は、受け取られずにこの PC に残っている物の数（種類 → 件数） */
  teams: z.array(z.object({ workspaceId: z.string(), moved: z.boolean(), left: z.record(z.string(), count) })),
});

/** 個人のデータは持ち主だけの物。共有しているホストのほかの人には、あることも見せない */
const ask = (ctx, fn) => run(ctx, () => {
  if (ctx.actorUid || !ctx.place) throw new OpError('HOST_OWNER_ONLY', agentT(ctx.locale, 'ops.errors.HOST_OWNER_ONLY', { id: ctx.op?.id ?? 'place' }));
  return fn(ctx.place);
});

const write = (id, riskReason, input, handler) => defineOp({
  whenStopped: 'unavailable', id: `place.${id}`, summary: D(id, 'summary'), risk: 'write', riskReason, input: z.object(input), output: placeState, surfaces,
  handler: (ctx, args) => ask(ctx, data => handler(data, args, ctx)),
});

// 固定の状態は毎回返す。保存先・組織・名前が変わった bot の合計を 1 ページ分に収める。
function page(state, { limit = 100, offset = 0 }) {
  let size = 0;
  function take(rows) {
    const start = offset - size;
    size += rows.length;
    return rows.slice(Math.max(0, start), Math.max(0, start + limit));
  }
  const left = take(state.left), teams = take(state.teams);
  const move = state.move?.renamedBots ? { ...state.move, renamedBots: take(state.move.renamedBots) } : state.move;
  return { ...state, left, teams, move, nextOffset: size > offset + limit ? offset + limit : null };
}

export const placeOps = [
  defineOp({
    whenStopped: 'unavailable', id: 'place.status', summary: D('status', 'summary'), risk: 'read', surfaces,
    input: z.object({
      limit: z.number().int().min(1).max(100).optional().describe(D('status', 'limit')),
      offset: count.optional().describe(D('status', 'offset')),
    }),
    output: placeState.extend({ nextOffset: count.nullable() }),
    handler: (ctx, args = {}) => ask(ctx, async data => page(await data.status(), args)),
  }),
  write('start', 'Copies the personal data to another place and switches to it after checking the copy. The old place keeps its data.', {
    kind: z.enum(['move', 'add', 'merge', 'restore']).describe(D('start', 'kind')),
    from: z.string().min(1).describe(D('start', 'from')),
    peer: z.object({ uid: z.string().nullable(), dest: z.string(), source: z.string() }).optional().describe(D('start', 'peer')),
    to: kind.describe(D('start', 'to')),
  }, (data, request) => data.start(request)),
  write('retry', 'Runs the failed move again.', {}, data => data.retry()),
  write('closeMove', 'Closes the result of a finished or failed move. No data changes.', {}, data => data.closeMove()),
  write('cancelMove', 'Lets the current place be changed again when the host that started a move does not come back. Nothing is deleted.', {}, data => data.cancelMove()),
  write('decline', 'Records that the person chose not to move now, so the question is not asked again. No data moves.', { merge: z.boolean().optional().describe(D('decline', 'merge')) }, (data, args) => data.decline(args)),
  write('startHere', 'Opens a new personal data store on this PC. The other places keep their data.', {}, data => data.startHere()),
  write('removeLeft', 'Takes a place that can no longer be reached off the list. The data there is not touched.', {
    id: z.string().min(1).describe(D('removeLeft', 'id')),
  }, (data, { id }) => data.removeLeft(id)),
  write('deletePrevious', 'Deletes the copy left in the previous place after a move. The current place is not touched.', {}, async (data, _args, ctx) => {
    try { return await data.deletePrevious(); } catch (error) {
      if (!(error instanceof ItemError)) throw error;
      throw new OpError(error.code, agentT(ctx.locale, 'ops.errors.PLACE_NOT_DELETED'));
    }
  }),
  write('dismiss', 'Hides one notice on this host. No data changes.', { notice: notice.describe(D('dismiss', 'notice')) }, (data, args) => data.dismiss(args.notice)),
];
