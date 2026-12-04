// 脇の行と見出しの印を 1 か所で決める（docs/design-system.md §6）。
// 状態の判定（rowMarkState）と描き方（markNode）を分けずに使わない。
import { runMark, satMark } from './arc.mjs';
import { el, svgEl } from './dom.mjs';
import { t } from './i18n.mjs';
import { timeText } from './schedule-times.mjs';
import { warnMark, interruptLabel } from './interrupt.mjs';

export function unreadMark() {
  const mark = svgEl('svg', { viewBox: '0 0 14 14', class: 'unread-mark', role: 'img', 'aria-label': t('sidebar.unread') });
  const title = svgEl('title');
  title.textContent = t('sidebar.unread');
  mark.append(title, svgEl('circle', { cx: 7, cy: 7, r: 4.5, fill: 'currentColor' }));
  return mark;
}

/** 脇の行の時計の印と時刻の字（「◷ 14:20」「◷ 2:30 に再開」）。 */
function scheduleMark(text, label = text) {
  const mark = el('span', 'row-sched');
  const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: 12, cy: 12, r: 8 }), svgEl('path', { d: 'M12 7v5l3 2' }));
  mark.append(svg, document.createTextNode(text));
  mark.setAttribute('aria-label', label);
  return mark;
}

/** 承認待ちの印。器の見出しでは文言を出さず ◆ だけ（2 件以上なら数を添える） */
export function approvalMark(n) {
  const label = n > 1 ? t('sidebar.waitingCount', { count: n }) : t('sidebar.waiting');
  const m = el('span', 'wait only', n > 1 ? String(n) : '');
  m.setAttribute('role', 'img');
  m.setAttribute('aria-label', label);
  m.title = label;
  return m;
}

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
  const states = (rows ?? []).map((s) => rowMarkState(s, last));
  const any = (key) => states.some((s) => s[key]);
  const behind = states.reduce((n, s) => n + (s.behind ?? 0), 0);
  const unread = directUnread > 0 || any('unread');
  const stoppedList = states.filter((s) => s.stopped).map((s) => s.stopped);
  const stopped = stoppedList.length
    ? { ...stoppedList[0], unread: stoppedList.some((x) => x.unread !== false) }
    : null;
  const activityKind = running || any('running') ? 'running'
    : behind ? 'behind'
    : stopped ? 'stopped'
    : unread ? 'unread'
    : null;
  const waitingCount = states.filter((s) => s.waiting).length + (waiting ? 1 : 0);
  return { kind: waitingCount ? 'waiting' : activityKind, activityKind, behind, unread, stopped, waitingCount };
}

/**
 * 状態の値から印を 1 つ作る。waiting は場所に合わせて approval（◆）・dot（行の印）・text（行の字）を選ぶ。
 * labels.running は見出し・bot の行で変える。stopped は詳細のある会話では理由を引く。
 */
export function markNode(state, { waiting = 'approval', waitingLabel, runningLabel, stoppedLabel, stoppedRead } = {}) {
  if (!state?.kind) return null;
  if (state.kind === 'waiting') {
    if (waiting === 'text') return el('span', 'wait', waitingLabel ?? t('sidebar.waiting'));
    if (waiting === 'dot') {
      const m = el('span', 'wait only', '');
      m.setAttribute('role', 'img');
      m.setAttribute('aria-label', waitingLabel ?? t('sidebar.waiting'));
      return m;
    }
    return approvalMark(1);   // 見出しは ◆ だけ。数を添えるのは親の行の要約（famSummary）
  }
  if (state.kind === 'running') return runMark(runningLabel ?? t('activity.turnRunning'));
  if (state.kind === 'behind') return satMark(state.behind ?? state.n ?? 1, t('activity.behindCount', { count: state.behind ?? state.n ?? 1 }));
  if (state.kind === 'stopped') return warnMark(stoppedLabel ?? (state.stopped && Object.keys(state.stopped).length ? interruptLabel(state.stopped) : interruptLabel(null)), { read: stoppedRead ?? state.stopped?.unread === false });
  if (state.kind === 'missed') return warnMark(t('schedule.sideMissed'));
  if (state.kind === 'scheduled') return scheduleMark(t('schedule.sideSend', { time: timeText(state.sendAt) }));
  if (state.kind === 'unread') return unreadMark();
  return null;
}

/** 行に出す動きの印（あなた待ちの有無とは別）。 */
export function activityMarkNode(state, options) {
  return markNode({ ...state, kind: state?.activityKind ?? null }, options);
}
