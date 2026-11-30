import { runMark, stillMark } from "./arc.mjs";
import { t } from "./i18n.mjs";
// 委譲のタスクの行を画面に持つ（docs/agent-delegation.md「保存・画面・再起動」）。
// running は終わっていないもの・完了通知が届いていないものの短い行（依頼文・振り分けの記録なし）だけを配る。
// 委譲カード・バックグラウンドの一覧が使う過去の分は、開いている会話の分（子孫まで）を delegation.tasks で読んで持ち、
// その上に running の行を重ねる。

const LIVE = new Set(['queued', 'running', 'cancelling']);
const UNDELIVERED = new Set(['none', 'pending', 'delivering']);

/** 会話の分の行（cards: taskId → 行）に running の行を重ねる。running にしか無い行（読む前に始まった委譲）も含める */
export function mergeTasks(cards, live) {
  const byId = new Map(cards);
  for (const r of live ?? []) byId.set(r.taskId, { ...(byId.get(r.taskId) ?? {}), ...r });
  return [...byId.values()];
}

/** この会話と、そこから委譲した子孫の会話の id（rows の親子をたどる） */
export function treeSessions(sessionId, rows) {
  const sessions = new Set(sessionId ? [sessionId] : []);
  if (!sessionId) return sessions;
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows) if (sessions.has(r.parentSessionId) && r.sessionId && !sessions.has(r.sessionId)) { sessions.add(r.sessionId); grew = true; }
  }
  return sessions;
}

/**
 * running が届いたとき、読み直す行の id。この会話の木に入る行のうち、まだ持っていないもの（新しい委譲）と、
 * running から外れたもの（終わって通知が届いた。終わった後の状態・時刻を読む）。prevLive は前の running の行（taskId → 行）
 */
export function tasksToFetch({ cards, live = [], prevLive = new Map(), sessionId }) {
  const sessions = treeSessions(sessionId, [...cards.values(), ...live, ...prevLive.values()]);
  const now = new Set(live.map(r => r.taskId));
  const ids = new Set();
  for (const r of live) if (sessions.has(r.parentSessionId) && !cards.has(r.taskId)) ids.add(r.taskId);
  for (const [id, r] of prevLive) if (!now.has(id) && (cards.has(id) || sessions.has(r.parentSessionId))) ids.add(id);
  return [...ids];
}

/** 読んだ行のうち、まだ終わっていない（か通知が届いていない）のに running に無いもの。読んでいる間に終わったので、もう一度読む */
export function staleTasks(rows, live = []) {
  const now = new Set(live.map(r => r.taskId));
  return rows.filter(r => (LIVE.has(r.status) || UNDELIVERED.has(r.notification)) && !now.has(r.taskId)).map(r => r.taskId);
}

/** One index for the main conversation, work dialog and channel threads. */
export function createTaskIndex({ taskTree, tasks, invalidateTaskTrees }) {
  const owners = new Map();
  const listeners = new Set();
  const roots = new Map();
  let live = new Map();
  let merged = new Map();
  let disposed = false;

  function publish() {
    const cards = new Map();
    for (const root of roots.values()) for (const row of root.rows.values()) {
      if (!older(row, cards.get(row.taskId))) cards.set(row.taskId, row);
    }
    merged = new Map(mergeTasks(cards, [...live.values()]).map(row => [row.taskId, row]));
    for (const fn of listeners) fn();
  }

  function older(row, previous) {
    return row.updatedAt != null && previous?.updatedAt != null && row.updatedAt < previous.updatedAt;
  }

  async function refreshRows(root, ids, retry = true) {
    for (let offset = 0; offset < ids.length; offset += 100) {
      const rows = await tasks(ids.slice(offset, offset + 100)).catch(() => null);
      if (!Array.isArray(rows) || roots.get(root.id) !== root) return;
      for (const row of rows) {
        if (!older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
      }
      publish();
      const stale = staleTasks(rows, [...live.values()]);
      if (retry && stale.length) await refreshRows(root, stale, false);
    }
  }

  function load(root, force = false) {
    if (root.pending && !force) return root.pending;
    const previous = new Map(root.rows);
    const request = taskTree(root.id).catch(() => null).then(rows => {
      if (roots.get(root.id) !== root || root.pending !== request || !Array.isArray(rows)) return;
      root.loaded = true;
      const deliveredSinceStart = [...root.rows.values()].filter(row => row !== previous.get(row.taskId));
      root.rows = new Map(rows.map(row => [row.taskId, older(row, root.rows.get(row.taskId)) ? root.rows.get(row.taskId) : row]));
      for (const row of deliveredSinceStart) {
        if (!older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
      }
      publish();
      return refreshRows(root, staleTasks(rows, [...live.values()]), false);
    }).finally(() => { if (root.pending === request) root.pending = null; });
    root.pending = request;
    return request;
  }

  return {
    all: () => [...merged.values()],
    get: id => merged.get(id),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    watch(ids, listener, { load: loadInitially = true } = {}) {
      if (disposed) throw new Error('Task index is disposed');
      const owner = Symbol();
      const watched = new Set(ids.filter(Boolean));
      const notify = () => listener?.();
      owners.set(owner, watched);
      listeners.add(notify);
      for (const id of watched) {
        let root = roots.get(id);
        if (!root) {
          root = { id, rows: new Map(), pending: null, loaded: false };
          roots.set(id, root);
        }
        if (loadInitially && !root.loaded) void load(root);
      }
      return () => {
        if (!owners.delete(owner)) return;
        listeners.delete(notify);
        for (const id of watched) {
          if (![...owners.values()].some(ids => ids.has(id))) roots.delete(id);
        }
        publish();
      };
    },
    add(id, rows) {
      const root = roots.get(id);
      if (!root) return;
      for (const row of rows) {
        if (!older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
      }
      publish();
    },
    fetch(ids, { roots: requested = [...roots.keys()], known = false } = {}) {
      return Promise.all(requested.map(id => roots.get(id)).filter(Boolean).map(root => {
        const wanted = [...new Set(ids)].filter(id => !known || root.rows.has(id));
        return refreshRows(root, wanted);
      }));
    },
    refresh(ids = [...roots.keys()]) {
      return Promise.all(ids.map(id => roots.get(id)).filter(Boolean).map(root => load(root, true)));
    },
    update(rows = []) {
      if (disposed) return;
      const previous = live;
      live = new Map(rows.map(row => [row.taskId, row]));
      for (const row of rows) {
        const old = previous.get(row.taskId);
        if (!old || old.updatedAt !== row.updatedAt || old.status !== row.status) invalidateTaskTrees(row);
      }
      for (const row of previous.values()) if (!live.has(row.taskId)) invalidateTaskTrees(row);
      for (const root of roots.values()) {
        const ids = tasksToFetch({ cards: root.rows, live: rows, prevLive: previous, sessionId: root.id });
        if (ids.length) void refreshRows(root, ids);
      }
      publish();
    },
    dispose() {
      disposed = true;
      owners.clear();
      listeners.clear();
      roots.clear();
      live.clear();
      merged.clear();
    },
  };
}

export function createClientTaskCards(dependencies) {
  /**
   * いま開いている画面に属する項目か。
   * id の決まっていないターン（走り出したばかり）を「新規セッション」の分として数えてはいけない。
   * 自分が送った直後（submitting）だけ、id 無しを自分の分とみなす。
   */
  function belongsHere(x) {
    if (dependencies.state.current) return x.sessionId === dependencies.state.current;
    return dependencies.state.submitting && !x.sessionId;
  }

  /** 稼働表示のボタンの数と一覧に出す分。同じ規則で数える（tests/unit/work-attribution.mjs） */
  const subagentsHere = () => (dependencies.state.work.subagents ?? []).filter(belongsHere);

  /** 走っている子か。状態を返せないバックエンドの子（status: null）も走っている側に置く（server の count と同じ） */
  const subagentLive = (a) => a.status === "running" || a.status == null;

  let STATE_MARK;

  function stateMark(status) {
    const m = STATE_MARK[status];
    if (!m) return null;
    if (m.shape) return stillMark(m.shape, m.label);
    const run = runMark(m.label);
    run.setAttribute("role", "img");
    run.setAttribute("aria-label", m.label);
    return run;
  }

  let TASK_STATUS;

  let TASK_LIVE;

  let taskIndex;

  let taskRoot = null;

  let releaseTaskRoot;

  let askedTasks;

  function watchTaskRoot(id) {
    if (id === taskRoot) return;
    const previous = releaseTaskRoot;
    taskRoot = id;
    askedTasks.clear();
    releaseTaskRoot = id ? taskIndex.watch([id], undefined, { load: false }) : undefined;
    previous?.();
  }

  let taskPaintPending = false;

  function mountTaskIndex() {
    /**
     * 行の左端に置く状態の印（docs/design-system.md §2.2）。running は回る弧（走っている間だけ DOM に置く）、
     * 終わった子は静止した印。status が null（分からない）なら印を置かない
     */
    STATE_MARK = {
      running: { label: t("dialog.work.state.running") },
      completed: { shape: "done", label: t("dialog.work.state.completed") },
      failed: { shape: "fail", label: t("dialog.work.state.failed") },
      stopped: { shape: "stop", label: t("dialog.work.state.stopped") },
    };
    // Pleiad タスクの状態 -> 行の印（サブエージェントと同じ語彙）。まだ終わっていないものは弧、文字の状態はそのまま残す
    TASK_STATUS = { queued: t('dialog.tasks.status.queued'), running: t('dialog.tasks.status.running'), cancelling: t('dialog.tasks.status.cancelling'),
      waiting: t('dialog.tasks.status.waiting'), completed: t('dialog.tasks.status.completed'), failed: t('dialog.tasks.status.failed'),
      cancelled: t('dialog.tasks.status.cancelled'), interrupted: t('dialog.tasks.status.interrupted'),
      stopUnconfirmed: t('dialog.tasks.status.stopUnconfirmed') };
    TASK_LIVE = new Set(['queued', 'running', 'cancelling']);
    taskIndex = createTaskIndex({
      taskTree: id => dependencies.sessionStore.taskTree(id),
      tasks: ids => dependencies.sessionStore.tasks(ids),
      invalidateTaskTrees: item => dependencies.sessionStore.invalidateTaskTrees(item),
    });
    askedTasks = new Set();
    taskIndex.subscribe(() => {
      if (taskPaintPending) return;
      taskPaintPending = true;
      queueMicrotask(() => { taskPaintPending = false; repaintTasks(); });
    });
    addEventListener('pagehide', event => { if (!event.persisted) taskIndex.dispose(); });
    return { TASK_STATUS, TASK_LIVE, taskIndex, askedTasks };
  }

  let channelTaskListeners;

  let channelTaskRoots;

  let releaseChannelTasks;

  let channelRoots;

  let cardCtx;

  /** 委譲カードを探して描く置き場: Chats の会話と、Channels のスレッド。[置き場, 範囲 | null] */
  const delegateRoots = () => [[dependencies.thread, null], ...channelRoots];

  const notifyWatchers = () => { for (const listener of channelTaskListeners) listener(); };

  let allTasks;

  let taskById;

  function loadTaskCards(id) {
    if (dependencies.state.current !== id || !id) return;
    watchTaskRoot(id);
    askedTasks.clear();
    return taskIndex.refresh([id]);
  }

  function watchSessions(ids, { force = false } = {}) {
    if (ids.length !== channelTaskRoots.length || ids.some(id => !channelTaskRoots.includes(id))) {
      const previous = releaseChannelTasks;
      channelTaskRoots = ids;
      releaseChannelTasks = taskIndex.watch(ids, undefined, { load: !force });
      previous?.();
    }
    if (force) void taskIndex.refresh(ids);
    notifyWatchers();
  }

  function repaintTasks() {
    dependencies.paintDelegateCards();
    dependencies.syncWorkEntry();
    dependencies.activity.sync();
    dependencies.restoreChildSubagents();
    if (dependencies.$('workDialog').open) dependencies.renderBackground();
  }

  function receiveTaskSettings(ev) {
    if (ev.type !== 'agentTaskChanged') return false;
    // 終わったタスクは running に載らないため、既知の行を取り直す（ADR 0134）。
    dependencies.sessionStore.invalidateTaskTrees(ev);
    void taskIndex.fetch([ev.taskId], { known: true });
    return true;
  }

  function taskSubscriptions() {
    channelTaskListeners = new Set();
    channelTaskRoots = [];
    /** Channels の画面の委譲カード（スレッドの作業ログ）の置き場 → そのスレッドの範囲。card → { scope, sessionId, backend }（linkDelegateCard が覚える） */
    channelRoots = new Map();
    cardCtx = new WeakMap();
    allTasks = taskIndex.all;
    taskById = taskIndex.get;
    return { channelTaskListeners, channelRoots, cardCtx, allTasks, taskById };
  }

  return {
    belongsHere, subagentsHere, subagentLive, stateMark, taskRoot, watchTaskRoot,
    mountTaskIndex, delegateRoots, notifyWatchers, loadTaskCards, watchSessions, repaintTasks,
    taskSubscriptions, receiveTaskSettings,
  };
}
