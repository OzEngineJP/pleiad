// call.*: チャンネルの通話（C1）の部屋と合図（core/call/、docs/specs/host.md「チャンネルの通話」）。
// 画面（人）が /ws の invoke で呼ぶだけ。合図は呼んだ接続に結び付くので、MCP・CLI には出さない（ctx.call が無い呼び出しは CALL_NEEDS_CONNECTION）。
// TURN の鍵を返す call.join・call.state は human-only（core/ops/policy.mjs の HUMAN_ONLY の「秘密の値」）。
// 旧方式はチャンネルの参加者だけ。新方式は DM と、本人に発行した招待にも対応する。
// callPages.* は通話のホストではなく、入った人の PC の側（終わった通話をページに残す。core/call/pages.mjs）。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { CHANNEL_MANAGER_ROLES, channelPeople, channelWorkspaceId } from '../channels/types.mjs';
import { ChannelError } from '../channels/service.mjs';
import { PageChunk, RoomRef, inputs, outputs, parseCallInput, CALL_ERRORS } from '../call/contract.mjs';
import { CallError } from '../call/room.mjs';
import { OWNER, transcriptPosts } from '../call/records.mjs';
import { CANDIDATE_MAX, MID_MAX, SDP_MAX, UFRAG_MAX } from '../call/signal.mjs';
import { defineOp, OpError } from './registry.mjs';
import { channelPeopleScope } from './channels.mjs';

const D = (id, key) => `agent:ops.call.${id}.${key}`;
const D2 = (id, key) => `agent:ops.callPages.${id}.${key}`;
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
  if (!channel || channel.kind === 'dm' || channel.kind === 'direct') throw fail(ctx, 'CALL_NOT_MEMBER', { id });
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
 * 合図で運ぶ形 { expiresAt, servers: [{ urls, username?, credential? }] }（RTCIceServer と同じ名前）。
 * 鍵を返す call.join・call.state は human-only（HUMAN_ONLY の「秘密の値」）で humanSecretOutput。画面（人・/ws）にだけ鍵のまま返り、
 * それ以外の口では registry の maskOutput が credential を伏せる。MCP・CLI には操作そのものが無い。操作の記録（audit）には返りを書かない
 */
const wire = (ice) => (ice ? {
  expiresAt: ice.expiresAt,
  servers: ice.iceServers.map((s) => ({ urls: s.urls, ...(s.username ? { username: s.username } : {}), ...(s.credential ? { credential: s.credential } : {}) })),
} : null);

const legacy = [
  defineOp({
    id: 'call.join',
    summary: 'agent:ops.call.join.summary',
    // 返りに TURN の鍵（秘密の値）を載せる。画面（人）だけが呼べる
    risk: 'human-only',
    riskReason: WHY,
    humanSecretOutput: true,
    input: z.object({ channelId: channelId('join'), media: media('join') }),
    surfaces: SURFACES,
    handler: async (ctx, args) => {
      const call = connection(ctx);
      const { channelId: id, uid, workspaceId } = await admit(ctx, args.channelId);
      // 席が空いているかを先に見る（満員で断る人には鍵を取らない）
      run(ctx, () => call.rooms.checkJoin({ channelId: id, connId: call.connectionId }));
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
    // 返りに TURN の鍵（秘密の値）を載せることがある。画面（人）だけが呼べる
    risk: 'human-only',
    riskReason: WHY,
    humanSecretOutput: true,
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
  defineOp({
    id: 'call.ended',
    summary: 'agent:ops.call.ended.summary',
    risk: 'read',
    input: z.object({ since: z.number().int().min(0).optional().describe(D('ended', 'since')) }),
    output: z.object({
      calls: z.array(z.object({
        callId: z.string(), channelId: z.string(), channelName: z.string().nullable(), threadId: z.string(), noticeId: z.string(),
        startedAt: z.number(), endedAt: z.number(), markers: z.array(z.string()), keep: z.boolean(), workspaceId: z.string().nullable(),
      })),
    }),
    surfaces: SURFACES,
    // 呼んだ人が入った通話だけ（部屋に入った人の一覧はホストのものを正とする）。入った後にチャンネルから外れた人にも返す
    // （ページを作るかは PC が決め、スレッドが読めなければ写せない）。チャンネルの名前は今読めるときだけ
    handler: async (ctx, args) => {
      const records = ctx.call?.records;
      if (!records) throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: 'call.ended' });
      const uid = typeof ctx.actorUid === 'string' && ctx.actorUid ? ctx.actorUid : (ctx.ownerUid?.() ?? null);
      const calls = [];
      for (const c of await records.listFor(uid, { since: args.since ?? 0 })) {
        const channel = await ctx.channels.get({ channelId: c.channelId }).catch(() => null);
        calls.push({ ...c, channelName: typeof channel?.name === 'string' ? channel.name : null });
      }
      return { calls };
    },
  }),
  defineOp({
    id: 'call.transcript',
    summary: 'agent:ops.call.transcript.summary',
    risk: 'read',
    input: z.object({ callId: z.string().min(1).max(200).describe(D('transcript', 'callId')) }),
    output: z.object({
      callId: z.string(),
      selfId: z.string(),
      posts: z.array(z.object({
        id: z.string(), at: z.number(), text: z.string(),
        author: z.object({ kind: z.enum(['person', 'bot']), id: z.string(), name: z.string().nullable() }),
      })),
    }),
    surfaces: SURFACES,
    // 入った人だけが、その通話のスレッドの「話した文」を読む（ページへ写す材料。web/call/pages.mjs）
    handler: async (ctx, args) => {
      const records = ctx.call?.records;
      if (!records) throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: 'call.transcript' });
      const uid = typeof ctx.actorUid === 'string' && ctx.actorUid ? ctx.actorUid : (ctx.ownerUid?.() ?? null);
      const record = await records.get(args.callId);
      if (!record || !record.people.includes(uid)) throw fail(ctx, 'CALL_NOT_MEMBER', { id: args.callId });
      const raw = [];
      let before;
      for (let i = 0; i < 200; i++) {
        let page;
        try { page = await ctx.channels.read({ channelId: record.channelId, threadId: record.threadId, before, limit: 100 }); }
        catch (err) {
          if (err instanceof ChannelError) throw fail(ctx, err.code, err.params);
          throw err;
        }
        raw.unshift(...page.posts);
        if (!page.nextBefore) break;
        before = page.nextBefore;
      }
      const ownerUid = ctx.ownerUid?.() ?? null;
      const roster = record.workspaceId ? await Promise.resolve(ctx.directory?.(record.workspaceId)).catch(() => null) : null;
      const names = new Map((roster ?? []).map((p) => [p.uid, typeof p.name === 'string' ? p.name : null]));
      const bots = new Map();
      const posts = transcriptPosts(raw, record);
      for (const p of posts) {
        if (p.author.kind === 'bot') {
          if (!bots.has(p.author.id)) bots.set(p.author.id, await Promise.resolve(ctx.bots?.get?.({ botId: p.author.id })).catch(() => null));
          p.author.name = typeof bots.get(p.author.id)?.name === 'string' ? bots.get(p.author.id).name : null;
        } else {
          const id = p.author.id === OWNER ? ownerUid : p.author.id;
          if (p.author.id === OWNER) p.author.id = ownerUid ?? OWNER;
          p.author.name = (id && names.get(id)) ?? null;
        }
      }
      return { callId: record.callId, selfId: uid ?? OWNER, posts };
    },
  }),
  defineOp({
    id: 'call.pagesPolicy',
    summary: 'agent:ops.call.pagesPolicy.summary',
    risk: 'read',
    input: z.object({ channelId: channelId('pagesPolicy') }),
    output: z.object({ org: z.boolean(), keep: z.boolean(), canEdit: z.boolean() }),
    surfaces: SURFACES,
    // 組織のチャンネルでなければ org: false（決まりは無く、いつも残す）
    handler: async (ctx, args) => {
      const records = ctx.call?.records;
      if (!records) throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: 'call.pagesPolicy' });
      const scope = await channelPeopleScope(ctx, args.channelId);
      if (!scope) return { org: false, keep: true, canEdit: false };
      const { keep } = await records.policy(scope.ws);
      return { org: true, keep, canEdit: CHANNEL_MANAGER_ROLES.includes(scope.role) };
    },
  }),
  defineOp({
    id: 'call.setPagesPolicy',
    summary: 'agent:ops.call.setPagesPolicy.summary',
    // 組織の全員のページに関わる決まり。画面（ui）だけに出し、変えられるのは組織の owner・admin だけ
    risk: 'write',
    riskReason: 'An org owner or admin decides, from the channel settings screen, whether calls in the org are copied to the pages of the people in them. It only changes the org rule stored on this host (call-records.json); it never deletes a thread or a page',
    input: z.object({ channelId: channelId('setPagesPolicy'), keep: z.boolean().describe(D('setPagesPolicy', 'keep')) }),
    output: z.object({ keep: z.boolean() }),
    surfaces: SURFACES,
    handler: async (ctx, args) => {
      const records = ctx.call?.records;
      if (!records) throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: 'call.setPagesPolicy' });
      const scope = await channelPeopleScope(ctx, args.channelId);
      if (!scope || !CHANNEL_MANAGER_ROLES.includes(scope.role)) throw fail(ctx, 'CALL_PAGES_POLICY_DENIED', { id: args.channelId });
      return records.setPolicy(scope.ws, args.keep, scope.me, Date.now());
    },
  }),
  // ---- この PC の側（core/call/pages.mjs）。入った人の画面が、通話のホストから読んだ控えと投稿を、自分の PC のページへ写す
  defineOp({
    id: 'callPages.save',
    summary: 'agent:ops.callPages.save.summary',
    risk: 'write',
    riskReason: 'The screen of a person who was in a channel call copies the call transcript it read from the call host into one page under "This PC > Call records" on this PC. It only creates or updates that page; it never deletes a page and never writes to the channel',
    input: z.object({
      hostId: z.string().min(1).max(200).nullable().optional().describe(D2('save', 'hostId')),
      offset: PageChunk.shape.offset.optional().describe(D('fields', 'offset')),
      complete: PageChunk.shape.complete.optional().describe(D2('save', 'complete')),
      call: z.union([PageChunk.shape.call, z.object({
        callId: z.string().min(1).max(200), channelId: z.string().min(1).max(200), channelName: z.string().max(200).nullable().optional(),
        threadId: z.string().min(1).max(200), startedAt: z.number(), endedAt: z.number(), workspaceId: z.string().max(200).nullable().optional(),
        keep: z.boolean(),
      }).strict()]).describe(D2('save', 'call')),
      selfId: z.string().min(1).max(200).describe(D2('save', 'selfId')),
      selfName: z.string().max(200).nullable().optional().describe(D2('save', 'selfName')),
      posts: z.array(z.object({
        id: z.string().min(1).max(200), at: z.number().min(0), text: z.string().max(20_000),
        author: z.object({ kind: z.enum(['person', 'bot']), id: z.string().min(1).max(200), name: z.string().max(200).nullable() }),
      })).max(8000).describe(D2('save', 'posts')),
    }),
    output: z.object({ pageId: z.string().nullable(), nextOffset: z.number().optional(), title: z.string().optional(), created: z.boolean().optional(), updated: z.boolean().optional(), reason: z.string().optional() }),
    surfaces: SURFACES,
    // 共有ホストのメンバーの画面からは書かない（その人の PC のページではない。info と同じ）
    handler: (ctx, args) => {
      if (!ctx.callPages || (typeof ctx.actorUid === 'string' && ctx.actorUid)) throw fail(ctx, 'CALL_PAGES_UNAVAILABLE');
      if (args.call.room || 'offset' in args || 'complete' in args) {
        const chunk = PageChunk.safeParse(args);
        if (!chunk.success) throw fail(ctx, 'INVALID');
        return ctx.callPages.save(chunk.data);
      }
      return ctx.callPages.save(args);
    },
  }),
  defineOp({
    id: 'callPages.info',
    summary: 'agent:ops.callPages.info.summary',
    risk: 'read',
    input: z.object({ callIds: z.array(z.string().min(1).max(200)).max(200).describe(D2('info', 'callIds')) }),
    output: z.object({
      pages: z.array(z.object({
        callId: z.string(), pageId: z.string().nullable(), title: z.string(), hostId: z.string().nullable(),
        channelId: z.string(), channelName: z.string().nullable(), threadId: z.string().nullable(),
        room: RoomRef.optional(), startId: z.string().optional(),
      })),
    }),
    surfaces: SURFACES,
    // ページの無い PC（クラウド）・共有ホストのメンバーの画面には何も返さない（その人の PC のページではない）
    handler: async (ctx, args) => {
      if (!ctx.callPages || (typeof ctx.actorUid === 'string' && ctx.actorUid)) return { pages: [] };
      return { pages: await ctx.callPages.info(args.callIds) };
    },
  }),
];

// 登録簿は単一の object を要求する。新旧の項目をここで束ね、検証はそれぞれの定義に任せる。
function screenCall(id, old) {
  const schema = inputs[id];
  const forms = [...(schema.options ?? [schema]), ...(old ? [old.input] : [])];
  const fields = new Set(forms.flatMap(form => Object.keys(form.shape)));
  const input = z.object(Object.fromEntries([...fields].map(key => {
    // 版の違いは parseCallInput で CALL_UPDATE_REQUIRED にする。
    if (key === 'version') return [key, z.number().optional().describe(D('fields', key))];
    const types = forms.map(form => form.shape[key]).filter(Boolean);
    const choices = [...new Set(types)];
    const field = choices.length === 1 ? choices[0] : z.union(choices);
    return [key, (types.length === forms.length ? field : field.optional()).describe(D('fields', key))];
  })));
  const read = ['call.pending', 'call.snapshot', 'call.candidates', 'call.bot.list'].includes(id);
  return defineOp({
    ...(old ?? { risk: read ? 'read' : 'write', riskReason: 'A participant uses the call screen to manage invitations and bot participation in the current call only' }),
    id, summary: 'agent:ops.' + id + '.summary', surfaces: SURFACES, input,
    output: old?.output ? z.union([old.output, outputs[id]]) : outputs[id],
    async handler(ctx, raw) {
      if (old && raw.version === undefined) {
        const parsed = old.input.safeParse(raw);
        if (!parsed.success) throw fail(ctx, 'INVALID');
        return old.handler(ctx, parsed.data);
      }
      const call = connection(ctx);
      if (!call.v2 || ctx.actor.by !== 'human' || ctx.actor.via !== 'ui') throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id });
      try {
        const args = parseCallInput(id, raw);
        const actor = call.actor(ctx.actorWorkspaceId);
        return await call.v2.run(id, actor, args, async () => {
          const ice = id === 'call.join' ? await call.turn?.get(actor.workspaceId).catch(() => null)
            : call.turn?.peek(actor.workspaceId);
          return ice && ice.expiresAt !== args.iceExpiresAt ? wire(ice) : null;
        });
      } catch (err) {
        if (CALL_ERRORS.safeParse(err.code).success) throw fail(ctx, err.code, { id, ...err.params }, err.params?.reason ? { reason: err.params.reason } : undefined);
        throw err;
      }
    },
  });
}

export const callOps = [
  ...legacy.map(op => inputs[op.id] ? screenCall(op.id, op) : op),
  ...Object.keys(inputs).filter(id => !legacy.some(op => op.id === id)).map(id => screenCall(id)),
];
