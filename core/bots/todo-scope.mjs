// 会話の ToDo の持ち主（Issue #462）。bot のスレッドの会話は「会話」ではなく「bot とスレッド」に属する。
// 候補の切り替え（#261）で同じスレッドに会話が増えても、前の会話で足した項目が新しい会話から同じ一覧として見える。
// 変換はこの 1 つの関数（todoScopeOf）に閉じる。ops・dispatch の末尾の文脈・ほかのスレッドの一覧・気がかり・委譲の反映は、
// すべてこれを通す。普通の会話・委譲の子・心拍は今までどおり会話ごと。
//
//   持ち主の id: thread は `${botId}:${threadId}`（bot をまたいで混ざらない）、session は sessionId
import { isChannelThreadConversation } from '../channels/types.mjs';

export const THREAD_SCOPE_SEP = ':';

/** 今の会話は全接続（宛先の指定なし）。前の会話は実際に開いている接続だけに、会話ごとにまとめる。 */
export function threadTodoRecipients(scopeId, { currentSession, sockets, watching, watchingModal, watchingWindows, botOf }) {
  const targets = new Map();
  const scope = parseThreadTodoScope(scopeId);
  if (!scope) return targets;
  const current = currentSession(scope.botId, scope.threadId);
  if (current) targets.set(current, undefined);
  for (const ws of sockets) {
    if (ws.readyState !== ws.OPEN) continue;
    for (const id of [watching.get(ws), watchingModal.get(ws), ...(watchingWindows.get(ws) ?? [])]) {
      if (!id || id === current) continue;
      if (!targets.has(id)) {
        const owner = todoScopeOf(id, botOf(id));
        if (owner.kind !== 'thread' || owner.id !== scopeId) continue;
        targets.set(id, new Set());
      }
      targets.get(id).add(ws);
    }
  }
  return targets;
}

export function threadTodoScopeId(botId, threadId) {
  return `${botId}${THREAD_SCOPE_SEP}${threadId}`;
}

/** thread の持ち主の id を { botId, threadId } に戻す（形が違えば null） */
export function parseThreadTodoScope(id) {
  const text = typeof id === 'string' ? id : '';
  const at = text.indexOf(THREAD_SCOPE_SEP);
  if (at <= 0 || at === text.length - 1) return null;
  return { botId: text.slice(0, at), threadId: text.slice(at + 1) };
}

/**
 * 会話の sessionId と、その会話の bot の脇の記録（session_fields の 'bot'）から、ToDo の持ち主を決める。
 * チャンネルのスレッドの会話（isChannelThreadConversation。人が立てたスレッドも、ルーティンが立てたスレッドも同じ）で botId がある
 * ものだけ「bot とスレッド」。スレッドの無い会話（ルーティンの試し実行・心拍・記憶の整理）は会話ごと。
 */
export function todoScopeOf(sessionId, bot) {
  if (isChannelThreadConversation(bot) && bot.botId) {
    return { kind: 'thread', id: threadTodoScopeId(bot.botId, bot.threadId) };
  }
  return { kind: 'session', id: sessionId };
}

/**
 * 会話の記録（store.getAll() の値。{ bot } か、bot の項目そのもの）から、チャンネルを消すときに一緒に消す
 * スレッドの持ち主の id を作る（重複なし・決まった順）。別の bot・別のチャンネル・DM・普通の会話は入れない。
 * 会話を消す前に集めること（消した後では、そのスレッドの持ち主が分からなくなる）。
 */
export function channelThreadScopes(metas, channelId) {
  const ids = new Set();
  for (const meta of metas ?? []) {
    const bot = meta?.bot ?? meta;
    if (!isChannelThreadConversation(bot) || bot.channelId !== channelId || !bot.botId) continue;
    ids.add(threadTodoScopeId(bot.botId, bot.threadId));
  }
  return [...ids].sort();
}
