// ToDo と委譲の写しの問い合わせが、委譲が動くたびにイベントループを止めない形か。時間は測らず、問い合わせの形と回数を見る。
// - 同じ bot・スレッドの会話を引く問い合わせ（threadSessions・concernSession）は、session_fields の 'bot' の索引
//   （session_fields_bot）だけで答える。表は圧縮の記録などで数百 MB になり、全行をなめると 1 回で数百 ms 止まっていた。
//   新しい置き場でも、索引の無い前の版の置き場でも（開いたときに足す）同じ。
// - syncTasks は、写し終えた項目しか無ければ持ち主の並びも会話の bot の記録（botOf）も読まない。1 つの委譲が動いたら、
//   その持ち主だけを読み直し、botOf は多くて 1 回。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos } from '../../core/todos.mjs';
import { createDb, dbPath, loadSqlite, openRaw, sessionTable, todoTable } from '../../core/db.mjs';

export const name = 'todo-sync-queries';
export const title = 'ToDo と委譲の写しの問い合わせ: スレッドの会話は索引で引く（新しい置き場・前の版の置き場）・syncTasks は写しが古い持ち主だけ読む';

const THREAD_SQL = "SELECT session_id FROM session_fields WHERE field = 'bot'";
const BOT_OF_SQL = "WHERE session_id = ? AND field = 'bot'";
const LIST_SQL = 'FROM todos WHERE scope_kind = ? AND scope_id = ? ORDER BY ord';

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
  return { total: seen.length, matching: (part) => seen.filter((sql) => String(sql).includes(part)).length };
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
      s_dm: { botId: 'b1', kind: 'dm', channelId: 'c9' },
    };
    const threadPlan = (db) => planOf(db, `SELECT session_id FROM session_fields WHERE field = 'bot'
      AND json_extract(value, '$.kind') IN ('thread', 'routine') AND json_extract(value, '$.botId') = ? AND json_extract(value, '$.threadId') = ?
      ORDER BY session_id`, 'b1', 'p1');
    const concernPlan = (db) => planOf(db, `SELECT session_id FROM session_fields WHERE field = 'bot'
      AND json_extract(value, '$.botId') = ? AND json_extract(value, '$.channelId') = ?
      AND json_extract(value, '$.threadId') IS ?
      AND (json_extract(value, '$.kind') IN ('thread', 'dm') OR (json_extract(value, '$.kind') = 'routine' AND json_extract(value, '$.threadId') IS NOT NULL)) LIMIT 2`, 'b1', 'c1', 'p1');
    {
      const dir = path.join(root, 'fresh');
      await fs.mkdir(dir);
      const db = createDb(dbPath(dir));
      try {
        seedBots(db, threads);
        const todos = todoTable(db);
        const tp = threadPlan(db), cp = concernPlan(db);
        t.ok('新しい置き場: 同じ bot・スレッドの会話（threadSessions）は session_fields_bot の索引だけで引く（表をなめない）',
          tp.includes('session_fields_bot') && tp.includes('COVERING INDEX'), tp);
        t.ok('新しい置き場: スレッドの会話の宛て先（concernSession）も同じ索引で引く', cp.includes('session_fields_bot') && cp.includes('COVERING INDEX'), cp);
        t.ok('索引を使っても答えは同じ（thread と routine の会話だけ・別の bot は入らない）',
          JSON.stringify(todos.threadSessions('b1', 'p1')) === JSON.stringify(['s_a', 's_b']), JSON.stringify(todos.threadSessions('b1', 'p1')));
        t.ok('concernSession: 宛て先が 2 つ以上なら決めない（索引でも同じ）', todos.concernSession('b1', { channelId: 'c1', threadId: 'p1' }) === null);
        t.ok('concernSession: 1 つに決まる宛て先は返す', todos.concernSession('b1', { channelId: 'c9', threadId: null }) === 's_dm');
      } finally { db.close(); }
    }
    {
      // 前の版で作った置き場（索引が無い）。開いて ToDo の表を使うときに足す（形式番号は上げない・移行の仕組みは要らない）
      const dir = path.join(root, 'older');
      await fs.mkdir(dir);
      const made = createDb(dbPath(dir));
      seedBots(made, threads);
      made.exec('DROP INDEX IF EXISTS session_fields_bot');
      const versionBefore = made.prepare('PRAGMA user_version').get().user_version;
      t.ok('前の版の置き場（索引が無い）では、表をなめていた', !threadPlan(made).includes('session_fields_bot'), threadPlan(made));
      made.close();
      const db = openRaw(dbPath(dir));
      try {
        const todos = todoTable(db);
        const tp = threadPlan(db), cp = concernPlan(db);
        t.ok('前の版の置き場も、開いて ToDo の表を使えば索引が足される（threadSessions・concernSession が索引で引く）',
          tp.includes('session_fields_bot') && cp.includes('session_fields_bot'), `${tp} | ${cp}`);
        t.ok('索引を足しても形式番号（user_version）は変えない', db.prepare('PRAGMA user_version').get().user_version === versionBefore);
        t.ok('前の版の置き場でも答えは同じ', JSON.stringify(todos.threadSessions('b1', 'p1')) === JSON.stringify(['s_a', 's_b']));
      } finally { db.close(); }
    }
    {
      // 'bot' の値が JSON として壊れた行があっても、索引は作れて ToDo の表が開ける（式の索引にしない理由）
      const dir = path.join(root, 'broken');
      await fs.mkdir(dir);
      const made = createDb(dbPath(dir));
      seedBots(made, threads);
      made.exec('DROP INDEX IF EXISTS session_fields_bot');
      made.prepare("INSERT INTO session_fields (session_id, field, value) VALUES ('s_broken', 'bot', '{not json')").run();
      made.close();
      const db = openRaw(dbPath(dir));
      try {
        let opens = true;
        try { todoTable(db); } catch { opens = false; }
        const tp = threadPlan(db);
        t.ok('壊れた bot の行があっても、索引を足して ToDo の表を開ける', opens && tp.includes('session_fields_bot'), tp);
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
      const steady = countQueries(() => { todos.syncTasks(); todos.syncTasks(); });
      t.ok('写し終えた項目しか無ければ、syncTasks は会話の bot の記録（botOf）を 1 回も読まない',
        steady.matching(BOT_OF_SQL) === 0, `botOf ${steady.matching(BOT_OF_SQL)}`);
      t.ok('写し終えた項目しか無ければ、syncTasks は持ち主の並びを 1 つも読み直さない（結んだ項目を 1 回の問い合わせで見るだけ）',
        steady.matching(LIST_SQL) === 0 && steady.total === 2, `list ${steady.matching(LIST_SQL)} / total ${steady.total}`);
      t.ok('変わらなければ何も配らない', events.length === 0, String(events.length));

      // 1 つの委譲が終わる → その持ち主だけ読み直し、botOf は多くて 1 回
      const moved = linked.p2[1];
      tasks[moved] = { ...tasks[moved], status: 'completed' };
      const one = countQueries(() => todos.syncTasks());
      t.ok('1 つの委譲が動いたら、読み直すのはその持ち主だけ', one.matching(LIST_SQL) === 1, `list ${one.matching(LIST_SQL)}`);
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
  } finally {
    for (const todos of opened) { try { todos.close(); } catch { /* 閉じるだけ */ } }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
