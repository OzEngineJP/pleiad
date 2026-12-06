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
 * @param {object} o
 * @param {(actor: object) => Promise<string|null>} o.workspaceOfActor 主体のワークスペース（個人は null）
 * @param {(workspaceId: string|null) => Promise<(id: string) => boolean>} o.access そのワークスペースの会話か（conversationWorkspaceAccess）
 * @param {(workspaceId: string|null) => object} o.sessionsFor そのワークスペースに狭めた ctx.sessions
 * @param {(workspaceId: string|null) => object} o.appFor そのワークスペースに狭めた ctx.app
 * @param {string} [o.locale] 断るときの文の言語
 * @returns {(actor: object, args: object) => Promise<{ actorWorkspaceId: string|null, sessions: object, app: object }>}
 */
export function createOpsNarrow({ workspaceOfActor, access, sessionsFor, appFor, locale }) {
  return async (actor, args) => {
    const workspaceId = (await workspaceOfActor(actor)) ?? null;
    if (actor?.by === 'agent') {
      const named = namedSessions(args).filter((id) => id !== actor.sessionId);
      if (named.length) {
        const allowed = await access(workspaceId);
        const outside = named.find((id) => !allowed(id));
        if (outside) throw new OpError('SESSION_NOT_FOUND', agentT(locale, 'ops.errors.SESSION_NOT_FOUND', { id: outside }));
      }
    }
    return { actorWorkspaceId: workspaceId, sessions: sessionsFor(workspaceId), app: appFor(workspaceId) };
  };
}
