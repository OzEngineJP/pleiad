// call.*: チャンネルの通話（C1）の部屋と合図（core/call/、docs/specs/host.md「チャンネルの通話」）。
// 画面（人）が /ws の invoke で呼ぶだけ。合図は呼んだ接続に結び付くので、MCP・CLI には出さない（ctx.call が無い呼び出しは CALL_NEEDS_CONNECTION）。
// 入れるのはチャンネルの people（無ければホストのオーナー）だけ。DM には通話を置かない。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { channelPeople, channelWorkspaceId } from '../channels/types.mjs';
import { ChannelError } from '../channels/service.mjs';
import { CallError } from '../call/room.mjs';
import { CANDIDATE_MAX, MID_MAX, SDP_MAX, UFRAG_MAX } from '../call/signal.mjs';
import { defineOp, OpError } from './registry.mjs';

const D = (id, key) => `agent:ops.call.${id}.${key}`;
const channelId = (id) => z.string().min(1).max(200).describe(D(id, 'channelId'));
const media = (id) => z.object({
  audio: z.boolean().optional(),
  camera: z.boolean().optional(),
  screen: z.boolean().optional(),
}).strict().optional().describe(D(id, 'media'));
const SURFACES = { ui: true, mcp: false, cli: false };
const WHY = 'Only the screen that is in the call calls it over its own /ws connection (not on MCP or the CLI). It changes the in-memory call room of a channel the caller is a person of and relays the signal to the named connection only; nothing is written to disk and no conversation, setting or bot is touched';

const fail = (ctx, code, params = {}, extra) => new OpError(code, agentT(ctx.locale, `ops.errors.${code}`, params), extra);

/** 合図を運ぶ接続（server.mjs の /ws の invoke だけが渡す） */
function connection(ctx) {
  const call = ctx.call;
  if (!call?.rooms || typeof call.connectionId !== 'string') throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: ctx.op?.id ?? 'call' });
  return call;
}

/** 部屋の CallError を辞書の文つきの OpError に */
function run(ctx, fn) {
  try { return fn(); }
  catch (err) {
    if (err instanceof CallError) throw fail(ctx, err.code, err.params, err.params?.reason ? { reason: err.params.reason } : undefined);
    throw err;
  }
}

/**
 * 呼んだ人がそのチャンネルの通話に入ってよいか。よければ { channelId（正規の id）, uid } を返す。
 * 人はメンバーの画面なら ctx.actorUid、オーナーの画面ならホストのオーナーの uid（Plus でなければ null）
 */
export async function admit(ctx, id) {
  let channel;
  try { channel = await ctx.channels.get({ channelId: id }); }
  catch (err) {
    if (err instanceof ChannelError) throw fail(ctx, err.code, err.params);
    throw err;
  }
  if (!channel || channel.kind === 'dm') throw fail(ctx, 'CALL_NOT_MEMBER', { id });
  const ownerUid = ctx.ownerUid?.() ?? null;
  const uid = typeof ctx.actorUid === 'string' && ctx.actorUid ? ctx.actorUid : ownerUid;
  if (!channelPeople(channel, ownerUid).some((p) => (p.uid ?? null) === (uid ?? null))) throw fail(ctx, 'CALL_NOT_MEMBER', { id });
  return { channelId: channel.id, uid, workspaceId: channelWorkspaceId(channel) };
}

/**
 * TURN の鍵（core/plus/turn.mjs。{ iceServers, expiresAt }）。取れない・配る口が無いときは null（直につなぐだけ）。
 * 鍵はチャンネルのワークスペースのもの。部屋を持つホストが取り、画面は Plus を呼ばない
 */
const turnOf = (call) => call.turn ?? null;

/**
 * 合図で運ぶ形 { expiresAt, servers: [{ urls, user?, pass? }] }。画面が RTCIceServer の username・credential に戻す（web/call/engine.mjs）。
 * ops の返りの伏せ字（registry の maskOutput は credential という名前の欄を伏せる）に当たらない名前で運ぶ。
 * 1 時間で切れる通話のためだけの鍵で、呼べるのは通話に入る画面だけ（SURFACES。MCP・CLI には出さない）。操作の記録（audit）には返りを書かない
 */
const wire = (ice) => (ice ? {
  expiresAt: ice.expiresAt,
  servers: ice.iceServers.map((s) => ({ urls: s.urls, ...(s.username ? { user: s.username } : {}), ...(s.credential ? { pass: s.credential } : {}) })),
} : null);

export const callOps = [
  defineOp({
    id: 'call.join',
    summary: 'agent:ops.call.join.summary',
    risk: 'write',
    riskReason: WHY,
    input: z.object({ channelId: channelId('join'), media: media('join') }),
    surfaces: SURFACES,
    handler: async (ctx, args) => {
      const call = connection(ctx);
      const { channelId: id, uid, workspaceId } = await admit(ctx, args.channelId);
      // 鍵は入る前に取る（入った後に待つと、ほかの人の offer が鍵より先に届く）。待つのは TURN_WAIT_MS まで
      const ice = await turnOf(call)?.get(workspaceId).catch(() => null) ?? null;
      const joined = run(ctx, () => call.rooms.join({ channelId: id, connId: call.connectionId, uid, media: args.media }));
      return { ...joined, hostInstance: call.hostInstance ?? null, ice: wire(ice) };
    },
  }),
  defineOp({
    id: 'call.leave',
    summary: 'agent:ops.call.leave.summary',
    risk: 'write',
    riskReason: WHY,
    input: z.object({ channelId: channelId('leave') }),
    surfaces: SURFACES,
    // 出るのは確かめない（people から外れた人も、消えたチャンネルの部屋も出られる）
    handler: (ctx, args) => {
      const call = connection(ctx);
      return call.rooms.leave({ channelId: args.channelId, connId: call.connectionId });
    },
  }),
  defineOp({
    id: 'call.state',
    summary: 'agent:ops.call.state.summary',
    risk: 'write',
    riskReason: WHY,
    input: z.object({
      channelId: channelId('state'), media: media('state'),
      iceExpiresAt: z.string().max(64).nullable().optional().describe(D('state', 'iceExpiresAt')),
    }),
    surfaces: SURFACES,
    // 2 秒ごとの席の延長も兼ねる。延ばすたびに入ってよいかを見直し、people から外れた人はその場で外す。
    // TURN の鍵は、持っているもの（iceExpiresAt）と違う鍵があるときだけ ice に載せる（取り直した後・入るときに間に合わなかったとき）
    handler: async (ctx, args) => {
      const call = connection(ctx);
      let workspaceId;
      try { ({ workspaceId } = await admit(ctx, args.channelId)); }
      catch (err) {
        if (err instanceof OpError) call.rooms.remove(args.channelId, call.connectionId);
        throw err;
      }
      const state = run(ctx, () => call.rooms.state({ channelId: args.channelId, connId: call.connectionId, media: args.media }));
      const ice = turnOf(call)?.peek(workspaceId) ?? null;
      return ice && ice.expiresAt !== (args.iceExpiresAt ?? null) ? { ...state, ice: wire(ice) } : state;
    },
  }),
  defineOp({
    id: 'call.signal',
    summary: 'agent:ops.call.signal.summary',
    risk: 'write',
    riskReason: WHY,
    input: z.object({
      channelId: channelId('signal'),
      to: z.string().min(1).max(200).describe(D('signal', 'to')),
      kind: z.enum(['offer', 'answer', 'ice']).describe(D('signal', 'kind')),
      sdp: z.string().max(SDP_MAX).optional().describe(D('signal', 'sdp')),
      candidate: z.object({
        candidate: z.string().max(CANDIDATE_MAX),
        sdpMid: z.string().max(MID_MAX).nullable().optional(),
        sdpMLineIndex: z.number().int().nullable().optional(),
        usernameFragment: z.string().max(UFRAG_MAX).nullable().optional(),
      }).strict().optional().describe(D('signal', 'candidate')),
    }),
    surfaces: SURFACES,
    handler: (ctx, args) => {
      const call = connection(ctx);
      return run(ctx, () => call.rooms.signal({ channelId: args.channelId, connId: call.connectionId, to: args.to, kind: args.kind, sdp: args.sdp, candidate: args.candidate }));
    },
  }),
  defineOp({
    id: 'call.rooms',
    summary: 'agent:ops.call.rooms.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({
      rooms: z.array(z.object({ channelId: z.string(), count: z.number().int(), sharing: z.boolean(), joined: z.boolean() })),
      self: z.string(),
      max: z.number().int(),
    }),
    surfaces: SURFACES,
    // 呼んだ人が入れるチャンネルの部屋だけ（入っていないチャンネルの名前も人数も見せない）
    handler: async (ctx) => {
      const call = connection(ctx);
      const rooms = [];
      for (const r of call.rooms.list()) {
        if (!(await admit(ctx, r.channelId).then(() => true, () => false))) continue;
        rooms.push({ channelId: r.channelId, count: r.count, sharing: r.sharing !== null, joined: call.rooms.roomOf(call.connectionId) === r.channelId });
      }
      return { rooms, self: call.connectionId, max: call.rooms.max };
    },
  }),
];
