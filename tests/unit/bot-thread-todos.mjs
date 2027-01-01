// スレッドの bot の会話の ToDo は「bot とスレッド」に属する（Issue #462）。
// 候補の切り替え（#261）で同じスレッドに会話が増えても、前の会話で足した項目が今の会話の todos.list と
// dispatch の ToDo の文脈の両方に出る。古い会話から結んだ委譲は、新しい会話からも直せて、終われば反映される。
// 普通の会話・DM・別の bot は今までどおり会話ごと。チャンネルの削除でスレッドの ToDo も消える。
// 形式 6 → 7 の移行: 同じ bot・スレッドの会話の ToDo を 1 つの thread の持ち主へまとめ（会話の作成順 → 項目の順）、
// 行の id は保ち、件数は変えず、2 回流しても同じになる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos } from '../../core/todos.mjs';
import { threadTodoRecipients } from '../../core/bots/todo-scope.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { eventFrame } from '../../core/protocol.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { parseBeat } from '../../core/brain/answer.mjs';
import { createDb, dbPath, openRaw, sessionTable, todoTable, transaction } from '../../core/db.mjs';
import { ensureDataSchemaSync, FILES_SCHEMA, openData } from '../../core/data-schema.mjs';
import { followUpTable } from '../../core/brain/follow-ups.mjs';

export const name = 'bot-thread-todos';
export const title = 'スレッドの bot の ToDo: 候補の切り替えをまたいで同じ一覧・委譲の反映・別の bot と混ざらない・削除・形式 6 → 7 の移行';

const TASK_1 = 'ply-task-00000000-0000-4000-8000-000000000001';
const TASK_2 = 'ply-task-00000000-0000-4000-8000-000000000002';
const TASK_FAR = 'ply-task-00000000-0000-4000-8000-000000000003';

/** 会話の bot の脇の記録（server の botOfSession と同じ形） */
const THREADS = {
  s_old: { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: 'p_root' },
  s_new: { botId: 'b1', kind: 'thread', channelId: 'c1', threadId: 'p_root' },
  s_other: { botId: 'b2', kind: 'thread', channelId: 'c1', threadId: 'p_root' },
  s_far: { botId: 'b1', kind: 'thread', channelId: 'c2', threadId: 'p_other' },
  s_dm: { botId: 'b1', kind: 'dm' },
};

const depsFor = (todos, tasks) => {
  const sessions = { get: async (id) => (id.startsWith('s_') ? { row: { id, backend: 'fake' }, children: [], history: [] } : null) };
  return {
    locale: 'ja', sessions, todos, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {},
    bots: { get: async ({ botId }) => ([{ id: 'b1', name: 'Owl' }, { id: 'b2', name: 'Lynx' }].find((b) => b.id === botId) ?? null) },
    botOfSession: async (id) => THREADS[id] ?? null,
    taskOf: (id) => tasks[id] ?? null,
  };
};
const HUMAN = { by: 'human', via: 'ui', local: true };
const agent = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-thread-todos-'));
  const opened = [];
  try {
    // ================================================================ ops・dispatch（同じ bot・スレッドの 2 つの会話）
    {
      const dir = path.join(root, 'ops');
      await fs.mkdir(dir);
      // 本物の置き場と同じく、会話の脇の記録（スレッド・DM）を DB に持つ（委譲の持ち主の判定がこれを読む）
      const raw = createDb(dbPath(dir));
      const st = sessionTable(raw);
      for (const [id, bot] of Object.entries(THREADS)) st.writeAll(id, { bot });
      raw.close();
      const now = 1_800_000_000_000;
      const tasks = {
        [TASK_1]: { parentSessionId: 's_old', status: 'running', humanWaiting: false },
        [TASK_2]: { parentSessionId: 's_old', status: 'running', humanWaiting: false },
        [TASK_FAR]: { parentSessionId: 's_far', status: 'running', humanWaiting: false },
      };
      const todos = createTodos({ dataDir: dir, now: () => now, taskOf: (id) => tasks[id] ?? null });
      opened.push(todos);
      const deps = depsFor(todos, tasks);

      const added = await registry.invoke(HUMAN, 'todos.add', { sessionId: 's_old', items: [{ text: '古い会話で足した' }] }, deps);
      t.ok('スレッドの会話に足した ToDo は「bot とスレッド」の持ち物になる（scopeId は botId:threadId）',
        added.ok && added.result.scopeKind === 'thread' && added.result.scopeId === 'b1:p_root', JSON.stringify(added).slice(0, 400));

      const seenFromNew = await registry.invoke(HUMAN, 'todos.list', { sessionId: 's_new' }, deps);
      t.ok('候補を切り替えた新しい会話からも、前の会話で足した項目が読める',
        seenFromNew.ok && seenFromNew.result.scopeKind === 'thread' && seenFromNew.result.scopeId === 'b1:p_root'
          && seenFromNew.result.items.some((i) => i.text === '古い会話で足した'), JSON.stringify(seenFromNew).slice(0, 400));

      const addedNew = await registry.invoke(HUMAN, 'todos.add', { sessionId: 's_new', items: [{ text: '新しい会話で足した' }] }, deps);
      const seenFromOld = await registry.invoke(HUMAN, 'todos.list', { sessionId: 's_old' }, deps);
      t.ok('新しい会話で足した項目も、古い会話から同じ一覧として読める（1 つの並び）',
        addedNew.ok && seenFromOld.ok && ['古い会話で足した', '新しい会話で足した'].every((text) => seenFromOld.result.items.some((i) => i.text === text))
          && seenFromOld.result.items.length === 2, JSON.stringify(seenFromOld).slice(0, 400));

      const otherBot = await registry.invoke(HUMAN, 'todos.list', { sessionId: 's_other' }, deps);
      t.ok('同じスレッドでも別の bot の会話には出ない（持ち主は bot ごと）',
        otherBot.ok && otherBot.result.scopeKind === 'thread' && otherBot.result.scopeId === 'b2:p_root' && otherBot.result.items.length === 0,
        JSON.stringify(otherBot).slice(0, 300));

      const chat = await registry.invoke(HUMAN, 'todos.add', { sessionId: 's_chat', items: [{ text: '普通の会話' }] }, deps);
      t.ok('bot でない会話・DM は今までどおり会話ごと（scopeKind session）',
        chat.ok && chat.result.scopeKind === 'session' && chat.result.scopeId === 's_chat', JSON.stringify(chat).slice(0, 300));

      // ---- 委譲の結び付け（同じ bot・スレッドのどの会話からでも）
      const delegated = await registry.invoke(HUMAN, 'todos.add', {
        sessionId: 's_old', items: [{ text: '古い会話から結んだ委譲', taskId: TASK_1 }],
      }, deps);
      const delegatedId = delegated.result?.items?.find((i) => i.text === '古い会話から結んだ委譲')?.id;
      t.ok('古い会話から結んだ委譲は、スレッドの一覧に入る', delegated.ok && Boolean(delegatedId), JSON.stringify(delegated).slice(0, 400));

      const editedFromNew = await registry.invoke(HUMAN, 'todos.update', {
        sessionId: 's_new', items: [{ id: delegatedId, text: '古い会話から結んだ委譲（続き）' }],
      }, deps);
      t.ok('古い会話から結んだ委譲の項目を、新しい会話からも直せる（同じ持ち主の委譲として受け付ける）',
        editedFromNew.ok && editedFromNew.result.items.some((i) => i.id === delegatedId && i.text === '古い会話から結んだ委譲（続き）'),
        JSON.stringify(editedFromNew).slice(0, 400));

      const cross = await registry.invoke(HUMAN, 'todos.add', {
        sessionId: 's_new', items: [{ text: '新しい会話で結ぶ委譲', taskId: TASK_2 }],
      }, deps);
      t.ok('同じ bot・スレッドの別の会話から出た委譲も結べる',
        cross.ok && cross.result.items.some((i) => i.taskId === TASK_2), JSON.stringify(cross).slice(0, 400));

      const foreign = await registry.invoke(HUMAN, 'todos.add', {
        sessionId: 's_new', items: [{ text: 'よそのスレッドの委譲', taskId: TASK_FAR }],
      }, deps);
      t.ok('別のスレッドから出た委譲は結べない（TODO_TASK_OWNER）', !foreign.ok && foreign.code === 'TODO_TASK_OWNER', JSON.stringify(foreign).slice(0, 300));

      const brain = createBrainStore({ dataDir: dir, todos, now: () => now });
      const add = (id, taskId, postId = 'p_root') => {
        const { loops } = parseBeat(JSON.stringify({ loops: [{ op: 'add', id, text: id, sourcePostId: postId, taskId }] }));
        return brain.applyLoops('b1', loops.map(op => ({ ...op, sources: [{ kind: 'post', threadId: 'p_root', postId }] })));
      };
      add('first');
      add('second', TASK_1);
      add('third', TASK_1, 'p_reply');
      t.ok('心拍の同じ投稿・同じ委譲への追加は一件に書き足す', brain.loops('b1').length === 1
        && brain.loops('b1')[0].text === 'first／second／third' && brain.loops('b1')[0].taskId === TASK_1);
      const update = text => brain.applyLoops('b1', [{ op: 'update', id: 'first', text }]);
      update('前の用件');
      t.ok('明示した更新は本文を置き換える', brain.loops('b1')[0].text === '前の用件');
      const append = text => ({ op: 'add', sourcePostId: 'p_root', text });
      brain.applyLoops('b1', [append('前の用件の続き'), append('続き')]);
      t.ok('片方がもう片方を含むときは重ねない', brain.loops('b1')[0].text === '前の用件の続き');
      const pair = ['A', 'B'].map(text => ({ ...append(text), sourcePostId: 'p_pair' }));
      brain.applyLoops('b1', pair, { locale: 'en', activity: () => now });
      const combined = brain.loops('b1').find(loop => loop.id !== 'first');
      t.ok('英語の区切りで同じ心拍の追加も残す', combined?.text === 'A / B');
      brain.applyLoops('b1', [{ op: 'drop', id: combined.id }]);
      const fresh = '新'.repeat(196) + '完';
      update('削る部分🌱末');
      const overflow = brain.applyLoops('b1', [append(fresh)]);
      t.ok('200字を超えたら前の本文の頭だけ削り、新しい本文は全部残す',
        overflow.rejected === 0 && brain.loops('b1')[0].text === '🌱末／' + fresh);
      t.ok('心拍でも別のスレッドの委譲を断る', add('foreign', TASK_FAR, 'p_other').rejected === 1 && brain.loops('b1').length === 1);
      tasks[TASK_1].status = 'completed';
      todos.syncTasks();
      t.ok('心拍の気がかりも委譲の完了で閉じる', !brain.loops('b1').length && brain.loops('b1', 'resolved')[0]?.id === 'first');
      brain.close();
      const done = await registry.invoke(HUMAN, 'todos.list', { sessionId: 's_new' }, deps);
      t.ok('委譲が終わると、その項目が完了になる（新しい会話から読んでも）',
        done.ok && done.result.items.find((i) => i.id === delegatedId)?.status === 'done', JSON.stringify(done).slice(0, 400));

      // ---- dispatch の ToDo の文脈
      const world = () => {
        const sidecars = { s_new: { ...THREADS.s_new, memRev: 0, snapshotDue: false, delivered: [], postCursor: 'p_root' } };
        return createDispatcher({
          channels: {
            dir: path.join(dir, 'channels'),
            get: async ({ channelId }) => ({ id: channelId, name: 'dev', kind: 'channel' }),
            getPost: async () => null,
            post: async () => ({ id: 'p_turn' }),
            threads: {
              get: async () => ({ channelId: 'c1', threadId: 'p_root', sessions: { b1: 's_new' }, state: 'idle' }),
              list: async () => [],
              update: async () => ({}),
            },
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
      };
      const d = world();
      try {
        const extras = await d.turnExtras({ info: { sessionId: 's_new' }, agentLocale: 'ja', userInitiated: false });
        const todoNotes = extras.notes.filter((n) => typeof n === 'string' && n.includes('Conversation ToDo'));
        t.ok('新しい会話のターンの末尾の ToDo の文脈に、前の会話で足した項目が出る',
          todoNotes.some((n) => n.includes('古い会話で足した')), JSON.stringify(extras.notes).slice(0, 600));
      } finally { try { d.stop(); } catch { /* 片付け */ } }
    }

    // ================================================================ 変更の配り（今の会話と画面で開いている会話）
    {
      const dir = path.join(root, 'events');
      await fs.mkdir(dir);
      const raw = createDb(dbPath(dir));
      const st = sessionTable(raw);
      transaction(raw, () => {
        for (let i = 0; i < 1500; i++) st.writeAll('past-' + i, { bot: THREADS.s_old });
      });
      st.writeAll('s_old', { bot: THREADS.s_old });
      st.writeAll('s_new', { bot: THREADS.s_new });
      st.writeAll('s_other', { bot: THREADS.s_other });
      st.writeAll('s_dm', { bot: THREADS.s_dm });
      raw.close();
      const events = [];
      const todos = createTodos({ dataDir: dir, now: () => 1_800_000_000_000, onChange: (ev) => events.push(ev) });
      opened.push(todos);
      todos.add({ kind: 'thread', id: 'b1:p_root' }, { entries: [{ text: '配りの確認' }], by: { kind: 'user' } });
      const ev = events.at(-1);
      t.ok('変更に過去の会話一覧を付けない', events.length === 1 && ev.scope.kind === 'thread' && !('members' in ev.scope));
      const masker = createSecretMasker();
      for (const count of [2, 12]) {
        const sockets = Array.from({ length: count }, () => ({ OPEN: 1, readyState: 1, received: [] }));
        const [a, b] = sockets;
        const targets = threadTodoRecipients(ev.scope.id, {
          sockets, currentSession: (bot, thread) => bot === 'b1' && thread === 'p_root' ? 's_new' : null,
          botOf: id => id === 'past-0' ? { ...THREADS.s_old, kind: 'routine' } : THREADS[id],
          watching: new Map([[a, 's_old'], [b, 's_new']]),
          watchingModal: new Map([[b, 's_old']]),
          watchingWindows: new Map([[a, ['past-0', 's_old', 's_far', 's_dm', 's_other']]]),
        });
        let encoded = 0;
        for (const [sessionId, clients = sockets] of targets) {
          const text = masker.json(JSON.stringify(eventFrame({ type: 'todosChanged', sessionId, items: ev.items })));
          encoded++;
          for (const ws of clients) ws.received.push(JSON.parse(text).event.sessionId);
        }
        t.ok(`印なし ${count} 接続でも 1500 件の過去の会話のうち開いた 2 件と今の会話だけを各 1 回変換`,
          encoded === 3 && a.received.join() === 's_new,s_old,past-0' && b.received.join() === 's_new,s_old'
          && sockets.slice(2).every(ws => ws.received.join() === 's_new'));
      }

      // スレッドの持ち主を消せる（チャンネルの削除で使う）
      let removed = null;
      try { removed = todos.removeScope({ kind: 'thread', id: 'b1:p_root' }); } catch (e) { removed = e; }
      t.ok('スレッドの持ち主ごと消せる（removeScope）', todos.list({ kind: 'thread', id: 'b1:p_root' }).items.length === 0 && !(removed instanceof Error),
        String(removed?.message ?? ''));

      // bot を消す: その bot の一覧と、その bot のスレッドの一覧だけが消える（id の前の一致が別の bot に広がらない）
      const owners = [{ kind: 'bot', id: 'b1' }, { kind: 'thread', id: 'b1:p_root' }, { kind: 'thread', id: 'b1:p_other' },
        { kind: 'bot', id: 'b10' }, { kind: 'thread', id: 'b10:p_root' }, { kind: 'session', id: 's_dm' }];
      for (const owner of owners) todos.add(owner, { entries: [{ text: `${owner.kind} ${owner.id}` }], by: { kind: 'user' } });
      todos.removeBot?.('b1');
      const left = owners.filter((owner) => todos.list(owner).items.length).map((owner) => owner.id);
      t.ok('bot を消すと、bot とそのスレッドの ToDo が消え、別の bot と会話の ToDo は残る',
        JSON.stringify(left) === JSON.stringify(['b10', 'b10:p_root', 's_dm']), JSON.stringify(left));
    }

    // ================================================================ 気がかり（follow-up）も同じ持ち主へ
    {
      const dir = path.join(root, 'follow');
      await fs.mkdir(dir);
      const raw = createDb(dbPath(dir));
      sessionTable(raw).writeAll('s_old', { bot: THREADS.s_old });
      const now = 1_800_000_000_000;
      const fu = followUpTable(raw, () => now);
      fu.putLoop('b1', 'loop_1', 'open', now, { sources: [{ sessionId: 's_old' }], text: '気がかりの確認' });
      t.ok('スレッドの会話から生まれた気がかりは、スレッドの一覧に入る（会話の一覧に分かれない）',
        todoTable(raw).list('thread', 'b1:p_root').some((i) => i.text === '気がかりの確認'), JSON.stringify(todoTable(raw).list('thread', 'b1:p_root')));
      raw.close();
    }

    // ================================================================ チャンネルの削除で消す持ち主の一覧
    {
      let mod = null;
      try { mod = await import('../../core/bots/todo-scope.mjs'); } catch { /* 未実装なら下で落とす */ }
      const metas = [
        { bot: THREADS.s_old }, { bot: THREADS.s_new }, { bot: THREADS.s_other },
        { bot: THREADS.s_far }, { bot: THREADS.s_dm }, {},
      ];
      const scopes = typeof mod?.channelThreadScopes === 'function' ? mod.channelThreadScopes(metas, 'c1') : null;
      t.ok('チャンネルを消すときに消すスレッドの持ち主を、会話の記録から作れる（別の bot は別、別のチャンネル・DM・普通の会話は入れない）',
        JSON.stringify(scopes) === JSON.stringify(['b1:p_root', 'b2:p_root']), JSON.stringify(scopes));
      const tfn = mod?.todoScopeOf;
      t.ok('会話から持ち主への変換は 1 つの関数（同じ bot・スレッドは同じ id、DM・普通の会話は会話のまま）',
        typeof tfn === 'function'
          && tfn('s_new', THREADS.s_new).kind === 'thread' && tfn('s_new', THREADS.s_new).id === 'b1:p_root'
          && tfn('s_dm', THREADS.s_dm).kind === 'session' && tfn('s_dm', THREADS.s_dm).id === 's_dm'
          && tfn('s_chat', null).kind === 'session' && tfn('s_chat', null).id === 's_chat'
          && tfn('s_new', { botId: 'b1', kind: 'thread' }).kind === 'session');
    }

    // ================================================================ 形式 6 → 7 の移行
    {
      const seed = async (label) => {
        const d = path.join(root, label);
        await fs.mkdir(d);
        const raw = createDb(dbPath(d));
        const st = sessionTable(raw);
        st.writeAll('s_old', { bot: THREADS.s_old });
        st.writeAll('s_new', { bot: THREADS.s_new });
        st.writeAll('s_other', { bot: THREADS.s_other });
        st.writeAll('s_dm', { bot: THREADS.s_dm });
        const tt = todoTable(raw);
        const item = (id, text, ord, createdAt) => ({ id, text, status: 'todo', order: ord, after: [], links: [],
          external: null, by: { kind: 'user' }, createdAt, updatedAt: createdAt + 10 });
        tt.replace('session', 's_old', [item('todo_old_a', '古い 1', 1, 1000), item('todo_old_b', '古い 2', 2, 1001)], []);
        tt.replace('session', 's_new', [item('todo_new_a', '新しい 1', 1, 500)], []);
        tt.replace('session', 's_other', [item('todo_other_a', '別の bot', 1, 700)], []);
        tt.replace('session', 's_dm', [item('todo_dm_a', 'DM', 1, 800)], []);
        raw.close();
        await fs.writeFile(path.join(d, 'data-schema.json'), '{"schema":6}\n');
        return d;
      };
      const schemaOf = async (d) => JSON.parse(await fs.readFile(path.join(d, 'data-schema.json'), 'utf8')).schema;
      const counts = (db) => Number(db.prepare('SELECT COUNT(*) AS n FROM todos').get().n);
      const readTodos = async (d) => {
        const db = openRaw(dbPath(d), { readOnly: true });
        try { return { all: counts(db), thread: todoTable(db).list('thread', 'b1:p_root') }; } finally { db.close(); }
      };

      const d = await seed('migrate-ok');
      const before = await readTodos(d);
      const result = ensureDataSchemaSync(d);
      t.ok('形式 6 の置き場を現行形式へ移す（番号が上がる）', await schemaOf(d) === FILES_SCHEMA, String(await schemaOf(d)));
      t.ok('移す前の DB と番号の写しを backup-schema6-* に残す', /backup-schema6-/.test(result?.backup ?? '') && await schemaOf(result.backup) === 6,
        String(result?.backup ?? null));
      const after = await readTodos(d);
      t.ok('同じ bot・スレッドの会話の ToDo が 1 つの thread の持ち主へまとまる（行の id はそのまま）',
        JSON.stringify(after.thread.map((i) => i.id)) === JSON.stringify(['todo_old_a', 'todo_old_b', 'todo_new_a']),
        JSON.stringify(after.thread.map((i) => i.id)));
      t.ok('並びは会話の作成順 → 項目の順（項目の createdAt では決めない）。order は 1 から振り直す',
        JSON.stringify(after.thread.map((i) => i.order)) === JSON.stringify([1, 2, 3]) && after.thread[2].text === '新しい 1',
        JSON.stringify(after.thread.map((i) => [i.id, i.order, i.text])));
      t.ok('移しても全体の件数は変わらない', before.all === after.all && after.all === 5, `${before.all} -> ${after.all}`);
      t.ok('元の会話の持ち主には残さない（session の行は空）', after.all === 5 && after.thread.length === 3);
      const h = openData(d);
      try {
        t.ok('別の bot のスレッドはその bot の持ち主へ（b1 と混ざらない）。DM は会話ごとのまま',
          todoTable(h.db).list('thread', 'b2:p_root').length === 1 && todoTable(h.db).list('thread', 'b2:p_root')[0]?.text === '別の bot'
            && todoTable(h.db).list('session', 's_dm').length === 1
            && ['s_other', 's_old', 's_new'].every((id) => todoTable(h.db).list('session', id).length === 0));
      } finally { h.release(); }
      const revAfter = (await readTodos(d)).thread;

      // 2 回目（移行の関数を直接もう一度）→ 行・並び・版が変わらない
      let again = null;
      try { again = await import('../../core/schema-migration.mjs'); } catch { /* 未実装 */ }
      const m67 = again?.migrateSchema6To7;
      let rerunError = null;
      try { if (typeof m67 === 'function') m67(d, { now: new Date(1_900_000_000_000) }); } catch (e) { rerunError = e; }
      const afterTwice = await readTodos(d);
      t.ok('移行を 2 回流しても同じ内容（行・並び・版が変わらない）',
        typeof m67 === 'function' && !rerunError
          && JSON.stringify(afterTwice.thread) === JSON.stringify(revAfter) && afterTwice.all === before.all,
        rerunError ? rerunError.message : JSON.stringify(afterTwice.thread.map((i) => [i.id, i.order, i.updatedAt])));

      // 途中で失敗したら番号は 6 のまま・持ち主も変えない
      const failed = await seed('migrate-fail');
      let error;
      try { ensureDataSchemaSync(failed, { afterTodosMerge: () => { throw new Error('injected'); } }); } catch (e) { error = e; }
      const failedRows = await readTodos(failed);
      t.ok('移行の途中で失敗したら番号は 6 のまま・行の持ち主も変えない',
        !!error && await schemaOf(failed) === 6 && failedRows.thread.length === 0 && failedRows.all === before.all,
        `${await schemaOf(failed)} / ${failedRows.thread.length} / ${failedRows.all}`);
      ensureDataSchemaSync(failed);
      t.ok('原因が無くなれば移し直せる', await schemaOf(failed) === FILES_SCHEMA && (await readTodos(failed)).thread.length === 3);
    }

    // ================================================================ agent（sessionId を省いたとき）も同じ変換
    {
      const dir = path.join(root, 'agent');
      await fs.mkdir(dir);
      const todos = createTodos({ dataDir: dir, now: () => 1_800_000_000_000 });
      opened.push(todos);
      const deps = depsFor(todos, {});
      const wrote = await registry.invoke(agent('s_new'), 'todos.add', { items: [{ text: 'AI が自分の会話に足した' }] }, deps);
      const read = await registry.invoke(agent('s_old'), 'todos.list', {}, deps);
      t.ok('AI が sessionId を省いても、bot のスレッドの会話ならスレッドの一覧へ書く・読む',
        wrote.ok && wrote.result.scopeKind === 'thread' && wrote.result.scopeId === 'b1:p_root'
          && read.ok && read.result.items.some((i) => i.text === 'AI が自分の会話に足した'), JSON.stringify(read).slice(0, 400));
    }
  } finally {
    for (const todos of opened) { try { todos.close(); } catch { /* 閉じるだけ */ } }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
