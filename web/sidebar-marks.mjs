// 脇の行と見出しの印の「決め方」を 1 か所で決める（docs/design-system.md §6）。
// 描き方（markNode）は web/side.mjs。ここは DOM を持たない（CI の web 全体の DOM 操作の基準を増やさないため、描く側は side.mjs に置く）。

/**
 * 行 1 つの状態。kind は見出しに使う最も強い値、activityKind は「あなた待ち」の字と一緒に行へ出す動きの印。
 * 強さ: waiting → running → behind → stopped → missed → scheduled → unread
 */
export function rowMarkState(s, last) {
  const behind = last.bgWaiting?.get(s.id) ?? 0;
  const running = Boolean(last.runningIds?.has(s.id) && !behind);
  const waiting = Boolean(last.waitingIds?.has(s.id));
  const stopped = last.interrupted?.get(s.id) ?? (s.stopped ? {} : null);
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
 * 行の集まり（見出し・器・bot）の状態。見出しには送信予定の時計・「送信予定を過ぎた」は出さないので、
 * 強さの順は あなた待ち → 弧 → 衛星 → 中断 → 未読 だけ。activityKind はあなた待ちを除いた最も強いもの。
 * 衛星の数とあなた待ちの数は集める。中断は 1 つでも未読なら未読の濃さ（stopped.unread）。
 */
export function groupMarkState(rows, last, { directUnread = 0, waiting = false, running = false } = {}) {
  // 全部の行を 1 回の走査で数える（何千行でも配列を何本も作らない）
  let behind = 0, anyRunning = false, anyUnread = false, waitingCount = waiting ? 1 : 0;
  const stoppedList = [];
  for (const row of rows ?? []) {
    const s = rowMarkState(row, last);
    behind += s.behind ?? 0;
    if (s.running) anyRunning = true;
    if (s.unread) anyUnread = true;
    if (s.waiting) waitingCount++;
    if (s.stopped) stoppedList.push(s.stopped);
  }
  const unread = directUnread > 0 || anyUnread;
  const stopped = stoppedList.length
    ? { ...stoppedList[0], unread: stoppedList.some((x) => x.unread !== false) }
    : null;
  const activityKind = running || anyRunning ? 'running'
    : behind ? 'behind'
    : stopped ? 'stopped'
    : unread ? 'unread'
    : null;
  return { kind: waitingCount ? 'waiting' : activityKind, activityKind, behind, unread, stopped, waitingCount };
}
