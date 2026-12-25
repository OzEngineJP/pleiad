// 脇の行と見出しの印の「決め方」を 1 か所で決める。
// 描き方（markNode）は web/side.mjs。ここは DOM を持たない（CI の web 全体の DOM 操作の基準を増やさないため、描く側は side.mjs に置く）。
import { EMPTY_HOST_ACTIVITY } from './host-activity.mjs';
import { isUnreadCompletion } from './unread.mjs';

/**
 * 行 1 つの状態。kind は見出しに使う最も強い値、activityKind は「あなた待ち」の字と一緒に行へ出す動きの印。
 * 強さ: waiting → running → behind → stopped → missed → scheduled → unread
 */
export function rowMarkState(s, last) {
  const behind = last.bgWaiting?.get(s.id) ?? 0;
  const running = Boolean(last.runningIds?.has(s.id) && !behind);
  const waiting = Boolean(last.waitingIds?.has(s.id));
  // スレッドの行の stopped は、人が止めた（理由なし）か、最後のターンの失敗（{ failed: true }。web/sidebar-rows.mjs の threadStopped）
  const stopped = last.interrupted?.get(s.id) ?? (s.stopped ? (s.stopped.failed ? { failed: true } : {}) : null);
  const sched = last.schedules?.get(s.id);
  const moving = running || Boolean(behind);
  const missed = !moving && !stopped && Boolean(sched?.missed);
  const sendAt = !moving && !stopped && !sched?.missed && Number.isFinite(sched?.next) ? sched.next : null;
  const unread = Boolean(last.unreadIds?.has(s.id));
  const activityKind = running ? 'running'
    : behind ? 'behind'
    : stopped ? 'stopped'
    : missed ? 'missed'
    : sendAt ? 'scheduled'
    : unread ? 'unread'
    : null;
  return {
    kind: waiting ? 'waiting' : activityKind,
    activityKind, waiting, running, behind, stopped, missed, sendAt, unread,
  };
}

/**
 * ほかのホストの行（web/rows/other-rows.mjs）の、rowMarkState へ渡す材料。つながっている間は、そのホストの稼働状況の写しから。
 * 切れている間は動いているか分からないので、未読だけを出す
 * @param {object} row
 * @param {{ offline: boolean, activity?: object }} o activity は web/host-activity.mjs の activityForHost
 */
export function otherRowSnapshot(row, { offline, activity }) {
  const live = !offline && activity || EMPTY_HOST_ACTIVITY, only = new Set([row.id]);
  const unread = isUnreadCompletion(row.completedAt, Math.max(row.readAt ?? 0, live.reads?.get(row.id) ?? 0));
  return {
    ...live,
    // スレッドの中の会話は行から分からない。稼働状況が届く前の会話と同じく、ホストが行にまとめた状態を使う
    ...(!offline && (row.thread || live === EMPTY_HOST_ACTIVITY) && {
      runningIds: row.state === 'working' ? only : null, waitingIds: row.state === 'waiting' ? only : null }),
    unreadIds: unread ? only : null,
    interrupted: row.state === 'failed' && !offline ? new Map([[row.id, { ...(row.thread && { failed: true }), unread }]]) : null,
  };
}

/**
 * 行の集まり（見出し・器・bot）の状態。見出しには送信予定の時計・「送信予定を過ぎた」は出さないので、
 * 強さの順は あなた待ち → 弧 → 衛星 → 中断 → 未読 だけ。activityKind はあなた待ちを除いた最も強いもの。
 * 衛星の数とあなた待ちの数は集める。中断は 1 つでも未読なら未読の濃さ（stopped.unread）。
 */
export function groupMarkState(rows, last, options = {}) {
  return combineMarkStates(rows, (row) => rowMarkState(row, last), options);
}

/**
 * 行の状態（rowMarkState の形）の集まりを、見出しの状態にまとめる（groupMarkState と同じ決め方）。
 * チャンネルの画面のボードが、畳んだ節の見出しにスレッドの印をまとめるのに使う
 */
export function combineMarkStates(items, stateOf = (x) => x, { directUnread = 0, waiting = false, running = false } = {}) {
  // 全部の行を 1 回の走査で数える（何千行でも配列を何本も作らない）
  let behind = 0, anyRunning = false, anyUnread = false, waitingCount = waiting ? 1 : 0;
  const stoppedList = [];
  for (const row of items ?? []) {
    const s = stateOf(row);
    behind += s.behind ?? 0;
    if (s.running) anyRunning = true;
    if (s.unread) anyUnread = true;
    if (s.waiting) waitingCount++;
    if (s.stopped) stoppedList.push(s.stopped);
  }
  const unread = directUnread > 0 || anyUnread;
  const stopped = stoppedList.length
    ? { ...stoppedList[0], failed: stoppedList.every((x) => x.failed) || undefined, unread: stoppedList.some((x) => x.unread !== false) }
    : null;
  const activityKind = running || anyRunning ? 'running'
    : behind ? 'behind'
    : stopped ? 'stopped'
    : unread ? 'unread'
    : null;
  return { kind: waitingCount ? 'waiting' : activityKind, activityKind, behind, unread, stopped, waitingCount };
}
