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
//   - 共有ホストのメンバー（ホストのオーナーではない人。createFixedScopeNarrow の nonOwner）は、人でも同じ欄で断る（firstOutsideSession）。
//     オーナーは断らない（画面が今のワークスペースの会話しか並べないので、自分の別のワークスペースの会話は名指さない）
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

/**
 * 名指された会話のうち、そのワークスペースの外のものの最初の id（無ければ null）。
 * 画面の経路（WS の命令・HTTP）と操作の関所（共有ホストのメンバーの人の呼び出し）で同じ検査を使う。
 * @param {object} args 命令・操作の入力
 * @param {(id: string) => boolean | Promise<boolean>} inside そのワークスペースの会話か
 * @param {string[]} [extra] 入力の外で名指された会話（命令ごとの絞り込みの 1 件）
 */
export async function firstOutsideSession(args, inside, extra = []) {
  const ids = [...new Set([...extra.filter((id) => typeof id === 'string' && id), ...namedSessions(args)])];
  for (const id of ids) if (!(await inside(id))) return id;
  return null;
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

/**
 * 人の画面（ワークスペースを固定した呼び出し）の関所。ctx.sessions・ctx.app は呼び出し元が先に狭めて渡すので、
 * ここでは委譲の一覧だけを狭める（親もタスクも名指さない一覧のとき）
 * @param {object} o
 * @param {string|null} o.workspaceId
 * @param {object} o.delegation 元の ctx.delegation
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access
 */
export function createFixedScopeNarrow({ workspaceId, delegation, access, nonOwner = false, locale }) {
  return async (actor, args, op) => {
    // 共有ホストのメンバー（ホストのオーナーではない人）が、入っていないワークスペースの会話を id で名指したら、
    // 無い会話と同じ SESSION_NOT_FOUND で断る（在ることを明かさない）。オーナーは断らない（次の行へ進む）
    if (nonOwner) {
      const outside = await firstOutsideSession(args, await access(workspaceId));
      if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
    }
    if (!readsDelegation(op) || args?.parentSessionId || args?.taskIds) return null;
    return { delegation: narrowDelegation(delegation, await access(workspaceId), { workspaceId, agent: false }) };
  };
}

/**
 * @param {object} o
 * @param {(actor: object, op?: object) => Promise<string|null>} o.workspaceOfActor 主体のワークスペース（個人は null）
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access そのワークスペースの会話か（conversationWorkspaceAccess）
 * @param {(workspaceId: string|null) => object} o.sessionsFor そのワークスペースに狭めた ctx.sessions
 * @param {(workspaceId: string|null) => object} o.appFor そのワークスペースに狭めた ctx.app
 * @param {object} [o.delegation] 元の ctx.delegation（渡せば delegation.* の op のときに狭める）
 * @param {string} [o.locale] 断るときの文の言語
 * @returns {(actor: object, args: object, op?: object) => Promise<{ actorWorkspaceId: string|null, sessions: object, app: object, delegation?: object,
 *   sessionInWorkspace?: (id: string) => Promise<boolean> }>}
 */
export function createOpsNarrow({ workspaceOfActor, access, sessionsFor, appFor, delegation, locale }) {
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
    const narrowed = { actorWorkspaceId: workspaceId, sessions: sessionsFor(workspaceId), app: appFor(workspaceId) };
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
