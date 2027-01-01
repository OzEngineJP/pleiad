import { localTime } from "./server-clock.mjs";
// A server left by a finished turn is available infrastructure, not an AI reply in progress.
//
// 数えるのは「終わりが必ず届くので待てるもの」だけ。Claude のバックグラウンドのコマンドは
// 完了通知（task_notification）が来るので `waitable: true` が付いて数える（core/backends/claude-background.mjs）。
// 終わりの合図が無い裏のシェル・端末は、数えると印が消えなくなるので数えない。
import { t } from './i18n.mjs';

// 作業の所属はホストが決める。欄が無いホストでは、従来どおり元の会話で引く。
export const workOwner = row => row.workSessionId ?? ('parentSessionId' in row ? row.parentSessionId : row.sessionId);
export const taskForDisplay = row => row.workSessionId && row.workSessionId !== row.parentSessionId
  ? { ...row, parentSessionId: row.workSessionId } : row;

export const threadWorkSessions = thread => thread?.sessionPredecessors
  ? { ...thread.sessionPredecessors, ...thread.sessions } : thread?.sessions ?? {};

// 会話が切り替わってから次の投稿が届くまで、ToDo は最後に投稿した bot の今の会話で受け取る。
export function threadTodoSession(thread, lastTurn) {
  const sessions = threadWorkSessions(thread);
  return sessions[lastTurn?.botId] ?? lastTurn?.sessionId ?? Object.values(sessions).at(-1) ?? null;
}

export function threadWorkIds(thread, posts = []) {
  return new Set([...Object.values(threadWorkSessions(thread)),
    ...posts.map(p => p.turn?.sessionId)].filter(Boolean));
}

export function threadActivity(thread, { runningIds, waitingIds, bgWaiting, answerWaitIds }) {
  const ids = [...threadWorkIds(thread)];
  const waits = ids.filter(id => waitingIds.has(id));
  const behind = ids.reduce((count, id) => count + (bgWaiting.get(id) ?? 0), 0);
  return {
    running: ids.some(id => runningIds.has(id) && !bgWaiting.has(id))
      || (!behind && (thread.state === 'working' || Object.values(thread.live ?? {}).includes('working'))),
    waiting: waits.length > 0,
    answerWait: waits.length > 0 && waits.every(id => answerWaitIds?.has(id)),
    behind,
  };
}

const waited = (x) => x.waitable === true || (x.kind !== 'shell' && x.kind !== 'terminal');

export function behindOfTasks(tasks, { waiting = false } = {}) {
  const live = (tasks ?? []).filter(waited);
  if (!live.length && !waiting) return null;
  return {
    n: Math.max(1, live.length),
    // 委譲した Pleiad タスクも利用者から見ればサブエージェント。呼び分けない
    label: live.every(x => x.kind === 'agent' || x.kind === 'task') ? t('timeline.behind.subagents')
      : live.every(x => x.kind === 'shell') ? t('timeline.behind.commands')
      : t('activity.waitingBackground'),
  };
}

// Pleiad タスク（pleiad_delegate で委譲した子の会話）のうち、まだ終わっていないもの。
// 依頼元の会話から見ると裏で動いている子なので、サブエージェントと同じく衛星で待つ（完了は必ず届く）
const LIVE_TASK = new Set(['queued', 'running', 'cancelling', 'waiting']);
export function liveTasksOf(tasks, parentSessionId) {
  if (!parentSessionId) return [];
  return (tasks ?? []).filter(x => workOwner(x) === parentSessionId && LIVE_TASK.has(x.status))
    .map(x => ({ kind: 'task', waitable: true, taskId: x.taskId }));
}

/** 同じ会話に引き継がれた分をまとめる。操作に使う行（とくにコマンドの元の会話）は保つ。 */
export function workByOwner(work) {
  const groups = new Map();
  function group(row) {
    const id = workOwner(row);
    if (!groups.has(id)) groups.set(id, { row, turns: [], background: [], tasks: [] });
    return groups.get(id);
  }
  for (const row of work?.turns ?? []) group(row).turns.push(row);
  for (const row of work?.background ?? []) group(row).background.push(row);
  for (const row of work?.tasks ?? []) group(row).tasks.push(row);
  return groups;
}

function behindOfGroup(id, group) {
  if (!group || group.turns.some(turn => turn.phase !== 'waiting')) return null;
  return behindOfTasks([
    ...group.turns.flatMap(turn => turn.background ?? []),
    ...group.background.flatMap(entry => entry.tasks ?? []),
    ...liveTasksOf(group.tasks, id),
  ], { waiting: group.turns.length > 0 });
}

/** 入力欄の上と詳細に出すコマンド。元の会話で操作し、所属でまとめる。 */
export function workCommands(work, owners, belongsHere) {
  const rows = [];
  for (const [id, group] of workByOwner(work)) {
    if (owners ? !owners.has(id) : !belongsHere(group.row)) continue;
    const owner = owners ? { owner: owners.get(id) } : {};
    for (const entry of group.background) {
      for (const task of entry.tasks ?? []) rows.push({ task, entry, ...owner });
    }
    for (const turn of group.turns) {
      for (const task of turn.background ?? []) {
        if (task.kind !== 'agent') rows.push({ task, entry: { sessionId: turn.sessionId, backend: turn.backend }, ...owner });
      }
    }
  }
  return rows;
}

/**
 * running イベント / running コマンドの戻りから、行の印に使う集合を組み立てる（ホストに依らない）。
 * 手元の applyRunning と、ほかのホストの稼働状況の写しが同じ決め方を使う。返す集合は呼ぶたびに新しい
 */
export function runningProjection(work, pending = []) {
  const turns = work?.turns ?? [];
  const running = new Set();
  const behind = new Map();
  const stopping = new Set(turns.filter((t) => t.stopping && t.sessionId).map((t) => t.sessionId));
  for (const [id, group] of workByOwner(work)) {
    if (!id) continue;
    if (group.turns.length) running.add(id);
    const b = behindOfGroup(id, group);
    if (b) behind.set(id, b.n);
  }
  // 中断を押してからサーバーが受け付けるまでの通知でも、走っている間は印を残す。
  for (const id of pending) if (running.has(id)) stopping.add(id);
  return { running, behind, stopping };
}

/**
 * 承認・質問のカードと、開いた待ち（notifications.waits）・ToDo の返事待ちから、行の印に使う集合を組み立てる。
 * 手元とほかのホストで同じ決め方を使う。cards はそのホストのカードだけを渡す（会話の id はホストをまたいで重なりうる）
 */
export function waitingProjection(cards, openWaits = [], todoWaits = []) {
  const waiting = new Set();
  const chromeOnly = new Set(), answerOnly = new Set();
  const list = cards instanceof Map ? cards.values() : cards ?? [];
  for (const card of list) {
    const id = workOwner(card);
    if (!id) continue;
    const chrome = Boolean(card.browserHandoff || card.chromeWait);
    const question = card.kind === 'question';
    if (!waiting.has(id)) {
      waiting.add(id);
      if (chrome) chromeOnly.add(id);
      if (question) answerOnly.add(id);
    } else {
      if (!chrome) chromeOnly.delete(id);
      if (!question) answerOnly.delete(id);
    }
  }
  // 文字の質問（開いた待ちの ask 'text'）。承認などの待ちがある会話はそちらの字を出す（承認が先）
  for (const id of textWaitSessions(openWaits, todoWaits)) {
    if (waiting.has(id)) continue;
    waiting.add(id);
    answerOnly.add(id);
  }
  return { waiting, chromeOnly, answerOnly };
}

/**
 * 会話の文字の質問（ToDo の返事待ち）の行が付く会話の id。行の会話（target.sessionId）と、todoWaits の同じ項目の会話（スレッドの持ち主など）。
 * 生のまま配るこのファイルに置く（web/ui/data/open-waits.mjs は zod を読み、束の中でだけ使う）
 * @param {import('./ui/data/open-waits.mjs').OpenWait[]} items
 * @param {Array<{ itemId: string, scopeKind: string, scopeId: string, sessionIds?: string[] }>} todoWaits
 */
export function textWaitSessions(items, todoWaits = []) {
  const ids = new Set();
  for (const row of items) {
    if (row.wait.ask !== 'text') continue;
    if (row.target?.sessionId) ids.add(row.target.sessionId);
    const src = 'todo' in row.wait.source ? row.wait.source.todo : null;
    if (!src) continue;
    for (const w of todoWaits) {
      if (w.itemId !== src.id) continue;
      if (src.scope && (src.scope.kind !== w.scopeKind || src.scope.id !== w.scopeId)) continue;
      for (const id of w.sessionIds ?? []) ids.add(id);
    }
  }
  return ids;
}

/**
 * 会話に文字の質問（ToDo の人の返事待ち）の「回答待ち」の印を出すか。元はサーバーの開いた待ちの一覧（state.openWaits。web/ui/data/open-waits.mjs）の
 * ask 'text' の行だけ。入力欄の上の「あなた待ち」と同じ元なので、数と印が食い違わない。走っている間に行を載せないのはサーバーが決める
 * （core/notification-sources.mjs の syncTodoWaits）。todoWaits は、行の項目がほかに付く会話（スレッドの持ち主など）を足すのに使う
 */
export function todoWaitShown(state, sessionId) {
  if (!sessionId) return false;
  return textWaitSessions(state.openWaits ?? [], state.todoWaits ?? []).has(sessionId);
}

export function createClientWorkStatus(dependencies) {
  // main が返答を終え、裏の subagent などだけを待っている間（running のターン行の phase が waiting）は、
  // 弧の代わりに衛星（§6）を置き、見出しを「サブエージェントを待っている」にする。
  // その間に来る show()（subagent 側のツール名など）は text に覚えるだけで、見出しは変えない。

  /** ターン行 -> 裏を待っているなら { n, label }、そうでなければ null */
  const currentWork = () => (dependencies.currentActivity?.() ?? dependencies.state).work ?? {};

  /**
   * この画面の会話が裏を待っているか。ターンが走っていればターン行（Claude の phase: waiting）、
   * 走っていなければ running の background（Codex: ターンは終わったがバックグラウンド端末が残っている）
   */
  function behindHere() {
    const id = dependencies.state.current;
    const groups = workByOwner(currentWork());
    if (id) return behindOfGroup(id, groups.get(id));
    for (const [key, group] of groups) if (dependencies.belongsHere(group.row)) return behindOfGroup(key, group);
    return null;
  }

  /** この会話で走っているターンが始まった時刻（この画面の時計の ms）。分からなければ null */
  const turnStartHere = () => localTime((currentWork().turns ?? []).find(dependencies.belongsHere)?.startedAt);

  /** running イベント / running コマンドの戻り。走っているもの・待っているものを一覧と稼働表示へ */
  function syncWaitingStatus() {
    // ほかのホストのカード・開いた待ちは手元の集合へ混ぜない（会話の id はホストをまたいで重なりうる）。
    // 手元のカードは approvals の自分の枠（無ければ従来どおり一覧全部）、開いた待ちは hostId の無い行だけ
    const cards = dependencies.localWaitingCards?.() ?? dependencies.state.waitingCards.values();
    const openWaits = dependencies.state.openWaits ?? [];
    const { waiting, chromeOnly, answerOnly } = waitingProjection(cards, openWaits, dependencies.state.todoWaits ?? []);
    const changed = !sameSet(waiting, dependencies.state.waitingIds) || !sameSet(chromeOnly, dependencies.state.chromeWaitIds) || !sameSet(answerOnly, dependencies.state.answerWaitIds);
    dependencies.state.waitingIds = waiting;
    dependencies.state.chromeWaitIds = chromeOnly;
    dependencies.state.answerWaitIds = answerOnly;
    return changed;
  }

  function applyRunning(work) {
    const previous = dependencies.state.work.turns ?? [];
    dependencies.state.work = work ?? { count: 0, turns: [], subagents: [], background: [] };
    dependencies.hostsChanged?.();
    dependencies.worktreeTurnsChanged(previous, dependencies.state.work.turns ?? []);
    dependencies.taskIndex.update(dependencies.state.work.tasks);
    const { running, behind, stopping } = runningProjection(dependencies.state.work, dependencies.state.stopping);
    // ターンが始まった会話は中断ではなくなる（サーバーも次の一覧で null を返す）
    let resumed = false;
    for (const s of dependencies.state.sessions) if (s.interrupted && running.has(s.id)) { s.interrupted = null; resumed = true; }
    for (const id of running) if (dependencies.resumeSettled(id)) resumed = true;
    // 4 秒ごとの放送で印が変わっていなければ一覧を描き直さない
    const runningChanged = !sameSet(running, dependencies.state.runningIds);
    const changed = resumed || runningChanged
      || behind.size !== dependencies.state.bgWaiting.size || [...behind].some(([id, n]) => dependencies.state.bgWaiting.get(id) !== n);
    dependencies.state.runningIds = running;
    dependencies.state.stopping = stopping;
    dependencies.state.bgWaiting = behind;
    if (dependencies.state.current && (dependencies.currentActivity?.() ?? dependencies.state).runningIds.has(dependencies.state.current)) dependencies.state.submitting = false;
    dependencies.syncRunState();
    dependencies.activity.sync();
    dependencies.paintSettingsNotice();
    // 今更新すると引き継げない会話（ターンの updateStops）を、更新の促しと「入れて再起動」のそばの印へ（docs/specs/host.md）
    dependencies.updatesUi?.setRunningTurns?.(dependencies.state.work.turns ?? [], dependencies.state.work.updateStops);
    if (changed) dependencies.renderSessions();
    // バックグラウンドはこの会話の分だけ稼働表示に出す。他所の分は一覧の行に付く
    dependencies.syncWorkEntry();
    dependencies.restorePastSubagents(dependencies.state.current);
    dependencies.restoreChildSubagents();
    // 開いているダイアログは一覧を描き直し、選んでいる子が動いていれば続きを読み直す（読んでいる位置は保つ）
    if (dependencies.$("workDialog").open) dependencies.renderBackground();
    // 会話の中の委譲カード（振り分けの記録・やり直しの行）
    dependencies.paintDelegateCards();
    // 走り出したばかりのセッションはまだ一覧に無い。そのときだけ取り直す
    for (const id of dependencies.state.runningIds) {
      if (dependencies.state.sessions.some((x) => x.id === id) || dependencies.state.askedFor.has(id)) continue;
      dependencies.state.askedFor.add(id);
      if (id === dependencies.state.current) dependencies.refresh().catch(() => {}); else dependencies.scheduleRefresh().catch(() => {});
      break;
    }
  }

  /** todoWaits イベント（core/server.mjs の refreshTodoWaits）。脇の「回答待ち」と、頭の ToDo の入口の ◆ を描き直す */
  function applyTodoWaits(ev) {
    dependencies.state.todoWaits = Array.isArray(ev?.items) ? ev.items : [];
    if (syncWaitingStatus()) dependencies.renderSessions();
    dependencies.sessionTodo?.paintMark?.();
  }

  /** 開いた待ちの一覧（notifications.waits）が変わった。同じく脇の「回答待ち」と ToDo の ◆ を描き直す */
  function applyOpenWaits(items) {
    dependencies.state.openWaits = Array.isArray(items) ? items.filter(row => !row.hostId) : [];
    if (syncWaitingStatus()) dependencies.renderSessions();
    dependencies.sessionTodo?.paintMark?.();
  }

  const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

  return {
    behindHere, turnStartHere, syncWaitingStatus, applyRunning, applyTodoWaits, applyOpenWaits,
    get runningIds() { return (dependencies.currentActivity?.() ?? dependencies.state).runningIds; },
    get waitingIds() { return dependencies.state.waitingIds; },
  };
}

export function sidebarSchedules(entries) {
  const projected = new Map();
  for (const item of entries) {
    if (item.kind !== 'send') continue;
    const status = projected.get(item.sessionId) ?? { next: null, missed: false };
    if (item.held) status.missed = true;
    else status.next = Math.min(status.next ?? Infinity, item.at);
    projected.set(item.sessionId, status);
  }
  return projected;
}
