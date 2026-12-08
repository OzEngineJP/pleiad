// データ置き場の形式 1 → 2 の移行。形式 1 は記録ごとの JSON ファイル、形式 2 は SQLite（pleiad.db）。
//
// 手順（docs/desktop-releases.md「適用とデータ保護」）。起動時、書き込みを始める前に 1 回だけ走る:
//   1. 対象の JSON を <data>/backup-schema1-<日時>/ へ写す
//   2. 作りかけの pleiad.db があれば消し、新しい DB に取り込む
//   3. DB から読み戻して、元の JSON と突き合わせる（1 つでも違えば失敗）
//   4. 成功してから data-schema.json を 2 にする。その後で元の JSON を消す（写しは残る）
// 失敗したら作りかけの DB と写しを消し、元の JSON にも data-schema.json にも触れずに投げる（起動が止まる）。
// 全部同期で動く。起動の途中の 1 回きりで、その間に別の書き込みは無い。
import fs from 'node:fs';
import { WORKSPACE_SCHEMA, checkWorkspaceSchema } from './workspace-data/schema.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertNotGuarded } from './test-guard.mjs';
import { dbPath, createDb, checkDb, loadSqlite, transaction, TODOS_SQL, sessionTable, taskTable, usageTable, conversationTable, threadTable, memoryStateTable } from './db.mjs';

// 形式 1 の JSON。channels/threads.json と memory/learn-state.json は 0.6.0（形式 1 のまま）が書いていた（スレッドの状態・夜の整理の進み）。
// 置き場からの相対パス（写しの中でも同じ相対パスに置く）
export const LEGACY_FILES = ['sessions.json', 'agent-tasks.json', 'usage.json', 'conversations.json', 'channels/threads.json', 'memory/learn-state.json'];
const THREADS_FILE = 'channels/threads.json', LEARN_FILE = 'memory/learn-state.json';
const onlyKeys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
const isMap = value => isObject(value);
/** 0.6.0 の core/channels/threads.mjs が読めた形（version 1・threads が連想配列）。ほかの最上位の項目は保存先が無いので止める */
const isThreadsFile = v => isObject(v) && v.version === 1 && isMap(v.threads) && onlyKeys(v, ['version', 'threads']);
/** 0.6.0 の core/memory/learn.mjs が読めた形（version 1・cursor.sessions・cursor.posts・lastRunAt が数）。カーソルの各組は連想配列 */
const isLearnFile = v => isObject(v) && v.version === 1 && isObject(v.cursor) && isMap(v.cursor.sessions) && isMap(v.cursor.posts) && Number.isFinite(v.lastRunAt)
  && onlyKeys(v, ['version', 'cursor', 'lastRunAt']) && Object.values(v.cursor).every(isMap);
/** 夜の整理の進みを DB の行（kind・id・value）にする。空の組は行にならない */
const learnRows = v => [
  ...Object.entries(v.cursor).flatMap(([group, map]) => Object.entries(map).map(([id, value]) => [`cursor.${group}`, id, value])),
  ['meta', 'lastRunAt', v.lastRunAt],
];
/** DB の memory_state を learnRows と同じ形（{ kind: { id: value } }）にして比べるための期待値 */
const learnExpected = v => learnRows(v).reduce((out, [kind, id, value]) => { (out[kind] ??= {})[id] = value; return out; }, {});
const DB_SIDE_FILES = ['-wal', '-shm', '-journal'];

const exists = file => { try { fs.accessSync(file); return true; } catch { return false; } };

function readJson(file, what, check) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`${what}: ${e?.message ?? e}`); }
  if (!check(value)) throw new Error(`${what}: unexpected shape`);
  return value;
}
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

export function removeDb(dir) {
  for (const suffix of ['', ...DB_SIDE_FILES]) fs.rmSync(dbPath(dir) + suffix, { force: true });
}

const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

/** 形式 1 のファイルがあるか（無ければ、移行するものが無い新しい置き場） */
export const legacyFiles = dir => LEGACY_FILES.filter(name => exists(path.join(dir, name)));

/**
 * 形式 1 → 2。options.afterImport(db) はテスト用（取り込み後・突き合わせ前に失敗を差し込む）。
 * 戻り値は { backup, counts }。移行するものが無ければ null
 */
export function migrateSchema1To2(dir, { now = new Date(), afterImport = null } = {}) {
  assertNotGuarded(dir, 'migrate');
  const present = legacyFiles(dir);
  if (!present.length) return null;

  // 先に全部を読んで形を確かめる。読めないものがあれば、何も作らずに止める
  const sources = {};
  if (present.includes('sessions.json')) sources.sessions = readJson(path.join(dir, 'sessions.json'), 'sessions.json', isObject);
  if (present.includes('agent-tasks.json')) sources.tasks = readJson(path.join(dir, 'agent-tasks.json'), 'agent-tasks.json', isObject);
  if (present.includes('usage.json')) sources.usage = readJson(path.join(dir, 'usage.json'), 'usage.json', v => isObject(v) && v.version === 1 && Array.isArray(v.records));
  if (present.includes('conversations.json')) sources.conversations = readJson(path.join(dir, 'conversations.json'), 'conversations.json', isObject);
  // 0.6.0 が読めなかった形（壊れた JSON・知らない版）は、0.6.0 と同じく読み込まずに止める（上書きして消さない）
  if (present.includes(THREADS_FILE)) sources.threads = readJson(path.join(dir, THREADS_FILE), THREADS_FILE, isThreadsFile);
  if (present.includes(LEARN_FILE)) sources.learn = readJson(path.join(dir, LEARN_FILE), LEARN_FILE, isLearnFile);

  let backup = path.join(dir, `backup-schema1-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema1-${stamp(now)}-${n}`);
  let db = null;
  try {
    fs.mkdirSync(backup, { recursive: true });
    for (const name of [...present, 'data-schema.json']) {
      if (!exists(path.join(dir, name))) continue;
      fs.mkdirSync(path.dirname(path.join(backup, name)), { recursive: true });
      fs.copyFileSync(path.join(dir, name), path.join(backup, name));
    }
    removeDb(dir);
    db = createDb(dbPath(dir));
    const counts = {};
    const expected = {};
    transaction(db, () => {
      if (sources.sessions) {
        const table = sessionTable(db);
        for (const [id, entry] of Object.entries(sources.sessions)) table.writeAll(id, entry);
        expected.sessions = sources.sessions;
        counts.sessions = Object.keys(sources.sessions).length;
      }
      if (sources.tasks) {
        taskTable(db).save(Object.entries(sources.tasks).map(([id, record]) => [id, JSON.stringify(record)]));
        expected.tasks = sources.tasks;
        counts.tasks = Object.keys(sources.tasks).length;
      }
      if (sources.usage) {
        // 元の JSON の全体を持つ。version・since・migrations・records 以外の最上位の項目も保存する（usage_meta の extra）。
        // 無い since・migrations だけは既定値を補う（読む側はどちらも無いものとして扱っていた）
        const normalized = { ...sources.usage, since: sources.usage.since ?? null, migrations: sources.usage.migrations ?? [] };
        usageTable(db).replace(normalized);
        expected.usage = normalized;
        counts.usage = normalized.records.length;
      }
      if (sources.conversations) {
        conversationTable(db).save(Object.entries(sources.conversations).map(([id, record]) => [id, JSON.stringify(record)]));
        expected.conversations = sources.conversations;
        counts.conversations = Object.keys(sources.conversations).length;
      }
      if (sources.threads) {
        const table = threadTable(db);
        for (const [key, state] of Object.entries(sources.threads.threads)) table.put(key, typeof state?.channelId === 'string' ? state.channelId : key.split('/')[0], JSON.stringify(state));
        expected.threads = sources.threads.threads;
        counts.threads = Object.keys(sources.threads.threads).length;
      }
      if (sources.learn) {
        memoryStateTable(db).save(learnRows(sources.learn));
        expected.learn = learnExpected(sources.learn);
        counts.memoryState = learnRows(sources.learn).length;
      }
    });
    afterImport?.(db);

    // 読み戻して突き合わせる。キーの順は問わず、値は 1 つ残らず同じでなければならない
    const mismatch = [];
    if (expected.sessions && !isDeepStrictEqual(sessionTable(db).loadAll(), expected.sessions)) mismatch.push('sessions.json');
    if (expected.tasks && !isDeepStrictEqual(taskTable(db).loadAll(), expected.tasks)) mismatch.push('agent-tasks.json');
    if (expected.usage && !isDeepStrictEqual(usageTable(db).snapshot(), expected.usage)) mismatch.push('usage.json');
    if (expected.conversations && !isDeepStrictEqual(conversationTable(db).loadAll(), expected.conversations)) mismatch.push('conversations.json');
    if (expected.threads && !isDeepStrictEqual(threadTable(db).loadAll(), expected.threads)) mismatch.push(THREADS_FILE);
    if (expected.learn && !isDeepStrictEqual(memoryStateTable(db).loadAll(), expected.learn)) mismatch.push(LEARN_FILE);
    if (mismatch.length) throw new Error(`read-back differs from the original: ${mismatch.join(', ')}`);

    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    db = null;
    return { backup, counts, present };
  } catch (e) {
    try { db?.close(); } catch { /* 閉じるだけ */ }
    removeDb(dir);
    fs.rmSync(backup, { recursive: true, force: true });
    throw e;
  }
}

const backupDirs = dir => fs.readdirSync(dir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name.startsWith('backup-schema1-')).map(entry => path.join(dir, entry.name));

/**
 * 移行した元の JSON を外す。写し（backup-schema1-*）に同じ中身（バイトまで同じ）があるものだけを外し、
 * 無いもの・外せなかったもの（Windows の削除拒否など）は触らずに、名前を返す。投げない: 外せなくても起動は止めず、
 * 形式 2 の次の起動（core/data-schema.mjs）がもう一度試す。形式 2 では、残った元の JSON は読まない（読む経路が無い）
 */
export function removeLegacy(dir, names, { remove = file => fs.rmSync(file, { force: true }) } = {}) {
  assertNotGuarded(dir, 'remove files in');
  const left = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let original;
    try { original = fs.readFileSync(file); } catch { if (exists(file)) left.push(name); continue; }
    const backedUp = backupDirs(dir).some(backup => { try { return fs.readFileSync(path.join(backup, name)).equals(original); } catch { return false; } });
    if (!backedUp) { left.push(name); continue; }
    try { remove(file); } catch { /* 下で残っているかを見る */ }
    if (exists(file)) left.push(name);
  }
  return left;
}

/** 検証が済んだ後。形式番号を 2 にしてから、移行した元の JSON を外す（外し切れなかった分の名前を返す） */
export function finishSchema1To2(dir, present, options = {}) {
  writeSchemaFile(dir, 2);
  return removeLegacy(dir, present, options);
}

/** data-schema.json を 1 回で置き換える（一時ファイルへ書いてから rename） */
export function writeSchemaFile(dir, schema) {
  assertNotGuarded(dir, 'write the format number in');
  const file = path.join(dir, 'data-schema.json');
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ schema }) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

/** memory/log.jsonl の中身（Buffer。無ければ null）を行ごとの記録にする。 */
function parseMemoryLog(original) {
  const records = [];
  const revisions = new Set();
  const lines = original?.toString('utf8').split('\n') ?? [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!Number.isInteger(row.rev) || row.rev < 1 || typeof row.op !== 'string' || revisions.has(row.rev)) throw new Error('invalid memory history');
      revisions.add(row.rev);
      records.push(row);
    } catch (e) {
      // 旧版と同じく末尾の書きかけだけは読み飛ばす。途中の破損を黙って落とさない。
      if (index !== lines.length - 1 || !(e instanceof SyntaxError)) throw e;
    }
  }
  return records;
}

/** 形式 2 → 3。旧ログは形式番号を確定するまで残し、中断後も旧ログから取り込み直せる。 */
export function migrateSchema2To3(dir, { now = new Date(), afterMemoryImport, afterMemoryCommit, remove = file => fs.rmSync(file, { force: true }) } = {}) {
  assertNotGuarded(dir, 'migrate memory in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  const log = path.join(dir, 'memory', 'log.jsonl');
  const original = exists(log) ? fs.readFileSync(log) : null;
  const records = parseMemoryLog(original);
  let backup = path.join(dir, `backup-schema2-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema2-${stamp(now)}-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    // VACUUM INTO は WAL の確定済みの行も含む一貫した写しを作る。
    db.prepare('VACUUM INTO ?').run(path.join(backup, 'pleiad.db'));
    if (exists(path.join(dir, 'data-schema.json'))) fs.copyFileSync(path.join(dir, 'data-schema.json'), path.join(backup, 'data-schema.json'));
    if (original) { fs.mkdirSync(path.join(backup, 'memory')); fs.writeFileSync(path.join(backup, 'memory', 'log.jsonl'), original); }
    if (original) transaction(db, () => {
      const table = memoryStateTable(db);
      // 番号更新前の中断では旧版が追記した可能性がある。旧ログ全体を再び正本として読む。
      table.save([
        ...Object.keys(table.ofKind('memory.log')).map(id => ['memory.log', id, undefined]),
        ...records.map(row => ['memory.log', String(row.rev), row]),
        ['memory.log.meta', 'migrated', true],
        ['memory.log.meta', 'legacyHash', crypto.createHash('sha256').update(original).digest('hex')],
      ]);
      afterMemoryImport?.(db);
      const restored = Object.values(table.ofKind('memory.log')).sort((a, b) => a.rev - b.rev);
      if (!isDeepStrictEqual(restored, [...records].sort((a, b) => a.rev - b.rev))) throw new Error('read-back differs from memory/log.jsonl');
    });
    afterMemoryCommit?.();
    writeSchemaFile(dir, 3);
    if (original) remove(log);
    return { backup, counts: { memoryHistory: records.length } };
  } finally { db.close(); }
}

/**
 * 形式 3 → 4（会話の ToDo の表を足す）。DB 全体を backup-schema3-<日時>/ へ写してから表を作り、
 * 表があることを確かめてから番号を 4 にする。失敗したら番号は 3 のまま（表は IF NOT EXISTS なので、やり直しても同じ）。
 * options.afterTodosCreate(db) はテスト用（表を作った後・番号の更新前に失敗を差し込む）
 */
export function migrateSchema3To4(dir, { now = new Date(), afterTodosCreate } = {}) {
  assertNotGuarded(dir, 'migrate todos in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  let backup = path.join(dir, `backup-schema3-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema3-${stamp(now)}-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    db.prepare('VACUUM INTO ?').run(path.join(backup, 'pleiad.db'));
    if (exists(path.join(dir, 'data-schema.json'))) fs.copyFileSync(path.join(dir, 'data-schema.json'), path.join(backup, 'data-schema.json'));
    transaction(db, () => {
      db.exec(TODOS_SQL);
      afterTodosCreate?.(db);
      const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
      if (!names.has('todos') || !names.has('todo_scopes')) throw new Error('todos tables are missing after create');
    });
    writeSchemaFile(dir, 4);
    return { backup, counts: {} };
  } finally { db.close(); }
}

/** 形式 4 → 5。ページとデータベースの表を足す前に、形式 4 の控えを作る。 */
export function migrateSchema4To5(dir, { now = new Date(), afterWorkspaceCreate } = {}) {
  assertNotGuarded(dir, 'migrate workspace pages in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  let backup = path.join(dir, `backup-schema4-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema4-${stamp(now)}-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    db.prepare('VACUUM INTO ?').run(dbPath(backup));
    fs.copyFileSync(path.join(dir, 'data-schema.json'), path.join(backup, 'data-schema.json'));
    transaction(db, () => {
      db.exec(WORKSPACE_SCHEMA);
      afterWorkspaceCreate?.(db);
      checkWorkspaceSchema(db);
    });
    writeSchemaFile(dir, 5);
    return { backup, counts: {} };
  } finally { db.close(); }
}

/**
 * 形式 5 → 6（全 bot 共通の記憶の層 user を無くす）。共通の層の記憶は各 bot へも指示へも移さず捨てる（使っている人がいない）。
 * 捨てるもの: memory/user.md、記憶の履歴（memory_state の memory.log。旧ログ memory/log.jsonl が正本のときはその中）の layer が user の行。
 * 履歴に user の行が残ると、user.md が無い起動で「消された」と読んで偽の forget を足すので、行ごと消す。
 * 消した行の rev より後の番号しか持たない会話の印（bot の memRev）が、番号の後戻りで新しい記録を見落とさないよう、
 * bot の削除（store.purgeLayer）と同じ形の purge の行を 1 つ、最大の rev の次の番号で足す（rev の欠番は詰めない）。
 * DB 全体と data-schema.json と user.md・旧ログを backup-schema5-<日時>/ へ写してから行を消し、読み戻して確かめてから番号を 6 にする。
 * 索引（memory/index.sqlite）は派生で、層の一覧が変わると記憶の内容の印（hash）が変わるので、次の起動で作り直される。
 * 番号更新前の中断は、番号が 5 のまま再実行で同じ結果になる（消す行が無ければ purge の行も足さない。user.md は外し直す）。
 * options.afterMemoryDelete(db) はテスト用（行を消した後・確定前に失敗を差し込む）、afterMemoryCommit() は確定後・番号更新前
 */
export function migrateSchema5To6(dir, { now = new Date(), afterMemoryDelete, afterMemoryCommit, remove = file => fs.rmSync(file, { force: true }) } = {}) {
  assertNotGuarded(dir, 'remove the shared memory layer in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  const log = path.join(dir, 'memory', 'log.jsonl');
  const shared = path.join(dir, 'memory', 'user.md');
  const original = exists(log) ? fs.readFileSync(log) : null;
  const records = parseMemoryLog(original);
  let backup = path.join(dir, `backup-schema5-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema5-${stamp(now)}-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  const copyIfExists = (from, to) => {
    if (!exists(from)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  };
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    db.prepare('VACUUM INTO ?').run(dbPath(backup));
    copyIfExists(path.join(dir, 'data-schema.json'), path.join(backup, 'data-schema.json'));
    copyIfExists(shared, path.join(backup, 'memory', 'user.md'));
    copyIfExists(log, path.join(backup, 'memory', 'log.jsonl'));
    let importedLog = false;
    transaction(db, () => {
      const table = memoryStateTable(db);
      const inDatabase = table.get('memory.log.meta', 'migrated') === true;
      // 履歴の正本: 確定済みなら DB の行、そうでなければ旧ログ（未確定でも旧ログが無ければ履歴は空）
      const all = inDatabase ? Object.values(table.ofKind('memory.log')) : records;
      // 足した purge の行も layer が user。再実行で消して作り直さない
      const isShared = row => row.layer === 'user' && row.op !== 'purge';
      const gone = all.filter(isShared);
      if (!gone.length) return;
      const kept = all.filter(row => !isShared(row));
      const purge = { rev: all.reduce((max, row) => Math.max(max, row.rev), 0) + 1, at: now.getTime(), op: 'purge', layer: 'user' };
      const expected = [...kept, purge].sort((a, b) => a.rev - b.rev);
      if (inDatabase) table.save([
        ...gone.map(row => ['memory.log', String(row.rev), undefined]),
        ['memory.log', String(purge.rev), purge],
      ]);
      else {
        // 旧ログが正本のままの置き場は、bot の削除（初回）と同じく、ここで履歴を行へ移す。旧ログは番号の確定後に外す。
        table.save([
          ...Object.keys(table.ofKind('memory.log')).map(id => ['memory.log', id, undefined]),
          ...expected.map(row => ['memory.log', String(row.rev), row]),
          ['memory.log.meta', 'migrated', true],
          ['memory.log.meta', 'legacyHash', crypto.createHash('sha256').update(original).digest('hex')],
        ]);
        importedLog = true;
      }
      afterMemoryDelete?.(db);
      const restored = Object.values(table.ofKind('memory.log')).sort((a, b) => a.rev - b.rev);
      if (!isDeepStrictEqual(restored, expected)) throw new Error('read-back differs from the memory history without the shared layer');
    });
    afterMemoryCommit?.();
    // user.md は番号を 6 にする前に外す（外せなければ番号は 5 のまま止まり、次の起動でやり直す）
    if (exists(shared)) remove(shared);
    writeSchemaFile(dir, 6);
    if (importedLog) remove(log);
    return { backup, counts: {} };
  } finally { db.close(); }
}

/**
 * 形式 6 → 7（bot のスレッドの会話の ToDo を「bot とスレッド」の持ち主へまとめる。Issue #462）。
 * 候補の切り替え（#261）で同じスレッドに会話が増えると、会話ごとの一覧が分かれ、パネルから前の項目が消えていた。
 * bot の脇の記録が kind 'thread' の会話の session の ToDo を、`${botId}:${threadId}` の持ち主 1 つへ移す。
 * 並びは会話の作成順（sessions.seq）→ 項目の順（ord・created_at）。ord は 1 から振り直し、行の id と作成の記録は変えない。
 * 元の会話の todo_scopes は消し、スレッドの版（rev）は元の会話の最大の版を継ぐ（クライアントの ifRev を飛ばさない）。
 * DB 全体と data-schema.json を backup-schema6-<日時>/ へ写してから 1 つのトランザクションで移し、読み戻して確かめてから番号を 7 にする。
 * 失敗したら番号は 6 のまま。2 回流しても、移す行がもう無いので同じ結果になる。
 * options.afterTodosMerge(db) はテスト用（移した後・確定前に失敗を差し込む）
 */
export function migrateSchema6To7(dir, options = {}) {
  return mergeThreadTodos(dir, { ...options, from: 6, to: 7, kind: 'thread' });
}

/**
 * 形式 7 → 8（ルーティンが立てたスレッドの会話の ToDo も「bot とスレッド」の持ち主へまとめる。人が立てたスレッドと同じにする）。
 * 形式 7 までは kind 'thread' の会話だけが移っていた。bot の脇の記録が kind 'routine' で、スレッドとチャンネルのある会話
 * （スレッドの無い試し実行は含めない）の session の ToDo を、同じ `${botId}:${threadId}` の持ち主へ移す。
 * 同じスレッドの持ち主に既に項目があれば、その後ろに続ける。ほかは 6 → 7 と同じ（バックアップ・読み戻し・失敗したら番号は 7 のまま）
 */
export function migrateSchema7To8(dir, options = {}) {
  return mergeThreadTodos(dir, { ...options, from: 7, to: 8, kind: 'routine', requireChannel: true });
}

function mergeThreadTodos(dir, { now = new Date(), afterTodosMerge, from, to, kind, requireChannel = false }) {
  assertNotGuarded(dir, 'merge thread to-dos in');
  const reason = checkDb(dbPath(dir));
  if (reason) throw new Error(`pleiad.db: ${reason}`);
  let backup = path.join(dir, `backup-schema${from}-${stamp(now)}`);
  for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema${from}-${stamp(now)}-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    db.prepare('VACUUM INTO ?').run(dbPath(backup));
    if (exists(path.join(dir, 'data-schema.json'))) fs.copyFileSync(path.join(dir, 'data-schema.json'), path.join(backup, 'data-schema.json'));
    transaction(db, () => {
      const count = () => Number(db.prepare('SELECT COUNT(*) AS n FROM todos').get().n);
      const total = count();
      const rows = db.prepare(`SELECT t.id, t.scope_id AS scopeId, t.ord, s.seq AS seq,
          json_extract(f.value, '$.botId') AS botId, json_extract(f.value, '$.threadId') AS threadId
        FROM todos t
        JOIN session_fields f ON f.session_id = t.scope_id AND f.field = 'bot'
        JOIN sessions s ON s.session_id = t.scope_id
        WHERE t.scope_kind = 'session'
          AND json_extract(f.value, '$.kind') = ?
          AND json_extract(f.value, '$.botId') IS NOT NULL
          AND json_extract(f.value, '$.threadId') IS NOT NULL
          AND (? = 0 OR json_extract(f.value, '$.channelId') IS NOT NULL)
        ORDER BY s.seq, t.ord, t.created_at, t.id`).all(kind, requireChannel ? 1 : 0);
      const groups = new Map();
      for (const row of rows) {
        const scopeId = `${row.botId}:${row.threadId}`;
        if (!groups.has(scopeId)) groups.set(scopeId, { scopeId, sourceIds: new Set(), items: [] });
        const group = groups.get(scopeId);
        group.sourceIds.add(row.scopeId);
        group.items.push(row);
      }
      const expected = [];
      const revOf = (kind, id) => Number(db.prepare('SELECT rev FROM todo_scopes WHERE scope_kind = ? AND scope_id = ?').get(kind, id)?.rev ?? 0);
      for (const group of groups.values()) {
        let rev = revOf('thread', group.scopeId);
        for (const id of group.sourceIds) rev = Math.max(rev, revOf('session', id));
        const base = Number(db.prepare("SELECT COALESCE(MAX(ord), 0) AS m FROM todos WHERE scope_kind = 'thread' AND scope_id = ?").get(group.scopeId).m);
        group.items.forEach((row, index) => {
          db.prepare("UPDATE todos SET scope_kind = 'thread', scope_id = ?, ord = ? WHERE id = ? AND scope_kind = 'session' AND scope_id = ?")
            .run(group.scopeId, base + index + 1, row.id, row.scopeId);
          expected.push({ id: row.id, scopeId: group.scopeId, ord: base + index + 1 });
        });
        for (const id of group.sourceIds) db.prepare("DELETE FROM todo_scopes WHERE scope_kind = 'session' AND scope_id = ?").run(id);
        db.prepare("INSERT INTO todo_scopes (scope_kind, scope_id, rev) VALUES ('thread', ?, ?) ON CONFLICT (scope_kind, scope_id) DO UPDATE SET rev = excluded.rev")
          .run(group.scopeId, rev);
      }
      afterTodosMerge?.(db);
      if (expected.length) {
        const ids = expected.map(row => row.id);
        const got = db.prepare(`SELECT id, scope_id AS scopeId, ord FROM todos WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids)
          .map(row => ({ id: row.id, scopeId: row.scopeId, ord: row.ord }));
        const want = [...expected].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        if (!isDeepStrictEqual(got, want)) throw new Error('read-back differs from the merged thread to-dos');
      }
      if (count() !== total) throw new Error('the number of to-dos changed while merging');
    });
    writeSchemaFile(dir, to);
    return { backup, counts: {} };
  } finally { db.close(); }
}

/** 番号確定後の片付けを再開する。移行後の予期しない旧ログ追記は保全して停止する。 */
export function finishMemoryLogMigration(dir, { remove = file => fs.rmSync(file, { force: true }) } = {}) {
  const log = path.join(dir, 'memory', 'log.jsonl');
  if (!exists(log)) return;
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir), { readOnly: true });
  try {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_state'").get();
    if (!hasTable) return;
    const meta = id => db.prepare("SELECT value FROM memory_state WHERE kind='memory.log.meta' AND id=?").get(id)?.value;
    if (meta('migrated') !== 'true') return;
    if (crypto.createHash('sha256').update(fs.readFileSync(log)).digest('hex') !== JSON.parse(meta('legacyHash') ?? 'null')) throw new Error('memory/log.jsonl changed after migration; preserve and reconcile the history');
    remove(log);
  } finally { db.close(); }
}
