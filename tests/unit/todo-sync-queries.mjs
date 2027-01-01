// ToDo と委譲の写しの問い合わせが、委譲が動くたびにイベントループを止めない形か。時間は測らず、問い合わせの形と回数を見る。
// - bot の会話を引く問い合わせ（threadSessions・concernSession）は、session_fields の 'bot' の索引
//   （session_fields_bot_thread）で、bot・スレッドを鍵にして答える。全行や全 bot 行をなめると、返事待ちの集め直し 1 回で数百 MB を読んでいた。
//   新しい置き場でも、索引の無い前の版の置き場でも（開いたときに足す）同じ。
// - syncTasks は、最初の 1 回だけ結んだ項目の全件を照合し、後は委譲の状態が変わらなければ表を読まない。1 つの委譲が
//   動いたら、その委譲を結んだ項目を索引で引き、その持ち主だけを読み直し、botOf は多くて 1 回。
// - 覚えた状態と表がずれうる道（項目の書き戻し・後からの持ち主・書き込みの失敗・別の道の書き換え）でも写し直す。
// - 委譲・返事待ち・気がかりを引く問い合わせは、全行を読まない索引（前の版の置き場・壊れた行があっても）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos, TODO_TASK_FULL_CHECK_MS } from '../../core/todos.mjs';
import { openData } from '../../core/data-schema.mjs';
import { createDb, dbPath, loadSqlite, openRaw, sessionTable, todoTable } from '../../core/db.mjs';

export const name = 'todo-sync-queries';
export const title = 'ToDo と委譲の写しの問い合わせ: 索引で引く（新しい置き場・前の版の置き場）・syncTasks は動いた委譲の項目だけ読む・取りこぼさない';

const THREAD_SQL = "SELECT session_id FROM session_fields WHERE field = 'bot'";
const BOT_OF_SQL = "WHERE session_id = ? AND field = 'bot'";
const LIST_SQL = 'FROM todos WHERE scope_kind = ? AND scope_id = ? ORDER BY ord';
const BY_TASK_SQL = 'IN (SELECT value FROM json_each(?))';

const taskId = (n) => `ply-task-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** 会話の bot の脇の記録を足す（本物と同じく、ほかの field の行も混ぜる） */
function seedBots(db, threads) {
  const st = sessionTable(db);
  for (const [id, bot] of Object.entries(threads)) st.writeAll(id, { bot });
}

/** 問い合わせの計画（detail を 1 行ずつ） */
const planOf = (db, sql, ...args) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(' / ');

/** fn の間に流れた問い合わせ（get・all）を SQL の文で数える */
function countQueries(fn) {
  const { StatementSync } = loadSqlite();
  const seen = [];
  const original = { get: StatementSync.prototype.get, all: StatementSync.prototype.all };
  for (const method of ['get', 'all']) {
    StatementSync.prototype[method] = function (...args) { seen.push(this.sourceSQL); return original[method].apply(this, args); };
  }
  try { fn(); } finally { Object.assign(StatementSync.prototype, original); }
  return { seen, total: seen.length, matching: (part) => seen.filter((sql) => String(sql).includes(part)).length };
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'todo-sync-queries-'));
  const opened = [];
  try {
    // ================================================================ 索引（新しい置き場と前の版の置き場）
    const threads = {
      s_a: { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: 'p1' },
      s_b: { botId: 'b1', kind: 'routine', channelId: 'c1', threadId: 'p1' },
      s_c: { botId: 'b2', kind: 'thread', channelId: 'c1', threadId: 'p1' },
    };
    const threadPlan = (db) => planOf(db, `SELECT session_id FROM session_fields WHERE field = 'bot'
      AND CASE WHEN json_valid(value) THEN json_extract(value, '$.kind') END IN ('thread', 'routine')
      AND CASE WHEN json_valid(value) THEN json_extract(value, '$.botId') END = ?
      AND CASE WHEN json_valid(value) THEN json_extract(value, '$.threadId') END = ?
      ORDER BY session_id`, 'b1', 'p1');
    {
      const dir = path.join(root, 'fresh');
      await fs.mkdir(dir);
      const db = createDb(dbPath(dir));
      try {
        seedBots(db, threads);
        const todos = todoTable(db);
        const tp = threadPlan(db);
        t.ok('新しい置き場: 同じ bot・スレッドの会話（threadSessions）は session_fields_bot_thread の索引で引く（全 bot 行をなめない）',
          tp.includes('SEARCH session_fields USING INDEX session_fields_bot_thread'), tp);
        t.ok('索引を使っても答えは同じ（thread と routine の会話だけ・別の bot は入らない）',
          JSON.stringify(todos.threadSessions('b1', 'p1')) === JSON.stringify(['s_a', 's_b']), JSON.stringify(todos.threadSessions('b1', 'p1')));
      } finally { db.close(); }
    }
    {
      // 前の版で作った置き場（索引が無い）。開いて ToDo の表を使うときに足す（形式番号は上げない・移行の仕組みは要らない）
      const dir = path.join(root, 'older');
      await fs.mkdir(dir);
      const made = createDb(dbPath(dir));
      seedBots(made, threads);
      made.exec('DROP INDEX IF EXISTS session_fields_bot_thread');
      const versionBefore = made.prepare('PRAGMA user_version').get().user_version;
      t.ok('前の版の置き場（索引が無い）では、表をなめていた', !threadPlan(made).includes('session_fields_bot_thread'), threadPlan(made));
      made.close();
      const db = openRaw(dbPath(dir));
      try {
        const todos = todoTable(db);
        const tp = threadPlan(db);
        t.ok('前の版の置き場も、開いて ToDo の表を使えば索引が足される（threadSessions が索引で引く）',
          tp.includes('session_fields_bot_thread'), tp);
        t.ok('索引を足しても形式番号（user_version）は変えない', db.prepare('PRAGMA user_version').get().user_version === versionBefore);
        t.ok('前の版の置き場でも答えは同じ', JSON.stringify(todos.threadSessions('b1', 'p1')) === JSON.stringify(['s_a', 's_b']));
      } finally { db.close(); }
    }
    {
      // 'bot' の値が JSON として壊れた行があっても、json_valid を挟んだ式の索引は作れて ToDo の表が開ける
      const dir = path.join(root, 'broken');
      await fs.mkdir(dir);
      const made = createDb(dbPath(dir));
      seedBots(made, threads);
      made.exec('DROP INDEX IF EXISTS session_fields_bot_thread');
      made.prepare("INSERT INTO session_fields (session_id, field, value) VALUES ('s_broken', 'bot', '{not json')").run();
      made.close();
      const db = openRaw(dbPath(dir));
      try {
        let opens = true;
        try { todoTable(db); } catch { opens = false; }
        const tp = threadPlan(db);
        t.ok('壊れた bot の行があっても、索引を足して ToDo の表を開ける', opens && tp.includes('session_fields_bot_thread'), tp);
      } finally { db.close(); }
    }

    // ================================================================ syncTasks の問い合わせの回数
    {
      const dir = path.join(root, 'sync');
      await fs.mkdir(dir);
      // 3 つのスレッド × 各 2 会話。委譲はそれぞれのスレッドの会話から出したもの
      const bots = {};
      for (const thread of ['p1', 'p2', 'p3']) {
        for (const n of [1, 2]) bots[`s_${thread}_${n}`] = { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: thread };
      }
      bots.s_plain = null;
      const raw = createDb(dbPath(dir));
      seedBots(raw, Object.fromEntries(Object.entries(bots).filter(([, v]) => v)));
      raw.close();

      const tasks = {};
      let n = 0;
      const linked = {};
      for (const thread of ['p1', 'p2', 'p3']) {
        linked[thread] = [];
        for (let i = 0; i < 4; i++) {
          const id = taskId(++n);
          tasks[id] = { parentSessionId: `s_${thread}_${(i % 2) + 1}`, status: 'running', humanWaiting: false };
          linked[thread].push(id);
        }
      }
      // 会話ごとの持ち主（session）の委譲も混ぜる
      const sessionTask = taskId(++n);
      tasks[sessionTask] = { parentSessionId: 's_plain', status: 'running', humanWaiting: false };

      const events = [];
      const todos = createTodos({ dataDir: dir, now: () => 1_800_000_000_000, taskOf: (id) => tasks[id] ?? null, onChange: (e) => events.push(e) });
      opened.push(todos);
      const by = { kind: 'user' };
      for (const thread of ['p1', 'p2', 'p3']) {
        todos.add({ kind: 'thread', id: `b1:${thread}` }, { entries: [{ text: '委譲なし' }, ...linked[thread].map((id) => ({ text: `委譲 ${id}`, taskId: id }))], by });
      }
      todos.add({ kind: 'session', id: 's_plain' }, { entries: [{ text: '会話の委譲', taskId: sessionTask }], by });

      // 足した時点で写しは済んでいる → 何度呼んでも、持ち主の並びも botOf も読まない
      events.length = 0;
      const first = countQueries(() => todos.syncTasks());
      t.ok('起動後の最初の syncTasks は、結んだ項目の全件を 1 回で照合する', first.total === 1 && first.matching(BY_TASK_SQL) === 0, `total ${first.total}`);
      const steady = countQueries(() => { todos.syncTasks(); todos.syncTasks(); });
      t.ok('写し終えた項目しか無ければ、syncTasks は会話の bot の記録（botOf）を 1 回も読まない',
        steady.matching(BOT_OF_SQL) === 0, `botOf ${steady.matching(BOT_OF_SQL)}`);
      t.ok('委譲の状態が変わらなければ、syncTasks は表を 1 回も読まない', steady.total === 0, `total ${steady.total}`);
      t.ok('変わらなければ何も配らない', events.length === 0, String(events.length));

      // 1 つの委譲が終わる → その持ち主だけ読み直し、botOf は多くて 1 回
      const moved = linked.p2[1];
      tasks[moved] = { ...tasks[moved], status: 'completed' };
      const one = countQueries(() => todos.syncTasks());
      t.ok('1 つの委譲が動いたら、読み直すのはその持ち主だけ', one.matching(LIST_SQL) === 1, `list ${one.matching(LIST_SQL)}`);
      t.ok('結んだ項目は、動いた委譲の分だけを索引で引く（全件を読まない）',
        one.matching(BY_TASK_SQL) === 1 && one.matching('IS NOT NULL') === 0, JSON.stringify(one.seen));
      t.ok('1 つの委譲が動いたら、botOf は多くて 1 回（写しが古い項目の持ち主の判定だけ）', one.matching(BOT_OF_SQL) <= 1, `botOf ${one.matching(BOT_OF_SQL)}`);
      const item = todos.list({ kind: 'thread', id: 'b1:p2' }).items.find((i) => i.taskId === moved);
      t.ok('動いた委譲は項目に写る（終わった委譲の項目は done）', item?.status === 'done', JSON.stringify(item));
      t.ok('変わった持ち主だけを配る', events.length === 1 && events[0].scope.id === 'b1:p2', JSON.stringify(events.map((e) => e.scope.id)));

      // 写した後は、また何も読まない
      const after = countQueries(() => todos.syncTasks());
      t.ok('写した後の syncTasks は、また並びも botOf も読まない', after.matching(LIST_SQL) === 0 && after.matching(BOT_OF_SQL) === 0,
        `list ${after.matching(LIST_SQL)} / botOf ${after.matching(BOT_OF_SQL)}`);

      // 人の承認待ちになった委譲も写る（状態の名前が同じでも待ちの印が変われば古い写し）
      const waiting = linked.p3[0];
      tasks[waiting] = { ...tasks[waiting], humanWaiting: true };
      todos.syncTasks();
      const waitItem = todos.list({ kind: 'thread', id: 'b1:p3' }).items.find((i) => i.taskId === waiting);
      const raw2 = openRaw(dbPath(dir), { readOnly: true });
      let stored;
      try { stored = JSON.parse(raw2.prepare('SELECT external FROM todos WHERE id = ?').get(waitItem?.id)?.external ?? 'null'); } finally { raw2.close(); }
      t.ok('状態が同じでも承認待ちの印が変われば写る', stored?.taskWaiting === true, JSON.stringify(stored));

      // 別のスレッドの会話から出た委譲（持ち主でない）は写さない
      const foreign = linked.p1[0];
      tasks[foreign] = { parentSessionId: 's_p3_1', status: 'failed', humanWaiting: false };
      todos.syncTasks();
      const foreignItem = todos.list({ kind: 'thread', id: 'b1:p1' }).items.find((i) => i.taskId === foreign);
      t.ok('持ち主でないスレッドの委譲は写さない（持ち主の判定は残っている）', foreignItem?.taskIssue !== 'failed', JSON.stringify(foreignItem));
    }

    // ================================================================ 覚えた状態と表がずれうる道
    {
      const dir = path.join(root, 'drift');
      await fs.mkdir(dir);
      createDb(dbPath(dir)).close();
      const tasks = {};
      let clock = 1_800_000_000_000;
      const todos = createTodos({ dataDir: dir, now: () => clock, taskOf: (id) => tasks[id] ?? null });
      opened.push(todos);
      const handle = openData(dir);
      const outside = openRaw(dbPath(dir));
      try {
        const by = { kind: 'user' };
        const scope = { kind: 'session', id: 's1' };
        const stored = (id) => JSON.parse(outside.prepare('SELECT external FROM todos WHERE id = ?').get(id)?.external ?? 'null');
        const item = (id, at = scope) => todos.list(at).items.find((i) => i.id === id);
        const run = (status, humanWaiting = false, parentSessionId = 's1') => ({ parentSessionId, status, humanWaiting });
        todos.syncTasks();

        tasks[taskId(1)] = run('queued');
        const id = todos.add(scope, { entries: [{ text: '後から結ぶ', taskId: taskId(1) }], by }).items[0].id;
        tasks[taskId(1)] = run('running');
        todos.syncTasks();
        t.ok('最初の照合の後に結んだ項目にも、開始が写る', item(id).status === 'doing' && stored(id).taskStatus === 'running', JSON.stringify(stored(id)));
        tasks[taskId(1)] = run('completed');
        todos.syncTasks();
        tasks[taskId(1)] = run('running');
        todos.syncTasks();
        t.ok('終わった子を起こし直すと、状態が写る（完了にした項目は戻さない）', item(id).status === 'done' && stored(id).taskStatus === 'running', JSON.stringify(stored(id)));
        tasks[taskId(1)] = run('failed');
        todos.syncTasks();
        t.ok('失敗が写る', item(id).taskIssue === 'failed', JSON.stringify(item(id)));
        tasks[taskId(1)] = run('cancelled');
        todos.syncTasks();
        t.ok('取り消しが写る', item(id).taskIssue === 'cancelled', JSON.stringify(item(id)));

        // 前に読んだ行の書き戻し（同じ接続の別の書き手）。委譲の状態は変わらない
        const table = todoTable(handle.db);
        const [row] = table.list('session', 's1');
        table.replace('session', 's1', [{ ...row, external: { ...row.external, taskStatus: 'running' } }]);
        todos.syncTasks();
        t.ok('古い状態が項目に書き戻されても、次の syncTasks で写し直す', stored(id).taskStatus === 'cancelled', JSON.stringify(stored(id)));

        // 書き込みに失敗した回の分は、次の呼び出しで写る
        outside.exec("CREATE TRIGGER fail_todo BEFORE UPDATE ON todos BEGIN SELECT RAISE(ABORT, 'boom'); END");
        tasks[taskId(1)] = run('running');
        let threw = false;
        try { todos.syncTasks(); } catch { threw = true; }
        outside.exec('DROP TRIGGER fail_todo');
        todos.syncTasks();
        t.ok('書けなかった回があっても、次の syncTasks で写る', threw && stored(id).taskStatus === 'running', `${threw} ${JSON.stringify(stored(id))}`);

        // この接続を通らない書き換えは覚えに印が付かない → 全件の照合で追いつく
        outside.prepare("UPDATE todos SET external = json_set(external, '$.taskStatus', 'queued') WHERE id = ?").run(id);
        clock += TODO_TASK_FULL_CHECK_MS;
        todos.syncTasks();
        t.ok('印の付かない書き換えは、全件の照合で写し直す', stored(id).taskStatus === 'running', JSON.stringify(stored(id)));

        // 開き直し（再起動）の後の最初の呼び出しは、前の起動の間に変わった分を写す
        todos.close();
        tasks[taskId(1)] = run('completed');
        todos.syncTasks();
        t.ok('開き直した後の最初の syncTasks は、その前に変わった分を写す', stored(id).taskStatus === 'completed', JSON.stringify(stored(id)));

        // 結びを外した項目・消した項目は、その後の委譲の動きを受けない
        todos.update(scope, { changes: [{ id, taskId: null }], by });
        tasks[taskId(1)] = run('failed');
        todos.syncTasks();
        t.ok('結びを外した項目には写さない', item(id).taskIssue === null && stored(id).taskStatus === undefined, JSON.stringify(stored(id)));
        todos.update(scope, { changes: [{ id, taskId: taskId(1) }], by });
        tasks[taskId(1)] = run('interrupted');
        todos.syncTasks();
        t.ok('結び直した項目にはまた写る', item(id).taskIssue === 'interrupted', JSON.stringify(item(id)));
        todos.remove(scope, { ids: [id], by });
        tasks[taskId(1)] = run('running');
        todos.syncTasks();
        t.ok('項目を消した後に委譲が動いても何も起きない', todos.list(scope).items.length === 0);

        // 記録に無かった委譲が後で現れ（ホストに任せたタスクの写し）、持ち主の判定に要る会話の bot の記録はさらに後で付く
        const thread = { kind: 'thread', id: 'b1:p1' };
        const late = todos.add(thread, { entries: [{ text: '後から現れる委譲', taskId: taskId(2) }], by }).items[0].id;
        todos.syncTasks();
        tasks[taskId(2)] = run('running', false, 's_late');
        todos.syncTasks();
        t.ok('持ち主と分からないうちは写さない', stored(late).taskStatus === undefined, JSON.stringify(stored(late)));
        seedBots(handle.db, { s_late: { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: 'p1' } });
        todos.syncTasks();
        t.ok('持ち主と分かれば、委譲の状態が変わらなくても写る', item(late, thread).status === 'doing' && stored(late).taskStatus === 'running', JSON.stringify(stored(late)));

        // 持ち主をまたぐ移し替え（始まらなかったスレッドの項目を bot の ToDo へ）の後に委譲が動く
        todos.releaseThread('b1:p1');
        tasks[taskId(2)] = run('completed', false, 's_late');
        todos.syncTasks();
        t.ok('移した項目は失わず、bot の ToDo には写さない（今までどおり）',
          item(late, { kind: 'bot', id: 'b1' })?.status === 'doing' && todos.list(thread).items.length === 0);
      } finally {
        outside.close();
        handle.release();
      }
    }

    // ================================================================ 委譲・返事待ち・気がかりの索引
    {
      const lookups = (table) => countQueries(() => {
        table.linkedItems([taskId(1)]);
        table.humanWaiting();
        table.followUps('wake');
        table.followUps('wake', 'b1');
      }).seen;
      const plans = (db, sqls) => sqls.map((sql) => planOf(db, sql, ...Array(sql.split('?').length - 1).fill('[]')));
      const INDEXES = ['todos_task', 'todos_human_waiting', 'todos_follow_up', 'todos_follow_up'];
      const indexed = (got) => got.length === INDEXES.length && got.every((plan, i) => plan.includes(`USING INDEX ${INDEXES[i]}`));
      const dir = path.join(root, 'indexes');
      await fs.mkdir(dir);
      const made = createDb(dbPath(dir));
      let fresh;
      try { fresh = plans(made, lookups(todoTable(made))); } finally { made.close(); }
      t.ok('新しい置き場: 委譲・返事待ち・気がかりは索引で引く', indexed(fresh), JSON.stringify(fresh));

      // 前の版の置き場（索引が無い）で、external が壊れた行がある
      const old = openRaw(dbPath(dir));
      for (const index of new Set(INDEXES)) old.exec(`DROP INDEX ${index}`);
      const insert = (id, external) => old.prepare("INSERT INTO todos (id, scope_kind, scope_id, text, status, ord, external) VALUES (?, 'session', 's1', 'x', 'todo', 1, ?)").run(id, external);
      insert('todo_broken', '{not json');
      insert('todo_linked', JSON.stringify({ taskId: taskId(1), humanWaiting: true, humanWaitingAt: 1, followUp: { type: 'wake', botId: 'b1' } }));
      old.close();
      const db = openRaw(dbPath(dir));
      try {
        const table = todoTable(db);
        const got = plans(db, lookups(table));
        t.ok('前の版の置き場も、壊れた行があっても、開いて ToDo の表を使えば索引が足される', indexed(got), JSON.stringify(got));
        const answers = [table.linkedItems(), table.linkedItems([taskId(1)])].map((rows) => rows.map((r) => r.external.taskId))
          .concat([table.humanWaiting(), table.followUps('wake', 'b1')].map((rows) => rows.map((r) => r.id)));
        t.ok('索引で引いても答えは同じ（壊れた行は入らない）',
          JSON.stringify(answers) === JSON.stringify([[taskId(1)], [taskId(1)], ['todo_linked'], ['todo_linked']]), JSON.stringify(answers));
        let written = true;
        try { db.prepare("UPDATE todos SET text = 'y'").run(); } catch { written = false; }
        t.ok('壊れた行も今までどおり書き換えられる', written);
      } finally { db.close(); }
    }
  } finally {
    for (const todos of opened) { try { todos.close(); } catch { /* 閉じるだけ */ } }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
