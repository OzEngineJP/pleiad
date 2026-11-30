import { threadActivity } from './work-status.mjs';
import { isInterrupted, interruptUnread } from './interrupt.mjs';
import { attentionCounts, paintOpenSidebars } from './open-sidebar-mark.mjs';

export function sidebarRows(state, visibleRows, hasUnread) {
  // 委譲された子の会話（Pleiad タスク）は一覧に出さない。開くのは「Pleiad タスク」の一覧から。
  // 依頼元の会話を消した子（ADR 0147）は、開く口が無くなるので一覧に出す
  // bot の会話（Channels のスレッド・DM・ルーティン。ADR 0109）は会話としては出さない。スレッドは下の threadRows が 1 スレッド 1 行で出す。
  // DM・ルーティンの待ちは Bots の行に出す。待っている会話は脇を開く入口の印にも数える
  // 端末の AI から任された会話（delegation.remote）は、依頼元の会話がこの PC に無いので一覧に出す（⇄ の印つき）
  const ids = new Set(state.sessions.map(s => s.id));
  const listed = visibleRows.filter(s => (!s.delegation || s.delegation.remote || !ids.has(s.delegation.parentSessionId)) && (!s.bot || (state.waitingIds.has(s.id) && s.bot.kind !== 'thread')));
  const unreadIds = new Set(listed.filter(s => hasUnread(s)).map(s => s.id));
  // bot のスレッド（channels.threads の索引）。会話に似た行にして、走っている・あなた待ち・未読の印は会話と同じ集合で渡す
  const runningIds = new Set(state.runningIds), waitingIds = new Set(state.waitingIds);
  const bgWaiting = new Map(state.bgWaiting);
  const threadRows = (state.threadIndex?.threads ?? []).map((th) => {
    const id = `thread:${th.channelId}:${th.threadId}`;
    const activity = threadActivity(th, state);
    if (activity.running) runningIds.add(id);
    else if (activity.behind) bgWaiting.set(id, activity.behind);
    if (activity.waiting) waitingIds.add(id);
    if (th.unread) unreadIds.add(id);
    return { id, thread: { channelId: th.channelId, threadId: th.threadId, ...(th.branchOf ? { branch: true } : {}) }, bot: { botId: th.bots?.[0] ?? null, channelId: th.channelId, threadId: th.threadId, kind: 'thread' },
      title: th.title, status: th.status ?? '', lastModified: th.lastAt, stopped: th.stopped };
  });
  return { listed, unreadIds, runningIds, waitingIds, bgWaiting, threadRows };
}

export function paintSidebar({
  side, frame, t, reads, rows, statuses, sessions, threadIndex, sessionsLoaded, threadsLoaded,
  currentId, route, address, runningIds, waitingIds, bgWaiting, chromeWaitIds, answerWaitIds,
  backendLabels, pendingRows, pendingStatuses, schedules,
}) {
  const projection = sidebarRows({ sessions, threadIndex, runningIds, waitingIds, bgWaiting }, rows, row => reads.hasUnread(row));
  const { listed, unreadIds, threadRows } = projection;
  const selected = route === 'channels'
    ? address?.threadId && `thread:${address.channelId}:${address.threadId}`
    : currentId;
  const attention = attentionCounts(listed, {
    currentId, waitingIds, unreadIds, busyIds: new Set([...runningIds, ...bgWaiting.keys()]),
  });
  paintOpenSidebars(attention, t);
  frame.attention(attention);
  frame.syncList();
  if (!sessionsLoaded && route !== 'channels') {
    side.skeleton();
    return;
  }
  side.render(listed, {
    statuses, currentId: selected ?? null, runningIds: projection.runningIds, waitingIds: projection.waitingIds,
    chromeWaitIds, answerWaitIds, threads: threadRows, threadsPending: !threadsLoaded, bgWaiting: projection.bgWaiting,
    unreadIds, interrupted: new Map(listed.filter(isInterrupted).map(row =>
      [row.id, { ...row.interrupted, unread: interruptUnread(row, reads.readAt(row.id)) }])),
    draft: null, backendLabels, pendingRows, pendingStatuses, schedules,
  });
}
