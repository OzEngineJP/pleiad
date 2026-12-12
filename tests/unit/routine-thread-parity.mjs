// ルーティンが立てたスレッドの会話は、人が立てたスレッドの会話と同じに扱う（決定 thread-conversations-are-alike）。
// 共通の判定（isChannelThreadConversation・isThreadOrDmConversation）で、ToDo の持ち主・チャンネル削除で消す持ち主・変更の配り先・
// 気がかりの行き先・ターンの末尾の bot の ToDo を、同じにする。スレッドの無い会話（試しの実行・心拍・記憶の整理）は今までどおり外す。
// 形式 7 → 8 の移行: 既にあるルーティンのスレッドの会話ごとの ToDo を、同じ bot・スレッドの持ち主へ移す（読めなくしない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isChannelThreadConversation, isThreadOrDmConversation } from '../../core/channels/types.mjs';
import { sidebarRows, inChannelThread } from '../../web/sidebar-rows.mjs';
import { todoScopeOf,channelThreadScopes } from '../../core/bots/todo-scope.mjs';
import { createTodos } from '../../core/todos.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';
import { createDb, dbPath, openRaw, sessionTable, todoTable } from '../../core/db.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { ensureDataSchemaSync, DATA_SCHEMA } from '../../core/data-schema.mjs';

export const name = 'routine-thread-parity';
export const title = 'ルーティンのスレッドの会話は普通のスレッドと同じ: ToDo の持ち主・削除・配り・気がかり・末尾の bot の ToDo・形式 7 → 8';

const S = {
  thread: { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: 'p_th' },
  routine: { botId: 'b1', kind: 'routine', routineId: 'r1', channelId: 'c1', threadId: 'p_rt' },
  routineTwin: { botId: 'b1', kind: 'routine', routineId: 'r1', channelId: 'c1', threadId: 'p_rt' },
  dry: { botId: 'b1', kind: 'routine', routineId: 'r1', channelId: 'c1', threadId: null },
  dm: { botId: 'b1', kind: 'dm', channelId: 'c_dm', threadId: null },
  pulse: { botId: 'b1', kind: 'pulse' },
  learner: { botId: 'b1', kind: 'learner' },
};

export default async function (t) {
  t.ok('共通の判定: スレッドにいる会話は種類を問わず true、DM は「スレッドか DM」だけ true、スレッドの無い会話・心拍・整理・無は false',
    [S.thread, S.routine].every(isChannelThreadConversation)
      && ![S.dry, S.dm, S.pulse, S.learner, null, undefined, { ...S.routine, channelId: null }].some(isChannelThreadConversation)
      && [S.thread, S.routine, S.dm].every(isThreadOrDmConversation)
      && ![S.dry, S.pulse, S.learner, null, undefined].some(isThreadOrDmConversation));

  t.ok('ToDo の持ち主: ルーティンのスレッドも「bot とスレッド」。試しの実行・DM・心拍は会話ごと',
    JSON.stringify(todoScopeOf('s', S.routine)) === JSON.stringify({ kind: 'thread', id: 'b1:p_rt' })
      && todoScopeOf('s', S.thread).id === 'b1:p_th'
      && ['dry', 'dm', 'pulse', 'learner'].every((k) => todoScopeOf('s_' + k, S[k]).kind === 'session' && todoScopeOf('s_' + k, S[k]).id === 's_' + k));

  t.ok('チャンネルを消すときに消す持ち主に、ルーティンのスレッドも入る（試しの実行・別のチャンネルは入れない）',
    JSON.stringify(channelThreadScopes([{ bot: S.thread }, { bot: S.routine }, { bot: S.dry }, { bot: { ...S.routine, channelId: 'c2' } }, { bot: S.dm }], 'c1')) === JSON.stringify(['b1:p_rt', 'b1:p_th']));

  // ---- サイドバー（web）: スレッドのある会話はスレッドの行だけ。スレッドの無い会話は今までどおり Bots の行
  t.ok('web の写しの判定が core の isChannelThreadConversation と一致する（全パターン）',
    Object.values(S).concat([null, undefined, { ...S.routine, channelId: null }, { ...S.thread, threadId: null }, { botId: 'b1', kind: 'other', channelId: 'c1', threadId: 'p' }])
      .every((sb) => inChannelThread(sb) === isChannelThreadConversation(sb)));
  {
    const sessions = [
      { id: 's_th', bot: S.thread, lastModified: 3 },
      { id: 's_rt', bot: S.routine, lastModified: 2, cwd: '/w' },
      { id: 's_dry', bot: S.dry, lastModified: 1 },
      { id: 's_dm', bot: S.dm, lastModified: 1 },
    ];
    const threads = [
      { channelId: 'c1', threadId: 'p_th', sessions: { b1: 's_th' }, bots: ['b1'], title: '人のスレッド' },
      { channelId: 'c1', threadId: 'p_rt', sessions: { b1: 's_rt' }, bots: ['b1'], title: 'ルーティンのスレッド' },
    ];
    const rows = (extra) => sidebarRows({ sessions, threadIndex: { threads }, runningIds: new Set(), waitingIds: new Set(), bgWaiting: new Map(), ...extra }, sessions, () => false);
    const waiting = rows({ waitingIds: new Set(['s_th', 's_rt', 's_dry', 's_dm']) });
    t.ok('あなた待ちのとき、Bots の行（listed）に出るのはスレッドの無い会話（試しの実行・DM）だけ。ルーティンのスレッドは二重に出ない',
      JSON.stringify(waiting.listed.map((s) => s.id).sort()) === JSON.stringify(['s_dm', 's_dry']), JSON.stringify(waiting.listed.map((s) => s.id)));
    const byThread = Object.fromEntries(waiting.threadRows.map((r) => [r.thread.threadId, r.id]));
    t.ok('そのあなた待ちは、人のスレッドもルーティンのスレッドも、スレッドの行の印で出る',
      waiting.waitingIds.has(byThread.p_th) && waiting.waitingIds.has(byThread.p_rt));
    const running = rows({ runningIds: new Set(['s_rt']) });
    t.ok('ルーティンのスレッドの走りはスレッドの行へ、人のスレッドは走っていない',
      running.runningIds.has(`thread:c1:p_rt`) && !running.runningIds.has(`thread:c1:p_th`));
    const behind = rows({ bgWaiting: new Map([['s_rt', 2]]), runningIds: new Set(['s_rt']) });
    t.ok('ルーティンのスレッドの裏の作業はスレッドの行の衛星になる（DM の行にはしない）',
      behind.bgWaiting.get('thread:c1:p_rt') === 2 && behind.dmRows.length === 0);
    const unread = sidebarRows({ sessions, threadIndex: { threads: [{ ...threads[1], unread: true }] }, runningIds: new Set(), waitingIds: new Set(), bgWaiting: new Map() }, sessions, () => false);
    t.ok('未読もスレッドの行の印', unread.unreadIds.has('thread:c1:p_rt'));
  }

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'routine-thread-parity-'));
  const opened = [];
  try {
    // ---- 変更の配り先・気がかりの行き先・concernSession
    {
      const dir = path.join(root, 'db');
      await fs.mkdir(dir);
      const raw = createDb(dbPath(dir));
      const st = sessionTable(raw);
      st.writeAll('s_th', { bot: S.thread });
      st.writeAll('s_rt', { bot: S.routine });
      st.writeAll('s_rt2', { bot: S.routineTwin });
      st.writeAll('s_dry', { bot: S.dry });
      const tt = todoTable(raw);
      t.ok('変更の配り先（threadSessions）に、ルーティンのスレッドの会話も入る（別のスレッド・試しの実行は入らない）',
        JSON.stringify(tt.threadSessions('b1', 'p_rt')) === JSON.stringify(['s_rt', 's_rt2']) && JSON.stringify(tt.threadSessions('b1', 'p_th')) === JSON.stringify(['s_th']));
      t.ok('スレッドの無い出どころを試しの実行に結ばない', tt.concernSession('b1', 'c1') === null);
      const now = 1_800_000_000_000;
      const brain = createBrainStore({ dataDir: dir, now: () => now });
      const sources = [{ channelId: 'c1', threadId: 'p_rt' }];
      const thread = () => tt.list('thread', 'b1:p_rt');
      const common = () => tt.list('bot', 'b1');
      brain.applyLoops('b1', [
        { op: 'add', id: 'fromSession', sources: [{ sessionId: 's_rt' }], text: '会話から' },
        { op: 'add', id: 'update', sources, text: '更新前' },
        { op: 'add', id: 'expire', sources, text: '期限あり', due: now - 8 * 86_400_000 },
      ]);
      t.ok('会話が 2 本あるルーティンのスレッドでも、会話と投稿からの気がかりは同じ一覧に入る',
        thread().length === 3 && !common().length && !tt.list('session', 's_rt').length);

      // 以前の版で投稿からの気がかりが bot 共通の一覧に残った状態を作る。
      const old = thread().filter(i => i.external.followUp.id !== 'fromSession');
      tt.replace('thread', 'b1:p_rt', [], old.map(i => i.id));
      tt.replace('bot', 'b1', old);
      t.ok('移る前も共通の一覧とスレッドを合わせて読める', common().length === 2 && brain.loops('b1').length === 3);
      brain.applyLoops('b1', [{ op: 'update', id: 'update', text: '更新後' }]);
      t.ok('更新した行だけが移り、開いている件数は変わらない',
        common().length === 1 && thread().some(i => i.text === '更新後') && brain.loops('b1').length === 3);
      brain.expireConcerns();
      t.ok('期限切れでも同じ行が移り、期限切れを含む総数は変わらない',
        !common().length && thread().length === 3 && old.every(row => thread().some(i => i.id === row.id))
        && brain.loops('b1', 'expired')[0]?.id === 'expire' && brain.loops('b1', null).length === 3);
      const run = brain.lastExpiry();
      const [change] = brain.runChanges(run);
      t.ok('期限切れを取り消してもスレッドの一覧に残る',
        brain.undoRunChange(run, change.id, change.rev) && thread().length === 3 && brain.loops('b1').length === 3);
      brain.close();
      raw.close();
    }

    // ---- ターンの末尾: bot の ToDo（全スレッド共通）が、ルーティンのスレッドの会話にも渡る
    {
      const dir = path.join(root, 'tail');
      await fs.mkdir(dir);
      const raw = createDb(dbPath(dir));
      for (const id of ['thread', 'routine', 'dry', 'pulse']) sessionTable(raw).writeAll('s_' + id, { bot: S[id] });
      raw.close();
      const todos = createTodos({ dataDir: dir, now: () => 1_800_000_000_000 });
      opened.push(todos);
      todos.add({ kind: 'bot', id: 'b1' }, { entries: [{ text: '全スレッド共通の仕事' }], by: { kind: 'user' } });
      const sidecars = Object.fromEntries(['thread', 'routine', 'dry'].map((id) => [`s_${id}`, { ...S[id], memRev: 0, snapshotDue: false, delivered: [], postCursor: null }]));
      const d = createDispatcher({
        channels: {
          dir: path.join(dir, 'channels'),
          get: async ({ channelId }) => ({ id: channelId, name: 'dev', kind: 'channel' }),
          getPost: async () => null,
          post: async () => ({ id: 'p_turn' }),
          setDmActivity: async () => ({}),
          threads: { get: async () => ({ channelId: 'c1', threadId: 'p_x', sessions: {}, state: 'idle' }), list: async () => [], update: async () => ({}) },
          threadIndex: async () => ({ threads: [] }),
        },
        bots: { get: async ({ botId }) => ({ id: botId, name: 'Owl' }), list: async () => [{ id: 'b1', name: 'Owl' }] },
        memory: { turnContext: async () => ({ notes: [], memRev: 0, delivered: [], snapshotDue: false }) },
        host: {
          dataDir: dir, todos, store: { get: async (id) => ({ bot: sidecars[id] ?? null, cwd: null }) },
          runtime: { turns: new Map() }, agentLocaleFor: async () => 'ja', currentLocale: () => 'ja',
          emitSession: () => {}, abortSessions: async () => {}, presentSteeredAttachments: async () => {}, runTurn: async () => 'ok', lastReply: async () => '',
        },
      });
      try {
        const noteOf = async (id) => (await d.turnExtras({ info: { sessionId: `s_${id}` }, agentLocale: 'ja', userInitiated: false })).notes
          .some((n) => typeof n === 'string' && n.includes('全スレッド共通の仕事'));
        t.ok('末尾の bot の ToDo: 普通のスレッドに渡る', await noteOf('thread'));
        t.ok('末尾の bot の ToDo: ルーティンが立てたスレッドの会話にも同じに渡る', await noteOf('routine'));
        t.ok('末尾の bot の ToDo: スレッドの無い試しの実行には渡さない', !(await noteOf('dry')));
      } finally { try { d.stop(); } catch { /* 片付け */ } }
    }

    // ---- 形式 7 → 8 の移行
    {
      const seed = async (label) => {
        const d = path.join(root, label);
        await fs.mkdir(d);
        const raw = createDb(dbPath(d));
        const st = sessionTable(raw);
        st.writeAll('s_th', { bot: S.thread });
        st.writeAll('s_rt', { bot: S.routine });
        st.writeAll('s_dry', { bot: S.dry });
        st.writeAll('s_dm', { bot: S.dm });
        const tt = todoTable(raw);
        const item = (id, text, ord, createdAt) => ({ id, text, status: 'todo', order: ord, after: [], links: [],
          external: null, by: { kind: 'user' }, createdAt, updatedAt: createdAt + 10 });
        tt.replace('session', 's_rt', [item('todo_rt_a', 'ルーティン 1', 1, 1000), item('todo_rt_b', 'ルーティン 2', 2, 1001)], []);
        tt.replace('thread', 'b1:p_rt', [item('todo_th_a', '同じスレッドに既にある', 1, 500)], []);
        tt.replace('session', 's_dry', [item('todo_dry_a', '試しの実行', 1, 700)], []);
        tt.replace('session', 's_dm', [item('todo_dm_a', 'DM', 1, 800)], []);
        raw.close();
        await fs.writeFile(path.join(d, 'data-schema.json'), '{"schema":7}\n');
        return d;
      };
      const schemaOf = async (d) => JSON.parse(await fs.readFile(path.join(d, 'data-schema.json'), 'utf8')).schema;
      const read = async (d) => {
        const db = openRaw(dbPath(d), { readOnly: true });
        try {
          const tt = todoTable(db);
          return { thread: tt.list('thread', 'b1:p_rt').map((i) => [i.id, i.order]), rt: tt.list('session', 's_rt').length,
            dry: tt.list('session', 's_dry').length, dm: tt.list('session', 's_dm').length,
            all: Number(db.prepare('SELECT COUNT(*) AS n FROM todos').get().n) };
        } finally { db.close(); }
      };

      const d = await seed('migrate-ok');
      const result = ensureDataSchemaSync(d);
      const got = await read(d);
      t.ok('形式 7 の置き場を現行形式（8）へ移す。移す前の写しを backup-schema7-* に残す',
        DATA_SCHEMA === 8 && await schemaOf(d) === 8 && /backup-schema7-/.test(result?.backup ?? '') && await schemaOf(result.backup) === 7, String(result?.backup));
      t.ok('ルーティンのスレッドの会話ごとの ToDo が、同じスレッドの持ち主へ移る（既にある項目の後ろに続く。行の id はそのまま・件数は変わらない）',
        JSON.stringify(got.thread) === JSON.stringify([['todo_th_a', 1], ['todo_rt_a', 2], ['todo_rt_b', 3]]) && got.rt === 0 && got.all === 5, JSON.stringify(got));
      t.ok('試しの実行（スレッドの無い）・DM の ToDo は会話ごとのまま', got.dry === 1 && got.dm === 1);

      let again = null;
      try { again = (await import('../../core/schema-migration.mjs')).migrateSchema7To8(d, { now: new Date(1_900_000_000_000) }); } catch (e) { again = e; }
      t.ok('移行を 2 回流しても同じ内容', !(again instanceof Error) && JSON.stringify(await read(d)) === JSON.stringify(got), String(again?.message ?? ''));

      const failed = await seed('migrate-fail');
      let error;
      try { ensureDataSchemaSync(failed, { afterTodosMerge: () => { throw new Error('injected'); } }); } catch (e) { error = e; }
      const failedRows = await read(failed);
      t.ok('移行の途中で失敗したら番号は 7 のまま・行の持ち主も変えない',
        Boolean(error) && await schemaOf(failed) === 7 && failedRows.rt === 2 && failedRows.thread.length === 1, JSON.stringify(failedRows));
      ensureDataSchemaSync(failed);
      t.ok('原因が無くなれば移し直せる', await schemaOf(failed) === 8 && (await read(failed)).thread.length === 3);
    }
  } finally {
    for (const todos of opened) { try { todos.close?.(); } catch { /* 片付け */ } }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
