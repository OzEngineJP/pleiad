// 会話の ToDo の持ち主（Issue #462）。bot のスレッドの会話は「会話」ではなく「bot とスレッド」に属する。
// 候補の切り替え（#261）で同じスレッドに会話が増えても、前の会話で足した項目が新しい会話から同じ一覧として見える。
// 変換はこの 1 つの関数（todoScopeOf）に閉じる。ops・dispatch の末尾の文脈・ほかのスレッドの一覧・気がかり・委譲の反映は、
// すべてこれを通す。普通の会話・DM・委譲の子・心拍は今までどおり会話ごと。
//
//   持ち主の id: thread は `${botId}:${threadId}`（bot をまたいで混ざらない）、session は sessionId
export const THREAD_SCOPE_SEP = ':';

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
 * スレッドの会話（kind が 'thread' で botId と threadId がある）だけ「bot とスレッド」。ほかは会話ごと。
 */
export function todoScopeOf(sessionId, bot) {
  if (bot?.kind === 'thread' && bot.botId && bot.threadId) {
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
    if (bot?.kind !== 'thread' || bot.channelId !== channelId || !bot.botId || !bot.threadId) continue;
    ids.add(threadTodoScopeId(bot.botId, bot.threadId));
  }
  return [...ids].sort();
}
