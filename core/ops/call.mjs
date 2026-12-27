// call.*: チャンネルの通話（C1）の部屋と合図（core/call/、docs/specs/host.md）。
// 画面（人）が /ws の invoke で呼ぶだけ。合図は呼んだ接続に結び付くので、MCP・CLI には出さない（ctx.call が無い呼び出しは CALL_NEEDS_CONNECTION）。
// TURN の鍵を返す call.join・call.state は human-only（core/ops/policy.mjs の HUMAN_ONLY の「秘密の値」）。
// 旧方式はチャンネルの参加者だけ。新方式は DM と、本人に発行した招待にも対応する。
// callPages.* は通話のホストではなく、入った人の PC の側（終わった通話をページに残す。core/call/pages.mjs）。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { CHANNEL_MANAGER_ROLES } from '../channels/types.mjs';
import { PageChunk, RoomRef, inputs, outputs, parseCallInput, CALL_ERRORS } from '../call/contract.mjs';
import { defineOp, OpError } from './registry.mjs';
import { channelPeopleScope } from './channels.mjs';

const D = (id, key) => `agent:ops.call.${id}.${key}`;
const D2 = (id, key) => `agent:ops.callPages.${id}.${key}`;
const channelId = (id) => z.string().min(1).max(200).describe(D(id, 'channelId'));
const SURFACES = { ui: true, mcp: false, cli: false };
const WHY = 'Only the screen that is in the call calls it over its own /ws connection (not on MCP or the CLI). It changes the in-memory call room of a channel the caller is a person of and relays the signal to the named connection only; nothing is written to disk and no conversation, setting or bot is touched';

const fail = (ctx, code, params = {}, extra) => new OpError(code, agentT(ctx.locale, `ops.errors.${code}`, params), extra);

/** 合図を運ぶ接続（server.mjs の /ws の invoke だけが渡す） */
function connection(ctx) {
  const call = ctx.call;
  if (!call?.v2 || typeof call.connectionId !== 'string') throw fail(ctx, 'CALL_NEEDS_CONNECTION', { id: ctx.op?.id ?? 'call' });
  return call;
}

/**
 * 合図で運ぶ形 { expiresAt, servers: [{ urls, username?, credential? }] }（RTCIceServer と同じ名前）。
 * 鍵を返す call.join・call.state は human-only（HUMAN_ONLY の「秘密の値」）で humanSecretOutput。画面（人・/ws）にだけ鍵のまま返り、
 * それ以外の口では registry の maskOutput が credential を伏せる。MCP・CLI には操作そのものが無い。操作の記録（audit）には返りを書かない
 */
const wire = (ice) => (ice ? {
  expiresAt: ice.expiresAt,
  servers: ice.iceServers.map((s) => ({ urls: s.urls, ...(s.username ? { username: s.username } : {}), ...(s.credential ? { credential: s.credential } : {}) })),
} : null);

const pageOps = [
  defineOp({
    whenStopped: 'wake',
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
    whenStopped: 'wake',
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
  // ---- 入った人の個人の保存先の側（core/call/pages.mjs）。画面が通話のホストから読んだ控えと投稿を、この PC・Plus・自分のサーバーの今の保存先へ写す
  defineOp({
    whenStopped: 'wake',
    id: 'callPages.save',
    summary: 'agent:ops.callPages.save.summary',
    risk: 'write',
    riskReason: 'The screen of a person who was in a channel call copies the call transcript it read from the call host into one page under "Call records" in their current personal page location (this PC, Pleiad Plus, or their server). It only creates or updates that page; it never deletes a page and never writes to the channel',
    input: z.object({
      hostId: z.string().min(1).max(200).nullable().optional().describe(D2('save', 'hostId')),
      offset: PageChunk.shape.offset.optional().describe(D('fields', 'offset')),
      complete: PageChunk.shape.complete.optional().describe(D2('save', 'complete')),
      dm: PageChunk.shape.dm.describe(D2('save', 'dm')),
      call: PageChunk.shape.call.describe(D2('save', 'call')),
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
      const chunk = PageChunk.safeParse(args);
      if (!chunk.success) throw fail(ctx, 'INVALID');
      return ctx.callPages.save(chunk.data);
    },
  }),
  defineOp({
    whenStopped: 'wake',
    paging: { fixed: 'Metadata for the explicitly requested call IDs' },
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
    // 個人の保存先の無いホスト（クラウド）・共有ホストのメンバーの画面には何も返さない（その人のページではない）
    handler: async (ctx, args) => {
      if (!ctx.callPages || (typeof ctx.actorUid === 'string' && ctx.actorUid)) return { pages: [] };
      return { pages: await ctx.callPages.info(args.callIds) };
    },
  }),
];

const fixedPaging = {
  'call.rooms': { fixed: 'Snapshot of currently active rooms' },
  'call.snapshot': { fixed: 'State of a single call at one sequence number' },
  'call.pending': { fixed: 'Current incoming ring state' },
};

// 止まったクラウドの間の扱い（id ごと）。画面が裏で回す読み取り・更新は起こさず、人が押す・開くものは起こして届ける
const WHEN_STOPPED = {
  'call.rooms': 'background', 'call.state': 'background', 'call.signal': 'background', 'call.snapshot': 'background',
  'call.pending': 'background', 'call.candidates': 'background', 'call.bot.list': 'background',
  'call.leave': 'unavailable', 'call.decline': 'unavailable', 'call.cancel': 'unavailable',
  'call.join': 'wake', 'call.invite': 'wake', 'call.bot.add': 'wake', 'call.bot.remove': 'wake', 'call.ended': 'wake', 'call.transcript': 'wake',
};

// 登録簿は単一の object を要求する。操作ごとの入力候補を束ね、組み合わせは契約で検証する。
function screenCall(id) {
  const schema = inputs[id];
  const forms = schema.options ?? [schema];
  const fields = new Set(forms.flatMap(form => Object.keys(form.shape)));
  const input = z.object(Object.fromEntries([...fields].map(key => {
    const types = forms.map(form => form.shape[key]).filter(Boolean);
    const choices = [...new Set(types)];
    const field = choices.length === 1 ? choices[0] : z.union(choices);
    return [key, (types.length === forms.length ? field : field.optional()).describe(D('fields', key))];
  })));
  const read = ['call.rooms', 'call.ended', 'call.transcript', 'call.pending', 'call.snapshot', 'call.candidates', 'call.bot.list'].includes(id);
  return defineOp({
    whenStopped: WHEN_STOPPED[id],
    ...(['call.join', 'call.state'].includes(id) ? { risk: 'human-only', humanSecretOutput: true, riskReason: WHY } : { risk: read ? 'read' : 'write', riskReason: 'A participant uses the call screen to manage invitations and bot participation in the current call only' }),
    id, summary: 'agent:ops.' + id + '.summary', surfaces: SURFACES, input,
    paging: fixedPaging[id],
    output: outputs[id],
    async handler(ctx, raw) {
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
  ...pageOps,
  ...Object.keys(inputs).map(screenCall),
];
