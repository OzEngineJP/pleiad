import { createHash } from 'node:crypto';
import { brainTable, memoryStateTable, todoTable, transaction, wakeTable } from '../db.mjs';
import { threadTodoScopeId, todoScopeOf } from '../bots/todo-scope.mjs';
import { fromStored, toStored } from '../todos.mjs';

export const concernThread = loop => loop?.wakeOn?.thread ?? loop?.sources?.find(source => source.threadId)?.threadId ?? null;

/**
 * Compatibility views for the heartbeat and reservation scheduler over the ToDo rows.
 * bot-wide rows live in the shared place (service.botTodos). They are visible to readers at once and sent in the background;
 * the host record about such a change is written only after the ToDo write went through.
 */
export function followUpTable(db, now, service) {
  const todos = todoTable(db);
  const states = memoryStateTable(db);
  const botTodos = service?.botTodos ?? null;
  const shared = scope => scope.kind === 'bot' && Boolean(botTodos?.has(scope.id));
  const rowsOf = scope => (shared(scope) ? botTodos.list(scope.id).map(toStored) : todos.list(scope.kind, scope.id));
  const revOf = scope => (shared(scope) ? botTodos.rev(scope.id) : todos.rev(scope.kind, scope.id));
  /** Returns a promise of success for shared scopes, null when already written. */
  const replace = (scope, items, removed = []) => {
    if (shared(scope)) return botTodos.stage(scope.id, { items: items.map(fromStored), removed });
    todos.replace(scope.kind, scope.id, items, removed);
    return null;
  };
  const after = (written, record) => {
    if (written?.then) void written.then(ok => { if (ok) record(); }).catch(() => { /* the database was closed meanwhile */ });
    else record();
  };
  const followUps = (type, botId) => [
    ...todos.followUps(type, botId).filter(item => !shared(item.scope)),
    ...(botTodos?.all() ?? [])
      .filter(({ item }) => item.external?.followUp?.type === type && (botId == null || item.external.followUp.botId === botId))
      .map(row => ({ ...toStored(row.item), scope: { kind: 'bot', id: row.botId } })),
  ];
  const scopeOf = value => {
    const threadId = value.sources?.find(source => source.threadId)?.threadId;
    if (threadId) return { kind: 'thread', id: threadTodoScopeId(value.botId, threadId) };
    const sessionId = value.sessionId ?? value.sources?.find(source => source.sessionId)?.sessionId ?? null;
    // スレッドの会話から生まれた気がかりは、会話ではなく「bot とスレッド」の一覧へ（Issue #462）
    return sessionId ? todoScopeOf(sessionId, todos.botOf(sessionId)) : { kind: 'bot', id: value.botId };
  };
  const activeTask = new Set(['queued', 'running', 'cancelling', 'waiting', 'stopUnconfirmed']);
  /** 心拍の②に渡す「誰の番か」（呼ぶかどうかの関門ではなく、②が読む事実。人の返事待ち・動いている子の作業待ち・時刻待ち・自分の番） */
  const turnOf = (item, data) => {
    if (item.external?.humanWaiting === true) return 'human';
    const taskStatus = item.external?.taskStatus;
    if (item.external?.taskId && item.status !== 'done' && (!taskStatus || activeTask.has(taskStatus))) return 'task';
    const eventWake = Boolean(data.wakeOn?.thread || data.wakeOn?.word);
    if (Number.isFinite(data.wakeOn?.at) || (!eventWake && Number.isFinite(data.due))) return 'time';
    return 'own';
  };
  const read = (type, botId) => followUps(type, botId).map(item => {
    const { type: _type, id, status, ...data } = item.external.followUp;
    const active = type === 'concern' ? 'open' : 'pending';
    return { item, value: { ...data, ...(item.external.taskId ? { taskId: item.external.taskId } : {}), id, todoId: item.id, status: status === 'expired' ? status : item.status === 'done' ? (status === active ? (type === 'concern' ? 'resolved' : 'cancelled') : status) : active,
      [type === 'concern' ? 'text' : 'note']: item.text, createdAt: item.createdAt, updatedAt: item.updatedAt, turn: turnOf(item, data) } };
  });
  const put = (type, value, updatedAt, existing) => transaction(db, () => {
    const scope = scopeOf(value);
    const previous = existing?.scope;
    const moving = previous && (previous.kind !== scope.kind || previous.id !== scope.id);
    const { text, note, taskId, createdAt = updatedAt, updatedAt: _oldTime, todoId: _todoId, turn: _turn, ...data } = value;
    const id = existing?.id ?? 'todo_' + createHash('sha256').update(JSON.stringify([type, value.botId, value.id])).digest('hex').slice(0, 24);
    const order = existing && !moving ? existing.order : (rowsOf(scope).at(-1)?.order ?? 0) + 1;
    const { scope: _scope, ...held } = existing ?? {};
    const item = {
      ...held, id, order, text: text ?? note ?? '', createdAt, updatedAt,
      status: ['open', 'pending', 'expired'].includes(value.status) ? existing?.status === 'doing' ? 'doing' : 'todo' : 'done',
      external: { ...existing?.external, followUp: { type, ...data } },
      by: existing?.by ?? value.author ?? { kind: 'agent', botId: value.botId },
      updatedBy: { kind: 'agent', botId: value.botId },
    };
    if (taskId && taskId !== existing?.external?.taskId && !service?.bindConcern(scope, item, taskId)) return false;
    // 表から正本へ移す時は、書けるまで元を残す。逆向きも行き先を先に保存する。
    if (moving && shared(scope)) {
      const written = replace(scope, [item]);
      after(written, () => replace(previous, [], [existing.id]));
      return written;
    }
    if (moving && shared(previous)) {
      replace(scope, [item]);
      return replace(previous, [], [existing.id]);
    }
    if (moving) replace(previous, [], [existing.id]);
    return replace(scope, [item]) ?? true;
  });
  if (states.get('todo.followUpMigration', 'v1') == null) transaction(db, () => {
    if (states.get('todo.followUpMigration', 'v1') != null) return;
    const migratedAt = now();
    for (const loop of brainTable(db).legacyLoops()) put('concern', { ...loop, trackingSince: migratedAt }, loop.updatedAt);
    for (const wake of wakeTable(db).legacyWakes()) put('wake', wake, wake.updatedAt ?? wake.closedAt ?? wake.firedAt ?? wake.createdAt ?? wake.at);
    states.save([['todo.followUpMigration', 'v1', now()]]);
  });

  const list = (type, botId, status) => read(type, botId).map(row => row.value).filter(value => !status || value.status === status);
  const find = (type, botId, id) => read(type, botId).find(row => row.value.id === id);
  const remove = (type, botId, matches = () => true) => transaction(db, () => {
    const rows = read(type, botId).filter(({ value }) => matches(value));
    for (const { item } of rows) replace(item.scope, [], [item.id]);
    return rows.length;
  });
  const changeKind = runId => `memory.follow-up:${runId}`;
  const applyChange = (runId, type, row, value, reason) => transaction(db, () => {
    after(put(type, value, now(), row.item), () => {
      const written = find(type, value.botId, value.id)?.item;
      if (!written) return;
      const previous = states.get(changeKind(runId), row.item.id);
      states.save([
        [changeKind(runId), row.item.id, { type, before: previous?.before ?? row.item, after: written, reason, scopeRev: revOf(written.scope) }],
        ...(value.status === 'expired' ? [['memory.follow-up', 'lastExpiry', runId]] : []),
      ]);
    });
  });
  const undoable = change => {
    const item = find(change.type, change.after.external.followUp.botId, change.after.external.followUp.id)?.item;
    return Boolean(!change.undone && item && JSON.stringify(item) === JSON.stringify(change.after));
  };
  return {
    expire(runId) {
      const day = 86_400_000;
      const at = now();
      const changed = new Set();
      for (const row of read('concern', null)) {
        const { item, value } = row;
        const due = (value.due ?? value.trackingSince ?? value.createdAt) + (value.due != null ? 7 : 14) * day;
        if (value.status !== 'open' || ['human', 'user'].includes(item.by?.kind) || item.external?.humanWaiting
          || item.external?.taskWaiting || value.expiryUndone || due > at) continue;
        applyChange(runId, 'concern', row, { ...value, status: 'expired' }, value.due != null ? 'deadlineElapsed' : 'trackingElapsed');
        changed.add(value.botId);
      }
      return [...changed];
    },
    lastExpiry: () => states.get('memory.follow-up', 'lastExpiry'),
    changes(runId) {
      return Object.values(states.ofKind(changeKind(runId))).map(change => ({
        id: change.after.id, layer: change.after.external.followUp.botId, rev: change.scopeRev,
        before: { text: change.before.text, status: change.before.external.followUp.status },
        after: { text: change.after.text, status: change.after.external.followUp.status },
        reason: change.reason, canUndo: undoable(change), type: 'followUp',
      }));
    },
    undo(runId, id, rev) {
      return transaction(db, () => {
        const change = states.get(changeKind(runId), id);
        if (!change || change.scopeRev !== rev || !undoable(change)) return null;
        const { before, after: current } = change;
        const followUp = change.after.external.followUp.status === 'expired'
          ? { ...before.external.followUp, expiryUndone: true } : before.external.followUp;
        const { scope: _scope, ...held } = before;
        after(replace(current.scope, [{ ...held, order: current.order, external: { ...before.external, followUp }, updatedAt: now(), updatedBy: { kind: 'human' } }]),
          () => states.save([[changeKind(runId), id, { ...change, undone: true }]]));
        return before.external.followUp.botId;
      });
    },
    // 心拍だけ担当を絞る。共有前のスレッドの項目は手元にしかない。共有済みで出所が不明ならメインが見る。
    loops: (botId, status, { onMainHost } = {}) => read('concern', botId)
      .filter(({ item, value }) => {
        if (status && value.status !== status) return false;
        if (onMainHost === undefined) return true;
        if (!concernThread(value)) return onMainHost;
        if (!shared(item.scope)) return true;
        return value.threadHostId ? botTodos.isThisHost(value.threadHostId) : onMainHost;
      })
      .map(row => row.value).sort((a, b) => a.updatedAt - b.updatedAt),
    loop: (botId, id) => find('concern', botId, id)?.value ?? null,
    putLoop(botId, id, status, updatedAt, data, runId) {
      const row = find('concern', botId, id);
      const value = { ...data, botId, id, status };
      if (runId && row) applyChange(runId, 'concern', row, value, status === 'resolved' ? 'resolvedByPerson' : 'cancelledByPerson');
      else return put('concern', value, updatedAt, row?.item);
    },
    clearLoops: botId => remove('concern', botId),
    get: id => find('wake', null, id)?.value ?? null,
    put(id, botId, status, at, data) {
      put('wake', { ...data, id, botId, status, at }, now(), find('wake', botId, id)?.item);
    },
    list: (botId, status) => list('wake', botId, status).sort((a, b) => a.at - b.at),
    due: until => list('wake', null, 'pending').filter(wake => wake.at <= until).sort((a, b) => a.at - b.at),
    countPending: botId => list('wake', botId, 'pending').length,
    prune: olderThan => remove('wake', null, wake => wake.status !== 'pending' && wake.at < olderThan),
    clear: botId => remove('wake', botId),
    removeChannel: channelId => remove('wake', null, wake => wake.channelId === channelId),
    transaction: fn => transaction(db, fn),
  };
}
