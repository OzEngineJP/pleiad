import { ownHostIdOrNull } from './host-ref.mjs';
import { taskForDisplay } from './work-status.mjs';
import { runMark, stillMark } from "./arc.mjs";
import { t } from "./i18n.mjs";
// 委譲のタスクの行を画面に持つ（docs/specs/host.md）。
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
export function tasksToFetch({ cards, live = [], prevLive = new Map(), sessionId, outline = new Map() }) {
  // outline: 木の骨組み（まだ全部の行は読んでいない）。どの会話の木に入るかの判断にだけ使う
  const sessions = treeSessions(sessionId, [...cards.values(), ...outline.values(), ...live, ...prevLive.values()]);
  const now = new Set(live.map(r => r.taskId));
  const ids = new Set();
  for (const r of live) if (sessions.has(r.parentSessionId) && !cards.has(r.taskId)) ids.add(r.taskId);
  for (const [id, r] of prevLive) if (!now.has(id) && (cards.has(id) || outline.has(id) || sessions.has(r.parentSessionId))) ids.add(id);
  return [...ids];
}

/** 読んだ行のうち、まだ終わっていない（か通知が届いていない）のに running に無いもの。読んでいる間に終わったので、もう一度読む */
export function staleTasks(rows, live = []) {
  const now = new Set(live.map(r => r.taskId));
  return rows.filter(r => (LIVE.has(r.status) || UNDELIVERED.has(r.notification)) && !now.has(r.taskId)).map(r => r.taskId);
}

// 会話番号と委譲番号はホスト内でだけ一意。監視・実行中の配信・表示用の行を同じ単位で分ける。
export function createHostTaskIndexes(store, repaint, currentHostId = ownHostIdOrNull, noteSessionHost) {
  const indexes = new Map();
  function remember(rows, hostId) {
    if (hostId) for (const row of rows ?? []) {
      if (row.sessionId && !row.host) noteSessionHost?.(row.sessionId, hostId);
    }
    return rows;
  }
  function forHost(hostId = ownHostIdOrNull()) {
    if (!indexes.has(hostId)) {
      const index = createTaskIndex({
        taskTrees: (ids, options) => store.taskTrees(ids, { ...options, hostId }),
        taskPage: store.taskPage && ((ids, page) => store.taskPage(ids, page, { hostId }).then(result => {
          for (const group of result?.groups ?? []) remember(group.rows, hostId);
          return result;
        })),
        taskOutlines: (ids, options) => store.taskOutlines(ids, { ...options, hostId }),
        tasks: ids => store.tasks(ids, { hostId }).then(rows => remember(rows, hostId)),
        invalidateTaskTrees: item => store.invalidateTaskTrees(item, { hostId }),
      });
      if (repaint) index.subscribe(repaint);
      indexes.set(hostId, index);
    }
    return indexes.get(hostId);
  }
  return {
    forHost,
    forScope: scope => forHost(scope?.hostId ?? currentHostId()),
    // 詳細が届く前でも running の札から子を開けるよう、描画より先に接続先を覚える。
    update: (rows, hostId = ownHostIdOrNull()) => forHost(hostId).update(remember(rows, hostId)),
    // 切断中に始まって終わった委譲は running に出ない。監視中だけ今読み直し、ほかは次に開くときに読む。
    reconnect(hostId) {
      const index = indexes.get(hostId);
      if (!index) return;
      store.invalidateTaskTrees(undefined, { hostId });
      return index.refreshOutline();
    },
    dispose() { for (const index of indexes.values()) index.dispose(); indexes.clear(); },
  };
}

/** One index for the main conversation, work dialog and channel threads. */
export function createTaskIndex({ taskTree, taskTrees, taskOutlines, taskPage, tasks, invalidateTaskTrees }) {
  const owners = new Map();
  const listeners = new Set();
  const roots = new Map();
  let live = new Map();
  let merged = new Map();
  let disposed = false;
  // 骨組みだけで行の中身をまだ読んでいない子（stub: true）。merged に無いものだけ。publish のたびに作り直す
  let stubs = null;

  function publish() {
    const cards = new Map();
    for (const root of roots.values()) for (const row of root.rows.values()) {
      if (!older(row, cards.get(row.taskId))) cards.set(row.taskId, row);
    }
    merged = new Map(mergeTasks(cards, [...live.values()]).map(row => [row.taskId, row]));
    stubs = null;
    for (const fn of listeners) fn();
  }

  /**
   * 骨組みの行から、全部の行をまだ持たない子の行を作る。running の配信・読んだ全部の行があれば merged に入るので、
   * ここに出るのは骨組みしか持たない行だけ（走っている印は骨組みの状態で出し、中身は見えている行だけを id で読む）
   */
  function stubRows() {
    if (stubs) return stubs;
    stubs = new Map();
    for (const root of roots.values()) for (const row of root.outline?.values() ?? []) {
      if (merged.has(row.taskId) || stubs.has(row.taskId)) continue;
      stubs.set(row.taskId, { ...row, stub: true });
    }
    return stubs;
  }

  function older(row, previous) {
    return row.updatedAt != null && previous?.updatedAt != null && row.updatedAt < previous.updatedAt;
  }

  /**
   * 会話ごとに集めた「読み直す行」を、まとめて 1 回（100 件ずつ）で読んで各会話へ配る。
   * plan は Map<root, Set<taskId>>。会話ごとに要求していたのをやめた（スレッドは会話が多く、
   * running の放送のたびに会話の数だけ agentTasks を出していた。Issue #466）
   */
  async function refreshRows(plan, retry = true) {
    const ids = new Set();
    for (const set of plan.values()) for (const id of set) ids.add(id);
    if (!ids.size) return;
    const all = [...ids], stalePlan = new Map();
    for (let offset = 0; offset < all.length; offset += 100) {
      const slice = all.slice(offset, offset + 100);
      const rows = await tasks(slice).catch(() => null);
      if (!Array.isArray(rows)) return;
      const byId = new Map(rows.map(row => [row.taskId, row]));
      for (const [root, wanted] of plan) {
        if (roots.get(root.id) !== root) continue;
        const got = slice.map(id => byId.get(id)).filter(row => row && wanted.has(row.taskId));
        for (const row of got) if (!older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
        const stale = retry ? staleTasks(got, [...live.values()]) : [];
        if (!stale.length) continue;
        if (!stalePlan.has(root)) stalePlan.set(root, new Set());
        for (const id of stale) stalePlan.get(root).add(id);
      }
      publish();
    }
    if (stalePlan.size) await refreshRows(stalePlan, false);
  }

  function applyTree(root, rows, previous) {
    root.loaded = true;
    const deliveredSinceStart = [...root.rows.values()].filter(row => row !== previous.get(row.taskId));
    root.rows = new Map(rows.map(row => [row.taskId, older(row, root.rows.get(row.taskId)) ? root.rows.get(row.taskId) : row]));
    for (const row of deliveredSinceStart) {
      if (!older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
    }
    publish();
  }

  // まとめて読む口が無いときは、会話ごとに読む（古い呼び出し元）
  const readTrees = taskTrees ?? (ids => Promise.all(ids.map(id => taskTree(id).then(rows => [id, rows], () => [id, null]))).then(entries => new Map(entries)));

  /** まだ読んでいない会話の木を 1 回の要求でまとめて読む。force なら持っていても読み直す */
  function loadMany(list, force = false) {
    const targets = [...new Set(list)].filter(root => root && roots.get(root.id) === root && (force || (!root.loaded && !root.pending)));
    if (!targets.length) return Promise.resolve();
    const previous = new Map(targets.map(root => [root, new Map(root.rows)]));
    const request = readTrees(targets.map(root => root.id), { refresh: force }).catch(() => null).then(groups => {
      if (!groups) return;
      const stalePlan = new Map();
      for (const root of targets) {
        if (roots.get(root.id) !== root || root.pending !== request) continue;
        const rows = groups.get(root.id);
        if (!Array.isArray(rows)) continue;
        applyTree(root, rows, previous.get(root));
        const stale = staleTasks(rows, [...live.values()]);
        if (stale.length) stalePlan.set(root, new Set(stale));
      }
      if (stalePlan.size) return refreshRows(stalePlan, false);
    }).finally(() => { for (const root of targets) if (root.pending === request) root.pending = null; });
    for (const root of targets) root.pending = request;
    return request;
  }

  const load = (root, force = false) => loadMany([root], force);

  /**
   * 木の骨組みだけを読む（補助パネルを閉じている間。全部の行は、パネルに出す行・カードの行を id で読む）。
   * 全部の行を読んでいる最中の会話は読まない（読み直しの force は、全部の行を読み終えた会話でも骨組みを読む＝閉じている間に増えた子を拾う）。骨組みを返せない相手（古いホスト）は全部の行が返るが、骨組みとして使える
   */
  async function readPage(targets, size, more) {
    const first = targets[0];
    if (!first || first.paging) return;
    const start = more ? first.next : { index: 0, offset: 0 };
    if (!start) return;
    first.paging = true;
    try {
      let remaining = size;
      for (let i = start.index; i < targets.length && remaining > 0; i += 100) {
        const chunk = targets.slice(i, i + 100);
        const offset = i === start.index ? start.offset : 0;
        const result = await taskPage(chunk.map(root => root.id), { size: remaining, offset }).catch(() => null);
        if (!result || roots.get(first.id) !== first) return;
        for (const group of result.groups) {
          const root = chunk.find(r => r.id === group.id);
          if (!root || roots.get(root.id) !== root) continue;
          root.outlined = true;
          if (group.live != null) root.counts = { live: group.live, ended: group.ended };
          if (!offset || !root.outline) root.outline = new Map();
          for (const row of group.rows) {
            root.outline.set(row.taskId, row);
            if (typeof row.task === 'string' && !older(row, root.rows.get(row.taskId))) root.rows.set(row.taskId, row);
          }
          remaining -= group.rows.length;
        }
        first.next = result.next != null ? { index: i, offset: result.next }
          : i + 100 < targets.length ? { index: i + 100, offset: 0 } : null;
        if (result.next != null) break;
      }
    } finally {
      first.paging = false;
      publish();
    }
  }

  function loadOutline(list, force = false) {
    if (!taskOutlines) return loadMany(list);
    const targets = [...new Set(list)].filter(root => root && roots.get(root.id) === root && !root.pending && (force || (!root.loaded && !root.outlined && !root.outlining)));
    if (!targets.length) return Promise.resolve();
    const request = taskOutlines(targets.map(root => root.id), { refresh: force }).catch(() => null).then(groups => {
      if (!groups) return;
      for (const root of targets) {
        if (roots.get(root.id) !== root || root.outlining !== request) continue;
        const rows = groups.get(root.id);
        if (rows?.id === root.id) {
          root.counts = { live: rows.live, ended: rows.ended };
          root.outlined = true;
          continue;
        }
        if (!Array.isArray(rows)) continue;
        root.outline = new Map(rows.map(row => [row.taskId, row]));
        root.outlined = true;
      }
      publish();
    }).finally(() => { for (const root of targets) if (root.outlining === request) root.outlining = null; });
    for (const root of targets) root.outlining = request;
    return request;
  }

  return {
    askedTasks: new Set(),
    counts: id => roots.get(id)?.counts,
    page(ids, size, more = false) {
      const targets = ids.map(id => roots.get(id)).filter(Boolean);
      if (!taskPage) return loadOutline(targets, true);
      return readPage(targets, size, more);
    },
    // outline: true なら、全部の行をまだ読んでいない子の骨組みの行（stub: true）も含める（入口の数・パネルの一覧）
    all: ({ outline = false } = {}) => outline ? [...merged.values(), ...stubRows().values()] : [...merged.values()],
    get: (id, { outline = false } = {}) => merged.get(id) ?? (outline ? stubRows().get(id) : undefined),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    watch(ids, listener, { load: loadInitially = true, outline = false } = {}) {
      if (disposed) throw new Error('Task index is disposed');
      const owner = Symbol();
      const watched = new Set(ids.filter(Boolean));
      const notify = () => listener?.();
      owners.set(owner, watched);
      listeners.add(notify);
      const toLoad = [];
      for (const id of watched) {
        let root = roots.get(id);
        if (!root) {
          root = { id, rows: new Map(), pending: null, loaded: false, outline: null, outlined: false, outlining: null };
          roots.set(id, root);
        }
        if ((loadInitially || outline) && !root.loaded) toLoad.push(root);
      }
      // 会話の数だけ要求しない。開いたスレッドの会話の木は 1 回にまとめる（Issue #466）
      if (toLoad.length) void (loadInitially ? loadMany(toLoad) : loadOutline(toLoad));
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
      const wanted = [...new Set(ids)], plan = new Map();
      for (const id of requested) {
        const root = roots.get(id);
        if (!root) continue;
        const list = wanted.filter(x => !known || root.rows.has(x) || root.outline?.has(x));
        if (list.length) plan.set(root, new Set(list));
      }
      return refreshRows(plan);
    },
    refresh(ids = [...roots.keys()]) {
      return loadMany(ids.map(id => roots.get(id)).filter(Boolean), true);
    },
    /** 会話を開くときはそのホストの保存済みの骨組みを使い、明示的な更新では読み直す。 */
    refreshOutline(ids = [...roots.keys()], { force = true } = {}) {
      return loadOutline(ids.map(id => roots.get(id)).filter(Boolean), force);
    },
    update(rows = []) {
      if (disposed) return;
      rows = rows.map(taskForDisplay);
      const previous = live;
      // 終了しても通知を届けるまでは同じ ID が配信に残る。動作中と終了の内訳も見直す。
      const countsChanged = previous.size !== rows.length || rows.some(row =>
        !previous.has(row.taskId) || LIVE.has(previous.get(row.taskId).status) !== LIVE.has(row.status));
      live = new Map(rows.map(row => [row.taskId, row]));
      for (const row of rows) {
        const old = previous.get(row.taskId);
        if (!old || old.updatedAt !== row.updatedAt || old.status !== row.status) invalidateTaskTrees(row);
      }
      for (const row of previous.values()) if (!live.has(row.taskId)) invalidateTaskTrees(row);
      const plan = new Map();
      for (const root of roots.values()) {
        const ids = tasksToFetch({ cards: root.rows, live: rows, prevLive: previous, sessionId: root.id, outline: root.outline ?? undefined });
        if (ids.length) plan.set(root, new Set(ids));
      }
      if (countsChanged) void loadOutline([...roots.values()].filter(root => root.counts || root.outlining), true);
      if (plan.size) void refreshRows(plan);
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
  const subagentsHere = () => ((dependencies.currentActivity?.() ?? dependencies.state).work?.subagents ?? []).filter(belongsHere);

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

  let taskRootHostId;
  function watchTaskRoot(id, hostId = dependencies.currentHostId()) {
    if (id === taskRoot && hostId === taskRootHostId) return;
    taskRootHostId = hostId;
    const previous = releaseTaskRoot;
    taskRoot = id;
    taskIndex.forHost(taskRootHostId).askedTasks.clear();
    releaseTaskRoot = id ? taskIndex.forHost(hostId).watch([id], undefined, { load: false }) : undefined;
    previous?.();
  }

  let taskPaintPending = false;

  function mountTaskIndex() {
    /**
     * 行の左端に置く状態の印。running は回る弧（走っている間だけ DOM に置く）、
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
    taskIndex = createHostTaskIndexes(dependencies.sessionStore, () => {
      if (taskPaintPending) return;
      taskPaintPending = true;
      queueMicrotask(() => { taskPaintPending = false; repaintTasks(); });
    }, dependencies.currentHostId, dependencies.noteSessionHost);
    addEventListener('pagehide', event => { if (!event.persisted) taskIndex.dispose(); });
    return { TASK_STATUS, TASK_LIVE, taskIndex };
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

  function loadTaskCards(id, options) {
    if (dependencies.state.current !== id || !id) return;
    watchTaskRoot(id);
    taskIndex.forHost(taskRootHostId).askedTasks.clear();
    // 木の全部の行は、パネルを開いていても読まない。入口の数・一覧の構造に要る骨組みだけ読み、
    // 全部の行は、パネルに出している行・会話の中のカードの行を id で読む
    return taskIndex.forHost(taskRootHostId).refreshOutline([id], options);
  }

  let channelHostId;
  function watchSessions(ids, { force = false, hostId } = {}) {
    if (hostId !== channelHostId || ids.length !== channelTaskRoots.length || ids.some(id => !channelTaskRoots.includes(id))) {
      const previous = releaseChannelTasks;
      taskIndex.forHost(hostId).askedTasks.clear();
      channelHostId = hostId;
      channelTaskRoots = ids;
      releaseChannelTasks = taskIndex.forHost(hostId).watch(ids, undefined, { load: false, outline: !force });
      previous?.();
    }
    if (force) void taskIndex.forHost(hostId).refreshOutline(ids);
    notifyWatchers();
  }

  function repaintTasks() {
    dependencies.paintDelegateCards();
    dependencies.syncWorkEntry();
    dependencies.activity.sync();
    dependencies.restoreChildSubagents();
    if (dependencies.$('workDialog').open) dependencies.renderBackground();
  }

  function receiveTaskSettings(ev, hostId = ownHostIdOrNull()) {
    if (ev.type !== 'agentTaskChanged') return false;
    // 終わったタスクは running に載らないため、既知の行を取り直す。
    dependencies.sessionStore.invalidateTaskTrees(ev, { hostId });
    void taskIndex.forHost(hostId).refreshOutline();
    void taskIndex.forHost(hostId).fetch([ev.taskId], { known: true });
    return true;
  }

  function taskSubscriptions() {
    channelTaskListeners = new Set();
    channelTaskRoots = [];
    /** Channels の画面の委譲カード（スレッドの作業ログ）の置き場 → そのスレッドの範囲。card → { scope, sessionId, backend }（linkDelegateCard が覚える） */
    channelRoots = new Map();
    cardCtx = new WeakMap();
    allTasks = (options, hostId = dependencies.currentHostId()) => taskIndex.forHost(hostId).all(options);
    taskById = (id, options, hostId = dependencies.currentHostId()) => taskIndex.forHost(hostId).get(id, options);
    return { channelTaskListeners, channelRoots, cardCtx, allTasks, taskById };
  }

  return {
    belongsHere, subagentsHere, subagentLive, stateMark, get taskRoot() { return taskRoot; }, watchTaskRoot,
    mountTaskIndex, delegateRoots, notifyWatchers, loadTaskCards, watchSessions, repaintTasks,
    taskSubscriptions, receiveTaskSettings,
  };
}
