// チャンネルと投稿・リアクション・スレッド（S1）の操作（`channels.*`）。操作の一覧の正本。
// id・危険度・口・引数と返りの形の契約は docs/specs/host.md。handler は `ctx.channels`（core/bots-host.mjs の BotHost.opsDeps）を呼ぶ。
// 直のツール（mcp: 'direct'）は足さない（tests/unit/ops-surface.mjs の T4）。bot の道具（投稿・リアクション）も list_ops / call_op から呼ぶ。
//
// 発言者（Author）は主体から決める:
//   人（画面）                          → { kind: 'human' }
//   会話に束縛された AI                  → その会話が bot の会話なら { kind: 'bot', botId }、それ以外は { kind: 'agent', sessionId }
//   会話に束縛されない CLI・外の MCP      → NEEDS_UI（人として書かせない。画面へ誘導）
// post・react・stopThread は modeGate: false（読み取り・計画モードの bot も、自分のスレッド・DM への返事・リアクション・停止はできる）。post・react は、読み取り・計画のモードの会話からは
// その会話自身の居場所（bot の会話のスレッド・DM）の外へは断る（refuseReadOnlyElsewhere）。心拍・夜の整理の隠れた会話（sidecar の bot.kind が pulse・learner）からの書き込みは、
// 全部 HIDDEN_CONVERSATION で断る（authorOf と markRead・wake の入口。独り言が投稿に漏れない）。
// AI が作業場所（cwd）を決める・変えるのは riskOf で guarded（フォルダーを持たない bot の作業場所になるので、bots.update のフォルダーと同じ重さ）。
// AI が通知を止める（notify: false）のも guarded（AI 自身の完了・失敗が人に届かなくなるため）。通知を入れる向きは write。
// post は、投稿の主体が AI（bot を含む）で、@ の宛先の bot の承認モードが主体の会話より強い（範囲・自律のどちらかが上）ときは、投稿は残すが起こさず、
// channels.wake（guarded。「<bot> は <モード> で動きます。起こしますか」の承認カード）を出す。人の投稿・同じか弱い bot への @ は確認なし。呼び合いの回数の上限は置かない。
// bot の会話に束縛された post は、threadId を省くとその会話のスレッド。チャンネルの流れへ書くのは threadId: null と new: true を一緒に渡したときだけ。
// 置き換えられた会話（候補の切り替えで作り直された古い会話。#261）は、置き換えられたスレッド（threadId を省いて落ちる先を含む）へ書くと THREAD_SUPERSEDED で断る（今の会話の id を示す）。
// ほかのチャンネル・スレッドへは書ける。判定は dispatch の supersededState（ターンの始まり・起動の付け直しと同じ。スレッドがこの会話を指していれば印は古いので外してふつうに書ける）。
// bot が自分のスレッドへ書いた返事は、そのターンの最初の 1 件がターンの投稿に入り、2 件目からは新しい投稿（決めるのは dispatch.claimPost）。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { authorKey, HIDDEN_BOT_KINDS, isOwnHumanPost, canRemovePeople, mergePeople, channelPeople } from '../channels/types.mjs';
import { ChannelError, HOME_ALIAS, LIMITS, THREADS_PER_CHANNEL_MAX, checkChannelCapacity } from '../channels/service.mjs';
import { THREAD_STATUS_MAX, THREAD_TITLE_MAX } from '../channels/threads.mjs';
import { groupTargets, expandGroups } from '../channels/group-mentions.mjs';
import { isBotMention, isPersonMention } from '../channels/mentions.mjs';
import { parseQuery } from '../session-search.mjs';
import { OpError, defineOp, receiptOf } from './registry.mjs';
import { humanOnlyFields } from './host.mjs';
import { strongerMode, wakeHoldReason, formatChildHosts } from '../bots/approval.mjs';
import { modePosition, scopeRank } from '../modes.mjs';
import { storedWorkspace } from '../../web/workspace-key.mjs';

const D = (id, key) => `agent:ops.channels.${id}.${key}`;
const channelId = (id) => z.string().min(1).describe(D(id, 'channelId'));
const postId = (id, key = 'postId') => z.string().min(1).describe(D(id, key));

/** ChannelError（service が投げる）を、辞書の文つきの OpError にする */
async function run(ctx, fn) {
  try { return await fn(); }
  catch (err) {
    if (err instanceof ChannelError) throw new OpError(err.code, agentT(ctx.locale, `ops.errors.${err.code}`, err.params));
    throw err;
  }
}

/**
 * 隠れた会話からのチャンネルの書き込みを断る。`channels.post` などは modeGate: false（読み取りのモードの bot も返事・リアクションはできる）なので、
 * 読み取りのモードで動く隠れた会話が、そのまま投稿できてしまう。独り言が人に見える場所へ漏れないよう、書き込みの入口で会話の種類を見る
 */
async function refuseHidden(ctx) {
  const sb = ctx.actor?.sessionId ? await ctx.botOfSession?.(ctx.actor.sessionId) : null;
  if (HIDDEN_BOT_KINDS.has(sb?.kind)) throw new OpError('HIDDEN_CONVERSATION', agentT(ctx.locale, 'ops.errors.HIDDEN_CONVERSATION'));
}

/**
 * 読み取り・計画のモードの会話からの書き込み（post・react）は、その会話自身の居場所（bot の会話のスレッド・DM）にだけ許す。
 * modeGate: false のままだと、モードを見ずに通ってしまう（Chats の読み取りの AI も、bot の読み取りのモードも、どのチャンネルにも書けた）。
 * 居場所の外（別のスレッド・チャンネルの流れ・bot でない AI の会話）は READ_ONLY_MODE で断る。人・読み取りでないモードの会話は何もしない。
 * where = { channelId, threadId? }（threadId は書く先のスレッドの根の id。DM は見ない）。post は書く先、react は付ける投稿のあるスレッド
 */
async function refuseReadOnlyElsewhere(ctx, where) {
  if (ctx.principal?.by !== 'agent' || !ctx.actor?.sessionId) return;
  if (scopeRank(modePosition(await ctx.modeOf?.(ctx.actor.sessionId)).scope) > scopeRank('readonly')) return;
  const sb = await boundBot(ctx);
  if (sb) {
    if (sb.threadId && sb.channelId === where.channelId && (where.threadId ?? null) === sb.threadId) return;
    const channel = await ctx.channels.get({ channelId: where.channelId }).catch(() => null);
    if (channel?.kind === 'dm' && channel.botId === sb.botId) return;
  }
  throw new OpError('READ_ONLY_MODE', agentT(ctx.locale, 'ops.errors.READ_ONLY_CHANNEL', { id: ctx.op?.id ?? 'channels' }));
}

/**
 * 操作の主体 → 投稿の発言者。隠れた会話（心拍・夜の整理）は断る。
 * 人は、共有ホストのメンバーの画面なら uid を付ける（ctx.actorUid。オーナーの uid は service が投稿のときに入れる）
 */
export async function authorOf(ctx) {
  const { actor } = ctx;
  if (actor?.by === 'human') return typeof ctx.actorUid === 'string' && ctx.actorUid ? { kind: 'human', uid: ctx.actorUid } : { kind: 'human' };
  if (!actor?.sessionId) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
  await refuseHidden(ctx);
  const bot = await ctx.botOfSession?.(actor.sessionId);
  return bot?.botId ? { kind: 'bot', botId: bot.botId } : { kind: 'agent', sessionId: actor.sessionId };
}

/** 束縛された会話が bot の会話なら、その sidecar の bot（botId・kind・channelId・threadId）。そうでなければ null */
const boundBot = async (ctx) => (ctx.actor?.sessionId ? (await ctx.botOfSession?.(ctx.actor.sessionId)) ?? null : null);

/** 宛先（botId）の会話の「子にも許可」の実効の一覧（無ければ fallback）。DM は dmSessionId、スレッドは既存の会話か placeChoice */
async function targetChildHostsOf(ctx, channel, threadId, botId, fallback) {
  if (typeof ctx.effectiveChildHostsOf !== 'function') return fallback;
  if (channel?.kind === 'dm' && !threadId) {
    const dmBot = await ctx.bots.get?.({ botId }).catch(() => null);
    return dmBot?.dmSessionId ? await ctx.effectiveChildHostsOf(dmBot.dmSessionId) : null;
  }
  if (threadId) {
    const th = await ctx.channels.threads?.get?.(channel.id, threadId).catch(() => null);
    const existingSid = th?.sessions?.[botId] ?? null;
    if (existingSid) return await ctx.effectiveChildHostsOf(existingSid);
    if (Array.isArray(th?.placeChoice?.[botId]?.childHosts)) return th.placeChoice[botId].childHosts;
  }
  return fallback;
}

/**
 * この投稿が起こす宛先の bot のうち、動く承認モードが投稿の主体の会話より強いか、「子にも許可」が主体の会話より広いもの（確認が要る）。
 * 返り: [{ botId, reason: 'mode' | 'childHosts' | 'both', targetHosts?, callerHosts?, defer }]。
 * defer: true は今のターンの呼び出し元への返事（承認カードを出さず、returnReply に任せる）。route（core/bots/dispatch.mjs）と同じ宛先の決め方
 */
async function strongTargets(ctx, channelId, text, author, threadId) {
  if (!ctx.bots?.approvalOf || !ctx.channels.mentionsOf) return [];
  const channel = await ctx.channels.get({ channelId }).catch(() => null);
  if (!channel || channel.archivedAt) return [];
  const ids = channel.kind === 'dm'
    ? (author.kind === 'bot' || !channel.botId ? [] : [channel.botId])
    : (await ctx.channels.mentionsOf(text, author, { channelId, actorWorkspaceId: ctx.actorWorkspaceId })).filter((m) => !isPersonMention(m) && m !== author.botId);
  const subject = await ctx.modeOf?.(ctx.actor.sessionId);
  const callerHosts = typeof ctx.effectiveChildHostsOf === 'function' && (author.kind === 'bot' || author.kind === 'agent')
    ? await ctx.effectiveChildHostsOf(ctx.actor.sessionId)
    : null;
  const checkHosts = Array.isArray(callerHosts);
  const turnCallers = new Set(author.kind === 'bot' && typeof ctx.turnCallersOf === 'function'
    ? (await ctx.turnCallersOf(ctx.actor.sessionId, { channelId, threadId })) ?? []
    : []);
  const held = [];
  for (const id of new Set(ids)) {
    const target = await ctx.bots.approvalOf({ botId: id });
    const modeStronger = Boolean(target && strongerMode(target.entry, subject));
    const targetHosts = checkHosts ? await targetChildHostsOf(ctx, channel, threadId, id, callerHosts) : null;
    const hold = wakeHoldReason(modeStronger, targetHosts, callerHosts);
    if (!hold) continue;
    held.push({ botId: id, ...hold, defer: turnCallers.has(id) });
  }
  return held;
}

/** 添付の実物を確かめて記録の形にする（置き場の中のファイル・読んでよいホストのファイル）。読めないものがあれば全体を断る */
async function describeFiles(ctx, list) {
  if (!ctx.describeAttachments) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'attachments are not available here' }));
  const { files, rejected } = await ctx.describeAttachments(list);
  if (rejected.length) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: `cannot attach: ${rejected.join(', ')}` }));
  return files;
}

/**
 * 自分の投稿だけ直せる・消せる（人はその人の投稿、bot はその bot の投稿、AI はその会話の投稿）。
 * 人の投稿は author.uid で本人を確かめる（isOwnHumanPost。uid の無い投稿はホストのオーナーのもの。同意の無い PC はオーナー 1 人なので、人の投稿は今までどおり全部直せる）。
 * 組織のチャンネルでは、同意が無くてもほかの uid の投稿を断る（membersCanPost を立てる）。
 * botPostByHuman: 人は bot の投稿も消せる（直せない）。組織のチャンネルでは断る（bot の投稿を消せる人を役割で決めるのは後の段）
 */
async function ownPost(ctx, args, { botPostByHuman = false } = {}) {
  const author = await authorOf(ctx);
  const post = await run(ctx, () => ctx.channels.getPost({ channelId: args.channelId, postId: args.postId }));
  if (!post || post.deletedAt) throw new OpError('POST_NOT_FOUND', agentT(ctx.locale, 'ops.errors.POST_NOT_FOUND', { id: args.postId }));
  if (author.kind === 'human' && post.author?.kind === 'human') {
    // 組織のチャンネルは同意の有無によらず本人の投稿だけ（画面も本人の投稿にだけ編集・削除を出す。web/channels/post-menu.mjs）。
    // ほかのチャンネルも、共有ホストが効いている（同意した PC・クラウド。ctx.sharedHost）間はメンバーが書けるので本人の投稿だけ
    const org = ((await run(ctx, async () => ctx.channels.workspaceOf?.(args.channelId))) ?? null) !== null;
    const membersCanPost = org || Boolean(ctx.sharedHost);
    if (isOwnHumanPost(post.author, author, { ownerUid: ctx.ownerUid?.() ?? null, membersCanPost })) return { author, post };
    throw new OpError('NOT_YOUR_POST', agentT(ctx.locale, 'ops.errors.NOT_YOUR_POST', { id: args.postId }));
  }
  if (authorKey(post.author) === authorKey(author)) return { author, post };
  const humanOnBot = botPostByHuman && author.kind === 'human' && post.author?.kind === 'bot'
    && (await run(ctx, () => ctx.channels.workspaceOf(args.channelId))) === null;
  if (!humanOnBot) throw new OpError('NOT_YOUR_POST', agentT(ctx.locale, 'ops.errors.NOT_YOUR_POST', { id: args.postId }));
  return { author, post };
}

/** 本文の @ のうち、bot を指すもの（自分・人・みんな・ここにいる bot は除く） */
const botMentions = (ids) => [...new Set(ids ?? [])].filter(isBotMention);
/** 画面を見ている人の uid（メンバーの画面の人だけ。オーナー・bot は undefined = オーナーの既読と @） */
export const viewerUid = (ctx) => (ctx.actor?.by === 'human' && typeof ctx.actorUid === 'string' && ctx.actorUid ? ctx.actorUid : undefined);
/**
 * 組織のチャンネルの人（第 2 段 A5）。組織のチャンネルでない間は null（人の部分を出さない・変えさせない）。同意の有無では消さない。
 * 返す: { channel, ws, roster: Map<uid, { role, name }>, me: 操作する人の uid（オーナーは ownerUid。Plus でなければ null）, role }
 */
export async function channelPeopleScope(ctx, channelId) {
  const channel = await run(ctx, () => ctx.channels.get({ channelId }));
  const ws = await run(ctx, async () => ctx.channels.workspaceOf?.(channelId));
  if (!ws || channel?.kind !== 'channel' || channel.home) return null;
  const ownerUid = ctx.ownerUid?.() ?? null;
  const me = viewerUid(ctx) ?? ownerUid;
  const list = await ctx.directory?.(ws);
  if (!list) throw new OpError('CHANNEL_ROSTER_UNAVAILABLE', agentT(ctx.locale, 'ops.errors.CHANNEL_ROSTER_UNAVAILABLE'));
  const roster = new Map(list.map((p) => [p.uid, { role: p.role ?? null, name: p.name ?? null }]));
  return { channel, ws, roster, me, role: me ? roster.get(me)?.role ?? null : null, ownerUid };
}

/**
 * channels.update の people（uid の並び。オーナーを除く）を、権限を確かめてチャンネルの people に組む。
 * 入れる: そのチャンネルに居る人（オーナー・作った人を含む）か組織の owner・admin が、組織の名簿に居る人だけ。
 * 外す: 作った人・組織の owner・admin（canRemovePeople）。自分が抜けるのは誰でもできる
 */
async function peoplePatch(ctx, channelId, uids, members) {
  const scope = await channelPeopleScope(ctx, channelId);
  if (!scope) throw new OpError('CHANNEL_PEOPLE_OFF', agentT(ctx.locale, 'ops.errors.CHANNEL_PEOPLE_OFF', { id: channelId }));
  const { channel, roster, me, role, ownerUid } = scope;
  const wanted = [...new Set(uids)].filter((uid) => uid !== ownerUid);
  const current = (channel.people ?? []).filter((p) => p?.uid && p.uid !== ownerUid);
  const added = wanted.filter((uid) => !current.some((p) => p.uid === uid));
  if (added.length) {
    const inChannel = channelPeople(channel, ownerUid).some((p) => p.uid === me);
    const manager = role === 'owner' || role === 'admin';
    if (!inChannel && !manager) throw new OpError('CHANNEL_PEOPLE_DENIED', agentT(ctx.locale, 'ops.errors.CHANNEL_PEOPLE_DENIED', { id: channelId }));
    const stranger = added.find((uid) => !roster.has(uid));
    if (stranger) throw new OpError('CHANNEL_PEOPLE_NOT_IN_ORG', agentT(ctx.locale, 'ops.errors.CHANNEL_PEOPLE_NOT_IN_ORG', { id: stranger }));
  }
  if (ctx.principal?.by === 'agent') {
    const people = mergePeople([], added, { by: me, at: Date.now(), ownerUid });
    if (added.length) {
      await run(ctx, () => checkChannelCapacity([...current, ...people], members ?? channel.members, ownerUid));
      ctx.inviteNames = added.map(uid => roster.get(uid)?.name?.trim() || uid);
    }
    return people;
  }
  const removed = current.filter((p) => !wanted.includes(p.uid)).map((p) => p.uid);
  const others = removed.filter((uid) => uid !== me);
  if (others.length && !canRemovePeople(channel, { uid: me, ownerUid, role })) {
    throw new OpError('CHANNEL_PEOPLE_REMOVE_DENIED', agentT(ctx.locale, 'ops.errors.CHANNEL_PEOPLE_REMOVE_DENIED', { id: channelId }));
  }
  // オーナーの欄（人ごとの通知の段など）はそのまま残す
  const ownerRows = ownerUid ? (channel.people ?? []).filter((p) => p?.uid === ownerUid) : [];
  return [...ownerRows, ...mergePeople(current, wanted, { by: me, at: Date.now(), ownerUid })];
}

/** 集団宛ての人の見方（第 2 段 A4）。書いた人を除き、オーナーを 'you' にする */
const groupOpts = (ctx, author) => ({ ownerUid: ctx.ownerUid?.() ?? null, author });

/**
 * 一時チャットの呼び名（channelId: 'home'）を実体の id へ解く。make: 無ければ作る（人の投稿。最初に bot へ話しかけたとき）。
 * 無いまま読むと、空の一時チャットとして返す（empty）か、見つからないで断る
 */
async function homeArgs(ctx, args, { make = false } = {}) {
  if (args.channelId !== HOME_ALIAS) return args;
  // 一時チャットは個人のもの。個人でないワークスペースの AI は、名指しても無いものと同じに断る
  // 共有ホストのメンバーの画面（workspaceScope.member）にも、ホストのオーナーの一時チャットは無いものと同じ（第 2 段 B1-5）
  if (ctx.workspaceScope?.enforce && (ctx.workspaceScope.workspaceId !== null || ctx.workspaceScope.member)) throw notFound(ctx, args.channelId);
  const home = make ? await ctx.channels.ensureHome() : await ctx.channels.home?.();
  return home ? { ...args, channelId: home.id } : null;
}
const notFound = (ctx, id) => new OpError('CHANNEL_NOT_FOUND', agentT(ctx.locale, 'ops.errors.CHANNEL_NOT_FOUND', { id }));
/**
 * 一覧・索引・検索で見せてよいチャンネルか（持ち主のワークスペースを欄にしたチャンネルを受ける）。主体のワークスペースのものだけ。
 * 一時チャット（home）も、選んでいるワークスペースが個人のときだけ。人の画面も AI の呼び出しも同じ
 */
export const channelFilter = (ctx) => {
  const scope = ctx.workspaceScope;
  if (!scope) return channel => channel.kind !== 'direct';
  return (channel) => (channel.home ? scope.workspaceId === null && !scope.member : scope.channelVisible(channel));
};
/** 組み込みの bot の呼び名（to・botId の 'plain'。チャンネルのスレッドの「bot なし」）。人だけが選べ、無ければ作る */
const PLAIN = 'plain';
async function plainId(ctx, id) {
  if (id !== PLAIN) return id;
  if (ctx.principal?.by !== 'human') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'only a human chooses the built-in agent' }));
  return (await ctx.bots.ensurePlain()).id;
}

function forViewer(ctx, channel) {
  if (channel?.kind !== 'direct') return channel;
  const uid = viewerUid(ctx) ?? ctx.ownerUid?.();
  if (ctx.actor?.by !== 'human' || !channel.people.some(p => p.uid === uid)) throw notFound(ctx, channel.id);
  const peer = channel.people.find(p => p.uid !== uid);
  return { ...channel, name: peer.name || peer.uid, peerUid: peer.uid, viewerUid: uid };
}

export const channelOps = [
  defineOp({
    whenStopped: { human: 'wake', background: 'background', backgroundWhen: { absent: 'uid' } },
    id: 'channels.direct', summary: D('direct', 'summary'), risk: 'write',
    riskReason: 'Opens a private conversation with one other member of this organization',
    input: z.object({ uid: z.string().min(1).max(128).optional().describe(D('direct', 'uid')) }), output: z.unknown(),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { uid }) => run(ctx, async () => {
      const workspaceId = ctx.actorWorkspaceId;
      const me = viewerUid(ctx) ?? (ctx.workspaceScope?.member ? null : ctx.ownerUid?.());
      const roster = ctx.principal?.by === 'human' && ctx.sharedHost && workspaceId && me ? await ctx.directory?.(workspaceId) : null;
      const self = roster?.find(p => p.uid === me);
      const candidates = self ? roster.filter(p => p.uid !== me).map(({ uid, name }) => ({ uid, name })) : [];
      if (!uid) return { candidates };
      const peer = candidates.find(p => p.uid === uid);
      if (!peer) throw new OpError('CHANNEL_ROSTER_UNAVAILABLE', agentT(ctx.locale, 'ops.errors.CHANNEL_ROSTER_UNAVAILABLE'));
      return forViewer(ctx, await ctx.channels.openDirect({ workspaceId, people: [self, peer] }));
    }),
  }),
  defineOp({
    whenStopped: 'read',
    id: 'channels.list', summary: D('list', 'summary'), risk: 'read',
    input: z.object({
      limit: z.number().int().min(1).max(LIMITS.readMax).optional().describe(D('list', 'limit')),
      summaryOnly: z.boolean().optional().describe(D('list', 'summaryOnly')),
      after: z.string().min(1).optional().describe(D('list', 'after')),
      channelId: z.string().min(1).optional().describe(D('list', 'channelId')),
      query: z.string().max(200).optional().describe(D('list', 'query')),
      choices: z.boolean().optional().describe(D('list', 'choices')),
      metadataOnly: z.boolean().optional().describe(D('list', 'metadataOnly')),
      sidebar: z.boolean().optional().describe(D('list', 'sidebar')),
    }),
    output: z.object({ channels: z.array(z.unknown()), next: z.string().nullable().optional(), attention: z.unknown().optional(), included: z.boolean().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: true },
    // メンバーの画面（ctx.actorUid）は、その人の既読と @ で未読を数える（第 2 段 A4。オーナーは今までどおり）
    handler: async (ctx, { limit = LIMITS.readMax, after, channelId, sidebar, summaryOnly, query, choices, metadataOnly } = {}) => {
      const visible = channelFilter(ctx);
      const uid = viewerUid(ctx);
      const channels = await ctx.channels.list({ uid, channelId, metadataOnly: metadataOnly || choices || Boolean(channelId && summaryOnly) });
      const allowed = channels.filter(visible);
      if (channelId) {
        const rows = allowed.filter(c => c.id === channelId).map(c => forViewer(ctx, c));
        return summaryOnly ? { channels: [], included: rows.length > 0 } : { channels: rows };
      }
      const attention = metadataOnly || choices ? undefined : { byChannel: {}, unread: 0, mentions: 0, channel: 0, direct: 0, dm: 0, home: 0, dmUnread: {}, unreadThreads: 0, homeUnread: [] };
      for (const c of allowed) if (attention && !c.archivedAt) {
        if (sidebar && (c.unread || c.mentions)) attention.byChannel[c.id] = [c.unread, c.mentions, c.unreadThreads];
        attention[c.home ? 'home' : c.kind] += c.unread ?? 0;
        if (c.kind === 'dm' && c.unread) attention.dmUnread[c.id] = c.unread;
        if (c.home) attention.homeUnread = c.homeUnread ?? [];
        else attention.unreadThreads += c.unreadThreads ?? 0;
        if (!c.home) attention.unread += c.unread ?? 0;
        attention.mentions += c.mentions ?? 0;
      }
      const terms = query && parseQuery(query);
      const rows = allowed.filter(c => !terms || (c.kind === 'channel' && !c.home && terms.every(t =>
        (t.exact ? c.name : c.name.normalize('NFKC').toLowerCase()).includes(t.needle)))).map(c => forViewer(ctx, c));
      const rank = c => c.home ? 0 : c.archivedAt ? 4 : c.kind === 'channel' ? 1 : c.kind === 'direct' ? 2 : 3;
      if (sidebar) rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id));
      const start = after ? rows.findIndex(c => c.id === after) + 1 : 0;
      if (after && !start) return { channels: [], next: null, attention };
      if (sidebar && summaryOnly) return { channels: rows.filter(c => c.home), next: rows.some(c => !c.home) ? '' : null, attention };
      const page = rows.slice(start, start + limit);
      const channelsPage = choices ? page.map(({ id, kind, name, members, botId, home, archivedAt, lastPostAt, purpose }) =>
        ({ id, kind, name, members, botId, home, archivedAt, lastPostAt, purpose })) : page;
      return { channels: channelsPage, next: start + page.length < rows.length ? page.at(-1)?.id ?? '' : null, attention };
    },
  }),
  defineOp({
    whenStopped: 'read',
    id: 'channels.get', summary: D('get', 'summary'), risk: 'read',
    input: z.object({ channelId: channelId('get') }), output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'get'], positional: ['channelId'] } },
    handler: async (ctx, args) => {
      const where = await homeArgs(ctx, args);
      if (!where) throw notFound(ctx, args.channelId);
      return forViewer(ctx, await run(ctx, () => ctx.channels.get(where)));
    },
  }),
  defineOp({
    whenStopped: 'read',
    id: 'channels.read', summary: D('read', 'summary'), risk: 'read',
    input: z.object({
      channelId: channelId('read'),
      threadId: z.string().min(1).optional().describe(D('read', 'threadId')),
      around: z.string().min(1).optional().describe(D('read', 'around')),
      after: z.string().min(1).optional().describe(D('read', 'after')),
      before: z.string().min(1).optional().describe(D('read', 'before')),
      limit: z.number().int().min(1).max(LIMITS.readMax).optional().describe(D('read', 'limit')),
      channelFeed: z.boolean().optional().describe(D('read', 'channelFeed')),
      feedThrough: z.string().min(1).nullable().optional().describe(D('read', 'feedThrough')),
    }),
    output: z.object({ posts: z.array(z.unknown()), threads: z.array(z.unknown()), summaries: z.unknown(), nextBefore: z.string().nullable(), nextAfter: z.string().nullable().optional(), rows: z.array(z.unknown()).optional(), derived: z.array(z.unknown()).optional(), quotes: z.unknown().optional(), branches: z.unknown().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'read'], positional: ['channelId'] } },
    handler: async (ctx, args) => {
      const where = await homeArgs(ctx, args);
      // 一時チャットにまだ投稿が無い（実体を作っていない）: 空の流れ
      if (!where) return { posts: [], threads: [], summaries: {}, nextBefore: null };
      return run(ctx, () => ctx.channels.read({ ...where, uid: viewerUid(ctx) }));
    },
  }),
  defineOp({
    // スレッドの索引: チャンネルごとの最近のスレッド（題・最後の動き・返信の数・未読・状態・作業中の bot）。脇の 2 つの並べ方の材料
    whenStopped: 'background',
    id: 'channels.threads', summary: D('threads', 'summary'), risk: 'read',
    input: z.object({
      channelId: z.string().min(1).optional().describe(D('threads', 'channelId')),
      perChannel: z.number().int().min(1).max(THREADS_PER_CHANNEL_MAX).optional().describe(D('threads', 'perChannel')),
      offset: z.number().int().nonnegative().optional().describe(D('threads', 'offset')),
      rootIds: z.array(z.string().min(1)).max(LIMITS.readMax).optional().describe(D('threads', 'rootIds')),
      homeOnly: z.boolean().optional().describe(D('threads', 'homeOnly')),
      everyRoot: z.boolean().optional().describe(D('threads', 'everyRoot')),
      includeArchived: z.boolean().optional().describe(D('threads', 'includeArchived')),
      statusId: z.string().max(100).optional().describe(D('threads', 'statusId')),
    }),
    output: z.object({ threads: z.array(z.unknown()), nextOffset: z.number().int().nullable(), totals: z.record(z.string(), z.number().int()), statusTotals: z.record(z.string(), z.record(z.string(), z.number().int())) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'threads'] } },
    handler: (ctx, args) => run(ctx, () => {
      const uid = viewerUid(ctx);
      return ctx.channels.threadIndex(uid ? { ...args, uid } : args, { visible: channelFilter(ctx) });
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.organizeThreads', summary: D('organizeThreads', 'summary'), risk: 'write',
    riskReason: 'Changes the thread statuses of the workspace (create, rename, reorder, icon, delete and restore) and which status a thread is in, including the archive. No post or bot is touched.',
    input: z.object({
      channelId: postId('organizeThreads', 'channelId'),
      action: z.enum(['createStatus', 'renameStatus', 'moveStatus', 'setStatusIcon', 'deleteStatus', 'restoreStatus', 'moveThread', 'restoreThread', 'createFolder', 'renameFolder', 'moveFolder']).describe(D('organizeThreads', 'action')),
      statusId: z.string().max(100).optional().describe(D('organizeThreads', 'statusId')),
      folderId: z.string().max(100).optional().describe(D('organizeThreads', 'folderId')),
      name: z.string().trim().min(1).max(120).optional().describe(D('organizeThreads', 'name')),
      icon: z.string().max(64).optional().describe(D('organizeThreads', 'icon')),
      threadId: postId('organizeThreads', 'threadId').optional(),
      beforeId: z.string().max(100).nullable().optional().describe(D('organizeThreads', 'beforeId')),
      status: z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(120), icon: z.string().max(64).optional() }).optional().describe(D('organizeThreads', 'status')),
      index: z.number().int().min(0).max(1000).optional().describe(D('organizeThreads', 'index')),
      threads: z.array(z.object({ channelId: z.string().min(1).max(100), threadId: z.string().min(1).max(100) })).max(10000).optional().describe(D('organizeThreads', 'threads')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx, args) => run(ctx, () => ctx.channels.organizeThreads(args)),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.setThreadStatus', summary: D('setThreadStatus', 'summary'), risk: 'write',
    riskReason: 'Sets or clears the status of a thread (a channel thread uses the workspace thread statuses, including the archive; a Quick chat thread uses the conversation statuses). It only changes where the thread is listed; no post or bot is touched. A human can do the same, so an agent is treated the same',
    input: z.object({
      channelId: channelId('setThreadStatus'), threadId: postId('setThreadStatus', 'threadId'),
      status: z.string().trim().max(THREAD_STATUS_MAX).optional().describe(D('setThreadStatus', 'status')),
      statusId: z.string().max(100).optional().describe(D('setThreadStatus', 'statusId')),
    }),
    output: z.object({ channelId: z.string(), threadId: z.string(), status: z.string(), statusId: z.string().optional() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'thread-status'], positional: ['channelId', 'threadId', 'status'] } },
    handler: async (ctx, args) => run(ctx, async () => { await refuseHidden(ctx); return ctx.channels.setThreadStatus(args, await authorOf(ctx)); }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.setThreadTitle', summary: D('setThreadTitle', 'summary'), risk: 'write',
    riskReason: 'Sets or clears the title shown for a thread. The root post is not changed, and clearing it goes back to the first line of the root post. A human can do the same, so an agent is treated the same',
    input: z.object({
      channelId: channelId('setThreadTitle'), threadId: postId('setThreadTitle', 'threadId'),
      title: z.string().max(THREAD_TITLE_MAX).describe(D('setThreadTitle', 'title')),
    }),
    output: z.object({ channelId: z.string(), threadId: z.string(), title: z.string() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'thread-title'], positional: ['channelId', 'threadId', 'title'] } },
    handler: async (ctx, args) => run(ctx, async () => { await refuseHidden(ctx); return ctx.channels.setThreadTitle(args, await authorOf(ctx)); }),
  }),
  defineOp({
    // bot スレッドの入力欄で選んだ作業場所（フォルダーと「子にも許可」）。スレッドごと・bot ごとに保存し、次のターンから効かせる。会話がまだ無くても保存できる。画面の道具（人だけ）
    whenStopped: 'wake',
    id: 'channels.setThreadPlace', summary: D('setThreadPlace', 'summary'), risk: 'write',
    riskReason: 'Saves the working folder and the child hosts a human picked in a bot thread composer, for that thread and bot only. The folder is checked by real path against the folders the bot may already work in (a folder outside them, or a junction leading outside, is refused), so it never widens what the bot may touch. Narrowing the child hosts only closes a gate. Only a human can set it, so no approval card is needed',
    input: z.object({
      channelId: channelId('setThreadPlace'), threadId: postId('setThreadPlace', 'threadId'), botId: z.string().min(1).describe(D('setThreadPlace', 'botId')),
      cwd: z.string().min(1).max(4096).nullable().optional().describe(D('setThreadPlace', 'cwd')),
      childHosts: z.array(z.string().min(1).max(200)).max(100).nullable().optional().describe(D('setThreadPlace', 'childHosts')),
    }),
    output: z.object({ channelId: z.string(), threadId: z.string(), botId: z.string(), cwd: z.string().nullable(), childHosts: z.array(z.string()).nullable(), sessionId: z.string().nullable() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => {
      if (ctx.principal?.by !== 'human' || !ctx.setThreadPlace) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      try { return await run(ctx, () => ctx.setThreadPlace(args)); }
      catch (e) { if (e?.code === 'INVALID') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: e.message })); throw e; }
    },
  }),
  defineOp({
    whenStopped: { human: 'wake', background: 'background', backgroundWhen: { absent: 'consumeId' } },
    id: 'channels.nextActions', summary: D('nextActions', 'summary'), risk: 'write',
    riskReason: 'Consumes a suggestion in the conversation composer without sending a post or changing stored data',
    input: z.object({
      channelId: channelId('nextActions'),
      threadId: z.string().min(1).optional().describe(D('nextActions', 'threadId')),
      consumeId: z.string().min(1).optional().describe(D('nextActions', 'consumeId')),
    }),
    output: z.object({
      suggestions: z.array(z.object({ id: z.string(), botId: z.string(), expiresAt: z.number(), action: z.string(), text: z.string() })),
      consumed: z.boolean(),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => {
      if (ctx.principal?.by !== 'human' || !ctx.botNextActions) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      return ctx.botNextActions(args);
    },
  }),
  defineOp({
    // bot へ届く前の人の投稿（送信待ちの行）。画面の道具
    whenStopped: 'background',
    id: 'channels.pending', summary: D('pending', 'summary'), risk: 'read',
    input: z.object({ channelId: channelId('pending'), threadId: postId('pending', 'threadId') }),
    output: z.object({ items: z.array(z.object({ postId: z.string(), botIds: z.array(z.string()) })) }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => (ctx.pendingPosts ? ctx.pendingPosts(args) : { items: [] }),
  }),
  defineOp({
    // 送信待ちのあなたの投稿を取り下げる（［取り消し］・［編集］で本文を入力欄へ戻す）。どの bot にもまだ届け始めていないときだけ
    whenStopped: 'wake',
    id: 'channels.withdrawPending', summary: D('withdrawPending', 'summary'), risk: 'write',
    riskReason: 'Takes back your own post before any bot has received it. Nothing has been delivered yet, so nothing else changes',
    input: z.object({ channelId: channelId('withdrawPending'), postId: postId('withdrawPending') }),
    output: z.object({ withdrawn: z.boolean() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => {
      if (ctx.principal?.by !== 'human' || !ctx.withdrawPending) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      await ownPost(ctx, args);
      try { return await ctx.withdrawPending(args); }
      catch (e) { if (e?.code === 'INVALID') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: e.message })); throw e; }
    },
  }),
  defineOp({
    // スレッドのあなたの投稿を送り直す（編集して再送信・再送信）。その投稿と後ろを取り下げ、
    // スレッドの bot の会話をその手前まで巻き戻してから、新しい本文を書く。画面の道具（人だけ）
    whenStopped: 'wake',
    id: 'channels.resend', summary: D('resend', 'summary'), risk: 'write',
    riskReason: 'Withdraws your post and the posts after it in a thread, rewinds the bot conversations of the thread to before it, and posts the new text. Files changed by the bots and posts in other threads are not undone',
    input: z.object({
      channelId: channelId('resend'), postId: postId('resend'),
      text: z.string().min(1).max(LIMITS.text).describe(D('resend', 'text')),
      attachments: z.array(z.object({ path: z.string().min(1), name: z.string().optional(), mime: z.string().optional() })).max(LIMITS.attachments).optional().describe(D('resend', 'attachments')),
      stopRunning: z.boolean().optional().describe(D('resend', 'stopRunning')),
      clientId: z.string().min(8).max(100).optional().describe(D('resend', 'clientId')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => {
      if (ctx.principal?.by !== 'human' || !ctx.resendThread) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      await ownPost(ctx, args);
      const post = await run(ctx, () => ctx.channels.getPost({ channelId: args.channelId, postId: args.postId }));
      if (!post.threadId) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'the root of a thread cannot be resent; branch instead' }));
      const files = args.attachments?.length ? await describeFiles(ctx, args.attachments) : undefined;
      try {
        return await run(ctx, () => ctx.resendThread({ ...args, threadId: post.threadId, ...(files ? { attachments: files } : {}) }));
      } catch (e) {
        if (e?.code === 'SESSION_RUNNING') throw new OpError('SESSION_RUNNING', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'a bot is still working in this thread; pass stopRunning to stop it' }));
        throw e;
      }
    },
  }),
  defineOp({
    // 失敗した bot のターンをやり直す（失敗の投稿の下の［やり直す］）。人の返信への失敗で間に完了した bot の投稿が無いときだけ
    // 既存の送り直しを使い、それ以外は取り下げ・巻き戻しをせず、今の会話へ内側の知らせを届ける。画面の道具（人だけ）
    whenStopped: 'wake',
    id: 'channels.retry', summary: D('retry', 'summary'), risk: 'write',
    riskReason: 'Retries one failed bot turn. It either resends the human reply that directly caused the turn when nothing would be rewound, or leaves all posts and history in place and tells the current bot conversation to continue the work',
    input: z.object({
      channelId: channelId('retry'), postId: postId('retry'),
      clientId: z.string().min(8).max(100).optional().describe(D('retry', 'clientId')),
    }),
    output: z.object({ action: z.enum(['resent', 'continued']), post: z.unknown().optional(), sessionId: z.string().optional(), channelId: z.string().optional(), threadId: z.string().nullable().optional() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => {
      if (ctx.principal?.by !== 'human' || !ctx.retryTurn) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      try {
        return await run(ctx, () => ctx.retryTurn(args));
      } catch (e) {
        if (e?.code === 'SESSION_RUNNING') throw new OpError('SESSION_RUNNING', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'a bot is still working in this thread' }));
        throw e;
      }
    },
  }),
  defineOp({
    // スレッドをある投稿のところで分ける（「ここから分岐」）。根からその投稿までを写した新しいスレッドができ、
    // スレッドの bot の会話もその手前で分ける。写した投稿は bot を起こさない。画面の道具（人だけ）
    whenStopped: 'wake',
    id: 'channels.branchThread', summary: D('branchThread', 'summary'), risk: 'write',
    riskReason: 'Copies the posts of a thread up to one post into a new thread and forks the bot conversations of the thread at that point. The copies wake no bot and the original thread is not changed',
    input: z.object({ channelId: channelId('branchThread'), threadId: postId('branchThread', 'threadId'), atPostId: postId('branchThread', 'atPostId') }),
    output: z.object({ channelId: z.string(), threadId: z.string() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => run(ctx, async () => {
      if (ctx.principal?.by !== 'human') throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      if (!ctx.branchThread) throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      return ctx.branchThread(args);
    }),
  }),
  defineOp({
    // エージェントに渡した原文（Chats の「エージェントに渡した原文を見る」と同じ）: スレッドの各 bot の会話の履歴から、
    // その投稿を運んだ発言を、包み（<pleiad-channel post="P">・<pleiad-channel-thread>）を分ける前の生の本文で返す。人だけ（画面の道具）
    whenStopped: 'wake',
    paging: { fixed: 'Delivery status of a single post' },
    id: 'channels.deliveries', summary: D('deliveries', 'summary'), risk: 'read',
    input: z.object({ channelId: channelId('deliveries'), postId: postId('deliveries') }),
    output: z.object({ deliveries: z.array(z.object({ botId: z.string(), sessionId: z.string(), at: z.string().nullable(), heard: z.boolean(), text: z.string() })) }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => run(ctx, async () => {
      if (ctx.principal?.by !== 'human') throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      const post = await ctx.channels.getPost(args);
      if (!post) throw new OpError('POST_NOT_FOUND', agentT(ctx.locale, 'ops.errors.POST_NOT_FOUND', { id: args.postId }));
      const channel = await ctx.channels.get({ channelId: args.channelId });
      // 投稿を運んだ会話: スレッドの各 bot の会話。DM の流れの投稿は DM の会話（Bot.dmSessionId）が運ぶ（DM のスレッドの返信は、そのスレッドの会話が運ぶ）
      const sessions = [];
      if (channel.kind === 'dm' && !post.threadId) {
        const bot = channel.botId ? await ctx.bots?.get({ botId: channel.botId }) : null;
        if (bot?.dmSessionId) sessions.push([bot.id, bot.dmSessionId]);
      }
      const th = await ctx.channels.threads.get(args.channelId, post.threadId ?? post.id).catch(() => null);
      for (const [botId, sessionId] of Object.entries(th?.sessions ?? {})) sessions.push([botId, sessionId]);
      const mark = `post="${post.id}"`;
      const heardRe = new RegExp(`<pleiad-channel\\b[^>]*\\spost="${post.id}"[^>]*\\sheard="true"|<pleiad-channel\\b[^>]*\\sheard="true"[^>]*\\spost="${post.id}"`);
      const deliveries = [];
      for (const [botId, sessionId] of sessions) {
        const messages = await ctx.rawMessages?.(sessionId).catch(() => []) ?? [];
        for (const m of messages) {
          if (m?.role !== 'user' || typeof m.text !== 'string' || !m.text.includes(mark)) continue;
          deliveries.push({ botId, sessionId, at: m.at ?? null, heard: heardRe.test(m.text), text: m.text });
        }
      }
      return { deliveries };
    }),
  }),
  defineOp({
    // スレッドへの返信・チャンネルの流れへの投稿を日時を指定して送る（入力欄の送信の日時）。AI には作らせない（sessions.scheduleSend と同じ）
    whenStopped: 'wake',
    id: 'channels.schedulePost', summary: D('schedulePost', 'summary'), risk: 'guarded',
    approvalWords: 'schedule',
    confirm: (ctx, args) => agentT(ctx.locale, args.threadId ? 'ops.channels.schedulePost.confirm' : 'ops.channels.schedulePost.confirmFeed', { thread: args.threadId, channel: args.channelId, at: String(args.at), text: String(args.text ?? '').slice(0, 120) }),
    input: z.object({
      channelId: channelId('schedulePost'), threadId: z.string().min(1).optional().describe(D('schedulePost', 'threadId')),
      text: z.string().min(1).max(LIMITS.text).describe(D('schedulePost', 'text')),
      at: z.union([z.number(), z.string()]).describe(D('schedulePost', 'at')),
      clientId: z.string().min(8).max(100).describe(D('schedulePost', 'clientId')),
      attachments: z.array(z.object({ path: z.string().min(1), name: z.string().optional(), mime: z.string().optional() })).max(LIMITS.attachments).optional().describe(D('schedulePost', 'attachments')),
      to: z.string().min(1).max(80).optional().describe(D('schedulePost', 'to')),
      answerTo: z.string().min(1).max(100).optional().describe(D('schedulePost', 'answerTo')),
    }),
    output: z.object({ id: z.string(), at: z.number() }),
    surfaces: { ui: true, mcp: false, cli: { path: ['channels', 'schedule-post'], positional: ['channelId', 'threadId', 'text'] } },
    handler: async (ctx, args) => run(ctx, async () => {
      if ((await authorOf(ctx)).kind !== 'human') throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'channels' }));
      const files = args.attachments?.length ? await describeFiles(ctx, args.attachments) : undefined;
      return ctx.schedulePost({ ...args, ...(files ? { attachments: files } : {}) });
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'channels.search', summary: D('search', 'summary'), risk: 'read',
    input: z.object({
      query: z.string().trim().min(1).max(200).describe(D('search', 'query')),
      channelId: z.string().min(1).optional().describe(D('search', 'channelId')),
      limit: z.number().int().min(1).max(LIMITS.searchMax).optional().describe(D('search', 'limit')),
    }),
    output: z.object({ hits: z.array(z.unknown()) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'search'], positional: ['query'] } },
    handler: (ctx, args) => run(ctx, () => ctx.channels.search(args, { visible: channelFilter(ctx) })),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'channels.create', summary: D('create', 'summary'), risk: 'write',
    riskReason: 'Creates an empty channel (a name, purpose, default folder and member list). It runs nothing by itself, and a human can create one too, so an agent is treated the same. An AI setting a default folder is raised to guarded by riskOf, because that folder becomes the working place of bots that have no folders of their own',
    input: z.object({
      name: z.string().trim().min(1).max(LIMITS.name + 1).describe(D('create', 'name')),
      purpose: z.string().max(LIMITS.purpose).optional().describe(D('create', 'purpose')),
      cwd: z.string().max(LIMITS.cwd).nullable().optional().describe(D('create', 'cwd')),
      members: z.array(z.string().min(1)).max(LIMITS.members).optional().describe(D('create', 'members')),
    }),
    output: z.unknown(),
    riskOf: (ctx, args) => (ctx.principal?.by === 'agent' && args.cwd ? 'guarded' : 'write'),
    confirm: (_ctx, args) => ({ before: null, loosens: true, rows: [{ path: 'name', before: null, after: args.name }, { path: 'cwd', before: null, after: args.cwd ?? null }] }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'create'], positional: ['name'] } },
    // 作ったチャンネルは、主体のワークスペースのもの（個人は欄なし）。メンバーもそのワークスペースの bot だけ
    handler: async (ctx, args) => run(ctx, async () => ctx.channels.create({ ...args, workspaceId: storedWorkspace(ctx.actorWorkspaceId) }, await authorOf(ctx))),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.update', summary: D('update', 'summary'), risk: 'write',
    riskReason: 'Edits a channel\'s name, purpose, default folder, members, house rules or whether it notifies. Members only decide who is listed there; waking a bot still needs an explicit @ in a post. A human can do the same, so an agent is treated the same, except changing the default folder, which riskOf raises to guarded for an AI (it becomes the working place of bots that have no folders of their own), and turning notifications off, which riskOf also raises to guarded for an AI (it would hide its own completions and failures from the human)',
    input: z.object({
      channelId: channelId('update'),
      name: z.string().trim().min(1).max(LIMITS.name + 1).optional().describe(D('update', 'name')),
      purpose: z.string().max(LIMITS.purpose).optional().describe(D('update', 'purpose')),
      cwd: z.string().max(LIMITS.cwd).nullable().optional().describe(D('update', 'cwd')),
      members: z.array(z.string().min(1)).max(LIMITS.members).optional().describe(D('update', 'members')),
      memo: z.string().max(LIMITS.memo).optional().describe(D('update', 'memo')),
      notify: z.boolean().optional().describe(D('update', 'notify')),
      people: z.array(z.string().min(1).max(128)).max(LIMITS.members).optional().describe(D('update', 'people')),
    }),
    output: z.unknown(),
    riskOf: async (ctx, args) => {
      if (ctx.principal?.by !== 'agent') return 'write';
      // 承認を待つ間に外れた人を招き直さないよう、この呼び出しの対象を追加分に絞る。
      if (args.people) {
        args.people = (await peoplePatch(ctx, args.channelId, args.people, args.members)).map(p => p.uid);
        if (!args.people.length) delete args.people;
        else if (ctx.sharedHost) return 'guarded';
      }
      if (args.cwd === undefined && args.notify === undefined) return 'write';
      const channel = await run(ctx, () => ctx.channels.get({ channelId: args.channelId }));
      if (args.cwd && args.cwd !== (channel.cwd ?? null)) return 'guarded';   // 外す（null）・同じ値は広げないので write
      if (args.notify === false && channel.notify !== false) return 'guarded';   // 通知を止めると AI の完了・失敗が人に届かなくなる。入れる向き・同じ値は write
      return 'write';
    },
    confirm: async (ctx, args) => {
      const channel = args.cwd !== undefined || args.notify !== undefined
        ? await run(ctx, () => ctx.channels.get({ channelId: args.channelId })) : null;
      const rows = [];
      const pendingKey = receiptOf('channels.update', [args.channelId], null);
      if (args.people?.length) rows.push({ path: 'people', before: null, after: ctx.inviteNames.join(', ') });
      if (args.cwd !== undefined) rows.push({ path: 'cwd', before: channel.cwd ?? null, after: args.cwd || null });
      if (args.notify !== undefined) rows.push({ path: 'notify', before: channel.notify !== false, after: args.notify });
      return { pendingKey, before: args.cwd !== undefined ? channel.cwd ?? null : null, loosens: true, rows };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'update'], positional: ['channelId'] } },
    // people（第 2 段 A5）は組織のチャンネル・名簿・権限を確かめて、欄の形に組んでから渡す。同意の有無では消さない
    handler: async (ctx, args) => run(ctx, async () => {
      const author = await authorOf(ctx);
      if (args.people === undefined) return ctx.channels.update(args, author);
      const people = await peoplePatch(ctx, args.channelId, args.people, args.members);
      return ctx.channels.update({ ...args, people }, author);
    }),
  }),
  defineOp({
    whenStopped: 'read',
    id: 'channels.people', summary: D('people', 'summary'), risk: 'read',
    input: z.object({ channelId: channelId('people') }),
    output: z.object({
      enabled: z.boolean(),
      people: z.array(z.object({ uid: z.string(), name: z.string().nullable(), addedBy: z.string().nullable(), addedAt: z.number() })),
      candidates: z.array(z.object({ uid: z.string(), name: z.string().nullable() })),
      canRemove: z.boolean(),
      // ホストのオーナー（uid の無い投稿・requesterUid の無いターンの人）と、この画面の人（メンバーはその人、オーナーはオーナー）。Plus でなければ null
      ownerUid: z.string().nullable(),
      viewerUid: z.string().nullable(),
    }),
    surfaces: { ui: true, mcp: false, cli: false },
    // 組織のチャンネルの人と、招ける人（組織の名簿。名前だけでメールは出さない）。個人のチャンネルは enabled: false で名簿を読まない
    handler: async (ctx, args) => run(ctx, async () => {
      const off = { enabled: false, people: [], candidates: [], canRemove: false, ownerUid: null, viewerUid: null };
      const scope = await channelPeopleScope(ctx, args.channelId);
      if (!scope) return off;
      const { channel, roster, me, role, ownerUid } = scope;
      const people = channelPeople(channel, ownerUid)
        .filter((p) => p.uid)
        .map((p) => ({ uid: p.uid, name: roster.get(p.uid)?.name ?? null, addedBy: p.addedBy ?? null, addedAt: p.addedAt ?? 0 }));
      const inside = new Set(people.map((p) => p.uid));
      const candidates = [...roster].filter(([uid]) => !inside.has(uid)).map(([uid, p]) => ({ uid, name: p.name ?? null }));
      return { enabled: true, people, candidates, canRemove: canRemovePeople(channel, { uid: me, ownerUid, role }), ownerUid, viewerUid: me ?? null };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.archive', summary: D('archive', 'summary'), risk: 'write',
    riskReason: 'Archiving only hides a channel from the list and stops new posts; nothing is deleted and `on: false` brings it back',
    input: z.object({ channelId: channelId('archive'), on: z.boolean().describe(D('archive', 'on')) }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'archive'], positional: ['channelId'] } },
    handler: async (ctx, args) => run(ctx, async () => ctx.channels.archive(args, await authorOf(ctx))),
  }),

  defineOp({
    whenStopped: 'wake',
    id: 'channels.deleteChannel', summary: D('deleteChannel', 'summary'), risk: 'guarded',
    riskReason: 'Permanently removes an archived channel, its threads, posts, and conversations',
    input: z.object({ channelId: channelId('deleteChannel') }),
    output: z.object({ channelId: z.string(), deleted: z.boolean() }),
    confirm: async (ctx, args) => {
      const channel = await run(ctx, () => ctx.channels.get({ channelId: args.channelId }));
      return { before: channel ? { id: channel.id, name: channel.name } : null, loosens: false, rows: [{ path: 'channel', before: channel ? `#${channel.name}` : args.channelId, after: null }] };
    },
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, args) => run(ctx, async () => {
      // 組織のチャンネルを消すのは、作った人と組織の owner・admin（決まったこと 5。同意した PC・クラウドのときだけ。同意の無い PC はオーナーだけが使う）
      const scope = ctx.sharedHost ? await channelPeopleScope(ctx, args.channelId).catch((e) => (e?.code === 'CHANNEL_ROSTER_UNAVAILABLE' ? { unknownRole: true } : Promise.reject(e))) : null;
      if (scope) {
        const channel = scope.channel ?? await ctx.channels.get({ channelId: args.channelId });
        const ownerUid = ctx.ownerUid?.() ?? null;
        const me = scope.me ?? viewerUid(ctx) ?? ownerUid;
        if (!canRemovePeople(channel, { uid: me, ownerUid, role: scope.role ?? null })) {
          throw new OpError('CHANNEL_DELETE_DENIED', agentT(ctx.locale, 'ops.errors.CHANNEL_DELETE_DENIED', { id: args.channelId }));
        }
      }
      return ctx.channels.deleteChannel(args, await authorOf(ctx));
    }),
  }),

  defineOp({
    whenStopped: 'background',
    paging: { fixed: 'Recipients of a single proposed post' },
    id: 'channels.wakePreview', summary: D('wakePreview', 'summary'), risk: 'read',
    input: z.object({ channelId: channelId('wakePreview'), threadId: z.string().min(1).nullable().optional().describe(D('wakePreview', 'threadId')), text: z.string().max(LIMITS.text).describe(D('wakePreview', 'text')) }),
    output: z.object({ required: z.boolean(), botIds: z.array(z.string()) }),
    surfaces: { ui: true, mcp: 'catalog', cli: false },
    handler: async (ctx, args) => run(ctx, async () => {
      const channel = await ctx.channels.get({ channelId: args.channelId });
      const mentions = await ctx.channels.mentionsOf(args.text, { kind: 'human' }, { channelId: args.channelId, actorWorkspaceId: ctx.actorWorkspaceId });
      const group = await groupTargets(ctx.channels, channel, args.threadId, mentions, { botsOnly: true });
      const botIds = group.groups ? botMentions(expandGroups(mentions, group.botIds)) : [];
      // 起こす bot が 0 人なら確認は要らない（確認の画面は出さない）。投稿のほうも、0 人なら confirmedWake を求めない
      return { required: group.groups && botIds.length > 0, botIds };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.post', summary: D('post', 'summary'), risk: 'write', modeGate: false,
    riskReason: 'Writing a message in a channel is what a human and a bot are for, so a read-only or plan-mode bot may reply in its own thread or DM (the handler refuses any other place with READ_ONLY_MODE). It only adds a post; an explicit @ may wake another bot, which runs in that bot\'s own approval mode',
    input: z.object({
      channelId: channelId('post'),
      threadId: z.string().min(1).nullable().optional().describe(D('post', 'threadId')),
      text: z.string().min(1).max(LIMITS.text).describe(D('post', 'text')),
      attachments: z.array(z.object({ path: z.string().min(1), name: z.string().optional(), mime: z.string().optional() })).max(LIMITS.attachments).optional().describe(D('post', 'attachments')),
      new: z.boolean().optional().describe(D('post', 'new')),
      state: z.enum(['checking']).optional().describe(D('post', 'state')),
      confirmedWake: z.array(z.string()).optional().describe(D('post', 'confirmedWake')),
      to: z.string().min(1).max(80).optional().describe(D('post', 'to')),
      clientId: z.string().min(8).max(100).optional().describe(D('post', 'clientId')),
      waitId: z.string().min(1).max(100).optional().describe(D('post', 'waitId')),
      answerTo: z.string().min(1).max(100).optional().describe(D('post', 'answerTo')),
      status: z.string().trim().max(THREAD_STATUS_MAX).optional().describe(D('post', 'status')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'post'], positional: ['channelId', 'text'] } },
    handler: async (ctx, { state, threadId, attachments, confirmedWake, to, clientId, answerTo, status, ...input }) => {
      await ctx.botEnablement?.requireEnabled();
      const author = await authorOf(ctx);
      const args = await homeArgs(ctx, input, { make: author.kind === 'human' });
      if (!args) throw notFound(ctx, input.channelId);
      if (clientId && author.kind !== 'human') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'clientId is only for a human post' }));
      if (clientId) args.clientId = clientId;
      if (answerTo) {
        if (author.kind !== 'human') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'answerTo is only for a human post' }));
        args.answerTo = answerTo;
      }
      // 新しいスレッドの状態（脇の状態の絞り込みを引き継ぐ。web/new-item-defaults.mjs）。人が流れへ書く投稿だけ
      if (status) {
        if (author.kind !== 'human' || threadId) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'status is only for a human post that starts a thread' }));
        args.status = status;
      }
      // 宛先のチップ（to）は人だけ。bot・AI は本文の @ で呼ぶ（強さの確認が @ を数える）
      if (to && author.kind !== 'human') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'to is only for a human post; write @name in the text instead' }));
      if (to) args.to = await plainId(ctx, to);
      const files = attachments?.length ? await describeFiles(ctx, attachments) : null;
      let groupMentions;
      let addedMembers = [];
      if (author.kind === 'human') {
        const channel = await run(ctx, () => ctx.channels.get({ channelId: args.channelId }));
        const mentions = await ctx.channels.mentionsOf(args.text, author, { channelId: args.channelId, actorWorkspaceId: ctx.actorWorkspaceId });
        const group = await groupTargets(ctx.channels, channel, threadId, mentions, groupOpts(ctx, author));
        if (group.groups) {
          const targets = botMentions(expandGroups(mentions, group.botIds));
          if (targets.length && JSON.stringify(confirmedWake) !== JSON.stringify(targets)) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'wake targets changed; confirm again' }));
          // 人の印（everyone・here で解いた人。第 2 段 A4）も mentions に残す（未読の @ と通知が人ごとに数える）
          groupMentions = expandGroups(mentions, group.botIds, group.people);
        }
        // @ の一覧で選んだ（本文に @名前 と書いた）bot がチャンネルのメンバーでなければ、投稿の前にメンバーへ足す。DM・一時チャットには無い
        if (channel.kind === 'channel' && !channel.home) {
          const outside = botMentions(mentions).filter((id) => !(channel.members ?? []).includes(id));
          if (outside.length) {
            await ctx.botEnablement?.requireEnabled();
            // メンバーの上限などで足せなくても、投稿は通す（@ の宛先はメンバーでなくても解ける）
            try {
              await run(ctx, () => ctx.channels.update({ channelId: channel.id, members: [...(channel.members ?? []), ...outside] }, author));
              addedMembers = outside;
            } catch { /* 足せなかった */ }
          }
        }
      }
      // bot の会話のスレッドの中の会話（スレッド・同じチャンネル）では、threadId を省いたらそのスレッド。流れへの新しい投稿は threadId: null と new: true を明示したときだけ
      // （落とした threadId が新しいスレッドを作って、元のスレッドの［止める］から外れるのを防ぐ）
      const sb = author.kind === 'bot' ? await boundBot(ctx) : null;
      const inThread = Boolean(sb?.threadId) && sb.channelId === args.channelId;
      if (inThread && threadId === null && args.new !== true) {
        throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'threadId: null writes to the channel flow, which is not the thread of this conversation; pass new: true with it. Omit threadId to write to this thread' }));
      }
      const target = inThread && threadId === undefined ? sb.threadId : threadId;
      // 置き換えられた会話からは、置き換えられたスレッドへ書けない（1 つのスレッドで bot が投稿する会話は常に 1 つ）。ほかのスレッド・チャンネルは通す
      if (inThread && target === sb.threadId && sb.supersededBy) {
        const gone = await ctx.supersededThread?.(ctx.actor.sessionId);
        if (gone && gone.channelId === args.channelId && gone.threadId === target) {
          throw new OpError('THREAD_SUPERSEDED', agentT(ctx.locale, 'ops.errors.THREAD_SUPERSEDED', { current: gone.current }));
        }
      }
      const origin = inThread && target === null ? { channelId: sb.channelId, threadId: sb.threadId } : undefined;
      await refuseReadOnlyElsewhere(ctx, { channelId: args.channelId, threadId: target });
      // 起こす宛先に強い bot か「子にも許可」が広い会話があれば、投稿は残して起こさず、承認（channels.wake）を出す。人の投稿は確認しない。
      // 今のターンの呼び出し元への返事（defer）は承認カードを出さず、ターンの終わりに returnReply で 1 回だけ届ける
      const heldEntries = author.kind === 'human' ? [] : await run(ctx, () => strongTargets(ctx, args.channelId, args.text, author, target));
      const held = heldEntries.map((h) => h.botId);
      const wakeEntries = heldEntries.filter((h) => !h.defer);
      // 要確認の印は、実行を担う bot（ルーティンの実行を含む）だけが付けられる
      const saved = await run(ctx, () => ctx.channels.post({
        ...args, actorWorkspaceId: ctx.actorWorkspaceId, ...(files ? { attachments: files } : {}), ...(groupMentions ? { mentions: groupMentions } : {}), ...(sb?.taint ? { taint: sb.taint } : {}), ...(target !== undefined ? { threadId: target } : {}), ...(state && author.kind === 'bot' ? { state } : {}),
        ...(author.kind === 'human' ? {} : { hold: held }), ...(origin ? { origin } : {}),
        ...(author.kind === 'bot' || author.kind === 'agent' ? { bySession: ctx.actor.sessionId } : {}),
        // 人の投稿は、書いた時点の証の札を起きる bot のターンへ渡す（投稿には残さない。入力の値は使わない）
        actorProofRef: author.kind === 'human' && typeof ctx.actorProofRef === 'string' ? ctx.actorProofRef : undefined,
      }, author));
      // 起こす宛先に強い bot がいれば承認を出す。ターンの投稿に入った返事も同じ
      if (!wakeEntries.length) return addedMembers.length ? { ...saved, addedMembers } : saved;
      const wake = [];
      for (const { botId } of wakeEntries) {
        const r = await ctx.registry.invoke(ctx.principal, 'channels.wake', { channelId: args.channelId, postId: saved.id, botId }, ctx);
        wake.push({ botId, status: r.pending ? 'pending' : r.ok ? (r.result?.woken ? 'woken' : 'notWoken') : 'denied', ...(r.pending ? { requestId: r.result.requestId, message: r.result.message } : r.ok ? {} : { code: r.code, message: r.error }) });
      }
      return { ...saved, wake, ...(addedMembers.length ? { addedMembers } : {}) };
    },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.wake', summary: D('wake', 'summary'), risk: 'guarded',
    input: z.object({
      channelId: channelId('wake'), postId: postId('wake'),
      botId: z.string().min(1).describe(D('wake', 'botId')),
      reason: z.string().max(500).optional().describe(D('wake', 'reason')),
    }),
    output: z.unknown(),
    // 起こす bot の動くモードを見せる（承認カード）。bot が無ければここで断る（承認のあとに変わったら聞き直す: before にモードを入れる）
    riskOf: async (ctx, args) => {
      await ctx.botEnablement?.requireEnabled();
      if (!(await ctx.bots.approvalOf({ botId: args.botId }))) throw new OpError('BOT_NOT_FOUND', agentT(ctx.locale, 'ops.errors.BOT_NOT_FOUND', { id: args.botId }));
      return 'guarded';
    },
    confirm: async (ctx, args) => {
      const bot = await ctx.bots.approvalOf({ botId: args.botId });
      const who = `${bot.icon} ${bot.name}`.trim();
      const subject = ctx.actor?.sessionId ? await ctx.modeOf?.(ctx.actor.sessionId) : undefined;
      const modeStronger = Boolean(subject && strongerMode(bot.entry, subject));
      const callerHosts = ctx.actor?.sessionId && typeof ctx.effectiveChildHostsOf === 'function'
        ? await ctx.effectiveChildHostsOf(ctx.actor.sessionId)
        : null;
      const channel = await ctx.channels.get({ channelId: args.channelId }).catch(() => null);
      const post = channel ? await ctx.channels.getPost({ channelId: args.channelId, postId: args.postId }).catch(() => null) : null;
      const threadId = channel?.kind === 'dm' ? (post?.threadId ?? null) : (post?.threadId ?? post?.id ?? null);
      const targetHosts = typeof ctx.effectiveChildHostsOf === 'function'
        ? await targetChildHostsOf(ctx, channel, threadId, args.botId, callerHosts)
        : null;
      const hold = wakeHoldReason(modeStronger, targetHosts, callerHosts) ?? { reason: 'mode' };
      const hostsText = hold.reason !== 'mode' ? formatChildHosts(targetHosts, ctx.locale, ctx.hostNameOf) : null;
      const callerText = hold.reason !== 'mode' ? formatChildHosts(callerHosts, ctx.locale, ctx.hostNameOf) : null;
      const note = hold.reason === 'both'
        ? agentT(ctx.locale, 'ops.channels.wake.confirmBoth', { bot: who, mode: bot.label, hosts: hostsText, callerHosts: callerText })
        : hold.reason === 'childHosts'
          ? agentT(ctx.locale, 'ops.channels.wake.confirmHosts', { bot: who, hosts: hostsText, callerHosts: callerText })
          : agentT(ctx.locale, 'ops.channels.wake.confirm', { bot: who, mode: bot.label });
      const rows = [{ path: 'wake', before: null, after: who }];
      if (hold.reason !== 'childHosts') rows.push({ path: 'mode', before: null, after: bot.label });
      if (hold.reason !== 'mode') rows.push({ path: 'hosts', before: callerText, after: hostsText });
      return {
        note,
        before: { botId: bot.id, mode: bot.mode, targetChildHosts: targetHosts, callerChildHosts: callerHosts },
        loosens: true,
        rows,
      };
    },
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'wake'], positional: ['channelId', 'postId', 'botId'] } },
    handler: async (ctx, args) => run(ctx, async () => { await ctx.botEnablement?.requireEnabled(); await refuseHidden(ctx); return { ...(await ctx.wake({ channelId: args.channelId, postId: args.postId, botId: args.botId })), botId: args.botId }; }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.edit', summary: D('edit', 'summary'), risk: 'write',
    riskReason: 'Edits only the caller\'s own post (a human their own, a bot its own, an agent its own conversation\'s)',
    input: z.object({
      channelId: channelId('edit'), postId: postId('edit'),
      // 本文は空でもよいのは、人が添付を残して直すときだけ（下で確かめる）
      text: z.string().max(LIMITS.text).describe(D('edit', 'text')),
      attachments: z.array(z.object({ path: z.string().min(1), name: z.string().optional(), mime: z.string().optional() })).max(LIMITS.attachments).optional().describe(D('edit', 'attachments')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'edit'], positional: ['channelId', 'postId', 'text'] } },
    handler: async (ctx, args) => run(ctx, async () => {
      const { author, post } = await ownPost(ctx, args);
      // 添付を差し替えられるのは人だけ（画面の「編集」）。bot・エージェントは本文だけ直す
      if (author.kind !== 'human' && args.attachments !== undefined) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'only a person can change the attachments of a post' }));
      if (!args.text.trim() && !(args.attachments ?? post.attachments ?? []).length) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.INVALID', { detail: 'text must not be empty' }));
      const sb = author.kind === 'bot' ? await boundBot(ctx) : null;
      if (author.kind === 'bot') await ctx.botEnablement?.requireEnabled();
      if (author.kind !== 'human') return ctx.channels.edit({ ...args, actorWorkspaceId: ctx.actorWorkspaceId, ...(sb?.taint ? { taint: sb.taint } : {}) }, author);
      // 人が直しただけでは bot を起こさない（前に届いた bot には、次に届けるときに edited の包みで伝える）。
      // 直して @ を足したときは、足した bot だけ起こす。チャンネルのメンバーでなければ、channels.post と同じく先にメンバーへ足す
      const channel = await ctx.channels.get({ channelId: args.channelId });
      const added = botMentions(await ctx.channels.mentionsOf(args.text, author, { channelId: args.channelId, actorWorkspaceId: ctx.actorWorkspaceId }))
        .filter((id) => !(post.mentions ?? []).includes(id));
      let addedMembers = [];
      if (added.length && channel.kind === 'channel' && !channel.home) {
        const outside = added.filter((id) => !(channel.members ?? []).includes(id));
        if (outside.length) {
          await ctx.botEnablement?.requireEnabled();
          try {
            await ctx.channels.update({ channelId: channel.id, members: [...(channel.members ?? []), ...outside] }, author);
            addedMembers = outside;
          } catch { /* 足せなくても直しは通す（@ の宛先はメンバーでなくても解ける） */ }
        }
      }
      // 添付は送り直し（channels.resend）と同じく、読めるファイルか確かめて大きさ・種類を付ける。渡さなければ添付は今のまま
      const { attachments, ...rest } = args;
      const files = attachments === undefined ? undefined : attachments.length ? await describeFiles(ctx, attachments) : [];
      const saved = await ctx.channels.edit({ ...rest, ...(files !== undefined ? { attachments: files } : {}), actorWorkspaceId: ctx.actorWorkspaceId }, author);
      const wake = [];
      for (const botId of added.filter((id) => (saved.mentions ?? []).includes(id))) {
        const r = await Promise.resolve(ctx.wake?.({ channelId: args.channelId, postId: args.postId, botId })).catch(() => null);
        wake.push({ botId, status: r?.woken ? 'woken' : 'notWoken' });
      }
      return { ...saved, ...(wake.length ? { wake } : {}), ...(addedMembers.length ? { addedMembers } : {}) };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.delete', summary: D('delete', 'summary'), risk: 'write',
    riskReason: 'Deletes only the caller\'s own post, or, for a person, a bot\'s post outside an organization\'s channel (the thread keeps its shape with a "deleted" row and the text stays in the log), so it cannot widen what an agent can do',
    input: z.object({ channelId: channelId('delete'), postId: postId('delete') }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'delete'], positional: ['channelId', 'postId'] } },
    handler: async (ctx, args) => run(ctx, async () => {
      const { author } = await ownPost(ctx, args, { botPostByHuman: true });
      await ctx.channels.remove(args, author);
      return { deleted: true };
    }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'channels.react', summary: D('react', 'summary'), risk: 'write', modeGate: false,
    riskReason: 'A reaction is one emoji on a post, added or removed by its own author. It is allowed from a read-only or plan-mode bot on posts of its own thread or DM, like a reply',
    input: z.object({
      channelId: channelId('react'), postId: postId('react'),
      emoji: z.string().min(1).max(32).describe(D('react', 'emoji')),
      on: z.boolean().optional().describe(D('react', 'on')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'react'], positional: ['channelId', 'postId', 'emoji'] } },
    handler: async (ctx, { on = true, ...args }) => run(ctx, async () => {
      const author = await authorOf(ctx);
      const post = await ctx.channels.getPost({ channelId: args.channelId, postId: args.postId }).catch(() => null);
      if (post) await refuseReadOnlyElsewhere(ctx, { channelId: args.channelId, threadId: post.threadId ?? post.id });   // スレッドの根は自分の id がスレッドの id
      return ctx.channels.react({ ...args, on, actorProofRef: author.kind === 'human' && typeof ctx.actorProofRef === 'string' ? ctx.actorProofRef : undefined }, author);
    }),
  }),
  defineOp({
    whenStopped: 'background',
    id: 'channels.markRead', summary: D('markRead', 'summary'), risk: 'write',
    riskReason: 'Moves the read position of a channel forward (never back). It only changes unread badges and does not touch any post',
    input: z.object({ channelId: channelId('markRead'), threadId: z.string().min(1).optional().describe(D('markRead', 'threadId')),
      at: z.number().int().positive().optional().describe(D('markRead', 'at')) }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'mark-read'], positional: ['channelId'] } },
    // at は今を超えない（既読の位置は進める向きにしか動かないので、未来の時刻を 1 回入れられると、そのチャンネルの未読の印が二度と付かなくなる）
    // メンバーの画面（ctx.actorUid）の既読は、その人の表へ（オーナーの既読・通知は動かさない。第 2 段 A3）
    handler: (ctx, { channelId: id, threadId, at }) => run(ctx, async () => {
      await refuseHidden(ctx);
      const uid = viewerUid(ctx);
      return ctx.channels.markRead({ channelId: id, threadId, at: Math.min(at ?? Date.now(), Date.now()), ...(uid ? { uid } : {}) });
    }),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'channels.stopThread', summary: D('stopThread', 'summary'), risk: 'write', modeGate: false,
    riskReason: 'Stopping only narrows what runs: it aborts the bots\' running turns in the thread and keeps them from being woken until a human writes again. It is allowed from a read-only or plan-mode bot',
    input: z.object({
      channelId: channelId('stopThread'), threadId: postId('stopThread', 'threadId'),
      // 止めるつもりのターン（確かめを開いた時にスレッドで走っていた bot → 開始時刻 ms。ThreadState.liveSince）。止めるものが無ければ何もしない
      turns: z.record(z.string().max(200), z.number().int().nonnegative()).optional().describe(D('stopThread', 'turns')),
    }),
    output: z.unknown(),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['channels', 'stop-thread'], positional: ['channelId', 'threadId'] } },
    handler: async (ctx, args) => run(ctx, async () => ctx.channels.stopThread(args, await authorOf(ctx))),
  }),
];
