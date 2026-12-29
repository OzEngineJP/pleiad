// 形式 9 → 10: bot との DM を「投稿ごとにスレッド」にする移行（core/dm-threads-migration.mjs）。
// 今までの DM の流れは「これまでのやりとり」の 1 本のスレッドになり、投稿・返事・添付・リアクション・既読・ToDo・予約・会話の続きを 1 つも失わない。
// どの段で落ちても、やり直せば落ちなかったときと同じになる。落ちた後に前の版で使い続けてから更新し直しても、続きが同じスレッドに入る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { ensureDataSchemaSync, FILES_SCHEMA } from '../../core/data-schema.mjs';
import { createDb, dbPath, memoryStateTable, openRaw, personReadTable, sessionTable, threadTable, todoTable, wakeTable, brainTable } from '../../core/db.mjs';
import { followUpTable } from '../../core/brain/follow-ups.mjs';
import { createChannelStore, foldLines } from '../../core/channels/store.mjs';
import { memoryPlaces, putChannel } from '../lib/places.mjs';

export const name = 'dm-threads-migration';
export const title = '形式 9 → 10（bot との DM をスレッドへ）: 何も失わない・何度流しても同じ・どの段で落ちてもやり直せる';

const YOU = { kind: 'human' };
const HOUR = 3_600_000;
const T0 = 1_800_000_000_000;
const DM = 'c_000000001owldm1';
const ROOM = 'c_000000002rooms1';
const DIRECT = 'c_000000003direct';
const BOT = 'b_000000001owlbot';
const pid = (n) => `p_${String(n).padStart(9, '0')}aaaaaa`;

const human = (n, text, extra = {}) => ({ op: 'post', post: { id: pid(n), channelId: DM, threadId: null, author: YOU, text, mentions: [], at: T0 + n, reactions: {}, proxy: null, ...extra } });
const answer = (n, text, extra = {}) => ({ op: 'post', post: { id: pid(n), channelId: DM, threadId: null, author: { kind: 'bot', botId: BOT }, text, mentions: [], at: T0 + n, state: 'done',
  turn: { botId: BOT, sessionId: 's_dm' }, reactions: {}, proxy: null, ...extra } });

/** 形式 9 の置き場を作る。ops は DM の記録、todos は DM の会話の ToDo */
async function seed(root, label, { ops = [], tail = '', bots = true, dmSessionId = 's_dm', sessions = { s_dm: {} }, todos = [], items = [], readAt = 0, dm = {}, db: more = () => {}, schema = 9 } = {}) {
  const dir = path.join(root, label);
  await fs.mkdir(path.join(dir, 'channels'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":${schema}}\n`);
  await fs.writeFile(path.join(dir, 'prefs.json'), '{"locale":"ja"}');
  await fs.writeFile(path.join(dir, 'bots.json'), JSON.stringify({ version: 1, bots: bots ? [{ id: BOT, name: 'Owl', backend: 'fake', dmChannelId: DM, dmSessionId, createdAt: T0, updatedAt: T0 }] : [] }));
  await fs.writeFile(path.join(dir, 'channels', 'index.json'), JSON.stringify({ version: 1, reads: { [DM]: { readAt, mentionAt: readAt } }, channels: [
    { id: DM, kind: 'dm', name: 'Owl', botId: BOT, members: [BOT], memo: '', cwd: null, createdAt: T0, lastPostAt: T0, ...dm },
    { id: ROOM, kind: 'channel', name: 'room', members: [BOT], memo: '', cwd: null, createdAt: T0, lastPostAt: T0 },
    { id: DIRECT, kind: 'direct', name: 'DM', workspaceId: 'w1', members: [], people: [{ uid: 'u1' }, { uid: 'u2' }], createdAt: T0, lastPostAt: T0 },
  ] }));
  if (ops.length) await fs.writeFile(path.join(dir, 'channels', `${DM}.jsonl`), ops.map((op) => `${JSON.stringify(op)}\n`).join('') + tail);
  const flow = (channelId) => `${JSON.stringify({ op: 'post', post: { id: pid(900), channelId, threadId: null, author: YOU, text: 'hi', mentions: [], at: T0, reactions: {} } })}\n`;
  for (const id of [ROOM, DIRECT]) await fs.writeFile(path.join(dir, 'channels', `${id}.jsonl`), flow(id));
  await fs.writeFile(path.join(dir, 'channels', 'inbox.json'), JSON.stringify({ version: 1, items }));
  const db = createDb(dbPath(dir));
  const table = sessionTable(db);
  for (const [id, bot] of Object.entries(sessions)) table.writeAll(id, { title: id, bot: { botId: BOT, kind: 'dm', channelId: DM, threadId: null, delivered: [], postCursor: null, ...bot } });
  todoTable(db).replace('session', 's_dm', todos.map((item, i) => ({ after: [], links: [], external: null, by: YOU, createdAt: T0, updatedAt: T0, status: 'todo', order: i + 1, ...item })));
  more(db);
  db.close();
  return dir;
}

const read = async (dir, id = DM) => { try { return await fs.readFile(path.join(dir, 'channels', `${id}.jsonl`), 'utf8'); } catch { return ''; } };
const postsOf = async (dir) => [...foldLines(await read(dir)).posts.values()];
const inDb = (dir, fn) => { const db = openRaw(dbPath(dir)); try { return fn(db); } finally { db.close(); } };
const threadsOf = (dir) => inDb(dir, (db) => threadTable(db).loadAll());
const carsOf = (dir) => inDb(dir, (db) => Object.fromEntries(Object.entries(sessionTable(db).loadAll()).map(([id, entry]) => [id, entry.bot])));
const inboxOf = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'channels', 'inbox.json'), 'utf8')).items;
const schemaOf = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'data-schema.json'), 'utf8')).schema;
const backupsOf = async (dir) => (await fs.readdir(dir)).filter((n) => n.startsWith('backup-schema')).sort();
/** 前の版で使った後の更新は、別のプロセスとして流す（同じプロセスでは、最初に取った控えを上書きしない） */
const migrateInChild = (dir) => {
  const script = `import { ensureDataSchemaSync } from ${JSON.stringify(new URL('../../core/data-schema.mjs', import.meta.url).href)};\nensureDataSchemaSync(process.env.MIGRATE_DIR);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { env: { ...process.env, MIGRATE_DIR: dir }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${result.stderr}\n${result.stdout}`);
};
/** 時刻に依らない全体の写し（やり直しの結果を比べる） */
const stateOf = async (dir) => ({
  posts: await postsOf(dir), inbox: await inboxOf(dir), cars: carsOf(dir), schema: await schemaOf(dir),
  threads: Object.fromEntries(Object.entries(threadsOf(dir)).map(([key, { updatedAt: _at, ...th }]) => [key, th])),
  todos: inDb(dir, (db) => db.prepare('SELECT * FROM todos ORDER BY id').all()), scopes: inDb(dir, (db) => db.prepare('SELECT * FROM todo_scopes ORDER BY scope_kind, scope_id').all()),
  notifications: inDb(dir, (db) => db.prepare('SELECT * FROM notifications ORDER BY id').all()),
  reads: inDb(dir, (db) => db.prepare('SELECT * FROM channel_thread_reads_by ORDER BY uid, thread_key').all()),
});
const without = (post) => { const { threadId: _t, to: _to, ...rest } = post; return rest; };

/** ひととおり入った DM: 往復・スレッドで返信・添付・リアクション・編集・ルーティン・実行中・送信待ち・ToDo・予約・気がかり・通知・人ごとの既読 */
const RICH = [
  human(1, '最初の話', { attachments: [{ path: '/x/a.png', name: 'a.png', kind: 'image', mime: 'image/png', size: 3, origin: 'device' }] }),
  answer(2, '最初の返事'),
  { op: 'react', id: pid(2), emoji: '👍', by: YOU, on: true, at: T0 + 2 },
  human(3, '枝の話'),
  human(4, '枝の返信', { threadId: pid(3) }),
  { op: 'post', post: { id: pid(5), channelId: DM, threadId: null, author: { kind: 'routine', routineId: 'r_1' }, text: '毎朝', mentions: [], at: T0 + 5, state: 'done', reactions: {}, routine: { routineId: 'r_1', runId: 'x' } } },
  { op: 'edit', id: pid(1), text: '最初の話（直した）', at: T0 + 6 },
  human(7, '取り下げ'), { op: 'withdraw', id: pid(7), at: T0 + 7 },
  human(8, '次の話'),
  answer(9, '…', { state: 'working' }),
  human(10, 'まだ届いていない'),
];
const rich = {
  ops: RICH, readAt: T0 + 2, sessions: { s_old: {}, s_dm: { postCursor: pid(5) } },
  todos: [
    { id: 'todo_a', text: '人の番', external: { humanWaiting: true, humanWaitingAt: T0 } },
    { id: 'todo_w', text: '後で見る', external: { followUp: { type: 'wake', id: 'w1', botId: BOT, status: 'pending', at: T0 + HOUR, sessionId: 's_dm', channelId: DM, threadId: null } } },
    { id: 'todo_c', text: '気になる', external: { followUp: { type: 'concern', id: 'l1', botId: BOT, status: 'open', sources: [{ kind: 'post', channelId: DM, postId: pid(1) }, { kind: 'post', channelId: DM, postId: pid(3) }, { kind: 'post', channelId: ROOM, threadId: pid(900) }] } } },
  ],
  items: [
    { id: 'i_1', sessionId: 's_dm', botId: BOT, channelId: DM, threadId: null, postId: pid(8), status: 'delivering', at: T0, updatedAt: T0 },
    { id: 'i_2', sessionId: 's_dm', botId: BOT, channelId: DM, threadId: null, postId: pid(10), status: 'pending', at: T0, updatedAt: T0 },
    { id: 'i_3', sessionId: 's_room', botId: BOT, channelId: ROOM, threadId: null, postId: pid(900), status: 'sent', at: T0, updatedAt: T0 },
  ],
  db(db) {
    todoTable(db).replace('session', 's_old', [{ id: 'todo_old', text: '前のエージェントの分', status: 'done', order: 1, after: [], links: [], external: null, by: YOU, createdAt: T0, updatedAt: T0 }]);
    personReadTable(db).markChannel('u2', DM, T0 + 9, T0 + 9);
    const add = db.prepare('INSERT INTO notifications (id, dedupe_key, kind, at, session_id, channel_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
    add.run('n1', 'done:s_dm:1', 'done', T0, 's_dm', DM, JSON.stringify({ postId: pid(2) }));
    add.run('n2', 'todo:session:s_dm:todo_a:stamp', 'wait', T0, 's_dm', DM, JSON.stringify({ threadId: null, todo: 'todo_a', todoScope: { kind: 'session', id: 's_dm' }, askedIn: `c/${DM}//${pid(2)}` }));
    add.run('n3', 'done:s_branch:1', 'done', T0, 's_branch', DM, JSON.stringify({ postId: pid(4) }));
    add.run('n4', 'done:s_room:1', 'done', T0, 's_room', ROOM, JSON.stringify({ postId: pid(900) }));
  },
};

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dm-threads-'));
  try {
    const PAST = `${DM}/${pid(1)}`;
    // ================================================================ ひととおり
    const dir = await seed(root, 'rich', rich);
    const before = { posts: foldLines(await read(dir)).posts, raw: await read(dir), direct: await read(dir, DIRECT), room: await read(dir, ROOM), bots: await fs.readFile(path.join(dir, 'bots.json'), 'utf8') };
    const result = ensureDataSchemaSync(dir);
    {
      const posts = await postsOf(dir);
      const at = Object.fromEntries(posts.map((p) => [p.id, p.threadId]));
      t.ok('形式は今の番号になる', (await schemaOf(dir)) === FILES_SCHEMA && result.counts.dms === 1 && result.counts.conversations === 2);
      t.ok('投稿の記録は書き直さず、末尾に 1 行だけ足す', (await read(dir)).startsWith(before.raw) && (await read(dir)).slice(before.raw.length).trim().split('\n').length === 1);
      t.ok('投稿の数と中身（本文・添付・リアクション・編集・状態）は、スレッドと宛先のほか 1 つも変わらない',
        posts.length === before.posts.size && posts.every((p) => isDeepStrictEqual(without(p), without(before.posts.get(p.id)))));
      t.ok('返信の無い流れの投稿は、いちばん古い投稿のスレッドに入る', at[pid(1)] === null && [2, 8, 9, 10].every((n) => at[pid(n)] === pid(1)), at);
      t.ok('もう返信のある投稿・ルーティンの実行・取り下げた投稿はそのまま', at[pid(3)] === null && at[pid(4)] === pid(3) && at[pid(5)] === null && at[pid(7)] === null);
      t.ok('人の投稿は、その bot が宛先になる（@ が無くても答える）', posts.filter((p) => p.author.kind === 'human').every((p) => p.to === BOT) && posts.every((p) => p.author.kind === 'human' || !p.to));
      t.ok('人どうしの DM・チャンネル・bots.json には触れない', (await read(dir, DIRECT)) === before.direct && (await read(dir, ROOM)) === before.room && (await fs.readFile(path.join(dir, 'bots.json'), 'utf8')) === before.bots);

      const th = threadsOf(dir)[PAST];
      t.ok('スレッドの題は「これまでのやりとり」（AI で付け直さない）', th.title === 'これまでのやりとり' && th.titleSource === 'human');
      t.ok('スレッドの会話は今までの DM の会話・既読は DM の既読・書きかけの返事があるので作業中', th.sessions[BOT] === 's_dm' && th.readAt === T0 + 2 && th.state === 'working');
      const cars = carsOf(dir);
      t.ok('会話の脇の記録はスレッドの会話になる（届けた位置は、スレッドの中の投稿へ寄せる）', cars.s_dm.kind === 'thread' && cars.s_dm.threadId === pid(1) && !cars.s_dm.supersededBy && cars.s_dm.postCursor === pid(2), cars);
      t.ok('前のエージェントの会話は同じスレッドの、置き換えられた会話になる', cars.s_old.threadId === pid(1) && cars.s_old.supersededBy === 's_dm');
      const items = await inboxOf(dir);
      t.ok('送信待ち・渡している最中の分も同じスレッドへ。ほかのチャンネルの分は変えない', items[0].threadId === pid(1) && items[0].status === 'delivering' && items[1].threadId === pid(1) && items[2].threadId === null);
      inDb(dir, (db) => {
        const todos = todoTable(db);
        t.ok('ToDo は「bot とスレッド」の一覧へ全部移る（前のエージェントの分が先）', isDeepStrictEqual(todos.list('thread', `${BOT}:${pid(1)}`).map((i) => i.id), ['todo_old', 'todo_a', 'todo_w', 'todo_c']) && !todos.list('session', 's_dm').length);
        const follow = followUpTable(db, () => T0);
        t.ok('待っている予約は、時刻もメモもそのままスレッドで起きる', isDeepStrictEqual(follow.due(T0 + HOUR).map((w) => [w.id, w.at, w.note, w.sessionId, w.threadId]), [['w1', T0 + HOUR, '後で見る', 's_dm', pid(1)]]));
        t.ok('気がかりの元の投稿は、それぞれの今のスレッドを指す', isDeepStrictEqual(follow.loop(BOT, 'l1').sources.map((s) => s.threadId), [pid(1), pid(3), pid(900)]));
        t.ok('人ごとの既読も写す', personReadTable(db).thread('u2', PAST) === T0 + 9);
        const row = (id) => { const r = db.prepare('SELECT dedupe_key AS k, data FROM notifications WHERE id = ?').get(id); return { k: r.k, ...JSON.parse(r.data) }; };
        t.ok('古い通知は、投稿のあるスレッドを開く', row('n1').threadId === pid(1) && row('n3').threadId === pid(3) && row('n4').threadId === undefined);
        t.ok('返事待ちの通知は ToDo の新しい持ち主へ付いていく（出し直さない）', row('n2').k === `todo:thread:${BOT}:${pid(1)}:todo_a:stamp` && row('n2').todoScope.kind === 'thread' && row('n2').askedIn === `c/${DM}/${pid(1)}/${pid(2)}`);
      });
      const kept = path.join(dir, (await backupsOf(dir))[0]);
      t.ok('控えには、変える前の DB・投稿の記録・送信待ち・番号が入る', (await fs.readFile(path.join(kept, 'channels', `${DM}.jsonl`), 'utf8')) === before.raw
        && JSON.parse(await fs.readFile(path.join(kept, 'channels', 'inbox.json'), 'utf8')).items[0].threadId === null && (await schemaOf(kept)) === 9 && carsOf(kept).s_dm.kind === 'dm');
    }

    // ================================================================ 2 回流す・新しい投稿は巻き込まない
    {
      const done = await stateOf(dir);
      await fs.writeFile(path.join(dir, 'data-schema.json'), '{"schema":9}\n');
      ensureDataSchemaSync(dir);
      t.ok('2 回流しても同じ（控えも増えない）', isDeepStrictEqual(await stateOf(dir), done) && (await backupsOf(dir)).length === 1);
      const places = memoryPlaces();
      await putChannel(places, { id: DM, kind: 'dm', name: 'Owl', botId: BOT, createdAt: 1 });
      const store = createChannelStore({ dir: path.join(dir, 'channels'), places });
      await store.append(DM, human(20, '新しい話'));
      const fresh = (await postsOf(dir)).find((p) => p.id === pid(20));
      t.ok('移した後の新しい投稿は、それぞれのスレッドの始まりのまま', fresh.threadId === null);
    }

    // ================================================================ 落ちた段ごと
    const clean = await stateOf(await (async () => { const d = await seed(root, 'clean', rich); ensureDataSchemaSync(d); return d; })());
    for (const at of ['backup', 'posts', 'rows', 'committed', 'inbox']) {
      const d = await seed(root, `crash-${at}`, rich);
      const cars = carsOf(d);
      const raw = await read(d);
      const waiting = await inboxOf(d);
      const failed = (() => { try { ensureDataSchemaSync(d, { step: (name) => { if (name === at) throw new Error('crash'); } }); return false; } catch { return true; } })();
      const half = await schemaOf(d);
      const rolledBack = ['committed', 'inbox'].includes(at) || isDeepStrictEqual(carsOf(d), cars);
      migrateInChild(d);
      t.ok(`「${at}」の後で落ちても、番号は上がらず（DB は確定するまで元のまま）、やり直すと落ちなかったときと同じになる`, failed && half === 9 && rolledBack && isDeepStrictEqual(await stateOf(d), clean));
      const last = path.join(d, (await backupsOf(d)).at(-1));
      t.ok(`「${at}」の後に別プロセスで再開しても、番号 10 と控えの名前がそろう`,
        JSON.parse(await fs.readFile(path.join(d, 'data-schema.json'), 'utf8')).backup === path.basename(last));
      t.ok(`「${at}」の後のやり直しでも、残る最新の控えだけで変える前の一式（DM の記録・DB・送信待ち・番号）に戻せる`,
        (await read(last)) === raw && isDeepStrictEqual(carsOf(last), cars) && isDeepStrictEqual(await inboxOf(last), waiting) && (await schemaOf(last)) === 9);
      if (['committed', 'inbox'].includes(at)) t.ok(`「${at}」の後のやり直しは、変える前の控えだけを残す`, (await backupsOf(d)).length === 1);
    }
    {
      // 途中で止まり、前の版で使い続けてから更新し直した
      const d = await seed(root, 'back-and-again', rich);
      try { ensureDataSchemaSync(d, { step: (name) => { if (name === 'posts') throw new Error('crash'); } }); } catch { /* 前の版へ戻る */ }
      await fs.appendFile(path.join(d, 'channels', `${DM}.jsonl`), [human(30, 'その後の話'), answer(31, 'その後の返事')].map((op) => `${JSON.stringify(op)}\n`).join(''));
      migrateInChild(d);
      const at = Object.fromEntries((await postsOf(d)).map((p) => [p.id, p.threadId]));
      t.ok('止まった後に前の版で書いた分も、同じスレッドに入る', at[pid(30)] === pid(1) && at[pid(31)] === pid(1) && at[pid(2)] === pid(1));
      t.ok('その後のやり直しの控えには、前の版で書いた分も入る（足した行だけを除く）', (await read(path.join(d, (await backupsOf(d)).at(-1))))
        === (await read(d)).split('\n').filter((line) => !line.includes('"op":"gather"')).join('\n'));
      const torn = await seed(root, 'torn', { ops: [human(1, 'a'), answer(2, 'b')], tail: '{"op":"gather","id":"p_' });
      ensureDataSchemaSync(torn);
      t.ok('記録の最後の行が途中で切れていても、投稿を失わずに集める', (await postsOf(torn)).map((p) => p.threadId).join() === `,${pid(1)}`);
    }

    // ================================================================ 端の場面
    {
      const empty = await seed(root, 'empty', { sessions: {}, dmSessionId: null });
      t.ok('空の DM: スレッドも控えも作らず、番号だけ', ensureDataSchemaSync(empty) === null && !(await read(empty)) && !Object.keys(threadsOf(empty)).length && !(await backupsOf(empty)).length && (await schemaOf(empty)) === FILES_SCHEMA);

      const silent = await seed(root, 'silent');
      ensureDataSchemaSync(silent);
      t.ok('会話だけあって何も残っていない DM: 空のスレッドは見せない', !(await read(silent)) && !Object.keys(threadsOf(silent)).length && carsOf(silent).s_dm.kind === 'thread' && carsOf(silent).s_dm.threadId === null);

      const one = await seed(root, 'one', { ops: [human(1, 'a'), answer(2, 'b')], readAt: T0 + 2 });
      ensureDataSchemaSync(one);
      t.ok('1 往復: 1 本のスレッドになる', (await postsOf(one)).map((p) => p.threadId).join() === `,${pid(1)}` && threadsOf(one)[PAST].state === 'idle');

      const many = await seed(root, 'many', { ops: Array.from({ length: 800 }, (_, i) => (i % 2 ? answer(i + 1, `返事 ${i}`) : human(i + 1, `話 ${i}`))) });
      ensureDataSchemaSync(many);
      const got = await postsOf(many);
      t.ok('800 件: 全部が同じ順で 1 本に入る', got.length === 800 && got.slice(1).every((p) => p.threadId === pid(1)) && got.every((p, i) => p.id === pid(i + 1)));

      const call = { op: 'post', post: { id: pid(1), channelId: DM, threadId: null, author: { kind: 'system' }, text: '通話', mentions: [], at: T0 + 1, reactions: {}, notice: { kind: 'callStarted', call: 'k', room: { kind: 'dm', channelId: DM } } } };
      const head = await seed(root, 'head', { ops: [call, human(2, '消す'), { op: 'delete', id: pid(2), at: T0 + 2 }, human(3, 'a'), answer(4, 'b')] });
      ensureDataSchemaSync(head);
      t.ok('先頭の通話の知らせ・消した投稿は根にせず、同じスレッドに入れる', (await postsOf(head)).map((p) => p.threadId).join() === `${pid(3)},${pid(3)},,${pid(3)}`);

      const gone = await seed(root, 'gone', { ops: [human(2, '消す'), { op: 'delete', id: pid(2), at: T0 + 2 }], readAt: T0 + 5, todos: [{ id: 'todo_a', text: '残っている' }] });
      ensureDataSchemaSync(gone);
      const goneRoot = DM.replace('c_', 'p_');
      t.ok('消した投稿しか無くても、会話と ToDo の行き先のスレッドを作る', (await postsOf(gone)).map((p) => `${p.id}:${p.threadId}`).join() === `${pid(2)}:${goneRoot},${goneRoot}:null`
        && threadsOf(gone)[`${DM}/${goneRoot}`].sessions[BOT] === 's_dm' && inDb(gone, (db) => todoTable(db).list('thread', `${BOT}:${goneRoot}`).length) === 1);

      const again = await seed(root, 'gone-again', { ops: [human(2, '消す'), { op: 'delete', id: pid(2), at: T0 + 2 }], todos: [{ id: 'todo_a', text: '残っている' }] });
      const goneRaw = await read(again);
      for (let i = 0; i < 2; i++) try { ensureDataSchemaSync(again, { step: (name) => { if (name === 'posts') throw new Error('crash'); } }); } catch { /* やり直す */ }
      ensureDataSchemaSync(again);
      t.ok('根の投稿を足した DM で 2 回落ちても、足す投稿は 1 つで、最新の控えの記録は変える前と同じ', (await postsOf(again)).length === 2
        && (await read(path.join(again, (await backupsOf(again)).at(-1)))) === goneRaw);

      const deleted = await seed(root, 'deleted-bot', { ops: [human(1, 'a'), answer(2, 'b')], bots: false, sessions: {}, dm: { archivedAt: T0 + 9 } });
      ensureDataSchemaSync(deleted);
      t.ok('消した bot の DM も 1 本のスレッドとして読める（会話は付かない）', (await postsOf(deleted))[1].threadId === pid(1) && threadsOf(deleted)[PAST].title === 'これまでのやりとり' && !Object.keys(threadsOf(deleted)[PAST].sessions).length);

      const org = await seed(root, 'org', { ops: [human(1, 'a', { author: { kind: 'human', uid: 'u2' } }), answer(2, 'b')], dm: { workspaceId: 'w1', createdBy: 'u2' }, db: (db) => personReadTable(db).markChannel('u2', DM, T0 + 1, T0 + 1) });
      ensureDataSchemaSync(org);
      t.ok('組織の DM: 作った人の既読を写し、チャンネルの持ち主は変えない', inDb(org, (db) => personReadTable(db).thread('u2', PAST)) === T0 + 1 && (await postsOf(org))[0].author.uid === 'u2'
        && JSON.parse(await fs.readFile(path.join(org, 'channels', 'index.json'), 'utf8')).channels[0].createdBy === 'u2');

      const old = await seed(root, 'old-tables', { ops: [human(1, 'a'), answer(2, 'b')], schema: 6, db(db) {
        wakeTable(db).put('w9', BOT, 'pending', T0 + HOUR, { note: '前の版の予約', sessionId: 's_dm', channelId: DM, threadId: null, createdAt: T0 });
        brainTable(db).putLoop(BOT, 'l9', 'open', T0, { text: '前の版の気がかり', sources: [{ channelId: DM, postId: pid(2) }] });
      } });
      ensureDataSchemaSync(old);
      inDb(old, (db) => {
        const follow = followUpTable(db, () => T0);
        t.ok('最低の対応版（形式 6）の予約・気がかりも、スレッドの ToDo になる', follow.due(T0 + HOUR)[0]?.threadId === pid(1) && follow.loop(BOT, 'l9').sources[0].threadId === pid(1)
          && todoTable(db).list('thread', `${BOT}:${pid(1)}`).length === 2);
      });
      t.ok('済んだ印は DB に残る', inDb(old, (db) => Number.isFinite(memoryStateTable(db).get('schema', 'dm-threads'))));
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
