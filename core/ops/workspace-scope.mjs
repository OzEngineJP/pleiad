// 操作の関所（core/ops/registry.mjs の invoke）で、呼んだ主体をその主体のワークスペースへ狭める。
// 会話の workspaceId は info.workspaceId（個人・Pleiad が持たない会話は null。core/conversations.mjs の conversationWorkspaceAccess）。
//
// 主体のワークスペース（workspaceOfActor が決める。サーバーの opsDeps）:
//   - AI（会話に束縛された呼び出し）… その会話のワークスペース
//   - 人の画面・束縛されない CLI … デスクトップで選んでいるワークスペース（ブラウザー版は、その窓の browserWorkspaceKey に固定）
//
// 狭めるもの:
//   - ctx.sessions（list・rows）と ctx.app（searchSessions・sessionRoots・sentMessages・running）を、そのワークスペースの会話だけに差し替える
//   - ctx.actorWorkspaceId … 主体のワークスペース（作る bot・会話に付ける。個人は null）
//   - AI が最上位の入力の欄（sessionId・parentSessionId・sourceSessionId・sessionIds）でほかのワークスペースの会話を名指したら、
//     無い会話と同じ SESSION_NOT_FOUND で断る（在ることを明かさない）。人は断らない（画面は今のワークスペースの会話しか並べない）。
//     入れ子の欄（routines の schedule.scope.sessionIds など）はここでは見ない
//   - 持ち物（チャンネル・bot の定義・ToDo・記憶の bot の層・brain）も同じ形で閉じる。下の「持ち物」の節
//   - ctx.sessionInWorkspace(id)（AI だけ）… op が入力の欄の外で選んだ会話（sessions.send の転送先）が同じ所かを、op の中で確かめる
//   - ctx.delegation（委譲のタスク。delegation.* の op のときだけ）… 一覧は、依頼元の会話がそのワークスペースのタスクだけ。
//     AI の get・instructions は、依頼元が外のタスクを無いタスク（TASK_NOT_FOUND）にする。
//     人は、親もタスクも名指さない一覧（バックグラウンドの一覧）だけを狭める（会話の委譲カード・通知から開く詳細は今までどおり）
import { agentT } from '../i18n.mjs';
import { OpError } from './registry.mjs';

/** 会話を名指す、最上位の入力の欄（sessionIds は配列） */
export const SESSION_ARG_KEYS = Object.freeze(['sessionId', 'parentSessionId', 'sourceSessionId']);

/** 入力が名指す会話の id（重なりなし） */
export function namedSessions(args) {
  if (!args || typeof args !== 'object') return [];
  const ids = SESSION_ARG_KEYS.map((key) => args[key]);
  if (Array.isArray(args.sessionIds)) ids.push(...args.sessionIds);
  return [...new Set(ids.filter((id) => typeof id === 'string' && id))];
}

/** ctx.delegation を狭める op か（委譲のタスクを読む op は delegation.* にまとまっている） */
export const readsDelegation = (op) => typeof op?.id === 'string' && op.id.startsWith('delegation.');

/**
 * ctx.delegation（サーバーの opsDeps の delegation）を、そのワークスペースの会話から委譲したタスクだけに狭める。
 * 依頼元が無いタスク・Pleiad が持たない会話のタスクは個人のもの（会話の workspaceId が無いのと同じ）。
 * @param {object} delegation 元の ctx.delegation（list(owner)・get(taskId, offset)・instructions(taskId) ほか）
 * @param {(id: string) => boolean} allowed そのワークスペースの会話か（access の返り値）
 * @param {object} o
 * @param {string|null} o.workspaceId
 * @param {boolean} o.agent AI の呼び出しなら、get・instructions も依頼元が外のタスクを null にする
 */
export function narrowDelegation(delegation, allowed, { workspaceId, agent }) {
  if (!delegation) return delegation;
  const inside = (r) => Boolean(r) && (r.parentSessionId ? allowed(r.parentSessionId) : workspaceId === null);
  return {
    ...delegation,
    list: (owner) => (delegation.list(owner) ?? []).filter(inside),
    ...(agent ? {
      get: (taskId, offset) => { const r = delegation.get(taskId, offset); return inside(r) ? r : null; },
      instructions: (taskId) => (inside(delegation.get(taskId)) ? delegation.instructions(taskId) : null),
    } : {}),
  };
}

// ---- 持ち物（チャンネル・bot の定義・記憶・ToDo・brain）。bot とそのチャンネルは、作ったワークスペースのもの（bot.workspaceId。個人は無し）。
// 組み込みの bot（plain。「bot なし」）はどのワークスペースにも居る。チャンネルの持ち主は channel.workspaceId（無ければ個人。DM は bot に従う。一時チャットは個人）。
//   - AI が最上位の入力の欄でほかのワークスペースのチャンネル・bot を名指したら、無いものと同じ CHANNEL_NOT_FOUND・BOT_NOT_FOUND で断る（在ることを明かさない）。
//     無い id は断らない（handler が自分の「無い」で答える）。人は断らない（画面は今のワークスペースのものしか並べない）
//   - ctx.workspaceScope … 一覧・検索を主体のワークスペースへ狭める部品（AI・人どちらにも渡す。handler が使う）

/** チャンネルを名指す、最上位の入力の欄 */
export const CHANNEL_ARG_KEYS = Object.freeze(['channelId']);
/** bot を名指す、最上位の入力の欄（どの op でも） */
export const BOT_ARG_KEYS = Object.freeze(['botId']);
/** bot の id の並びの欄（チャンネルのメンバー・起こす bot の確認） */
export const BOT_LIST_ARG_KEYS = Object.freeze(['members', 'confirmedWake']);
/** channels.* だけで bot を指す欄（投稿・予約投稿の宛先）と、memory.* だけで bot を指す欄（記憶の層） */
const BOT_ARG_KEYS_BY_AREA = Object.freeze({ channels: ['to'], memory: ['layer'] });
/** id の欄に入るが、bot・チャンネルの id ではない呼び名 */
const ALIASES = new Set(['self', 'plain', 'home', 'user', 'you', 'here', 'everyone']);

/** 入力が名指すチャンネル・bot の id（重なりなし。呼び名は除く）。op の領域（channels・memory）で見る欄が増える */
export function namedBelongings(args, op) {
  const out = { channelIds: [], botIds: [] };
  if (!args || typeof args !== 'object') return out;
  const area = typeof op?.id === 'string' ? op.id.split('.')[0] : '';
  const text = (v) => (typeof v === 'string' && v && !ALIASES.has(v) ? [v] : []);
  for (const key of CHANNEL_ARG_KEYS) out.channelIds.push(...text(args[key]));
  for (const key of [...BOT_ARG_KEYS, ...(BOT_ARG_KEYS_BY_AREA[area] ?? [])]) out.botIds.push(...text(args[key]));
  for (const key of BOT_LIST_ARG_KEYS) if (Array.isArray(args[key])) for (const v of args[key]) out.botIds.push(...text(v));
  out.channelIds = [...new Set(out.channelIds)];
  out.botIds = [...new Set(out.botIds)];
  return out;
}

/**
 * 持ち物を主体のワークスペースへ狭める部品（ctx.workspaceScope）。
 * @param {object} o
 * @param {string|null} o.workspaceId 主体のワークスペース（個人は null）
 * @param {boolean} o.enforce AI の呼び出しか（名指しの断りは AI だけ）
 * @param {object} o.belongings サーバーの持ち物の引き当て
 * @param {(id: string) => Promise<{ workspaceId?: string|null, plain?: boolean }|null>} o.belongings.bot bot の持ち主（無ければ null）
 * @param {() => Promise<object[]>} o.belongings.bots bot の一覧（workspaceId・plain つき）
 * @param {(id: string) => Promise<{ workspaceId?: string|null }|null>} o.belongings.channel チャンネルの持ち主（無ければ null。'home' は一時チャット）
 * @param {string} [o.locale]
 */
export function createBelongingsScope({ workspaceId, enforce, belongings, locale }) {
  const ws = workspaceId ?? null;
  const same = (value) => (value ?? null) === ws;
  const botVisible = (bot) => Boolean(bot) && (bot.plain === true || same(bot.workspaceId));
  const channelVisible = (channel) => Boolean(channel) && same(channel.workspaceId);
  // 無い id は「見える」に数える（handler が自分の BOT_NOT_FOUND・CHANNEL_NOT_FOUND で答え、ここでは在り方を明かさない）
  const botInWorkspace = async (id) => { const b = await belongings.bot(id).catch(() => null); return !b || botVisible(b); };
  const channelInWorkspace = async (id) => { const c = await belongings.channel(id).catch(() => null); return !c || channelVisible(c); };
  return {
    workspaceId: ws, enforce: Boolean(enforce), botVisible, channelVisible, botInWorkspace, channelInWorkspace,
    /** このワークスペースの bot の id（記憶の層・一覧の絞り込み） */
    botIds: async () => (await belongings.bots()).filter(botVisible).map((b) => b.id),
    /** 名指した持ち物がほかのワークスペースにあれば、無いものと同じに断る */
    async refuseOutside(args, op) {
      const { channelIds, botIds } = namedBelongings(args, op);
      for (const id of channelIds) if (!(await channelInWorkspace(id))) throw new OpError('CHANNEL_NOT_FOUND', agentT(locale, 'ops.errors.CHANNEL_NOT_FOUND', { id }));
      for (const id of botIds) if (!(await botInWorkspace(id))) throw new OpError('BOT_NOT_FOUND', agentT(locale, 'ops.errors.BOT_NOT_FOUND', { id }));
    },
  };
}

/**
 * 人の画面（ワークスペースを固定した呼び出し）の関所。ctx.sessions・ctx.app は呼び出し元が先に狭めて渡すので、
 * ここでは委譲の一覧（親もタスクも名指さない一覧のとき）と、持ち物の絞り込み（ctx.workspaceScope）を渡す
 * @param {object} o
 * @param {string|null} o.workspaceId
 * @param {object} o.delegation 元の ctx.delegation
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access
 * @param {object} [o.belongings] createBelongingsScope の belongings（渡せば ctx.workspaceScope を渡す）
 * @param {string} [o.locale]
 */
export function createFixedScopeNarrow({ workspaceId, delegation, access, belongings, locale }) {
  return async (actor, args, op) => {
    const narrowed = {};
    if (belongings) narrowed.workspaceScope = createBelongingsScope({ workspaceId, enforce: false, belongings, locale });
    if (readsDelegation(op) && !args?.parentSessionId && !args?.taskIds) {
      narrowed.delegation = narrowDelegation(delegation, await access(workspaceId), { workspaceId, agent: false });
    }
    return Object.keys(narrowed).length ? narrowed : null;
  };
}

/**
 * @param {object} o
 * @param {(actor: object, op?: object) => Promise<string|null>} o.workspaceOfActor 主体のワークスペース（個人は null）
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access そのワークスペースの会話か（conversationWorkspaceAccess）
 * @param {(workspaceId: string|null) => object} o.sessionsFor そのワークスペースに狭めた ctx.sessions
 * @param {(workspaceId: string|null) => object} o.appFor そのワークスペースに狭めた ctx.app
 * @param {object} [o.delegation] 元の ctx.delegation（渡せば delegation.* の op のときに狭める）
 * @param {object} [o.belongings] チャンネル・bot の持ち主の引き当て（createBelongingsScope。渡せば AI の名指しを断り、ctx.workspaceScope を渡す）
 * @param {string} [o.locale] 断るときの文の言語
 * @returns {(actor: object, args: object, op?: object) => Promise<{ actorWorkspaceId: string|null, sessions: object, app: object, delegation?: object,
 *   sessionInWorkspace?: (id: string) => Promise<boolean> }>}
 */
export function createOpsNarrow({ workspaceOfActor, access, sessionsFor, appFor, delegation, belongings, locale }) {
  return async (actor, args, op) => {
    const workspaceId = (await workspaceOfActor(actor, op)) ?? null;
    const agent = actor?.by === 'agent';
    let allowed;
    const allowedHere = async () => (allowed ??= await access(workspaceId));
    if (agent) {
      const named = namedSessions(args).filter((id) => id !== actor.sessionId);
      if (named.length) {
        const inside = await allowedHere();
        const outside = named.find((id) => !inside(id));
        if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
      }
    }
    const scope = belongings ? createBelongingsScope({ workspaceId, enforce: agent, belongings, locale }) : null;
    if (agent && scope) await scope.refuseOutside(args, op);
    const narrowed = { actorWorkspaceId: workspaceId, sessions: sessionsFor(workspaceId), app: appFor(workspaceId), ...(scope ? { workspaceScope: scope } : {}) };
    // AI の op が入力の欄の外で会話を選んだとき（sessions.send の転送先など）に、同じ所の会話かを確かめる
    if (agent) narrowed.sessionInWorkspace = async (id) => (await allowedHere())(id);
    // 人（束縛されない CLI・HTTP）は、画面と同じく名指さない一覧だけを狭める
    const pinned = !agent && (args?.parentSessionId || args?.taskIds);
    if (delegation && readsDelegation(op) && !pinned) {
      narrowed.delegation = narrowDelegation(delegation, await allowedHere(), { workspaceId, agent });
    }
    return narrowed;
  };
}
