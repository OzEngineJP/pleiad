// 会話の一覧の行（listSessions の行）→ 一覧の行（relay/rows/contract.mjs の Row）。
// ホスト（core/rows/place.mjs）と、止まっているクラウドの読み取り（web/stopped-cloud-read.mjs）が同じ形にするための 1 か所。

export const time = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
export const timeOrNull = v => time(v) || null;

/** 作業フォルダーの末尾の名前だけ。worktree なら元の場所の名前 */
export function folderOf(cwd, worktree) {
  const name = String(worktree?.origin ?? cwd ?? '').split(/[\\/]/).findLast(Boolean);
  return { folder: name ?? null, worktree: Boolean(worktree) };
}

/**
 * 行にする会話だけを残す。bot の会話はスレッドの行で出す。
 * まだ送っていない会話と、依頼元が一覧にある委譲の子は出さない（端末の AI から任された会話は出す）
 */
export function listedSessions(sessions) {
  const ids = new Set(sessions.map(s => s.id));
  return sessions.filter(s => !s.bot && !s.unsent && (!s.delegation || s.delegation.remote || !ids.has(s.delegation.parentSessionId)));
}

export function sessionRow(s, { hostId, workspaceId = null, state = null }) {
  return {
    hostId, id: s.id, kind: 'chat', channelId: null, workspaceId, agent: s.backend,
    title: s.title === '(no title)' ? '' : s.title ?? '', ...folderOf(s.cwd, s.worktree),
    status: s.status || null, state,
    createdAt: time(s.createdAt), activityAt: time(s.lastModified), newsAt: timeOrNull(s.completedAt),
    replyCount: 0, botIds: [], mentionAt: null, readAt: time(s.readAt),
  };
}
