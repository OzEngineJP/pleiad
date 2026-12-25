import { threadActivity } from './work-status.mjs';
import { isInterrupted, interruptUnread } from './interrupt.mjs';
import { attentionCounts, paintOpenSidebars } from './open-sidebar-mark.mjs';
import { otherRowSnapshot, rowMarkState } from './sidebar-marks.mjs';

const NO_IDS = new Set();
const NO_WAITS = new Map();

/** スレッドの止まり方（行の注意の三角）。人が止めた（stopped）か、最後のターンが失敗した（state: 'failed'） */
export const threadStopped = (th) => th?.stopped ?? (th?.state === 'failed' ? { failed: true } : null);

/** スレッドの中の会話の待ちが、全部「回答待ち」（質問・ToDo の返事待ち）か */
function answerWaitOnly(th, state) {
  const waits = Object.values(th.sessions ?? {}).filter(sid => sid && state.waitingIds?.has(sid));
  return waits.length > 0 && waits.every(sid => state.answerWaitIds?.has(sid));
}

/**
 * スレッド 1 つの印の状態（web/sidebar-marks.mjs の rowMarkState の形と answerWait）。脇のチャンネルの行と、チャンネルの画面の
 * スレッドの行（投稿の足元・ボード）が同じ決め方を使う。th は channels.threads の行か ThreadState（sessions・state・live・stopped・unread）、
 * state はそのスレッドがあるホストの稼働状況（runningIds・waitingIds・bgWaiting・answerWaitIds）。本文は読まない。
 * remote のときも state にそのホストの写しを渡す
 */
export function threadMarkState(th, state = {}, { remote = false } = {}) {
  const id = 'thread';
  const activity = threadActivity(th, { runningIds: state.runningIds ?? NO_IDS, waitingIds: state.waitingIds ?? NO_IDS, bgWaiting: state.bgWaiting ?? NO_WAITS });
  // 古いホストでカードが届かないときも、スレッドの索引に載った待ちは残す。
  const waiting = activity.waiting || (remote && (th.state === 'waiting' || Object.values(th.live ?? {}).includes('waiting')));
  const marks = rowMarkState({ id, stopped: threadStopped(th) }, {
    runningIds: activity.running ? new Set([id]) : NO_IDS,
    waitingIds: waiting ? new Set([id]) : NO_IDS,
    bgWaiting: activity.behind ? new Map([[id, activity.behind]]) : NO_WAITS,
    unreadIds: th.unread ? new Set([id]) : NO_IDS,
  });
  return { ...marks, answerWait: waiting && answerWaitOnly(th, state) };
}

// チャンネルのスレッドにいる bot の会話（人が立てたスレッドも、ルーティンが立てたスレッドも）。core/channels/types.mjs の
// isChannelThreadConversation と同じ判定。web は core を読めないので写しを持ち、tests/unit/routine-thread-parity.mjs が一致を確かめる
export const inChannelThread = (bot) => Boolean(bot) && (bot.kind === 'thread' || bot.kind === 'routine') && Boolean(bot.threadId && bot.channelId);

export function sidebarRows(state, visibleRows, hasUnread) {
  // 委譲された子の会話（Pleiad タスク）は一覧に出さない。開くのは「Pleiad タスク」の一覧から。
  // 依頼元の会話を消した子は、開く口が無くなるので一覧に出す
  // bot の会話（Channels のスレッド・DM・ルーティン）は会話としては出さない。スレッドは下の threadRows が 1 スレッド 1 行で出す。
  // DM のスレッドの待ちは Bots の行に出す（web/channels/side-model.mjs の botRowState。スレッドの無いルーティンの会話（試しの実行など）の待ちは、
  // 行を開いても答えるものが無いので Bots の行に出さず、通知のベルのあなた待ちだけに出る）。ルーティンが立てたスレッドの会話は、人が立てたスレッドと同じ
  // （threadRows の 1 行に、走っている・あなた待ち・未読の印を渡す）。待っている会話は脇を開く入口の印にも数える
  // 端末の AI から任された会話（delegation.remote）は、依頼元の会話がこの PC に無いので一覧に出す（⇄ の印つき）
  // 全部の id の集合・id 引きは、委譲された子・bot のスレッドがあるときだけ作る（何千行でも、ふつうは要らない）
  let ids;
  const hasRow = id => (ids ??= new Set(state.sessions.map(s => s.id))).has(id);
  const listed = visibleRows.filter(s => (!s.delegation || s.delegation.remote || !hasRow(s.delegation.parentSessionId)) && (!s.bot || (state.waitingIds.has(s.id) && !inChannelThread(s.bot))));
  const unreadIds = new Set();
  for (const s of listed) if (hasUnread(s)) unreadIds.add(s.id);
  // bot のスレッド（channels.threads の索引）。会話に似た行にして、走っている・あなた待ち・未読の印は会話と同じ集合で渡す
  const runningIds = new Set(state.runningIds), waitingIds = new Set(state.waitingIds);
  // スレッドの行の ◆ の字も会話と同じく分ける。待っている会話が全部「回答待ち」（質問・ToDo の返事待ち）ならそう言う
  const answerWaitIds = new Set(state.answerWaitIds ?? []);
  const bgWaiting = new Map(state.bgWaiting);
  let sessionsById;
  const workOf = (th) => {
    const entries = Object.entries(th.sessions ?? {})
      .map(([botId, sessionId]) => ({ botId, session: (sessionsById ??= new Map(state.sessions.map(s => [s.id, s]))).get(sessionId) }))
      .filter(({ session }) => session?.cwd && !session.unsent);
    if (!entries.length) return {};
    const active = entries.filter(({ botId, session }) => ['working', 'waiting'].includes(th.live?.[botId])
      || state.runningIds.has(session.id) || state.waitingIds.has(session.id));
    const folders = [...new Set(active.map(({ session }) => session.cwd))];
    const picked = (active.length ? active : entries)
      .reduce((a, b) => (b.session.lastModified ?? 0) > (a.session.lastModified ?? 0) ? b : a).session;
    return { cwd: picked.cwd, worktree: picked.worktree, workFolders: folders.length > 1 ? folders : undefined };
  };
  const threadRows = (state.threadIndex?.threads ?? []).map((th) => {
    const id = `thread:${th.channelId}:${th.threadId}`;
    const activity = threadActivity(th, state);
    if (activity.running) runningIds.add(id);
    else if (activity.behind) bgWaiting.set(id, activity.behind);
    if (activity.waiting) {
      waitingIds.add(id);
      if (answerWaitOnly(th, state)) answerWaitIds.add(id);
    }
    if (th.unread) unreadIds.add(id);
    return { id, thread: { channelId: th.channelId, threadId: th.threadId, ...(th.branchOf ? { branch: true } : {}) }, bot: { botId: th.bots?.[0] ?? null, channelId: th.channelId, threadId: th.threadId, kind: 'thread' },
      title: th.title, status: th.status ?? '', lastModified: th.lastAt, stopped: threadStopped(th), ...workOf(th) };
  });
  return { listed, unreadIds, runningIds, waitingIds, answerWaitIds, bgWaiting, threadRows };
}

export function paintSidebar({
  side, frame, t, reads, rows, statuses, sessions, threadIndex, sessionsLoaded, threadsLoaded, stopped = false, stoppedRetry = null, draft = null, freshCloud = false,
  currentId, currentHostId, route, address, work, runningIds, waitingIds, bgWaiting, chromeWaitIds, answerWaitIds,
  backendLabels, pendingRows, pendingStatuses, schedules, external = null, activityForHost = null, others = null,
}) {
  const projection = sidebarRows({ sessions, threadIndex, runningIds, waitingIds, answerWaitIds, bgWaiting }, rows, row => reads.hasUnread(row));
  const { listed, unreadIds, threadRows } = projection;
  const selected = route === 'channels'
    ? address?.threadId && `thread:${address.channelId}:${address.threadId}`
    : currentId;
  const attention = attentionCounts(listed, {
    currentId, waitingIds, unreadIds, busyIds: new Set([...runningIds, ...bgWaiting.keys()]),
  });
  // ほかのホストの行（web/rows/other-rows.mjs）は、自分のホストの一覧を待たずに出す
  const otherChats = others?.rows.filter(row => !row.thread) ?? [], otherThreads = others?.rows.filter(row => row.thread) ?? [];
  for (const row of otherChats) {
    if (row.id === currentId && row.hostId === currentHostId) continue;
    const mark = rowMarkState(row, otherRowSnapshot(row, { offline: others.offline.has(row.hostId), activity: activityForHost?.(row.hostId) }));
    if (mark.waiting) attention.waiting++;
    if (mark.unread && !mark.running && !mark.behind) attention.unread++;
  }
  paintOpenSidebars(attention, t);
  frame.attention(attention);
  frame.syncList();
  const ownReady = sessionsLoaded || Boolean(stoppedRetry) || route === 'channels';
  if (!ownReady && !others?.rows.length) {
    side.skeleton();
    return;
  }
  side.render(ownReady ? [...listed, ...otherChats] : otherChats, {
    offline: others?.offline, outdated: others?.outdated,
    channelWork: channelWorkRows(work),
    stoppedRetry, statuses, currentId: selected ?? null, currentHostId: (route === 'channels' ? address?.hostId : currentHostId) ?? null, runningIds: projection.runningIds, waitingIds: projection.waitingIds,
    chromeWaitIds, answerWaitIds: projection.answerWaitIds, threads: ownReady ? [...threadRows, ...otherThreads] : otherThreads, threadsPending: !ownReady || !stopped && !threadsLoaded, bgWaiting: projection.bgWaiting,
    unreadIds, interrupted: new Map(listed.filter(isInterrupted).map(row =>
      [row.id, { ...row.interrupted, unread: interruptUnread(row, reads.readAt(row.id)) }])),
    draft, freshCloud, backendLabels, pendingRows, pendingStatuses, schedules,
    activityForHost,
    unreadCount: external?.unread ?? 0, moreRows: external?.moreRows ?? false, externalMore: external?.more ?? false, externalLoading: external?.loading ?? false,
  });
}

export function channelWorkRows(work, hostId = null, waits = []) {
  // ターンと裏の作業が重なっても、同じ会話の印は一度だけ数える。
  const channelWork = new Map();
  function addWork(row, id) {
    if (row.workChannelId) channelWork.set(id, { id, hostId, thread: { channelId: row.workChannelId, threadId: row.workThreadId } });
  }
  for (const row of work?.turns ?? []) addWork(row, row.sessionId);
  for (const row of work?.background ?? []) addWork(row, row.sessionId);
  for (const row of work?.tasks ?? []) addWork(row, row.parentSessionId);
  // 回答待ちはターンの外にも残る。通知の行が持つ所属を使い、同じ会話の実行と重ねない。
  for (const { target } of waits) {
    if (target?.channelId && target.threadId && target.sessionId && !channelWork.has(target.sessionId)) {
      addWork({ workChannelId: target.channelId, workThreadId: target.threadId }, target.sessionId);
    }
  }
  return [...channelWork.values()];
}
