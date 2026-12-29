import { brandedAgents } from './agent-brands.mjs';
import { hostRowStale, hostTreeRows } from './host-view.mjs';
import { inheritTaskAccount } from './task-account.mjs';
/** The persisted title may be absent on tasks created before title was added. */
export function backgroundTitle(task) {
  return [...(task.title?.trim() || String(task.task ?? '').split(/\r?\n/).find(line => line.trim())?.trim().replace(/\s+/g, ' ') || task.taskId || '')].slice(0, 40).join('');
}

/** Return root tasks and descendants in display order. Descendants stay with their root. */
export function taskTree(tasks, sessionId) {
  const byParent = new Map();
  for (const task of tasks ?? []) {
    const siblings = byParent.get(task.parentSessionId) ?? [];
    siblings.push(task);
    byParent.set(task.parentSessionId, siblings);
  }
  const newer = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0);
  for (const siblings of byParent.values()) siblings.sort(newer);
  const seen = new Set();
  const visit = (task, depth, rootLive) => {
    if (seen.has(task.taskId)) return [];
    seen.add(task.taskId);
    const children = byParent.get(task.sessionId) ?? [];
    return [{ task, depth, rootLive, childCount: Math.max(task.childCount ?? 0, children.length) }, ...children.flatMap(child => visit(child, depth + 1, rootLive))];
  };
  return (byParent.get(sessionId) ?? []).flatMap(root => visit(root, 0, ['queued', 'running', 'cancelling', 'waiting'].includes(root.status)));
}

/**
 * 委譲した子の会話（sessionId）が生んだネイティブのサブエージェント（孫）。新しいものを先に並べる。
 * 走っている分は配信（running の subagents。このターンの分）、終わった分は読み出し済みの past。同じ子（origin か id が同じ）は配信を取る
 */
export function nativeChildren(sessionId, subagents, past = []) {
  if (!sessionId) return [];
  const live = (subagents ?? []).filter(a => a.sessionId === sessionId);
  const origins = new Set(live.map(a => a.origin).filter(Boolean)), ids = new Set(live.map(a => a.id));
  const when = (a) => (a.startedAt ? new Date(a.startedAt).getTime() || 0 : 0);
  return [...live, ...past.filter(a => !origins.has(a.origin) && !ids.has(a.id))].sort((a, b) => when(b) - when(a));
}

/**
 * 入口の数に入る項目。根が終わった子の孫（inEntry: false）は行として見せても数えない（childNativeEntry）。
 * hostStale: ホストの孫の行で、しばらく読めていないもの（走っていたかもしれない・終わったかもしれない）。どちらにも数えない
 */
const countsLive = item => item.live && item.inEntry !== false;
const countsEnded = item => item.group === 'agent' && !item.live && !item.hostStale && item.inEntry !== false;
const sumCounts = items => items.reduce((sum, item) => sum + (item.count ?? 1), 0);
export function backgroundTotals(items) {
  return { live: sumCounts(items.filter(countsLive)), ended: sumCounts(items.filter(countsEnded)) };
}

/**
 * 「中断」で一緒に止まる、動いている委譲の子の数（Pleiad の委譲 = source 'task'）。
 * 会話の中断は委譲の子（とその孫）も止める（core/server.mjs abortSessions の stoppedDescendants）。
 * ネイティブのサブエージェントと裏のコマンドは委譲の子ではないので数えない
 */
export function liveDelegatedCount(items) {
  return sumCounts(items.filter(item => (item.source === 'task' || item.summary) && item.live));
}

/**
 * 委譲した子の会話が生んだネイティブのサブエージェント（孫）の、入口の数への扱い。
 * 根（委譲した子）が終わっているなら、孫は走っていても終わった行として出し、入口の数に入れない（開いた一覧の有無で数が変わらないように）。
 * taskLive が真なら何も足さない（状態は nativeItem が決める）
 */
export function childNativeEntry(a, taskLive) {
  if (taskLive) return {};
  return { live: false, inEntry: false, status: a.status === 'running' || a.status == null ? null : a.status };
}

/**
 * 種類の並び（ロゴのあるエージェントはエージェントの一覧の順、その後に互換・端末）。数が変わっても、入口の中の位置が入れ替わらない。
 * ロゴのあるエージェントはエージェントの記述から（web/agent-brands.mjs）
 */
export const backgroundKindOrder = () => [...brandedAgents(), 'compat', 'term'];
/** 項目の種類。エージェントはロゴのある接続先ごと、互換の接続先は 1 つにまとめ、裏のコマンド・端末は term */
export function backgroundKind(item) {
  if (item.group === 'command') return 'term';
  return item.backend && brandedAgents().includes(item.backend) ? item.backend : 'compat';
}

/**
 * 入口のチップに出す中身。動いているものを種類ごとにまとめる。
 * 承認待ちを含む種類だけ先頭へ寄せ、残りは固定の並び。並べるのは 3 種類まで（残りは hidden に数える）だが、承認待ちの種類は隠さない
 */
export function backgroundSummary(items, maxVisible = 3) {
  const order = backgroundKindOrder();
  const live = items.filter(countsLive);
  const byKind = new Map();
  for (const item of live) {
    const kind = backgroundKind(item);
    const group = byKind.get(kind) ?? { kind, n: 0, waiting: 0 };
    group.n += item.count ?? 1;
    if (item.waiting) group.waiting++;
    byKind.set(kind, group);
  }
  const groups = [...byKind.values()].sort((a, b) =>
    Number(b.waiting > 0) - Number(a.waiting > 0) || order.indexOf(a.kind) - order.indexOf(b.kind));
  const shown = Math.max(maxVisible, groups.filter(group => group.waiting > 0).length);
  const visible = groups.length > shown ? groups.slice(0, shown) : groups;
  return { live: sumCounts(live), ended: sumCounts(items.filter(countsEnded)),
    groups, visible, hidden: groups.length - visible.length };
}

/**
 * Channels のスレッドの一覧: 項目を、親（根）の会話ごと（= bot ごと）に分ける。種類（エージェント・裏のコマンド）では選ばない。
 * 会話の出てくる順・中の順は items のまま。子孫は根と同じグループ（item.owner は workItems が根の会話を入れる）
 * @returns {Map<string|null, object[]>}
 */
export function groupByOwner(items) {
  const groups = new Map();
  for (const item of items) {
    (groups.get(item.owner ?? null) ?? groups.set(item.owner ?? null, []).get(item.owner ?? null)).push(item);
  }
  return groups;
}

/**
 * 1 つのグループで見せる行。動いている親（とその子孫）は全部、終わった親は先頭から limit 件まで（子孫は親に付く）。
 * remaining は見せなかった終わった親の数（「さらに N 件を表示」）
 */
export function visibleRows(rows, limit) {
  const finishedRoots = rows.filter(x => !(x.rootLive ?? x.live) && !x.depth);
  const shown = new Set(finishedRoots.slice(0, limit).map(x => x.key));
  let root = null;
  const visible = rows.filter(x => {
    if (x.rootLive ?? x.live) return true;
    if (!x.depth) { root = x.key; return shown.has(x.key); }
    return shown.has(root);
  });
  return { rows: visible, remaining: finishedRoots.length - shown.size };
}
const liveTasks = new Set(['queued', 'running', 'cancelling', 'waiting']);
const subagentLive = agent => agent.status === 'running' || agent.status == null;
const taskMarks = { queued: 'running', running: 'running', cancelling: 'running', waiting: 'running',
  completed: 'completed', failed: 'failed', cancelled: 'stopped', interrupted: 'stopped', stopUnconfirmed: 'waiting' };
const hostKey = id => `hs:${id}`;
const timeValue = value => new Date(value ?? 0).getTime() || 0;

/** The most parents the work list asks about in one request (one page of rows). */
export const CHILD_LIST_PAGE = 10;
/**
 * The native children read per parent at a time. Their rows are drawn under the parent (never folded):
 * the page reads the first ones, and when the last read row of a parent comes on screen, more() reads
 * the next ones. Only their heading, status and origin are read.
 */
export const CHILD_ROWS_PER_PARENT = 20;

/**
 * Reads the archived native children of finished local delegations while the dialog is open.
 * subagentPages asks once per page for the row fields of the first CHILD_ROWS_PER_PARENT children
 * (heading, status, origin; never their messages), and more(parent) for the next ones of one parent.
 * subagents is the older per-parent read.
 * @param {{ subagents?: (sessionId: string, limit: number) => any,
 *   subagentPages?: (sessionIds: string[], offsets?: Record<string, number>) => any,
 *   changed: () => void, now?: () => number, scheduleFrame?: ((fn: () => void) => void) | null }} options
 */
export function createChildSubagentIndex({ subagents, subagentPages, changed, now = Date.now, scheduleFrame = null }) {
  const history = new Map(), pending = new Map(), names = new Map();
  let tasks = [];
  let active = false;
  let disposed = false;
  let changeQueued = false;
  const frame = scheduleFrame ?? ((fn) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
    else queueMicrotask(fn);
  });
  const changedSoon = () => {
    if (changeQueued) return;
    changeQueued = true;
    frame(() => {
      changeQueued = false;
      if (!disposed) changed();
    });
  };

  function fill() {
    if (!active) return;
    if (subagentPages && pending.size) return;
    const targets = tasks.filter(task => {
      const id = task.sessionId;
      if (!id || task.host || liveTasks.has(task.status) || pending.has(id)) return false;
      const before = history.get(id);
      const updatedAt = task.updatedAt ?? null;
      const age = now() - (before?.at ?? 0);
      return before?.updatedAt !== updatedAt || (before.failed && age > 30_000)
        || (before.rows.some(subagentLive) && age > 15_000);
    }).slice(0, subagentPages ? CHILD_LIST_PAGE : Math.max(0, 4 - pending.size));
    if (!targets.length) return;
    const page = subagentPages && Promise.resolve().then(() => subagentPages(targets.map(task => task.sessionId)));
    for (const task of targets) {
      const id = task.sessionId;
      const before = history.get(id);
      const updatedAt = task.updatedAt ?? null;
      const save = (rows, total, failed) => {
        if (disposed) return;
        history.set(id, { updatedAt, rows, total, failed, at: now() });
      };
      const request = page ? page.then(result => {
        const parent = result.parents.find(row => row.sessionId === id);
        return { subagents: parent?.children, total: parent?.total };
      }) : Promise.resolve().then(() => subagents(id, 100));
      const read = request.then(result => {
        const rows = rowsOf(result?.subagents, id, task.backend);
        // 読み直しは先頭の分だけ。巻いて読んだ続きの行は、消さずに残す（行が消えない）
        const fresh = new Set(rows.map(row => row.id));
        const kept = (before?.rows ?? []).filter(row => !fresh.has(row.id));
        save([...rows, ...kept], Number.isFinite(result?.total) ? result.total : rows.length, false);
      }, () => save(before?.rows ?? [], before?.total ?? before?.rows.length ?? 0, true)).finally(() => {
        pending.delete(id);
        if (active) { changedSoon(); fill(); }
      });
      pending.set(id, read);
    }
  }
  const rowsOf = (list, sessionId, backend) => (list ?? []).filter(agent => agent?.agentId).map(agent => ({
    ...agent, id: agent.agentId, sessionId, backend,
    description: agent.description || agent.agentId, status: agent.status ?? 'completed',
  }));
  const remaining = sessionId => {
    const entry = history.get(sessionId);
    return entry && !entry.failed ? Math.max(0, (entry.total ?? 0) - entry.rows.length) : 0;
  };
  return {
    update(rows) { if (!disposed) { tasks = rows; active = true; fill(); } },
    /** Children of this parent not read yet (the list reads them when the last read row comes on screen). */
    remaining,
    /** Reads the next CHILD_ROWS_PER_PARENT rows of one parent (row fields only). */
    more(sessionId) {
      if (!active || !subagentPages || pending.has(sessionId) || !remaining(sessionId)) return;
      const entry = history.get(sessionId);
      // 失敗した続きは、30 秒は頼み直さない（描き直すたびに頼まない）
      if (entry.moreFailedAt && now() - entry.moreFailedAt < 30_000) return;
      const task = tasks.find(row => row.sessionId === sessionId);
      const read = Promise.resolve().then(() => subagentPages([sessionId], { [sessionId]: entry.rows.length })).then(result => {
        const parent = result?.parents?.find(row => row.sessionId === sessionId);
        if (disposed || history.get(sessionId) !== entry) return;
        if (!parent) throw new Error('no subagent page');
        const known = new Set(entry.rows.map(row => row.id));
        const rows = rowsOf(parent.children, sessionId, task?.backend ?? entry.rows[0]?.backend).filter(row => !known.has(row.id));
        // 続きが空なら、数が減った（子が消えた）ので、読んだ分を全部とする
        const total = rows.length && Number.isFinite(parent.total) ? parent.total : entry.rows.length + rows.length;
        history.set(sessionId, { ...entry, rows: [...entry.rows, ...rows], total, moreFailedAt: 0 });
      }).catch(() => {
        if (!disposed && history.get(sessionId) === entry) history.set(sessionId, { ...entry, moreFailedAt: now() });
      }).finally(() => {
        pending.delete(sessionId);
        if (active) { changedSoon(); fill(); }
      });
      pending.set(sessionId, read);
    },
    rows(sessionId, live) {
      for (const agent of live) {
        if (agent.sessionId === sessionId && agent.origin && agent.description) names.set(`${sessionId}:${agent.origin}`, agent.description);
      }
      return (history.get(sessionId)?.rows ?? []).map(agent => {
        const description = names.get(`${sessionId}:${agent.origin}`);
        return description ? { ...agent, description } : agent;
      });
    },
    close() { active = false; tasks = []; },
    dispose() { disposed = true; active = false; tasks = []; history.clear(); names.clear(); },
  };
}

/** Normalizes the task ledger, native subagents and commands for the dialog and its entry chip. */
export function workItems({ roots, tasks, subagents = [], past = [], commands = [], extra = [],
  hostTree, childSubagents, hostState, waiting, backend, sessionAccount = null, scoped = false, now = Date.now() }) {
  const items = [];
  const nativeKeys = new Set();
  function native(agent, extra = {}) {
    const live = subagentLive(agent);
    const agentAccount = agent.accountKind
      ? { accountKind: agent.accountKind, ...(agent.accountLabel ? { accountLabel: agent.accountLabel } : {}) }
      : {};
    return {
      key: `a:${agent.sessionId}:${agent.id}`, group: 'agent', source: 'native',
      title: agent.description || agent.saying || agent.id, backend: agent.backend ?? backend,
      model: agent.model ?? null, status: agent.status, live, startedAt: agent.startedAt, endedAt: agent.endedAt,
      messages: agent.messages, origin: agent.origin, parentId: agent.sessionId, agentId: agent.id, ...extra, ...agentAccount,
    };
  }
  for (const root of roots) {
    const nativeRows = root
      ? nativeChildren(root, subagents, scoped ? [] : past.filter(agent => agent.sessionId === root))
      : subagents.filter(agent => !agent.sessionId);
    for (const agent of nativeRows) {
      const item = native(agent, sessionAccount?.(root, agent) ?? {});
      if (nativeKeys.has(item.key)) continue;
      nativeKeys.add(item.key);
      items.push(item);
    }
  }
  for (const root of roots) {
    if (!root) continue;
    for (const { task, depth, rootLive, childCount } of taskTree(tasks, root)) {
      const live = liveTasks.has(task.status), isWaiting = task.status === 'waiting' || (live && waiting(task));
      const host = task.host && hostState(task, live);
      const item = {
        ...task, key: `t:${task.taskId}`, group: 'agent', source: 'task', title: backgroundTitle(task), request: task.task,
        depth, rootLive, childCount, status: taskMarks[task.status], taskStatus: isWaiting ? 'waiting' : task.status,
        waiting: isWaiting, live, childId: task.sessionId, startedAt: task.createdAt, endedAt: live ? null : task.updatedAt,
        limit: task.status === 'failed' ? task.limit : null,
        ...(host ? { ...host, childId: task.remoteSessionId ? hostKey(task.remoteSessionId) : `ht:${task.taskId}` } : {}),
      };
      items.push(item);
      if (!task.host) {
        const cached = childSubagents?.rows(task.sessionId, subagents) ?? [];
        const archived = nativeChildren(task.sessionId, cached, past.filter(agent => agent.sessionId === task.sessionId));
        for (const agent of nativeChildren(task.sessionId, subagents, archived)) {
          const child = native(agent, {
            depth: depth + 1, rootLive, parentSessionId: task.sessionId,
            ...(task.stub ? {} : inheritTaskAccount(task)),
            ...childNativeEntry(agent, live),
          });
          if (nativeKeys.has(child.key)) continue;
          nativeKeys.add(child.key);
          items.push(child);
          item.childCount++;
        }
        // まだ読んでいない子（巻いて最後の行が見えたら読む）も、子の数には入れる
        item.childCount += childSubagents?.remaining?.(task.sessionId) ?? 0;
        continue;
      }
      const descendants = hostTreeRows(task.taskId, task.remoteSessionId, hostTree.get(task.taskId), hostKey);
      item.childCount = descendants.filter(row => row.depth === 1).length;
      for (const { row, parentKey, depth: childDepth, childCount: count } of descendants) {
        const id = row.taskId, raw = row.rawStatus ?? row.status, seenAt = hostTree.seenAt(task.taskId, id);
        const stale = hostRowStale(row, seenAt, now), childLive = liveTasks.has(raw) && !stale;
        const childWaiting = childLive && row.status === 'waiting';
        items.push({
          ...row, key: `t:${id}`, group: 'agent', source: 'task', title: row.title || id,
          depth: depth + childDepth, childCount: count, parentSessionId: parentKey, rootLive,
          childId: row.sessionId ? hostKey(row.sessionId) : `ht:${id}`, status: taskMarks[raw], taskStatus: childWaiting ? 'waiting' : raw,
          waiting: childWaiting, live: childLive, host: task.host,
          hostDescendant: true, rootTaskId: task.taskId, remoteSessionId: row.sessionId,
          hostOffline: childLive && item.hostOffline, hostStale: stale, hostUntil: childLive && item.hostOffline ? item.hostUntil : stale ? seenAt : null,
          startedAt: row.createdAt, endedAt: childLive || stale ? null : row.updatedAt,
        });
      }
    }
  }
  // 裏のコマンドは、呼び手が対象の会話の分だけを渡す（scoped かどうかでは捨てない）。owner はその根（bot）の会話
  for (const { task, entry, kindLabel, owner } of commands) items.push({
    key: `c:${entry.sessionId}:${task.id}`, group: 'command', title: task.label || task.id,
    kindLabel, status: 'running', live: true, startedAt: task.startedAtMs, task, entry, ...(owner ? { owner } : {}),
  });
  for (const item of extra) if (!scoped || roots.includes(item.parentId)) items.push(item);
  const top = [], children = new Map(), ordered = [], seen = new Set();
  for (const item of items) {
    if (!item.depth) top.push(item);
    else {
      if (!children.has(item.parentSessionId)) children.set(item.parentSessionId, []);
      children.get(item.parentSessionId).push(item);
    }
  }
  function add(item, owner) {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    ordered.push({ ...item, owner });
    for (const child of children.get(item.childId) ?? []) add(child, owner);
  }
  top.sort((a, b) => Number(!a.live) - Number(!b.live) || timeValue(b.startedAt) - timeValue(a.startedAt));
  for (const item of top) add(item, item.group === 'command' ? item.owner ?? null : item.parentSessionId ?? item.parentId ?? null);
  return ordered;
}
