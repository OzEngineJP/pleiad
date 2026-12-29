// 会話の ToDo。会話ごとの「やること」の並びと、項目の間の「先に終える」関係（after）、成果物のリンク。
// 画面（人）と AI（pleiad_control の todos.*）が同じ道具で読み書きする。保存は pleiad.db の todos・todo_scopes（core/db.mjs の todoTable）。
// bot 全体の分だけは正本（botTodos。core/place/kinds/todo.mjs）に置き、add・update・remove・releaseThread は約束を返す（ほかの持ち主は同期のまま）。
//   createTodos({ dataDir, now, onChange, botTodos }) → { list, add, update, remove, checkLinks, humanWaits, adoptWait, close }
//   書く操作は持ち主（scope）の版（rev）を 1 つ上げ、onChange({ scope, rev, items, changed, by }) を呼ぶ（サーバーが画面へ配る）。
//   ifRev を渡すと、今の版と違えば CONFLICT で断る（画面の編集が、AI の書き込みを知らずに上書きしない）。
// 並び = 先に終える順（order の小さい順）。after に循環は作らせない（2 台が切れている間に別々に足した分は、
// どちらも捨てずに循環のまま残る。人か AI がほどく）。「待ち」は保存しない（未着手で、after のどれかが完了していない）
// 項目は題（title。一覧の 1 行に出す短い名前。一行）と本文（text。Markdown で、項目を開いたときに出す）を持つ。どちらか一方は要る。
// 題が無い項目の見せる題は web/todo-title.mjs が本文から作る（作った題は保存しない）。長さに上限は置かない。
// 保存の形（データの形式 8 のまま）: 題は external.title、足した会話は external.origin に足すだけ。題だけの項目は text にも題を入れる
// （前の版は external の知らない欄を残したまま text を一覧に出すので、題が見える）。読むときは「題があり text が題と同じ」を本文なしと読み替える
import fs from 'node:fs';
import crypto from 'node:crypto';
import { isTaskId } from './legacy-names.mjs';
import { isDeepStrictEqual } from 'node:util';
import { openData } from './data-schema.mjs';
import { todoTable } from './db.mjs';
import { parseThreadTodoScope, todoScopeOf } from './bots/todo-scope.mjs';

export const TODO_STATUSES = Object.freeze(['todo', 'doing', 'done']);
export const LINK_KINDS = Object.freeze(['file', 'dir', 'url']);
// 項目の数に上限は置かない（終わった項目は消さずに残すので、長い会話では数百件になる）。
// 大きな並びでも AI の文脈が膨らまないよう、書く操作は変わった項目だけ返せ（touched）、list は絞り込める（listView）
export const TODO_LINKS_MAX = 20;
export const TODO_PATH_MAX = 4096;
export const TODO_URL_MAX = 2048;
/** リンクの題（links[].title）の長さ。項目の題・本文には上限を置かない */
export const TODO_LINK_TITLE_MAX = 200;
/**
 * 前の版の返事待ちの通知の行を、項目の変更から載った行と見なす間（adoptWait）。変更から行が載るまでは集め直しの間（サーバーの TODO_WAITS_COALESCE_MS）ほど。
 * 起動時に古い項目へ載せた行は、項目の最後の変更から数日・数週間後に載っている
 */
export const TODO_WAIT_ADOPT_MS = 60_000;
/** syncTasks が、覚えた状態に頼らず結んだ項目の全件を照合し直す間。覚えと表がずれる道が残っていても、ここで追いつく */
export const TODO_TASK_FULL_CHECK_MS = 10 * 60_000;

const RAND = 'abcdefghijklmnopqrstuvwxyz0123456789';
const rand = n => Array.from(crypto.randomBytes(n), b => RAND[b % RAND.length]).join('');
export const newTodoId = (now = Date.now()) => `todo_${Math.max(0, Math.floor(now)).toString(36).padStart(9, '0')}${rand(6)}`;
const newLinkId = () => `l_${rand(8)}`;

/** 操作の断り。code は core/ops の OpError に写す（INVALID・NOT_FOUND・CONFLICT） */
export class TodoError extends Error {
  constructor(code, message, detail = {}) { super(message); this.code = code; this.detail = detail; }
}
const invalid = message => new TodoError('INVALID', message);

/** 「待ち」: 未着手で、先に終える項目のどれかが完了していない */
export function waitingOf(item, byId) {
  return item.status === 'todo' && (item.after ?? []).some(id => byId.get(id) && byId.get(id).status !== 'done');
}

/** before に無い after を通る循環があれば、その輪の上の ID を 1 つ返す（無ければ null）。before からある循環は数えない */
export function newCycleIn(before, items) {
  const held = new Map(before.map(t => [t.id, t.after]));
  const byId = new Map(items.map(t => [t.id, t]));
  for (const { id, after } of items) for (const added of after.filter(dep => !held.get(id)?.includes(dep))) {
    const seen = new Set([added]);
    for (const at of seen) for (const dep of byId.get(at)?.after ?? []) seen.add(dep);
    if (seen.has(id)) return id;
  }
  return null;
}

/** リンクを整える。path か url のどちらか。種類が無ければ形から決める（http(s) → url、末尾が / か \ → dir、ほかは file） */
export function normalizeLink(link) {
  if (!link || typeof link !== 'object') throw invalid('link must be an object');
  const url = typeof link.url === 'string' ? link.url.trim() : '';
  const filePath = typeof link.path === 'string' ? link.path.trim() : '';
  let kind = link.kind;
  if (!kind) kind = url ? 'url' : /^https?:\/\//i.test(filePath) ? 'url' : /[\\/]$/.test(filePath) ? 'dir' : 'file';
  if (!LINK_KINDS.includes(kind)) throw invalid(`link kind must be one of ${LINK_KINDS.join(', ')}`);
  const title = typeof link.title === 'string' ? link.title.trim().slice(0, TODO_LINK_TITLE_MAX) : '';
  const out = { id: typeof link.id === 'string' && /^l_[0-9a-z]{4,}$/.test(link.id) ? link.id : newLinkId(), kind };
  if (kind === 'url') {
    const value = url || filePath;
    if (!/^https?:\/\/\S+$/i.test(value) || value.length > TODO_URL_MAX) throw invalid('url must be an http(s) URL');
    out.url = value;
  } else {
    if (!filePath || filePath.length > TODO_PATH_MAX || filePath.includes('\0')) throw invalid('path is required for file and dir links');
    out.path = filePath;
  }
  if (title) out.title = title;
  return out;
}

/** 一行の文（題・担当）。改行も含めて空白を 1 つに詰める */
const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();
/** 題。空・空白だけなら null（題を外す） */
const cleanTitle = title => oneLine(title) || null;
/** 本文（Markdown）。改行を LF にそろえ、前後の空白だけ落とす（中の改行・字下げは残す）。題だけの項目では '' */
const cleanBody = text => String(text ?? '').replace(/\r\n?/g, '\n').trim();
/** 題か本文のどちらかが要る */
const requireContent = item => { if (!item.title && !item.text) throw invalid('an item needs a title or a text'); };

/** 保存の行 → 中で扱う形（題を external.title から item.title へ。題だけの項目の text は '' に読み替える） */
export function fromStored(row) {
  const { title: stored, ...rest } = row.external ?? {};
  const title = typeof stored === 'string' && stored ? stored : null;
  const external = row.external ? (Object.keys(rest).length ? rest : null) : row.external;
  return { ...row, title, text: title && row.text === title ? '' : row.text, external };
}
/** 中で扱う形 → 保存の行（題は external.title へ。本文が空なら text に題を入れる） */
export function toStored(item) {
  const { title, ...rest } = item;
  const external = { ...(rest.external ?? {}) };
  delete external.title;
  if (title) external.title = title;
  return { ...rest, text: rest.text || title || '', external: Object.keys(external).length ? external : null };
}
function setDetails(item, input, checkTask = () => {}, at = Date.now()) {
  const details = { ...item.external };
  if (input.followUp !== undefined) details.followUp = input.followUp;
  if (input.assignee !== undefined) {
    const assignee = input.assignee ? oneLine(input.assignee) : null;
    if (input.assignee && !assignee) throw invalid('assignee is empty');
    details.assignee = assignee;
  }
  if (input.humanWaiting !== undefined) {
    // 返事待ちにした時刻（humanWaitingAt）。付け直しでは変えない。外したら消す。時刻の無い返事待ち（前の版が付けた）は、付け直されたときに今の時刻を持つ
    const waiting = input.humanWaiting === true;
    if (!waiting) delete details.humanWaitingAt;
    else if (!details.humanWaiting || !Number.isFinite(details.humanWaitingAt)) details.humanWaitingAt = at;
    details.humanWaiting = waiting;
  }
  if (input.taskId !== undefined && input.taskId !== (details.taskId ?? null)) {
    if (input.taskId !== null && !isTaskId(input.taskId)) throw invalid('taskId must identify a delegated task');
    if (input.taskId !== null) checkTask(input.taskId);
    details.taskId = input.taskId;
    delete details.taskStatus;
    delete details.taskWaiting;
  }
  if (Object.keys(details).length) item.external = details;
}

const taskProblems = new Set(['failed', 'cancelled', 'interrupted']);
/** 項目に写した委譲の状態（external の taskStatus・taskWaiting）が、今の委譲と違うか */
const taskMoved = (details, task) => Boolean(task) && (details?.taskStatus !== task.status || Boolean(details?.taskWaiting) !== task.humanWaiting);
function applyTask(item, task) {
  if (!taskMoved(item.external, task)) return false;
  const { status, humanWaiting } = task;
  item.external = { ...item.external, taskStatus: status, taskWaiting: humanWaiting };
  if (status === 'completed') item.status = 'done';
  else if (item.status !== 'done' && (status === 'running' || status === 'cancelling' || taskProblems.has(status) || humanWaiting)) item.status = 'doing';
  return true;
}

const cleanStatus = status => {
  if (!TODO_STATUSES.includes(status)) throw invalid(`status must be one of ${TODO_STATUSES.join(', ')}`);
  return status;
};
const cleanLinks = links => {
  if (!Array.isArray(links)) throw invalid('links must be an array');
  if (links.length > TODO_LINKS_MAX) throw invalid(`at most ${TODO_LINKS_MAX} links per item`);
  return links.map(normalizeLink);
};

/** 出す形（waiting を足し、内部の列を省く）。title は無ければ null、origin は足した会話（{ sessionId }。分からなければ null） */
function view(items) {
  const byId = new Map(items.map(t => [t.id, t]));
  return items.map(t => ({ id: t.id, title: t.title ?? null, text: t.text, status: t.status, waiting: waitingOf(t, byId), after: t.after.filter(id => byId.has(id)),
    assignee: t.external?.assignee ?? null, humanWaiting: Boolean(t.external?.humanWaiting || t.external?.taskWaiting),
    taskId: t.external?.taskId ?? null, taskIssue: taskProblems.has(t.external?.taskStatus) ? t.external.taskStatus : null,
    origin: t.external?.origin ?? null,
    ...(t.external?.followUp ? { followUp: t.external.followUp } : {}),
    links: t.links, order: t.order, by: t.by ?? null, updatedBy: t.updatedBy ?? null, createdAt: t.createdAt ?? null, updatedAt: t.updatedAt ?? null }));
}

/** 状態ごとの数（出す形の並びから。waiting は未着手のうち待っているもの） */
export function todoCounts(items) {
  const counts = { total: items.length, todo: 0, doing: 0, done: 0, waiting: 0 };
  for (const t of items) { counts[t.status] += 1; if (t.waiting) counts.waiting += 1; }
  return counts;
}

/**
 * list の絞り込み（出す形の並びに当てる。waiting は全体から決めたものをそのまま使う）。
 * includeDone: false で完了を省く、countsOnly で数だけ、offset・limit でページ。counts はいつも全体の数
 */
export function listView(items, { includeDone = true, countsOnly = false, offset = 0, limit } = {}) {
  const counts = todoCounts(items);
  const filtered = includeDone ? items : items.filter(t => t.status !== 'done');
  if (countsOnly) return { items: [], counts, matched: filtered.length };
  const start = Math.max(0, Math.floor(offset) || 0);
  const end = limit === undefined || limit === null ? filtered.length : Math.min(filtered.length, start + Math.max(0, Math.floor(limit)));
  const out = { items: filtered.slice(start, end), counts, matched: filtered.length };
  if (end < filtered.length) out.nextOffset = end;
  return out;
}

/**
 * 前と後の出す形を比べ、変わった・増えた項目の ID（待ちの切り替わり・after の掃除も拾う）と消えた ID。
 * order だけの違いは数えない（途中に 1 件足すと後ろの全部の order がずれる。動かした項目は別の欄も変わるので拾える）
 */
function touchedOf(before, after) {
  const prev = new Map(before.map(t => [t.id, t]));
  const same = (a, b) => isDeepStrictEqual({ ...a, order: 0 }, { ...b, order: 0 });
  const touched = after.filter(t => !prev.has(t.id) || !same(prev.get(t.id), t)).map(t => t.id);
  const kept = new Set(after.map(t => t.id));
  return { touched, removed: before.filter(t => !kept.has(t.id)).map(t => t.id) };
}

export function createTodos({ dataDir, now = Date.now, onChange = () => {}, taskOf = () => null, exists = p => fs.existsSync(p), botTodos = null } = {}) {
  let table = null, handle = null;
  // syncTasks の覚え。mirrored: 結んだ項目のある taskId → 項目へ写し終えたと確かめたときの委譲の状態（null は、次に項目を読んで確かめる）。
  // mirrored が null なら全件を照合する（起動直後・失敗の後）。watch: その後にこの接続で項目に書いた taskId（覚えた状態を捨てる）
  let mirrored = null, watch = null, fullCheckedAt = 0;
  const stateOf = task => (!task ? '' : task.humanWaiting ? `${task.status} waiting` : task.status);
  const open = () => { if (!table) { handle = openData(dataDir); table = todoTable(handle.db); } return table; };
  const scopeOf = ({ kind = 'session', id }) => {
    if (typeof id !== 'string' || !id) throw invalid('scope id is required');
    return { kind, id };
  };
  /** bot 全体の分は、bot が正本に居れば正本 */
  const shared = scope => scope.kind === 'bot' && Boolean(botTodos?.has(scope.id));
  const read = scope => {
    if (shared(scope)) return { rev: botTodos.rev(scope.id), items: botTodos.list(scope.id) };
    const t = open();
    return { rev: t.rev(scope.kind, scope.id), items: t.list(scope.kind, scope.id).map(fromStored) };
  };
  const guard = (scope, ifRev) => {
    const current = read(scope);
    if (ifRev !== undefined && ifRev !== null && ifRev !== current.rev) throw new TodoError('CONFLICT', `the list changed (rev ${current.rev}, expected ${ifRev})`, { rev: current.rev });
    return current;
  };
  /** 並びを 1, 2, 3 … に振り直す（並べ替え・追加の後） */
  const renumber = items => items.forEach((t, i) => { t.order = i + 1; });
  /**
   * 保存して { rev, items（全件）, touched, removed } を返す。touched・removed は前の並び（previous）からの差
   * （ops が AI へ変わった項目だけ返すのに使う。画面へ配る onChange は全件のまま）。
   * thread の持ち主には、変更を配る先（同じ bot・スレッドの会話の sessionId。members）を付ける
   */
  const commit = (scope, previous, items, removed, changed, by) => {
    const rev = save(scope, items, removed);
    const out = { rev, items: view(items) };
    announce(scope, out, changed, by);
    return { ...out, ...touchedOf(view(previous), out.items) };
  };
  const save = (scope, items, removed) => open().replace(scope.kind, scope.id, items.map(toStored), removed);
  /** plan を当てる。その plan で足した after が循環を作るなら断る */
  const planned = (items, plan) => {
    const result = plan(items), cycle = newCycleIn(items, result.next);
    if (cycle) throw new TodoError('CYCLE', `"after" would make a loop (at ${cycle})`, { id: cycle });
    return result;
  };
  /** 今の並びに plan(並び) → { next, removed, changed } を当てて書き、commit と同じ形を返す（bot の分は約束） */
  const edit = (scope, ifRev, plan, by) => {
    if (shared(scope)) return editShared(scope, ifRev, plan);
    const { rev, items } = guard(scope, ifRev);
    const { next, removed, changed } = planned(items, plan);
    if (!changed.length) return { rev, items: view(items), touched: [], removed: [] };
    return commit(scope, items, next, removed, changed, by);
  };
  // 食い違えば並びを読み直して plan をもう一度当てる。画面へは botTodos の変化から配る（ほかのホストの変更と同じ道）
  const editShared = async (scope, ifRev, plan) => {
    let previous;
    await botTodos.write(scope.id, () => {
      previous = guard(scope, ifRev).items;
      const { next, removed, changed } = planned(previous, plan);
      if (!changed.length) return null;
      return { items: next, removed };
    });
    const { rev, items } = read(scope);
    const out = { rev, items: view(items) };
    return { ...out, ...touchedOf(view(previous), out.items) };
  };
  const announce = (scope, { rev, items }, changed, by) => {
    let eventScope = scope;
    if (scope.kind === 'thread') {
      const parsed = parseThreadTodoScope(scope.id);
      eventScope = { ...scope, members: parsed ? open().threadSessions(parsed.botId, parsed.threadId) : [] };
    }
    try { onChange({ scope: eventScope, rev, items, changed, by }); } catch { /* 配るのに失敗しても保存は済んでいる */ }
  };
  const afterIds = (list, known, self) => {
    if (!Array.isArray(list)) throw invalid('after must be an array of ids');
    const out = [];
    for (const raw of list) {
      const resolved = typeof raw === 'string' ? known.get(raw) : undefined;
      if (!resolved) throw new TodoError('NOT_FOUND', `no item ${raw}`, { id: raw });
      if (resolved === self) throw invalid('an item cannot come after itself');
      if (!out.includes(resolved)) out.push(resolved);
    }
    return out;
  };

  /**
   * 委譲がこの持ち主のものか。session はその会話から出た委譲だけ。thread は同じ bot・スレッドのどの会話から出た委譲も
   * （候補の切り替えで会話が変わっても、前の会話から結んだ委譲を今の会話から直せる）。会話でない持ち主・記録に無い委譲は見ない
   */
  const ownsTask = (scope, task) => {
    const parent = task?.parentSessionId;
    if (typeof parent !== 'string') return false;
    if (scope.kind === 'session') return parent === scope.id;
    if (scope.kind !== 'thread') return false;
    const owner = todoScopeOf(parent, open().botOf(parent));
    return owner.kind === 'thread' && owner.id === scope.id;
  };

  /** 結べるのはこの持ち主から出した委譲だけ。別の持ち主の委譲と分かったら保存のときに断る */
  const taskChecker = scope => taskId => {
    if (scope.kind !== 'session' && scope.kind !== 'thread') return;
    const task = taskOf(taskId);
    if (task && !ownsTask(scope, task)) throw new TodoError('TASK_OWNER', `task ${taskId} was not delegated from ${scope.kind} ${scope.id}`, { taskId, sessionId: scope.id });
  };

  function syncItem(scope, item) {
    if ((scope.kind !== 'session' && scope.kind !== 'thread') || !item.external?.taskId) return false;
    const task = taskOf(item.external.taskId);
    // 持ち主の判定（thread は会話の bot の記録を DB から引く）は、写しが古い項目だけ。写し終えた項目は何度呼ばれても DB を読まない
    return taskMoved(item.external, task) && ownsTask(scope, task) && applyTask(item, task);
  }

  /** taskIds（null は全件）を結んだ項目を読み、写しが古い持ち主だけを読み直して書く。確かめた状態は mirrored に覚える */
  function reflectTasks(taskIds) {
    const rows = open().linkedItems(taskIds);
    const next = taskIds === null ? new Map() : mirrored;
    // 行が返らない taskId（結びを外した・項目を消した）は忘れる
    for (const id of taskIds ?? []) next.delete(id);
    const stale = new Map(), behind = new Set();
    for (const { scope, external } of rows) {
      const id = external?.taskId;
      const task = taskOf(id);
      next.set(id, stateOf(task));
      if ((scope.kind === 'session' || scope.kind === 'thread') && taskMoved(external, task)) stale.set(`${scope.kind}\n${scope.id}`, scope);
    }
    for (const scope of stale.values()) {
      const { items } = read(scope);
      const previous = items.map(t => ({ ...t }));
      const changed = [];
      const at = now();
      for (const item of items) {
        const before = item.status;
        if (!syncItem(scope, item)) {
          // 古いのに写さなかった（今は持ち主でない。会話の bot の記録がまだ無い・消えた）。覚えずに、次の呼び出しでも確かめる
          const id = item.external?.taskId;
          if (id && taskMoved(item.external, taskOf(id))) behind.add(id);
          continue;
        }
        item.updatedAt = at;
        changed.push({ id: item.id, action: before === item.status ? 'updated' : item.status === 'done' ? 'done' : 'started' });
      }
      if (changed.length) commit(scope, previous, items, [], changed, null);
    }
    for (const id of behind) next.set(id, null);
    mirrored = next;
  }

  /** changes を並び（写し）に順に当てて、新しい並びと changed を返す（update と、remove のつなぎ直しが共用） */
  function applyChanges(scope, list, changes, by) {
    let next = list;
    const at = now();
    const changed = [];
    for (const c of changes) {
      const item = next.find(t => t.id === c.id);
      if (!item) throw new TodoError('NOT_FOUND', `no item ${c.id}`, { id: c.id });
      const before = { ...item };
      const previousIndex = next.indexOf(item);
      if (c.text !== undefined) item.text = cleanBody(c.text);
      if (c.title !== undefined) item.title = cleanTitle(c.title);
      if (c.text !== undefined || c.title !== undefined) requireContent(item);
      if (c.status !== undefined) item.status = cleanStatus(c.status);
      setDetails(item, c, taskChecker(scope), at);
      syncItem(scope, item);
      if (c.after !== undefined) item.after = afterIds(c.after, new Map(next.map(t => [t.id, t.id])), item.id);
      if (c.links !== undefined) item.links = cleanLinks(c.links);
      if (c.removeLinks?.length) item.links = item.links.filter(l => !c.removeLinks.includes(l.id) && !c.removeLinks.includes(l.path) && !c.removeLinks.includes(l.url));
      if (c.addLinks?.length) item.links = cleanLinks([...item.links, ...c.addLinks]);
      if (c.before !== undefined) {
        next = next.filter(t => t !== item);
        const index = c.before === null ? -1 : next.findIndex(t => t.id === c.before);
        if (c.before !== null && index < 0) throw new TodoError('NOT_FOUND', `no item ${c.before}`, { id: c.before });
        next.splice(index < 0 ? next.length : index, 0, item);
      }
      if (previousIndex === next.indexOf(item) && isDeepStrictEqual(before, item)) continue;
      item.updatedAt = at;
      item.updatedBy = by;
      const action = before.status !== item.status ? (item.status === 'done' ? 'done' : item.status === 'doing' ? 'started' : 'reopened')
        : c.before !== undefined && c.text === undefined && c.title === undefined && c.after === undefined && c.links === undefined && !c.addLinks && !c.removeLinks ? 'moved' : 'updated';
      changed.push({ id: item.id, action });
    }
    return { next, changed };
  }

  botTodos?.onChange((botId, { rev, items, changed, by }) => announce({ kind: 'bot', id: botId }, { rev, items: view(items) }, changed, by));

  return {
    /** bot 全体の ToDo の正本（core/brain/follow-ups.mjs が同じ物を読み書きする） */
    botTodos,
    bindConcern(scope, item, taskId) {
      if (scope.kind !== 'thread' || !taskOf(taskId)) return false;
      try { setDetails(item, { taskId }, taskChecker(scope)); }
      catch (error) {
        if (error.code === 'TASK_OWNER') return false;
        throw error;
      }
      syncItem(scope, item);
      return true;
    },
    lists: () => open().lists(),
    listName: id => open().listName(id),
    createList(name) {
      const id = crypto.randomUUID();
      open().createList(id, name);
      return { id, name };
    },
    removeSession(id) { open().removeScope('session', id); },
    /** 持ち主ごと消す（チャンネルの削除で、そのチャンネルのスレッドの ToDo を消す） */
    removeScope(scope) {
      const s = scopeOf(scope);
      open().removeScope(s.kind, s.id);
    },
    /**
     * 始まらなかったスレッドの、終わっていない項目を bot の ToDo（全スレッド共通）へ移す。消える会話・スレッドを指す欄は外す。
     * 途中で落ちても、項目はどちらかの一覧に必ずある: 表の中は 1 つのトランザクション、正本へは足してから外す（同じ id は足し直さない）
     */
    releaseThread(id) {
      const from = scopeOf({ kind: 'thread', id });
      const { botId, threadId } = parseThreadTodoScope(id);
      const to = scopeOf({ kind: 'bot', id: botId });
      const all = read(from).items;
      const open_ = all.filter(t => t.status !== 'done');
      if (!open_.length) return;
      const moved = open_.map(({ external, ...t }) => {
        const { origin: _origin, followUp, ...rest } = external ?? {};
        const sources = followUp?.sources?.map(({ threadId: at, sessionId: _session, ...source }) => (at === threadId ? source : { ...source, ...(at ? { threadId: at } : {}) }));
        const next = { ...rest, ...(followUp ? { followUp: { ...followUp, ...(sources ? { sources } : {}) } } : {}) };
        return { ...t, after: t.after.filter(after => open_.some(o => o.id === after)), ...(Object.keys(next).length ? { external: next } : {}) };
      });
      const rest = all.filter(t => t.status === 'done');
      const join = kept => {
        const held = new Set(kept.map(t => t.id));
        const next = [...kept, ...moved.filter(t => !held.has(t.id)).map(t => ({ ...t }))];
        renumber(next);
        return next;
      };
      const removed = open_.map(t => t.id);
      const left = rev => announce(from, { rev, items: view(rest) }, removed.map(id => ({ id, action: 'removed' })), null);
      if (shared(to)) return botTodos.write(to.id, () => ({ items: join(read(to).items), removed: [] })).then(() => left(save(from, rest, removed)));
      const next = join(read(to).items);
      const [fromRev, toRev] = open().atomic(() => [save(from, rest, removed), save(to, next, [])]);
      left(fromRev);
      announce(to, { rev: toRev, items: view(next) }, moved.map(t => ({ id: t.id, action: 'added' })), null);
    },
    /** bot を消すときに、表の bot の ToDo と、その bot のスレッドの ToDo を消す（持ち主を引く会話がもう無くなる。正本の分は bot と一緒に消える） */
    removeBot(botId) {
      open().removeBot(scopeOf({ kind: 'bot', id: botId }).id);
    },
    /**
     * 結んだ委譲の状態を項目へ写す（委譲が動くたびにサーバーが呼ぶ）。前に確かめた状態を taskId ごとに覚え、
     * 状態が変わった委譲と、項目に書いた委譲だけを索引で引く（ほとんどの呼び出しは表を読まない）。全件の照合は、
     * 起動後の最初・失敗の後・TODO_TASK_FULL_CHECK_MS ごと
     */
    syncTasks() {
      watch ??= open().watchTaskWrites();
      const at = now();
      const full = !mirrored || Math.abs(at - fullCheckedAt) >= TODO_TASK_FULL_CHECK_MS;
      if (!full) for (const id of watch.written) mirrored.set(id, null);
      watch.written.clear();
      let taskIds = null;
      if (!full) {
        taskIds = [];
        for (const [id, state] of mirrored) if (state !== stateOf(taskOf(id))) taskIds.push(id);
        if (!taskIds.length) return;
      }
      try { reflectTasks(taskIds); }
      catch (error) {
        mirrored = null;
        throw error;
      }
      if (full) fullCheckedAt = at;
    },

    /** 全件（filters を渡すと listView の絞り込み。counts・matched・nextOffset が付く） */
    list(scope, filters) {
      const s = scopeOf(scope);
      const { rev, items } = read(s);
      return filters ? { rev, ...listView(view(items), filters) } : { rev, items: view(items) };
    },

    /**
     * 足す。entries: [{ title?, text?, status?, after?, links?, ref? }]（title か text のどちらかは要る）。ref は同じ呼び出しの中で after から指す仮の名前。
     * before: この ID の前に入れる（無ければ末尾）。origin: 足した会話の sessionId（external.origin に残す。後の update では変えない）
     */
    add(scope, { entries, before = null, ifRev, by, origin = null }) {
      const s = scopeOf(scope);
      if (!Array.isArray(entries) || !entries.length) throw invalid('items is empty');
      return edit(s, ifRev, items => {
        const at = now();
        const known = new Map(items.map(t => [t.id, t.id]));
        const fresh = entries.map((e, i) => {
          const id = newTodoId(at + i);
          if (typeof e.ref === 'string' && e.ref) { if (known.has(e.ref)) throw invalid(`ref ${e.ref} is used twice`); known.set(e.ref, id); }
          known.set(id, id);
          return { id, entry: e };
        });
        const added = fresh.map(({ id, entry }) => {
          const item = { id, text: cleanBody(entry.text), title: cleanTitle(entry.title), status: cleanStatus(entry.status ?? 'todo'),
            after: afterIds(entry.after ?? [], known, id), links: cleanLinks(entry.links ?? []), order: 0, by, updatedBy: by, createdAt: at, updatedAt: at,
            ...(typeof origin === 'string' && origin ? { external: { origin: { sessionId: origin } } } : {}) };
          requireContent(item);
          return item;
        });
        for (let i = 0; i < added.length; i++) {
          setDetails(added[i], fresh[i].entry, taskChecker(s), at);
          syncItem(s, added[i]);
        }
        const next = [...items];
        const index = before ? next.findIndex(t => t.id === before) : -1;
        if (before && index < 0) throw new TodoError('NOT_FOUND', `no item ${before}`, { id: before });
        next.splice(index < 0 ? next.length : index, 0, ...added);
        renumber(next);
        return { next, removed: [], changed: added.map(t => ({ id: t.id, action: 'added' })) };
      }, by);
    },

    /**
     * 変える。changes: [{ id, title?, text?, status?, after?, links?, addLinks?, removeLinks?, before? }]。
     * title の ''・null は題を外す（本文も空なら断る）。before は並べ替え（この ID の前へ。null なら末尾）。項目ごとに順に当てる
     */
    update(scope, { changes, ifRev, by }) {
      const s = scopeOf(scope);
      if (!Array.isArray(changes) || !changes.length) throw invalid('items is empty');
      return edit(s, ifRev, items => {
        const { next, changed } = applyChanges(s, items.map(t => ({ ...t })), changes, by);
        renumber(next);
        return { next, removed: [], changed };
      }, by);
    },

    /**
     * 消す。ほかの項目の after からも外す。
     * changes（update と同じ形）を渡すと、消した後の残りに同じ版の 1 回の書き込みで当てる
     * （画面の「消す項目を待っていた項目を、消す項目が待っていた項目につなぎ直す」。つなぎ直しだけ済んで消せない、を作らない）
     */
    remove(scope, { ids, changes = [], ifRev, by }) {
      const s = scopeOf(scope);
      if (!Array.isArray(ids) || !ids.length) throw invalid('ids is empty');
      if (!Array.isArray(changes)) throw invalid('items must be an array');
      return edit(s, ifRev, items => {
        for (const id of ids) if (!items.some(t => t.id === id)) throw new TodoError('NOT_FOUND', `no item ${id}`, { id });
        const gone = new Set(ids);
        const at = now();
        const rest = items.filter(t => !gone.has(t.id)).map(t => (t.after.some(id => gone.has(id)) ? { ...t, after: t.after.filter(id => !gone.has(id)), updatedAt: at } : { ...t }));
        const { next, changed } = applyChanges(s, rest, changes, by);
        renumber(next);
        return { next, removed: [...gone], changed: [...[...gone].map(id => ({ id, action: 'removed' })), ...changed] };
      }, by);
    },

    /** 成果物のリンクのうち、ファイル・フォルダーが今あるか（url は見ない） */
    checkLinks(scope, { id }) {
      const s = scopeOf(scope);
      const item = read(s).items.find(t => t.id === id);
      if (!item) throw new TodoError('NOT_FOUND', `no item ${id}`, { id });
      return { links: item.links.map(l => {
        if (l.kind === 'url') return { id: l.id, exists: true };
        let ok = false;
        try { ok = exists(l.path); if (ok && l.kind === 'dir') ok = fs.statSync(l.path).isDirectory(); } catch { ok = false; }
        return { id: l.id, exists: ok };
      }) };
    },

    /**
     * 人の返事待ち（項目に付けた humanWaiting。委譲の承認待ちは含まない）で、まだ終わっていない項目を、持ち主をまたいで
     * （サーバーが起動時と変更のたびに、横の帯・通知の印を決めるのに使う）。読むだけ。
     * 返事待ちにした時刻（humanWaitingAt）を持つ項目だけ。前の版が付けたまま外さなかった返事待ち（時刻が無い）は、ToDo のパネルには出すが、ここには入れない
     * （横の帯・通知に、いつのものか分からない古い待ちを並べない。AI が付け直せば入る）。
     * sessionIds: その項目を見せる会話（session はその会話、thread は同じ bot・スレッドの会話すべて、bot は足した会話があればそれ。list は無し）
     */
    humanWaits() {
      const members = new Map();
      const sessionsOf = (scope, origin) => {
        if (scope.kind === 'session') return [scope.id];
        if (scope.kind === 'thread') {
          if (!members.has(scope.id)) {
            const parsed = parseThreadTodoScope(scope.id);
            members.set(scope.id, parsed ? open().threadSessions(parsed.botId, parsed.threadId) : []);
          }
          return members.get(scope.id);
        }
        if (scope.kind === 'bot' && typeof origin?.sessionId === 'string' && origin.sessionId) return [origin.sessionId];
        return [];
      };
      const waiting = open().humanWaiting().filter(t => !shared(t.scope)).map(fromStored);
      for (const { botId, item } of botTodos?.all() ?? []) {
        if (item.external?.humanWaiting && Number.isFinite(item.external.humanWaitingAt) && item.status !== 'done') waiting.push({ ...item, scope: { kind: 'bot', id: botId } });
      }
      return waiting.map(t => {
        const origin = t.external?.origin ?? null;
        return { scope: t.scope, id: t.id, title: t.title, text: t.text, status: t.status, origin, updatedAt: t.updatedAt ?? null,
          waitingAt: t.external?.humanWaitingAt ?? null, sessionIds: sessionsOf(t.scope, origin) };
      });
    },

    /**
     * 前の版（0.49.1-alpha.7・8）が載せた返事待ちの通知の行（at に載った）を引き継げるか（起動時の片付け。core/notification-sources.mjs の adoptTodoWaits）。
     * 前の版は返事待ちにした時刻を持たず、起動のたびに、終わっていない返事待ちの全部に行を載せた。
     * 項目が時刻を持たず、行が項目の最後の変更から TODO_WAIT_ADOPT_MS より後に載っていれば、起動時に古い項目へ載せた行（false。消してよい）。
     * 項目の変更から載った行で、項目がまだ返事待ちなら、行の時刻を項目に写す（版は上げない。画面に出す欄でない）。ほかは true（行は今の決まりで決着させる）
     */
    adoptWait({ scope, id, at }) {
      const known = scope?.kind && scope?.id && id;
      const inPlace = known && shared(scope);
      const row = !known ? null : inPlace ? botTodos.list(scope.id).find(item => item.id === id) : open().item(scope.kind, scope.id, id);
      if (!row || Number.isFinite(row.external?.humanWaitingAt)) return true;
      if (!Number.isFinite(at) || at > (row.updatedAt ?? 0) + TODO_WAIT_ADOPT_MS) return false;
      if (row.external?.humanWaiting !== true || row.status === 'done') return true;
      if (inPlace) void botTodos.stage(scope.id, { items: [{ ...row, external: { ...row.external, humanWaitingAt: at } }] });
      else open().setWaitingSince(row.id, at);
      return true;
    },

    /** DB の接続を離す（テストの後片付け） */
    close() { watch?.stop(); watch = null; mirrored = null; handle?.release(); handle = null; table = null; },
  };
}
