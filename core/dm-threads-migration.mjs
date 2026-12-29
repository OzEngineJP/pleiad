// データ置き場の形式 9 → 10: bot との DM を、チャンネルと同じ「投稿ごとにスレッド」の形にそろえる。
// 今までの DM の流れは「これまでのやりとり」という 1 本のスレッドにし、DM の会話をそのスレッドの会話へ付け替える。人どうしの DM（kind 'direct'）には触れない。
//
// 順番（どこで落ちても、次の起動が最初からやり直して同じ結果になる）:
//   1. 控え（DB・data-schema.json・送信待ち・DM の投稿の記録）。2 まで進んで止まった後のやり直しでは、足した行を除いた元の記録を控える
//      （控えは最新の 1 つしか残らないので、最新の控えだけで元に戻せるようにする）
//   2. 投稿の記録の末尾に gather の行を足し、読み戻して確かめる（core/channels/store.mjs の foldOp。もう足してあれば足さない）。
//      前の版は知らない行を読み飛ばすので、ここで止まっても前の版のまま使える
//   3. DB の 1 つのトランザクション: 会話の脇の記録・スレッドの状態・人ごとの既読・ToDo・予約と気がかり・通知。読み戻して確かめ、済んだ印も一緒に書く
//   4. 送信待ち（channels/inbox.json）の、付け替えた会話の項目にスレッドを付ける
//   5. data-schema.json を 10 にする
// 3 が確定した後のやり直しは、済んだ印を見て 4 から続ける（移した後の DB で控えを作り直さない）。
// bots.json は書き換えない（前の版の dmSessionId は、読むときに捨てる）。
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agentT, localeInfo } from './i18n.mjs';
import { assertNotGuarded } from './test-guard.mjs';
import { dbPath, checkDb, loadSqlite, memoryStateTable, threadTable, transaction } from './db.mjs';
import { createSchemaBackup, firstSchemaBackup, mergeThreadTodoRows, replaceFileSync, writeSchemaFile } from './schema-migration.mjs';
import { foldLines, gatherable } from './channels/store.mjs';
import { applyThreadPatch, emptyThread, threadKey } from './channels/threads.mjs';
import { threadTodoScopeId } from './bots/todo-scope.mjs';

const DONE = ['schema', 'dm-threads'];
const BACKUP = ['schema', 'dm-threads-backup'];
const INBOX = path.join('channels', 'inbox.json');
const logName = (channelId) => path.join('channels', `${channelId}.jsonl`);

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
/** 壊れていて読めないものは null（今までどおり、読む側が起動の後に知らせる） */
function readJson(file) {
  const text = readText(file);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}
const isCall = (post) => post.notice?.kind === 'callStarted' || post.notice?.kind === 'callEnded';

/** 行の頭が、この移行が足す gather の行か（書きかけで切れた行も含む） */
const GATHER = '{"op":"gather"';
const isGather = (line) => line.startsWith(GATHER) || (line.length > 7 && GATHER.startsWith(line));
/** 根にする投稿が 1 つも無い DM へ足す、根の投稿の id（チャンネルの id から決まるので、やり直しても同じ） */
const madeRootId = (channelId) => channelId.replace(/^c_/, 'p_');

/** 投稿の記録から、前に止まった移行が足した行を除いたもの（足していなければそのまま） */
function originalLog(channel, text) {
  const madeRoot = `{"op":"post","post":{"id":"${madeRootId(channel.id)}"`;
  // 前の版で、足した根に返信が付いていれば、その根は残す
  const replied = text.includes(`"threadId":"${madeRootId(channel.id)}"`);
  return text.split('\n').filter((line) => !isGather(line) && (replied || !line.startsWith(madeRoot))).join('\n');
}

/** DM ごとに、集める先の根と、記録へ足す行を決める（読むだけ） */
function planDm({ dir, channel, sessions, current, waiting, title }) {
  const text = readText(path.join(dir, logName(channel.id))) ?? '';
  const { posts } = foldLines(text);
  // 前にここまで進んで止まった記録（その後、前の版で書き足されたものも含む）は、同じ根へ集め続ける
  let rootId = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"gather"')) continue;
    let op = null;
    try { op = JSON.parse(line); } catch { continue; }
    if (op?.op === 'gather' && posts.has(op.id)) rootId = op.id;
  }
  const loose = gatherable(posts, rootId);
  const ops = [];
  rootId ??= loose.find((post) => !post.deletedAt && !isCall(post))?.id ?? null;
  if (!rootId && current && (loose.length || waiting)) {
    // 消した投稿と通話の知らせしか無いのに、会話や待っているものは残っている DM: 根にする投稿を 1 つ足す
    const at = loose[0]?.at ?? channel.createdAt;
    rootId = madeRootId(channel.id);
    ops.push({ op: 'post', post: { id: rootId, channelId: channel.id, threadId: null, author: { kind: 'system' }, text: title, mentions: [], at, reactions: {}, proxy: null } });
  }
  const unaddressed = [...posts.values()].some((post) => post.author?.kind === 'human' && !post.to);
  if (unaddressed || ops.length || (rootId && loose.some((post) => post.id !== rootId))) ops.push({ op: 'gather', id: rootId, to: channel.botId });
  const body = ops.map((op) => `${JSON.stringify(op)}\n`).join('');
  const append = body && `${text && !text.endsWith('\n') ? '\n' : ''}${body}`;
  return { channel, sessions, current, rootId, before: posts, posts: foldLines(text + append).posts, append, original: originalLog(channel, text) };
}

function planOf(dir, db) {
  const index = readText(path.join(dir, 'channels', 'index.json'));
  const { channels = [], reads = {} } = index === null ? {} : JSON.parse(index);
  const dms = channels.filter((c) => c.kind === 'dm' && c.botId);
  const bots = new Map((readJson(path.join(dir, 'bots.json'))?.bots ?? []).map((bot) => [bot.id, bot]));
  const items = readJson(path.join(dir, INBOX))?.items ?? [];
  const title = agentT(localeInfo(readJson(path.join(dir, 'prefs.json'))).lang, 'channel.earlierThread');
  // 会話の作成順。DM の会話が 2 つ以上ある bot（エージェントを変えた）は、bots.json の指す 1 つが今の会話
  const cars = db.prepare(`SELECT f.session_id AS id, f.value AS value FROM session_fields f JOIN sessions s ON s.session_id = f.session_id
    WHERE f.field = 'bot' AND json_extract(f.value, '$.kind') = 'dm' ORDER BY s.seq`).all().map((row) => ({ id: row.id, bot: JSON.parse(row.value) }));
  const hasTodos = db.prepare("SELECT 1 AS found FROM todos WHERE scope_kind = 'session' AND scope_id = ? LIMIT 1");
  const hasWakes = db.prepare("SELECT 1 AS found FROM brain_wakes WHERE status = 'pending' AND json_extract(data, '$.sessionId') = ? LIMIT 1");
  const plans = dms.map((channel) => {
    const sessions = cars.filter(({ bot }) => bot.botId === channel.botId);
    const current = sessions.find(({ id }) => id === bots.get(channel.botId)?.dmSessionId) ?? sessions.at(-1) ?? null;
    const waiting = sessions.some(({ id }) => hasTodos.get(id) || hasWakes.get(id)
      || items.some((item) => item.sessionId === id && ['pending', 'delivering'].includes(item.status)));
    return planDm({ dir, channel, sessions, current, waiting, title });
  }).filter((plan) => plan.posts.size || plan.sessions.length);
  return { plans, cars, reads, title };
}

/** 足した行を読み戻し、スレッドと宛先のほかは 1 つも変わっていないか確かめる */
function appendGather(dir, plan) {
  if (!plan.append) return;
  const file = path.join(dir, logName(plan.channel.id));
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, plan.append); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const { posts } = foldLines(readText(file));
  if (!isDeepStrictEqual([...posts], [...plan.posts])) throw new Error(`read-back differs from the gathered posts: ${plan.channel.id}`);
  for (const [id, before] of plan.before) {
    const { threadId, to, ...rest } = posts.get(id) ?? {};
    const { threadId: _threadId, to: _to, ...kept } = before;
    if (!isDeepStrictEqual(rest, kept)) throw new Error(`a post changed while gathering: ${id}`);
  }
}

/** 投稿が今どのスレッドにあるか（スレッドの根なら自分）。投稿が分からなければ「これまでのやりとり」 */
const threadOf = (plan, postId) => (plan.posts.has(postId) ? plan.posts.get(postId).threadId ?? postId : plan.rootId);

/** DB の側を移して、読み戻して確かめる（トランザクションの中） */
function moveRows(db, { plans, cars, reads, title }, now) {
  const at = now.getTime();
  const summary = () => ({
    todos: db.prepare('SELECT id, text, status, after, links, created_by, created_at FROM todos ORDER BY id').all(),
    notifications: db.prepare('SELECT seq, id, kind, at, session_id, channel_id, read_at, resolved_at FROM notifications ORDER BY seq').all(),
    fields: db.prepare("SELECT session_id, field FROM session_fields WHERE field = 'bot' ORDER BY session_id").all(),
    wakes: db.prepare('SELECT id, bot_id, status, at FROM brain_wakes ORDER BY id').all(),
    loops: db.prepare('SELECT bot_id, id, status, updated_at FROM brain_loops ORDER BY bot_id, id').all(),
  });
  const before = summary();
  const checks = [];
  const write = (sql, value, args, readSql) => {
    const json = JSON.stringify(value);
    db.prepare(sql).run(json, ...args);
    checks.push(() => isDeepStrictEqual(JSON.parse(db.prepare(readSql).get(...args)?.value ?? 'null'), JSON.parse(json)));
  };

  // 会話の脇の記録。スレッドを作らない DM の会話（投稿も待っているものも無い）は、スレッドの無い会話になる
  const placeOf = new Map(plans.flatMap((plan) => plan.sessions.map(({ id }) => [id, plan])));
  for (const { id, bot } of cars) {
    const plan = placeOf.get(id) ?? null;
    const rootId = plan?.rootId ?? null;
    const next = { ...bot, kind: 'thread', channelId: plan?.channel.id ?? bot.channelId ?? null, threadId: rootId };
    if (rootId && plan.current.id !== id) next.supersededBy = plan.current.id;
    else delete next.supersededBy;
    // 届けた位置は、スレッドに入った投稿だけで数え直す（自分のスレッドを持つ投稿は、このスレッドには無い）
    if (rootId && next.postCursor) {
      const order = [...plan.posts.values()];
      const upTo = order.slice(0, order.findIndex((post) => post.id === next.postCursor) + 1);
      next.postCursor = upTo.findLast((post) => threadOf(plan, post.id) === rootId)?.id ?? null;
    }
    write("UPDATE session_fields SET value = ? WHERE session_id = ? AND field = 'bot'", next, [id],
      "SELECT value FROM session_fields WHERE session_id = ? AND field = 'bot'");
  }

  const threads = threadTable(db);
  const known = threads.loadAll();
  for (const { channel, rootId, posts, current } of plans) {
    if (!rootId) continue;
    const key = threadKey(channel.id, rootId);
    const cur = known[key] ?? emptyThread(channel.id, rootId, at);
    const readAt = Math.max(reads[channel.id]?.readAt ?? 0, posts.get(rootId).author.kind === 'system' ? posts.get(rootId).at : 0);
    // 書きかけの返事が残っていれば作業中にしておく（起動の片付けか、付け直したターンが終わらせる）
    const busy = [...posts.values()].some((post) => threadOf({ posts, rootId }, post.id) === rootId && post.turn && !post.deletedAt && ['working', 'waiting'].includes(post.state));
    const next = applyThreadPatch(cur, {
      ...(cur.title ? {} : { title }), ...(current ? { sessions: { [channel.botId]: current.id } } : {}), ...(readAt ? { readAt } : {}), ...(busy ? { state: 'working' } : {}),
    }, at);
    threads.put(key, channel.id, JSON.stringify(next));
    checks.push(() => isDeepStrictEqual(threads.loadAll()[key], JSON.parse(JSON.stringify(next))));
    db.prepare(`INSERT INTO channel_thread_reads_by (uid, thread_key, channel_id, read_at) SELECT uid, ?, channel_id, read_at FROM channel_reads_by WHERE channel_id = ?
      ON CONFLICT (uid, thread_key) DO UPDATE SET read_at = MAX(read_at, excluded.read_at)`).run(key, channel.id);
  }

  mergeThreadTodoRows(db, { kind: 'thread', requireChannel: true });

  // 予約と気がかり（ToDo の行と、まだ ToDo へ移っていない前の版の表）
  const byChannel = new Map(plans.map((plan) => [plan.channel.id, plan]));
  const placed = (data) => {
    const own = placeOf.get(data.sessionId);
    const next = own?.rootId && 'threadId' in data && !data.threadId ? { ...data, channelId: own.channel.id, threadId: own.rootId } : { ...data };
    if (Array.isArray(data.sources)) next.sources = data.sources.map((source) => {
      const plan = source && !source.threadId ? byChannel.get(source.channelId) ?? placeOf.get(source.sessionId) : null;
      const threadId = plan && threadOf(plan, source.postId);
      return threadId ? { ...source, threadId } : source;
    });
    return isDeepStrictEqual(next, data) ? null : next;
  };
  for (const row of db.prepare("SELECT id, external FROM todos WHERE json_extract(external, '$.followUp.type') IS NOT NULL").all()) {
    const external = JSON.parse(row.external);
    const followUp = placed(external.followUp);
    if (followUp) write('UPDATE todos SET external = ? WHERE id = ?', { ...external, followUp }, [row.id], 'SELECT external AS value FROM todos WHERE id = ?');
  }
  for (const row of db.prepare('SELECT id, data FROM brain_wakes').all()) {
    const next = placed(JSON.parse(row.data));
    if (next) write('UPDATE brain_wakes SET data = ? WHERE id = ?', next, [row.id], 'SELECT data AS value FROM brain_wakes WHERE id = ?');
  }
  for (const row of db.prepare('SELECT bot_id, id, data FROM brain_loops').all()) {
    const next = placed(JSON.parse(row.data));
    if (next) write('UPDATE brain_loops SET data = ? WHERE bot_id = ? AND id = ?', next, [row.bot_id, row.id], 'SELECT data AS value FROM brain_loops WHERE bot_id = ? AND id = ?');
  }

  // 通知の一覧の古い行からも、投稿のあるスレッドが開くように場所を付ける
  for (const { channel, rootId, ...plan } of plans) {
    for (const row of db.prepare('SELECT id, session_id, dedupe_key, data FROM notifications WHERE channel_id = ?').all(channel.id)) {
      const data = JSON.parse(row.data);
      const threadId = data.threadId ?? threadOf({ ...plan, rootId }, data.postId);
      if (!threadId) continue;
      const next = { ...data, threadId, ...(threadId === rootId && !data.threadId ? { threadTitle: title } : {}) };
      for (const key of ['askedIn', 'answeredIn']) {
        const said = typeof data[key] === 'string' && data[key].startsWith(`c/${channel.id}//`) ? data[key].slice(`c/${channel.id}//`.length) : null;
        if (said !== null) next[key] = `c/${channel.id}/${threadOf({ ...plan, rootId }, said)}/${said}`;
      }
      let dedupeKey = row.dedupe_key;
      const scope = data.todoScope;
      if (rootId && scope?.kind === 'session' && placeOf.get(scope.id)?.channel.id === channel.id) {
        next.todoScope = { kind: 'thread', id: threadTodoScopeId(channel.botId, rootId) };
        dedupeKey = dedupeKey.replace(`session:${scope.id}:`, `thread:${next.todoScope.id}:`);
      }
      write('UPDATE notifications SET data = ? WHERE id = ?', next, [row.id], 'SELECT data AS value FROM notifications WHERE id = ?');
      if (dedupeKey !== row.dedupe_key) db.prepare('UPDATE notifications SET dedupe_key = ? WHERE id = ?').run(dedupeKey, row.id);
    }
  }

  if (!checks.every((check) => check())) throw new Error('read-back differs from the moved DM rows');
  if (!isDeepStrictEqual(summary(), before)) throw new Error('rows changed while moving the DM conversations');
}

/** 付け替えた会話の、まだスレッドの付いていない送信待ちにスレッドを付ける（脇の記録が正。何度呼んでも同じ） */
function moveInbox(dir, db) {
  const file = path.join(dir, INBOX);
  const data = readJson(file);
  if (!Array.isArray(data?.items)) return;
  const carOf = db.prepare("SELECT value FROM session_fields WHERE session_id = ? AND field = 'bot'");
  let changed = false;
  for (const item of data.items) {
    if (item.threadId) continue;
    const bot = JSON.parse(carOf.get(item.sessionId)?.value ?? 'null');
    if (bot?.kind !== 'thread' || !bot.threadId || bot.channelId !== item.channelId) continue;
    item.threadId = bot.threadId;
    changed = true;
  }
  if (changed) replaceFileSync(file, JSON.stringify(data, null, 2));
}

/**
 * 形式 9 → 10。from は今の番号（控えの名前）。移すものが無い置き場は番号だけを書く（控えを作らない）。
 * options.step(name) はテスト用（各段の後に失敗を差し込む: 'backup' | 'posts' | 'rows' | 'committed' | 'inbox'）
 */
export function migrateSchema9To10(dir, { now = new Date(), from = 9, step = () => {} } = {}) {
  assertNotGuarded(dir, 'move the DM conversations in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    const marks = memoryStateTable(db);
    let result = null;
    if (marks.get(...DONE) === undefined) {
      const plan = planOf(dir, db);
      if (plan.plans.length || plan.cars.length) {
        const texts = Object.fromEntries(plan.plans.filter(({ original }) => original).map(({ channel, original }) => [logName(channel.id), original]));
        result = { backup: createSchemaBackup(dir, db, { from, now, files: [INBOX], texts }), counts: { dms: plan.plans.length, conversations: plan.cars.length } };
        step('backup');
        for (const dm of plan.plans) appendGather(dir, dm);
        step('posts');
        transaction(db, () => {
          moveRows(db, plan, now);
          // 確定後に止まると、次の起動は控えを作る段を通らずに番号を進める。
          marks.save([[...DONE, now.getTime()], [...BACKUP, path.basename(result.backup)]]);
          step('rows');
        });
        step('committed');
      }
    }
    moveInbox(dir, db);
    step('inbox');
    writeSchemaFile(dir, 10, firstSchemaBackup(dir, marks.get(...BACKUP)));
    return result;
  } finally { db.close(); }
}
