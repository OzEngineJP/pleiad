// データ置き場の SQLite（pleiad.db）。件数・会話の長さとともに増える記録の置き場。
//
// 1 ファイル・WAL。書くのは変わった行だけで、記録の件数が増えても 1 回の書き込みは重くならない。
// node:sqlite は同期 API。呼び出し側（store・usage・agent-tasks・conversations）は自分の直列化の中で呼ぶ。
// 形式の検査と JSON からの移行は data-schema.mjs（形式番号 2）。ここは表と、表ごとの読み書きだけを持つ。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { assertNotGuarded } from './test-guard.mjs';
import { WORKSPACE_SCHEMA } from './workspace-data/schema.mjs';

export const DB_FILE = 'pleiad.db';
// PRAGMA user_version。データ置き場の形式番号（data-schema.json）と同じ値
export const DB_VERSION = 2;
export const dbPath = dir => path.join(dir, DB_FILE);

// node:sqlite は Node 22 / 24 では読み込み時に ExperimentalWarning を出す。利用者のログを汚さないよう、
// この 1 回の読み込みの間だけ、SQLite の ExperimentalWarning に限って捨てる（ほかの警告は通す）
let sqliteModule = null;
export function loadSqlite() {
  if (sqliteModule) return sqliteModule;
  const original = process.emitWarning;
  process.emitWarning = function (warning, ...args) {
    const type = typeof args[0] === 'string' ? args[0] : args[0]?.type;
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (type === 'ExperimentalWarning' && /SQLite/i.test(String(text))) return;
    return original.call(this, warning, ...args);
  };
  try { sqliteModule = createRequire(import.meta.url)('node:sqlite'); }
  finally { process.emitWarning = original; }
  return sqliteModule;
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS session_fields (
  session_id TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (session_id, field)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS context_entries (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS context_entry_refs (
  session_id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  entry_id INTEGER NOT NULL,
  PRIMARY KEY (session_id, pos)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS agent_tasks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_records (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT,
  backend TEXT,
  at REAL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_records_id ON usage_records (id);
CREATE INDEX IF NOT EXISTS usage_records_backend_at ON usage_records (backend, at);
CREATE INDEX IF NOT EXISTS usage_records_session ON usage_records (json_extract(data, '$.sessionId'));
CREATE TABLE IF NOT EXISTS conversations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL
);
`;

// 後から足した表（bot・Channels・記憶）。REQUIRED_TABLES には入れない（無くても失った記録は無い）。
// 新しい DB は SCHEMA_SQL と一緒に作り、既にある形式 2 の DB には、使う側が最初に開くとき足す（ensureLateTables）
export const LATE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS channel_threads (
  thread_key TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  data TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS channel_threads_channel ON channel_threads (channel_id);
CREATE TABLE IF NOT EXISTS memory_state (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS brain_stream (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL,
  at REAL NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS brain_stream_bot ON brain_stream (bot_id, seq);
CREATE TABLE IF NOT EXISTS brain_loops (
  bot_id TEXT NOT NULL,
  id TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at REAL NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (bot_id, id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS brain_wakes (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  status TEXT NOT NULL,
  at REAL NOT NULL,
  data TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS brain_wakes_due ON brain_wakes (status, at);
CREATE INDEX IF NOT EXISTS brain_wakes_bot ON brain_wakes (bot_id, status);
CREATE TABLE IF NOT EXISTS deleted_natives (
  backend TEXT NOT NULL,
  native_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  at REAL NOT NULL,
  PRIMARY KEY (backend, native_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  at REAL NOT NULL,
  session_id TEXT,
  channel_id TEXT,
  read_at REAL,
  resolved_at REAL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_at ON notifications (at);
CREATE INDEX IF NOT EXISTS notifications_session ON notifications (session_id);
CREATE INDEX IF NOT EXISTS notifications_channel ON notifications (channel_id);
CREATE TABLE IF NOT EXISTS drafts (
  owner_key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  at REAL NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mcp_tool_cache (
  key TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  updated_at REAL NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mcp_processes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  pid INTEGER NOT NULL,
  parent_pid INTEGER NOT NULL,
  parent_started REAL,
  started_at REAL NOT NULL,
  closed_at REAL,
  killed_at REAL,
  reason TEXT,
  command TEXT,
  cwd TEXT,
  key TEXT
);
CREATE TABLE IF NOT EXISTS waiting_cards (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  origin TEXT,
  tool_name TEXT,
  asked_at TEXT NOT NULL,
  data TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS waiting_cards_origin ON waiting_cards (origin);
CREATE TABLE IF NOT EXISTS channel_reads_by (
  uid TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  read_at REAL NOT NULL,
  mention_at REAL NOT NULL,
  PRIMARY KEY (uid, channel_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS channel_reads_by_channel ON channel_reads_by (channel_id);
CREATE TABLE IF NOT EXISTS channel_thread_reads_by (
  uid TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  read_at REAL NOT NULL,
  PRIMARY KEY (uid, thread_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS channel_thread_reads_by_channel ON channel_thread_reads_by (channel_id);
-- Partial covering index over the conversations' bot records (session_fields rows with field 'bot'). It also holds the value, so the
-- queries that find conversations by bot and thread (todoTable's threadSessions and concernSession) never read the table, which grows to
-- hundreds of MB (compaction records and so on); without it every call scanned all rows and blocked the event loop for tens to hundreds of ms.
-- Not an expression index: one malformed JSON row would make json_extract throw, the index could not be built and the ToDo tables would fail
-- to open. Existing data stores get it the next time they are opened (the format number is not bumped).
CREATE INDEX IF NOT EXISTS session_fields_bot ON session_fields (session_id, value) WHERE field = 'bot';
`;
/**
 * 会話の ToDo。持ち主は scope_kind・scope_id（今は 'session' と会話の ID だけ。後でプロジェクト・外のツールの
 * 課題にも広げられるように、会話の列にはしない）。after は先に終える項目の ID の配列、links は成果物のリンクの配列（どちらも JSON）。
 * text は本文（Markdown）。external は担当・人の返事待ち・委譲との結び付け・題（title）・足した会話（origin）の JSON
 * （題と足した会話は形式を上げずに足した項目。題だけの項目は text にも題を入れ、前の版でも読めるようにする）。todo_scopes は持ち主ごとの版（rev。書くたびに 1 つ上げ、ifRev の照合に使う）
 */
export const TODOS_SQL = `
CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  ord REAL NOT NULL,
  after TEXT NOT NULL DEFAULT '[]',
  links TEXT NOT NULL DEFAULT '[]',
  external TEXT,
  created_by TEXT,
  created_at REAL,
  updated_by TEXT,
  updated_at REAL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS todos_scope ON todos (scope_kind, scope_id, ord);
CREATE TABLE IF NOT EXISTS todo_scopes (
  scope_kind TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (scope_kind, scope_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS todo_lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;
`;
const lateEnsured = new WeakSet();
function ensureLateTables(db) {
  if (lateEnsured.has(db)) return;
  db.exec(LATE_TABLES_SQL);
  db.exec(TODOS_SQL);
  lateEnsured.add(db);
}

export const REQUIRED_TABLES = ['sessions', 'session_fields', 'context_entries', 'context_entry_refs', 'agent_tasks', 'usage_meta', 'usage_records', 'conversations'];

/**
 * 開く。既にある DB を開くだけで、無ければ投げる（形式 2 の置き場で DB が消えているときに、空の DB を作って起動しない）。
 * 新しい DB を作るときだけ create: true（表と user_version を書く）。readOnly は別のプロセス（テスト・調査）から中身を読むとき。
 * 書き込みの接続は WAL・synchronous=NORMAL（アプリが落ちても確定した書き込みは残り、DB は壊れない。OS ごと落ちたときだけ直前の数件が戻りうる）。
 * busy_timeout は数百 ms: データ置き場はプロセス単位で排他する（core/data-lock.mjs）ので、待つ相手は調査・テストの短い接続だけ
 */
export function openRaw(file, { readOnly = false, create = false } = {}) {
  assertNotGuarded(path.dirname(file), 'open a database in');
  if (!readOnly && !create && !fs.existsSync(file)) throw new Error(`database file is missing: ${file}`);
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
  db.exec('PRAGMA busy_timeout = 300');
  if (!readOnly) {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    if (create) {
      db.exec(SCHEMA_SQL);
      db.exec(LATE_TABLES_SQL);
      db.exec(TODOS_SQL);
      db.exec(WORKSPACE_SCHEMA);
      db.exec(`PRAGMA user_version = ${DB_VERSION}`);
    }
  }
  return db;
}

/** 新しい DB を作る（表と形式番号を書く） */
export const createDb = file => openRaw(file, { create: true });

/** DB が形式 2 として使えるか確かめる（読み取り専用）。使えれば null、だめなら理由の文字列 */
export function checkDb(file) {
  if (!fs.existsSync(file)) return 'missing';
  let db;
  try {
    db = openRaw(file, { readOnly: true });
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version !== DB_VERSION) return `user_version is ${version}, expected ${DB_VERSION}`;
    const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
    const missing = REQUIRED_TABLES.filter(name => !names.has(name));
    return missing.length ? `missing tables: ${missing.join(', ')}` : null;
  } catch (e) { return `unreadable: ${e?.message ?? e}`; }
  finally { try { db?.close(); } catch { /* 閉じるだけ */ } }
}

/** 1 つのトランザクション。fn が投げたら戻す。外側にトランザクションがあれば、その一部として動く（移行がまとめて書くため） */
const inTransaction = new WeakSet();
export function transaction(db, fn) {
  if (inTransaction.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  inTransaction.add(db);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 開始前の失敗 */ }
    throw e;
  } finally { inTransaction.delete(db); }
}

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const jsonOf = value => JSON.stringify(value) ?? 'null';
const statements = new WeakMap();
/** 文は接続ごとに 1 度だけ準備する */
function prepared(db, sql) {
  let map = statements.get(db);
  if (!map) statements.set(db, map = new Map());
  let statement = map.get(sql);
  if (!statement) map.set(sql, statement = db.prepare(sql));
  return statement;
}

// ---- 会話の記録（sessions.json の後継） --------------------------------------------------------
// 1 会話 = sessions の 1 行 + 項目（backend・title・outbox・contextSession …）ごとに session_fields の 1 行。
// 項目が変わったら、その項目の行だけを書く。
// contextSession.report.entries は会話ごとに同じ中身の写しが並ぶ（実データでは 96%）ので、中身のハッシュで
// context_entries に 1 つだけ持ち、会話側は context_entry_refs で並びだけを持つ。読むときに元の形へ組み直す。
export const ENTRIES_MARK = '$entries';
export const RAW_FIELD = '$raw';
// 大きくて、1 つの会話を扱う所でしか読まない項目。起動で全会話をメモリへ読むとき（core/store.mjs）は外し、
// 使うときにその会話の分を field で DB から読む。compactions は要約の本文、contextSession は読み込んだ指示・Skill の一覧
// （組み直すと同じ中身の写しが会話の数だけできる）
export const ON_DEMAND_FIELDS = Object.freeze(['compactions', 'contextSession']);

function splitContext(value) {
  const entries = value?.report?.entries;
  if (!Array.isArray(entries)) return { json: jsonOf(value), entries: null };
  const { entries: omitted, ...report } = value.report;
  void omitted;
  return {
    json: jsonOf({ ...value, report: { ...report, [ENTRIES_MARK]: entries.length } }),
    entries: entries.map(entry => { const json = jsonOf(entry); return { hash: sha256(json), json }; }),
  };
}

/** 項目の行が entries を context_entry_refs に分けて持つ形か（splitContext が数の印を残す） */
const isSplit = context => { const report = context?.report; return !!report && typeof report === 'object' && ENTRIES_MARK in report; };
function joinContext(context, entries) {
  delete context.report[ENTRIES_MARK];
  context.report.entries = entries;
}

export function sessionTable(db) {
  const writeField = (id, field, value) => {
    if (value === undefined) {
      prepared(db, 'DELETE FROM session_fields WHERE session_id = ? AND field = ?').run(id, field);
      if (field === 'contextSession') prepared(db, 'DELETE FROM context_entry_refs WHERE session_id = ?').run(id);
      return;
    }
    let json, entries = null;
    if (field === 'contextSession') ({ json, entries } = splitContext(value));
    else json = jsonOf(value);
    prepared(db, 'INSERT INTO session_fields (session_id, field, value) VALUES (?, ?, ?) ON CONFLICT (session_id, field) DO UPDATE SET value = excluded.value').run(id, field, json);
    if (field === 'contextSession') {
      prepared(db, 'DELETE FROM context_entry_refs WHERE session_id = ?').run(id);
      entries?.forEach((entry, pos) => {
        prepared(db, 'INSERT OR IGNORE INTO context_entries (hash, value) VALUES (?, ?)').run(entry.hash, entry.json);
        prepared(db, 'INSERT INTO context_entry_refs (session_id, pos, entry_id) SELECT ?, ?, id FROM context_entries WHERE hash = ?').run(id, pos, entry.hash);
      });
    }
  };
  const isPlain = entry => entry && typeof entry === 'object' && !Array.isArray(entry);
  return {
    /** 全会話。{ [sessionId]: 元の形の記録 }。without の項目は読まない（SQL で外すので、値の文字列も作らない） */
    loadAll({ without = [] } = {}) {
      const out = {};
      for (const row of prepared(db, 'SELECT session_id FROM sessions ORDER BY seq').iterate()) out[row.session_id] = {};
      const marks = without.map(() => '?').join(', ');
      for (const row of prepared(db, `SELECT session_id, field, value FROM session_fields WHERE field NOT IN (${marks})`).iterate(...without)) {
        const entry = out[row.session_id];
        if (!entry) continue;
        entry[row.field] = JSON.parse(row.value);
      }
      const split = new Map();
      for (const [id, entry] of Object.entries(out)) {
        if (RAW_FIELD in entry) { out[id] = entry[RAW_FIELD]; continue; }
        if (isSplit(entry.contextSession)) split.set(id, entry.contextSession);
      }
      // 組み直す先が 1 つも無ければ（contextSession を外したとき）、本文も参照の一覧も読まない
      if (!split.size) return out;
      const bodies = new Map();
      for (const row of prepared(db, 'SELECT id, value FROM context_entries').iterate()) bodies.set(row.id, row.value);
      const lists = new Map();
      for (const row of prepared(db, 'SELECT session_id, pos, entry_id FROM context_entry_refs ORDER BY session_id, pos').iterate()) {
        if (!lists.has(row.session_id)) lists.set(row.session_id, []);
        lists.get(row.session_id).push(JSON.parse(bodies.get(row.entry_id) ?? 'null'));
      }
      for (const [id, context] of split) joinContext(context, lists.get(id) ?? []);
      return out;
    },
    /** 1 会話の 1 項目を DB から元の形で読む（無ければ undefined）。loadAll から外した項目（ON_DEMAND_FIELDS）を使うときに引く */
    field(id, name) {
      const row = prepared(db, 'SELECT value FROM session_fields WHERE session_id = ? AND field = ?').get(id, name);
      if (!row) return undefined;
      const value = JSON.parse(row.value);
      if (name === 'contextSession' && isSplit(value)) {
        joinContext(value, prepared(db, 'SELECT e.value AS value FROM context_entry_refs r LEFT JOIN context_entries e ON e.id = r.entry_id WHERE r.session_id = ? ORDER BY r.pos')
          .all(id).map(ref => JSON.parse(ref.value ?? 'null')));
      }
      return value;
    },
    /**
     * 既にある会話の、fields の項目を entry の今の値へ合わせる。値が undefined の項目は消す。
     * 会話の行が無ければ何も書かず false を返す（別の手段で消された会話を、更新で欠けた形のまま作り直さない）。
     * 新しい会話は writeAll
     */
    write(id, entry, fields) {
      return transaction(db, () => {
        if (!prepared(db, 'SELECT 1 AS found FROM sessions WHERE session_id = ?').get(id)) return false;
        if (!isPlain(entry)) { writeField(id, RAW_FIELD, entry); return true; }
        for (const field of fields) writeField(id, field, entry[field]);
        return true;
      });
    },
    /** 新しく作った会話（または 1 度に全部）。会話の行を作り、entry の全項目を書く */
    writeAll(id, entry) {
      transaction(db, () => {
        prepared(db, 'DELETE FROM session_fields WHERE session_id = ?').run(id);
        prepared(db, 'DELETE FROM context_entry_refs WHERE session_id = ?').run(id);
        prepared(db, 'INSERT OR IGNORE INTO sessions (session_id) VALUES (?)').run(id);
        if (!isPlain(entry)) { writeField(id, RAW_FIELD, entry); return; }
        for (const field of Object.keys(entry)) writeField(id, field, entry[field]);
      });
    },
    remove(id) {
      transaction(db, () => {
        prepared(db, 'DELETE FROM session_fields WHERE session_id = ?').run(id);
        prepared(db, 'DELETE FROM context_entry_refs WHERE session_id = ?').run(id);
        prepared(db, 'DELETE FROM sessions WHERE session_id = ?').run(id);
        // 会話の ToDo も消す（会話のデータ。fork では写さない）
        ensureLateTables(db);
        prepared(db, "DELETE FROM todos WHERE scope_kind = 'session' AND scope_id = ?").run(id);
        prepared(db, "DELETE FROM todo_scopes WHERE scope_kind = 'session' AND scope_id = ?").run(id);
      });
    },
    /** どの会話からも参照されない context_entries を消す（置き換えで孤立した分）。消した件数を返す */
    sweepEntries() {
      return Number(prepared(db, 'DELETE FROM context_entries WHERE id NOT IN (SELECT entry_id FROM context_entry_refs)').run().changes);
    },
    ids() { return prepared(db, 'SELECT session_id FROM sessions ORDER BY seq').all().map(row => row.session_id); },
  };
}

// ---- 委譲のタスク（agent-tasks.json の後継）。1 タスク 1 行 ---------------------------------------
export function taskTable(db) {
  return {
    /** 作った順の [[taskId, JSON の文字列]]。変わった行だけを書くための比べ元に、文字列のまま渡す */
    loadRows() {
      return prepared(db, 'SELECT task_id, data FROM agent_tasks ORDER BY seq').all().map(row => [row.task_id, row.data]);
    },
    /** 作った順の { taskId: 記録 } */
    loadAll() {
      const out = {};
      for (const [taskId, json] of this.loadRows()) out[taskId] = JSON.parse(json);
      return out;
    },
    /** rows: [[taskId, JSON の文字列]]。1 つのトランザクションで書く（rows が空でも書けるかを確かめる） */
    save(rows) {
      transaction(db, () => {
        for (const [taskId, json] of rows) prepared(db, 'INSERT INTO agent_tasks (task_id, data) VALUES (?, ?) ON CONFLICT (task_id) DO UPDATE SET data = excluded.data').run(taskId, json);
      });
    },
  };
}

// ---- 使用量の記録（usage.json の後継）。1 ターン 1 行 ---------------------------------------------
export function usageTable(db) {
  const meta = key => { const row = prepared(db, 'SELECT value FROM usage_meta WHERE key = ?').get(key); return row ? JSON.parse(row.value) : undefined; };
  const setMeta = (key, value) => prepared(db, 'INSERT INTO usage_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, jsonOf(value));
  const insert = record => prepared(db, 'INSERT INTO usage_records (id, backend, at, data) VALUES (?, ?, ?, ?)')
    .run(typeof record?.id === 'string' ? record.id : null, typeof record?.backend === 'string' ? record.backend : null, Number.isFinite(record?.at) ? record.at : null, jsonOf(record));
  return {
    /** 記録が 1 件も無く、メタも無いなら null。あれば { version, since, migrations, records, …そのほかの最上位の項目 } */
    snapshot() {
      const since = meta('since');
      if (since === undefined && meta('migrations') === undefined) return null;
      return {
        ...(meta('extra') ?? {}),
        version: 1, since, migrations: meta('migrations') ?? [],
        records: prepared(db, 'SELECT data FROM usage_records ORDER BY seq').all().map(row => JSON.parse(row.data)),
      };
    },
    has(id) { return !!prepared(db, 'SELECT 1 AS found FROM usage_records WHERE id = ? LIMIT 1').get(id); },
    /** 1 行を id で読む（無ければ null）。遅れて届いた使用量の補正に使う */
    byId(id) {
      const row = prepared(db, 'SELECT data FROM usage_records WHERE id = ? ORDER BY seq LIMIT 1').get(id);
      return row ? JSON.parse(row.data) : null;
    },
    /** 1 行だけを id で置き換える（ほかの記録は読まない・書き直さない）。見つからなければ false */
    amend(id, record) {
      return prepared(db, 'UPDATE usage_records SET data = ? WHERE id = ?').run(jsonOf(record), id).changes > 0;
    },
    /** 1 件足す。メタが無ければ since・migrations も書く */
    add(record, { since, migrations }) {
      transaction(db, () => {
        if (meta('since') === undefined) setMeta('since', since);
        if (meta('migrations') === undefined) setMeta('migrations', migrations);
        insert(record);
      });
    },
    /** 記録は並びも含めて置き換える（件数が同じ間は変わった行だけ） */
    replace(data) {
      transaction(db, () => {
        setMeta('since', data.since);
        setMeta('migrations', data.migrations ?? []);
        // version・since・migrations・records 以外の最上位の項目も落とさず持つ（古い版が足した項目・移行の検証が元の全体と比べる）
        const { version, since, migrations, records, ...extra } = data;
        void version; void since; void migrations; void records;
        if (Object.keys(extra).length) setMeta('extra', extra);
        else prepared(db, "DELETE FROM usage_meta WHERE key = 'extra'").run();
        const current = prepared(db, 'SELECT seq, data FROM usage_records ORDER BY seq').all();
        const next = data.records.map(record => jsonOf(record));
        if (current.length === next.length) {
          current.forEach((row, i) => { if (row.data !== next[i]) prepared(db, 'UPDATE usage_records SET id = ?, backend = ?, at = ?, data = ? WHERE seq = ?')
            .run(typeof data.records[i]?.id === 'string' ? data.records[i].id : null, typeof data.records[i]?.backend === 'string' ? data.records[i].backend : null, Number.isFinite(data.records[i]?.at) ? data.records[i].at : null, next[i], row.seq); });
        } else {
          prepared(db, 'DELETE FROM usage_records').run();
          for (const record of data.records) insert(record);
        }
      });
    },
    /** backend の記録のうち、at が since 以後のもの（作った順） */
    recent(backend, since) {
      return prepared(db, 'SELECT data FROM usage_records WHERE backend = ? AND at >= ? ORDER BY seq').all(backend, since).map(row => JSON.parse(row.data));
    },
    /** 会話ごとの記録（bot ごと・スレッドごとの合計）。sessionIds の会話の、at が since 以後のもの（作った順）。sessionId を持たない古い記録は載らない */
    forSessions(sessionIds, since = 0) {
      const out = [];
      for (let i = 0; i < sessionIds.length; i += 400) {
        const chunk = sessionIds.slice(i, i + 400);
        const marks = chunk.map(() => '?').join(',');
        for (const row of db.prepare(`SELECT seq, data FROM usage_records WHERE json_extract(data, '$.sessionId') IN (${marks}) AND at >= ? ORDER BY seq`).iterate(...chunk, since)) out.push([row.seq, JSON.parse(row.data)]);
      }
      return out.sort((a, b) => a[0] - b[0]).map(([, record]) => record);
    },
    count() { return Number(prepared(db, 'SELECT COUNT(*) AS n FROM usage_records').get().n); },
    since() { return meta('since'); },
  };
}

// ---- スレッドの状態（channels/threads.json の後継）。1 スレッド 1 行 -----------------------------------
// スレッドの状態は、bot のターンのたびにトークンの足し算などで書き換わり、スレッドの数だけ増える。全体を書き直さない
function hasTable(db, name) {
  return Boolean(prepared(db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

export function threadTable(db, { ensure = true } = {}) {
  if (ensure) ensureLateTables(db);
  const exists = () => ensure || hasTable(db, 'channel_threads');
  return {
    /** { [thread_key]: ThreadState }。作った順は問わない */
    loadAll() {
      const out = {};
      if (!exists()) return out;
      for (const row of prepared(db, 'SELECT thread_key, data FROM channel_threads').iterate()) out[row.thread_key] = JSON.parse(row.data);
      return out;
    },
    put(key, channelId, json) {
      prepared(db, 'INSERT INTO channel_threads (thread_key, channel_id, data) VALUES (?, ?, ?) ON CONFLICT (thread_key) DO UPDATE SET channel_id = excluded.channel_id, data = excluded.data').run(key, channelId, json);
    },
    removeChannel(channelId) {
      return Number(prepared(db, 'DELETE FROM channel_threads WHERE channel_id = ?').run(channelId).changes);
    },
  };
}

// ---- 夜の整理の進み（memory/learn-state.json の後継）。会話・チャンネルごとのカーソルを 1 件 1 行 ---------------
// kind: 'cursor.sessions'・'cursor.posts'・'cursor.postOffsets' など（id は会話・チャンネルの id）、'meta'（lastRunAt）
export function memoryStateTable(db) {
  ensureLateTables(db);
  return {
    loadAll() {
      const out = {};
      for (const row of prepared(db, 'SELECT kind, id, value FROM memory_state').iterate()) (out[row.kind] ??= {})[row.id] = JSON.parse(row.value);
      return out;
    },
    /** 1 行の値（無ければ undefined）。bot の頭の中の状態など、1 体 1 行で毎回読むもの（loadAll は全部を読むので使わない） */
    get(kind, id) {
      const row = prepared(db, 'SELECT value FROM memory_state WHERE kind = ? AND id = ?').get(kind, id);
      return row ? JSON.parse(row.value) : undefined;
    },
    /** kind の全行（{ [id]: 値 }）。id の前方一致で絞れる */
    ofKind(kind, idPrefix = '') {
      const out = {};
      for (const row of prepared(db, 'SELECT id, value FROM memory_state WHERE kind = ? AND id >= ? AND id < ?').iterate(kind, idPrefix, `${idPrefix}￿`)) out[row.id] = JSON.parse(row.value);
      return out;
    },
    /** changes: [[kind, id, value]]。value が undefined なら行を消す。1 つのトランザクションで書く */
    save(changes) {
      if (!changes.length) return;
      transaction(db, () => {
        for (const [kind, id, value] of changes) {
          if (value === undefined) prepared(db, 'DELETE FROM memory_state WHERE kind = ? AND id = ?').run(kind, id);
          else prepared(db, 'INSERT INTO memory_state (kind, id, value) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET value = excluded.value').run(kind, id, jsonOf(value));
        }
      });
    },
  };
}

// ---- bot の頭の中（思考の流れ・気がかり）。思考の流れは心拍ごとに 1 行、気がかりは 1 件 1 行 ----------------
// 思考の流れ brain_stream: 書くのは追記だけ（読むのは bot ごとの末尾と画面の一覧）。bot ごとに古い行を落とす（prune）ので、件数が際限なく増えない。
// 気がかり brain_loops: (bot_id, id) の 1 行。開いているものは 1 体 12 件までに抑える（core/brain/store.mjs）。
export function brainTable(db) {
  ensureLateTables(db);
  const streamRow = (row) => ({ seq: row.seq, botId: row.bot_id, at: row.at, kind: row.kind, ...JSON.parse(row.data) });
  const loopRow = (row) => ({ botId: row.bot_id, id: row.id, status: row.status, updatedAt: row.updated_at, ...JSON.parse(row.data) });
  return {
    /** 1 行足す。足した行の seq を返す */
    append(botId, at, kind, data) {
      const info = prepared(db, 'INSERT INTO brain_stream (bot_id, at, kind, data) VALUES (?, ?, ?, ?)').run(botId, at, kind, jsonOf(data));
      return Number(info.lastInsertRowid);
    },
    /** 新しい順に limit 件（before は seq。それより古い分）。画面の一覧 */
    list(botId, { before = null, limit = 60 } = {}) {
      const rows = before == null
        ? prepared(db, 'SELECT seq, bot_id, at, kind, data FROM brain_stream WHERE bot_id = ? ORDER BY seq DESC LIMIT ?').all(botId, limit)
        : prepared(db, 'SELECT seq, bot_id, at, kind, data FROM brain_stream WHERE bot_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(botId, before, limit);
      return rows.map(streamRow);
    },
    /** 末尾の limit 件（古い順）。束に入れる分 */
    tail(botId, limit) {
      return prepared(db, 'SELECT seq, bot_id, at, kind, data FROM brain_stream WHERE bot_id = ? ORDER BY seq DESC LIMIT ?').all(botId, limit).reverse().map(streamRow);
    },
    /** at が since 以後の行（古い順）。朝に独り言の写りを突き合わせる材料 */
    since(botId, since, limit = 2000) {
      return prepared(db, 'SELECT seq, bot_id, at, kind, data FROM brain_stream WHERE bot_id = ? AND at >= ? ORDER BY seq LIMIT ?').all(botId, since, limit).map(streamRow);
    },
    count(botId) { return Number(prepared(db, 'SELECT COUNT(*) AS n FROM brain_stream WHERE bot_id = ?').get(botId).n); },
    /** at が olderThan より前の行と、新しい keep 件より後ろの行を消す。消した件数を返す */
    prune(botId, olderThan, keep) {
      const cut = prepared(db, 'SELECT seq FROM brain_stream WHERE bot_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?').get(botId, Math.max(0, keep - 1));
      let removed = Number(prepared(db, 'DELETE FROM brain_stream WHERE bot_id = ? AND at < ?').run(botId, olderThan).changes);
      if (cut) removed += Number(prepared(db, 'DELETE FROM brain_stream WHERE bot_id = ? AND seq < ?').run(botId, cut.seq).changes);
      return removed;
    },
    clearStream(botId) { return Number(prepared(db, 'DELETE FROM brain_stream WHERE bot_id = ?').run(botId).changes); },
    legacyLoops() { return prepared(db, 'SELECT * FROM brain_loops ORDER BY updated_at, bot_id, id').all().map(loopRow); },
    loops(botId, status = null) {
      const rows = status
        ? prepared(db, 'SELECT bot_id, id, status, updated_at, data FROM brain_loops WHERE bot_id = ? AND status = ? ORDER BY updated_at').all(botId, status)
        : prepared(db, 'SELECT bot_id, id, status, updated_at, data FROM brain_loops WHERE bot_id = ? ORDER BY updated_at').all(botId);
      return rows.map(loopRow);
    },
    loop(botId, id) {
      const row = prepared(db, 'SELECT bot_id, id, status, updated_at, data FROM brain_loops WHERE bot_id = ? AND id = ?').get(botId, id);
      return row ? loopRow(row) : null;
    },
    putLoop(botId, id, status, updatedAt, data) {
      prepared(db, 'INSERT INTO brain_loops (bot_id, id, status, updated_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT (bot_id, id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data = excluded.data').run(botId, id, status, updatedAt, jsonOf(data));
    },
    /** 手放した・解決した気がかりのうち、updated_at が olderThan より前のものを消す */
    pruneLoops(botId, olderThan) {
      return Number(prepared(db, "DELETE FROM brain_loops WHERE bot_id = ? AND status != 'open' AND updated_at < ?").run(botId, olderThan).changes);
    },
    clearLoops(botId) { return Number(prepared(db, 'DELETE FROM brain_loops WHERE bot_id = ?').run(botId).changes); },
    transaction: (fn) => transaction(db, fn),
  };
}

// ---- bot の予約（自分で予約した時刻に起きる）。1 件 1 行。待っているものは 1 体 20 件まで、終わったものは 7 日で消す（core/brain/wakes.mjs） ----
export function wakeTable(db) {
  ensureLateTables(db);
  const row = (r) => ({ ...JSON.parse(r.data), id: r.id, botId: r.bot_id, status: r.status, at: r.at });
  return {
    legacyWakes() { return prepared(db, 'SELECT * FROM brain_wakes ORDER BY at, id').all().map(row); },
    get(id) { const r = prepared(db, 'SELECT id, bot_id, status, at, data FROM brain_wakes WHERE id = ?').get(id); return r ? row(r) : null; },
    put(id, botId, status, at, data) {
      prepared(db, 'INSERT INTO brain_wakes (id, bot_id, status, at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET status = excluded.status, at = excluded.at, data = excluded.data').run(id, botId, status, at, jsonOf(data));
    },
    /** bot の予約（時刻の順）。status を渡せばそれだけ */
    list(botId, status = null) {
      const rows = status
        ? prepared(db, 'SELECT id, bot_id, status, at, data FROM brain_wakes WHERE bot_id = ? AND status = ? ORDER BY at').all(botId, status)
        : prepared(db, 'SELECT id, bot_id, status, at, data FROM brain_wakes WHERE bot_id = ? ORDER BY at').all(botId);
      return rows.map(row);
    },
    /** 時刻が until 以前の、待っている予約（全 bot。時刻の順） */
    due(until) { return prepared(db, "SELECT id, bot_id, status, at, data FROM brain_wakes WHERE status = 'pending' AND at <= ? ORDER BY at").all(until).map(row); },
    countPending(botId) { return Number(prepared(db, "SELECT COUNT(*) AS n FROM brain_wakes WHERE bot_id = ? AND status = 'pending'").get(botId).n); },
    /** 終わった予約（待っていないもの）のうち、時刻が olderThan より前のものを消す */
    prune(olderThan) { return Number(prepared(db, "DELETE FROM brain_wakes WHERE status != 'pending' AND at < ?").run(olderThan).changes); },
    clear(botId) { return Number(prepared(db, 'DELETE FROM brain_wakes WHERE bot_id = ?').run(botId).changes); },
    transaction: (fn) => transaction(db, fn),
  };
}

// ---- 会話の索引（conversations.json の後継）。1 会話 1 行（本文は conversations/<id>.json。core/conversation-file.mjs） ----
export function conversationTable(db) {
  return {
    /** 作った順の [[id, JSON の文字列]]。変わった会話だけを書くための比べ元に、文字列のまま渡す */
    loadRows() { return prepared(db, 'SELECT id, data FROM conversations ORDER BY seq').all().map(row => [row.id, row.data]); },
    loadAll() {
      const out = {};
      for (const [id, json] of this.loadRows()) out[id] = JSON.parse(json);
      return out;
    },
    save(upserts, removals = []) {
      transaction(db, () => {
        for (const [id, json] of upserts) prepared(db, 'INSERT INTO conversations (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data').run(id, json);
        for (const id of removals) prepared(db, 'DELETE FROM conversations WHERE id = ?').run(id);
      });
    },
  };
}

// ---- 消した会話のネイティブの id。1 つのネイティブの会話 1 行 ------------------------------------
// 送った会話を消しても、ネイティブの会話（Claude の transcript・Codex の rollout など）は残す。残ったものが一覧に
// ネイティブだけの行として戻ってこないよう、消した会話が持っていたネイティブの id を覚えて一覧から隠す（core/conversations.mjs の wrapBackend）
export function deletedNativeTable(db) {
  ensureLateTables(db);
  return {
    /** [[backend, nativeId]] */
    loadAll() { return prepared(db, 'SELECT backend, native_id FROM deleted_natives').all().map(row => [row.backend, row.native_id]); },
    /** rows: [[backend, nativeId]]。1 つのトランザクションで書く */
    add(rows, sessionId, at = Date.now()) {
      transaction(db, () => {
        for (const [backend, nativeId] of rows) prepared(db, 'INSERT OR IGNORE INTO deleted_natives (backend, native_id, session_id, at) VALUES (?, ?, ?, ?)').run(backend, nativeId, sessionId, at);
      });
    },
  };
}

// ---- 通知の一覧（受信箱）。1 件 1 行。件数・日数の上限は core/notifications.mjs（NOTIFICATION_MAX・NOTIFICATION_KEEP_MS） ----
// 欠けても失った記録は無い（飛び先の会話・投稿の側が正本）ので後から足す表（LATE_TABLES_SQL）。形式番号は上げない
const NOTIFICATION_COLUMNS = 'seq, id, dedupe_key, kind, at, session_id, channel_id, read_at, resolved_at, data';
/** 続いている状態の行の dedupe_key の頭（core/notifications.mjs の standing） */
export const STANDING_PREFIX = 'standing:';
/** ToDo の人の返事待ちの行の dedupe_key の頭（core/notification-sources.mjs の todoWaits。ToDo の表が正本で、再起動で消えない） */
export const TODO_WAIT_PREFIX = 'todo:';
const notificationRow = (r) => ({ seq: Number(r.seq), id: r.id, dedupeKey: r.dedupe_key, kind: r.kind, at: r.at, sessionId: r.session_id, channelId: r.channel_id, readAt: r.read_at, resolvedAt: r.resolved_at, data: JSON.parse(r.data) });
// ---- 入力欄の書きかけ（スレッドの欄）。持ち主（スレッド）ごとに 1 行。ほかの端末でも続きを書ける ----
export function draftTable(db) {
  ensureLateTables(db);
  return {
    get(key) { const row = prepared(db, 'SELECT data, at FROM drafts WHERE owner_key = ?').get(key); return row ? { ...JSON.parse(row.data), at: row.at } : null; },
    put(key, data, at) { prepared(db, 'INSERT INTO drafts (owner_key, data, at) VALUES (?, ?, ?) ON CONFLICT(owner_key) DO UPDATE SET data = excluded.data, at = excluded.at').run(key, jsonOf(data), at); },
    remove(key) { prepared(db, 'DELETE FROM drafts WHERE owner_key = ?').run(key); },
    removePrefix(prefix) {
      prepared(db, 'DELETE FROM drafts WHERE substr(owner_key, 1, length(?)) = ?').run(prefix, prefix);
    },
  };
}

// ---- 会話の ToDo。1 項目 1 行。並び・依存・循環の検査は core/todos.mjs ----
const parseJson = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const todoRow = r => ({ id: r.id, text: r.text, status: r.status, order: r.ord, after: parseJson(r.after, []), links: parseJson(r.links, []),
  external: r.external ? parseJson(r.external, null) : null, by: r.created_by ? parseJson(r.created_by, null) : null,
  updatedBy: r.updated_by ? parseJson(r.updated_by, null) : null, createdAt: r.created_at, updatedAt: r.updated_at });
export function todoTable(db) {
  ensureLateTables(db);
  return {
    lists() { return prepared(db, 'SELECT id, name FROM todo_lists ORDER BY name COLLATE NOCASE, id').all(); },
    listName(id) { return prepared(db, 'SELECT name FROM todo_lists WHERE id = ?').get(id)?.name; },
    createList(id, name) { prepared(db, 'INSERT INTO todo_lists (id, name) VALUES (?, ?)').run(id, name); },
    concernSession(botId, channelId) {
      const rows = prepared(db, `SELECT session_id FROM session_fields WHERE field = 'bot'
        AND json_extract(value, '$.botId') = ? AND json_extract(value, '$.channelId') = ?
        AND json_extract(value, '$.threadId') IS NULL AND json_extract(value, '$.kind') IN ('thread', 'dm') LIMIT 2`)
        .all(botId, channelId);
      return rows.length === 1 ? rows[0].session_id : null;
    },
    followUps(type, botId = null) {
      const rows = botId == null
        ? prepared(db, "SELECT * FROM todos WHERE json_extract(external, '$.followUp.type') = ?").all(type)
        : prepared(db, "SELECT * FROM todos WHERE json_extract(external, '$.followUp.type') = ? AND json_extract(external, '$.followUp.botId') = ?").all(type, botId);
      return rows.map(r => ({ ...todoRow(r), scope: { kind: r.scope_kind, id: r.scope_id } }));
    },
    /** 人の返事待ち（external.humanWaiting。委譲の承認待ちは含まない）で、返事待ちにした時刻（humanWaitingAt）を持ち、まだ終わっていない項目を、持ち主をまたいで */
    humanWaiting() {
      return prepared(db, "SELECT * FROM todos WHERE json_extract(external, '$.humanWaiting') = 1 AND json_extract(external, '$.humanWaitingAt') IS NOT NULL AND status != 'done' ORDER BY scope_kind, scope_id, ord, created_at")
        .all().map(r => ({ ...todoRow(r), scope: { kind: r.scope_kind, id: r.scope_id } }));
    },
    /** 持ち主の 1 項目（無ければ null） */
    item(kind, id, itemId) {
      const r = prepared(db, 'SELECT * FROM todos WHERE id = ? AND scope_kind = ? AND scope_id = ?').get(itemId, kind, id);
      return r ? todoRow(r) : null;
    },
    /** 返事待ちにした時刻（external.humanWaitingAt）だけを書く。版・更新時刻は変えない（core/todos.mjs の adoptWait） */
    setWaitingSince(itemId, at) {
      prepared(db, "UPDATE todos SET external = json_set(COALESCE(external, '{}'), '$.humanWaitingAt', ?) WHERE id = ?").run(at, itemId);
    },
    /** 会話の bot の脇の記録（session_fields の 'bot'）。無ければ null（core/bots/todo-scope.mjs の持ち主の判定に使う） */
    botOf(sessionId) {
      const row = prepared(db, "SELECT value FROM session_fields WHERE session_id = ? AND field = 'bot'").get(sessionId);
      return row ? parseJson(row.value, null) : null;
    },
    /** 同じ bot・スレッドの会話の sessionId（変更を配る先。ルーティンが立てたスレッドの会話も同じ）。消えた会話の行は session_fields ごと消えているので入らない */
    threadSessions(botId, threadId) {
      return prepared(db, `SELECT session_id FROM session_fields WHERE field = 'bot'
        AND json_extract(value, '$.kind') IN ('thread', 'routine') AND json_extract(value, '$.botId') = ? AND json_extract(value, '$.threadId') = ?
        ORDER BY session_id`).all(botId, threadId).map(r => r.session_id);
    },
    /** 持ち主の項目を並び順に */
    list(kind, id) { return prepared(db, 'SELECT * FROM todos WHERE scope_kind = ? AND scope_id = ? ORDER BY ord, created_at').all(kind, id).map(todoRow); },
    removeScope(kind, id) {
      transaction(db, () => {
        prepared(db, 'DELETE FROM todos WHERE scope_kind = ? AND scope_id = ?').run(kind, id);
        prepared(db, 'DELETE FROM todo_scopes WHERE scope_kind = ? AND scope_id = ?').run(kind, id);
      });
    },
    /** bot の持ち主と、その bot のスレッドの持ち主（`${botId}:${threadId}`）をまとめて消す。会話の持ち主は触らない */
    removeBot(botId) {
      const prefix = `${botId}:`;
      transaction(db, () => {
        for (const table of ['todos', 'todo_scopes']) {
          prepared(db, `DELETE FROM ${table} WHERE (scope_kind = 'bot' AND scope_id = ?) OR (scope_kind = 'thread' AND substr(scope_id, 1, length(?)) = ?)`).run(botId, prefix, prefix);
        }
      });
    },
    /**
     * 委譲（taskId）を結んだ項目の持ち主と external（[{ scope: { kind, id }, external }]）。thread の一覧も含む（会話ごとではない）。
     * 委譲が動くたびに読むので、項目の全部の列や持ち主ごとの並びは読まない（core/todos.mjs の syncTasks が、写しが古い持ち主だけ読み直す）
     */
    linkedItems() {
      return prepared(db, "SELECT scope_kind, scope_id, external FROM todos WHERE json_extract(external, '$.taskId') IS NOT NULL").all()
        .map(r => ({ scope: { kind: r.scope_kind, id: r.scope_id }, external: parseJson(r.external, null) }));
    },
    rev(kind, id) { return Number(prepared(db, 'SELECT rev FROM todo_scopes WHERE scope_kind = ? AND scope_id = ?').get(kind, id)?.rev ?? 0); },
    /** 持ち主の項目をまとめて書き替え、版を 1 つ上げる（1 つのトランザクション）。新しい版を返す */
    replace(kind, id, items, removed = []) {
      return transaction(db, () => {
        for (const gone of removed) prepared(db, 'DELETE FROM todos WHERE id = ? AND scope_kind = ? AND scope_id = ?').run(gone, kind, id);
        for (const t of items) {
          prepared(db, `INSERT INTO todos (id, scope_kind, scope_id, text, status, ord, after, links, external, created_by, created_at, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text, status = excluded.status, ord = excluded.ord,
            after = excluded.after, links = excluded.links, external = excluded.external, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
            .run(t.id, kind, id, t.text, t.status, t.order, jsonOf(t.after ?? []), jsonOf(t.links ?? []), t.external ? jsonOf(t.external) : null,
              t.by ? jsonOf(t.by) : null, t.createdAt ?? null, t.updatedBy ? jsonOf(t.updatedBy) : null, t.updatedAt ?? null);
        }
        const rev = this.rev(kind, id) + 1;
        prepared(db, 'INSERT INTO todo_scopes (scope_kind, scope_id, rev) VALUES (?, ?, ?) ON CONFLICT(scope_kind, scope_id) DO UPDATE SET rev = excluded.rev').run(kind, id, rev);
        return rev;
      });
    },
  };
}

export function notificationTable(db) {
  ensureLateTables(db);
  /** kinds が空なら全部。['a','b'] → "AND kind IN (?,?)" */
  const kindClause = (kinds) => (kinds?.length ? ` AND kind IN (${kinds.map(() => '?').join(',')})` : '');
  // 検索語（空白で分けた各語）。画面に出る文字列（題・チャンネル名・スレッド名・相手の名前）のどれかに、全部の語が入る行だけ。投稿の本文は読まない
  const SEARCH_FIELDS = ['title', 'channelName', 'threadTitle', 'actor.name'];
  const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
  const textClause = (terms) => {
    if (!terms?.length) return { sql: '', args: [] };
    const one = `(${SEARCH_FIELDS.map((f) => `COALESCE(json_extract(data, '$.${f}'), '') LIKE ? ESCAPE '\\'`).join(' OR ')})`;
    return { sql: terms.map(() => ` AND ${one}`).join(''), args: terms.flatMap((t) => SEARCH_FIELDS.map(() => `%${likeEscape(t)}%`)) };
  };
  // 受け手（第 2 段 A4）。null = ホストのオーナー: ほかの人宛ての @ の行・通話の始まりの行（kind 'mention'・'call' で data.recipientUid がある行）を除く。
  // uid = その人宛ての行だけ。オーナーの行の並び・数・既読は、人宛ての行が無い間は今までと同じ
  const recipientClause = (uid) => (uid
    ? { sql: " AND json_extract(data, '$.recipientUid') = ?", args: [uid] }
    : { sql: " AND NOT (kind IN ('mention', 'call') AND json_extract(data, '$.recipientUid') IS NOT NULL)", args: [] });
  return {
    /** 入れる。dedupe_key が既にあれば入れずに false（同じ出来事を二重に載せない） */
    insert({ id, dedupeKey, kind, at, sessionId = null, channelId = null, readAt = null, data }) {
      const r = prepared(db, 'INSERT OR IGNORE INTO notifications (id, dedupe_key, kind, at, session_id, channel_id, read_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, dedupeKey, kind, at, sessionId, channelId, readAt, jsonOf(data));
      return Number(r.changes) > 0;
    },
    /** 載せた順の逆（新しいものが先）。before は seq（それより前だけ）。kinds で種類を絞る */
    list({ kinds = null, before = null, limit = 50, recipientUid = null, unread = false, terms = null } = {}) {
      const to = recipientClause(recipientUid);
      const text = textClause(terms);
      const sql = `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE 1 = 1${kindClause(kinds)}${to.sql}${unread ? ' AND read_at IS NULL' : ''}${text.sql}${before ? ' AND seq < ?' : ''} ORDER BY seq DESC LIMIT ?`;
      return db.prepare(sql).all(...(kinds ?? []), ...to.args, ...text.args, ...(before ? [before] : []), limit).map(notificationRow);
    },
    get(id) { const r = prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE id = ?`).get(id); return r ? notificationRow(r) : null; },
    byDedupeKey(key) { const r = prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE dedupe_key = ?`).get(key); return r ? notificationRow(r) : null; },
    /** dedupe_key が prefix で始まる行（古い順）。接続先のログイン切れの行を探すのに使う */
    byKeyPrefix(prefix) { return prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE substr(dedupe_key, 1, length(?)) = ? ORDER BY seq`).all(prefix, prefix).map(notificationRow); },
    /** { total, unread, waiting }。waiting は既読かどうかに関係なく、まだ決着していないあなた待ち */
    counts(recipientUid = null) {
      const to = recipientClause(recipientUid);
      const r = prepared(db, `SELECT COUNT(*) AS total, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread, SUM(CASE WHEN kind = 'wait' AND resolved_at IS NULL THEN 1 ELSE 0 END) AS waiting FROM notifications WHERE 1 = 1${to.sql}`).get(...to.args);
      return { total: Number(r.total ?? 0), unread: Number(r.unread ?? 0), waiting: Number(r.waiting ?? 0) };
    },
    /** 既読にする。変えた件数を返す（巻き戻さない: 既に既読の行は触らない） */
    markIds(ids, at) {
      let n = 0;
      for (const id of ids) n += Number(prepared(db, 'UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL').run(at, id).changes);
      return n;
    },
    markAll(at, recipientUid = null) {
      const to = recipientClause(recipientUid);
      return Number(prepared(db, `UPDATE notifications SET read_at = ? WHERE read_at IS NULL${to.sql}`).run(at, ...to.args).changes);
    },
    /** 会話の通知を、upTo までの分だけ既読にする（会話の既読 readAt と同じ向き） */
    markSession(sessionId, upTo, at, kinds = null) {
      return Number(db.prepare(`UPDATE notifications SET read_at = ? WHERE session_id = ? AND read_at IS NULL AND at <= ?${kindClause(kinds)}`).run(at, sessionId, upTo, ...(kinds ?? [])).changes);
    },
    markChannel(channelId, upTo, at, threadId, recipientUid = null) {
      const scope = threadId
        ? "json_extract(data, '$.threadId') = ?"
        : "(json_extract(data, '$.threadId') IS NULL OR (kind = 'mention' AND json_extract(data, '$.postId') = json_extract(data, '$.threadId')))";
      const to = recipientClause(recipientUid);
      return Number(prepared(db, `UPDATE notifications SET read_at = ? WHERE channel_id = ? AND read_at IS NULL AND at <= ? AND ${scope}${to.sql}`)
        .run(at, channelId, upTo, ...(threadId ? [threadId] : []), ...to.args).changes);
    },
    /** あなた待ちを決着させる（決着した行は既読にもする）。変えたら true */
    resolve(dedupeKey, at, outcome, extra = {}) {
      const row = prepared(db, "SELECT id, data FROM notifications WHERE dedupe_key = ? AND kind = 'wait' AND resolved_at IS NULL").get(dedupeKey);
      if (!row) return false;
      prepared(db, 'UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?), data = ? WHERE id = ?').run(at, at, jsonOf({ ...JSON.parse(row.data), ...extra, outcome }), row.id);
      return true;
    },
    /** 決着済みのあなた待ちを、同じ行のまま未決着へ戻す（再起動後にリモート中継の承認を作り直すとき）。戻したら true */
    reopen(dedupeKey) {
      const row = prepared(db, "SELECT id, resolved_at, data FROM notifications WHERE dedupe_key = ? AND kind = 'wait'").get(dedupeKey);
      if (!row || row.resolved_at == null) return false;
      const data = JSON.parse(row.data);
      delete data.outcome;
      delete data.answeredBy;
      prepared(db, 'UPDATE notifications SET resolved_at = NULL, data = ? WHERE id = ?').run(jsonOf(data), row.id);
      return true;
    },
    /**
     * 決着していないあなた待ちを全部決着させる（起動時。承認はメモリにしか無く、再起動で消える）。except の dedupeKey の行は残す（付け直すターンの承認）。
     * 続いている状態の行（dedupe_key が standing: で始まる。手元のファイルが正本で、再起動で消えない）と、ToDo の返事待ちの行（todo: で始まる）も残す
     */
    resolveAllWaiting(at, outcome, except = null) {
      const rows = prepared(db, "SELECT id, dedupe_key, data FROM notifications WHERE kind = 'wait' AND resolved_at IS NULL").all()
        .filter(row => !except?.has(row.dedupe_key) && !row.dedupe_key.startsWith(STANDING_PREFIX) && !row.dedupe_key.startsWith(TODO_WAIT_PREFIX));
      for (const row of rows) prepared(db, 'UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?), data = ? WHERE id = ?').run(at, at, jsonOf({ ...JSON.parse(row.data), outcome }), row.id);
      return rows.length;
    },
    /** 決着していないあなた待ちの全部（新しいものが先）。受け手の絞り込みは counts と同じ（数と中身が食い違わない） */
    openWaits(recipientUid = null) {
      const to = recipientClause(recipientUid);
      return prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE kind = 'wait' AND resolved_at IS NULL${to.sql} ORDER BY at DESC, seq DESC`)
        .all(...to.args).map(notificationRow);
    },
    /** 決着していないあなた待ちのうち、dedupe_key が prefix で始まる行 */
    openWaitsByKeyPrefix(prefix) {
      return prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE kind = 'wait' AND resolved_at IS NULL AND substr(dedupe_key, 1, length(?)) = ? ORDER BY seq`)
        .all(prefix, prefix).map(notificationRow);
    },
    removeSession(sessionId) { return Number(prepared(db, 'DELETE FROM notifications WHERE session_id = ?').run(sessionId).changes); },
    removeKey(dedupeKey) { return Number(prepared(db, 'DELETE FROM notifications WHERE dedupe_key = ?').run(dedupeKey).changes); },
    removeChannel(channelId) { return Number(prepared(db, 'DELETE FROM notifications WHERE channel_id = ?').run(channelId).changes); },
    /** dedupe_key が prefix で始まる行を消す（except の key は残す）。消した件数を返す */
    removeByKeyPrefix(prefix, except = null) {
      return Number(prepared(db, 'DELETE FROM notifications WHERE substr(dedupe_key, 1, length(?)) = ? AND dedupe_key IS NOT ?').run(prefix, prefix, except).changes);
    },
    /** 行の data を差し替える（既読・決着は触らない）。変えたら true */
    updateData(dedupeKey, data) {
      return Number(prepared(db, 'UPDATE notifications SET data = ? WHERE dedupe_key = ?').run(jsonOf(data), dedupeKey).changes) > 0;
    },
    /** 同じスレッドの未読の返信（data.reply のある完了）の行。新しいものが先 */
    unreadReplies(channelId, threadId) {
      return prepared(db, `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE kind = 'done' AND channel_id = ? AND read_at IS NULL
        AND json_extract(data, '$.reply') = 1 AND (json_extract(data, '$.threadId') = ? OR (json_extract(data, '$.threadId') IS NULL AND ? IS NULL)) ORDER BY seq DESC`).all(channelId, threadId, threadId).map(notificationRow);
    },
    /** 返信の行を新しい出来事の中身へ書き替え、並びの先頭へ移す（id は保つ）。変えたら true */
    refresh(id, { dedupeKey, at, sessionId, channelId, readAt, data }) {
      return transaction(db, () => {
        const seq = Number(prepared(db, 'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM notifications').get().seq);
        return Number(prepared(db, `UPDATE notifications SET seq = ?, dedupe_key = ?, at = ?, session_id = ?, channel_id = ?, read_at = ?, data = ? WHERE id = ?`)
          .run(seq, dedupeKey, at, sessionId, channelId, readAt, jsonOf(data), id).changes) > 0;
      });
    },
    /** id の行を消す。消した件数を返す */
    removeId(id) { return Number(prepared(db, 'DELETE FROM notifications WHERE id = ?').run(id).changes); },
    /** 未解決の待ちは残し、ほかの行の cutoff より前と max 件を超えた分を捨てる（古い順）。捨てた件数を返す */
    prune(cutoff, max) {
      let n = Number(prepared(db, "DELETE FROM notifications WHERE at < ? AND NOT (kind = 'wait' AND resolved_at IS NULL)").run(cutoff).changes);
      const excess = Number(prepared(db, "SELECT COUNT(*) AS n FROM notifications WHERE NOT (kind = 'wait' AND resolved_at IS NULL)").get().n) - max;
      if (excess > 0) n += Number(prepared(db, "DELETE FROM notifications WHERE seq IN (SELECT seq FROM notifications WHERE NOT (kind = 'wait' AND resolved_at IS NULL) ORDER BY at ASC, seq ASC LIMIT ?)").run(excess).changes);
      return n;
    },
    transaction: (fn) => transaction(db, fn),
  };
}

// ---- 外部 MCP のツール一覧の写し（遅延起動で広告する。core/mcp-ledger.mjs）-------------------------------
// 欠けても失った記録は無い（起きたら一覧を取り直す）ので後から足す表。件数の上限は呼び出し側（MCP_CACHE_LIMIT）
export function mcpToolCacheTable(db, { limit = 128 } = {}) {
  ensureLateTables(db);
  return {
    get(key) {
      const row = prepared(db, 'SELECT snapshot FROM mcp_tool_cache WHERE key = ?').get(key);
      return row ? JSON.parse(row.snapshot) : undefined;
    },
    put(key, serverId, snapshot, at = Date.now()) {
      prepared(db, 'INSERT INTO mcp_tool_cache (key, server_id, snapshot, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET server_id = excluded.server_id, snapshot = excluded.snapshot, updated_at = excluded.updated_at')
        .run(key, serverId, jsonOf(snapshot), at);
      prepared(db, 'DELETE FROM mcp_tool_cache WHERE key NOT IN (SELECT key FROM mcp_tool_cache ORDER BY updated_at DESC, key DESC LIMIT ?)').run(limit);
    },
    delete(key) { prepared(db, 'DELETE FROM mcp_tool_cache WHERE key = ?').run(key); },
    /** keys に無い serverIds の分を消す（定義の変更で別キーになった古い行）。消した件数を返す */
    prune(serverIds, keys) {
      let n = 0;
      for (const id of serverIds) {
        for (const row of prepared(db, 'SELECT key FROM mcp_tool_cache WHERE server_id = ?').iterate(id)) {
          if (!keys.has(row.key)) n += Number(prepared(db, 'DELETE FROM mcp_tool_cache WHERE key = ?').run(row.key).changes);
        }
      }
      return n;
    },
    count() { return Number(prepared(db, 'SELECT COUNT(*) AS n FROM mcp_tool_cache').get().n); },
  };
}

// ---- 起こした外部 MCP のプロセスの台帳（孤児の掃除。core/mcp-ledger.mjs）---------------------------------
// 1 起動 1 行。閉じたものは closed_at、孤児として止めたものは killed_at・reason を残す。行数の上限は呼び出し側（MCP_PROCESS_LIMIT）
export function mcpProcessTable(db, { limit = 256 } = {}) {
  ensureLateTables(db);
  const prune = () => prepared(db, 'DELETE FROM mcp_processes WHERE seq NOT IN (SELECT seq FROM mcp_processes ORDER BY seq DESC LIMIT ?)').run(limit);
  const row = (r) => ({ seq: r.seq, pid: r.pid, parentPid: r.parent_pid, parentStarted: r.parent_started, startedAt: r.started_at, closedAt: r.closed_at, killedAt: r.killed_at, reason: r.reason, command: r.command, cwd: r.cwd, key: r.key });
  return {
    /** 起動を記録する。seq を返す */
    add({ pid, parentPid, parentStarted = null, command = null, cwd = null, key = null, at = Date.now() }) {
      const info = prepared(db, 'INSERT INTO mcp_processes (pid, parent_pid, parent_started, started_at, command, cwd, key) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(pid, parentPid, parentStarted, at, command, cwd, key);
      prune();
      return Number(info.lastInsertRowid);
    },
    /** 閉じたことを記録する（閉じる側は正常な終わり方。孤児の掃除から外れる） */
    close(seq, at = Date.now()) { prepared(db, 'UPDATE mcp_processes SET closed_at = ? WHERE seq = ? AND closed_at IS NULL').run(at, seq); },
    /** 孤児として止めたことを記録する */
    killed(seq, reason, at = Date.now()) { prepared(db, 'UPDATE mcp_processes SET killed_at = ?, reason = ? WHERE seq = ?').run(at, reason ?? null, seq); },
    /** 閉じた・止した記録の無い行（掃除の対象） */
    unclosed() { return prepared(db, 'SELECT * FROM mcp_processes WHERE closed_at IS NULL AND killed_at IS NULL').all().map(row); },
    /** 全行（作った順。テスト・調査用） */
    rows() { return prepared(db, 'SELECT * FROM mcp_processes ORDER BY seq').all().map(row); },
  };
}

// ---- 人ごとの既読（ホストのオーナー以外。第 2 段 A3。core/channels/reads-by.mjs）------------------
// オーナーの既読は今までどおり channels/index.json の reads と channel_threads.read_at。ここはほかの人の分だけ。
// 欠けても失った記録は無い（無ければ招かれた時から読む）ので後から足す表。形式番号は上げない。既読は進める向きにだけ動く
export function personReadTable(db, { ensure = true } = {}) {
  if (ensure) ensureLateTables(db);
  const hasChannel = () => ensure || hasTable(db, 'channel_reads_by');
  const hasThread = () => ensure || hasTable(db, 'channel_thread_reads_by');
  return {
    channel(uid, channelId) {
      if (!hasChannel()) return null;
      const r = prepared(db, 'SELECT read_at, mention_at FROM channel_reads_by WHERE uid = ? AND channel_id = ?').get(uid, channelId);
      return r ? { readAt: r.read_at, mentionAt: r.mention_at } : null;
    },
    markChannel(uid, channelId, readAt, mentionAt) {
      prepared(db, 'INSERT INTO channel_reads_by (uid, channel_id, read_at, mention_at) VALUES (?, ?, ?, ?) ON CONFLICT (uid, channel_id) DO UPDATE SET read_at = max(read_at, excluded.read_at), mention_at = max(mention_at, excluded.mention_at)')
        .run(uid, channelId, readAt, mentionAt);
    },
    thread(uid, threadKey) {
      if (!hasThread()) return null;
      const r = prepared(db, 'SELECT read_at FROM channel_thread_reads_by WHERE uid = ? AND thread_key = ?').get(uid, threadKey);
      return r ? r.read_at : null;
    },
    markThread(uid, channelId, threadKey, readAt) {
      prepared(db, 'INSERT INTO channel_thread_reads_by (uid, thread_key, channel_id, read_at) VALUES (?, ?, ?, ?) ON CONFLICT (uid, thread_key) DO UPDATE SET read_at = max(read_at, excluded.read_at)')
        .run(uid, threadKey, channelId, readAt);
    },
    /** その人の既読を全部（{ channels: { [channelId]: { readAt, mentionAt } }, threads: { [thread_key]: readAt } }） */
    allOf(uid) {
      const channels = {}, threads = {};
      if (hasChannel()) for (const r of prepared(db, 'SELECT channel_id, read_at, mention_at FROM channel_reads_by WHERE uid = ?').iterate(uid)) channels[r.channel_id] = { readAt: r.read_at, mentionAt: r.mention_at };
      if (hasThread()) for (const r of prepared(db, 'SELECT thread_key, read_at FROM channel_thread_reads_by WHERE uid = ?').iterate(uid)) threads[r.thread_key] = r.read_at;
      return { channels, threads };
    },
    removeChannel(channelId) {
      return Number(prepared(db, 'DELETE FROM channel_reads_by WHERE channel_id = ?').run(channelId).changes)
        + Number(prepared(db, 'DELETE FROM channel_thread_reads_by WHERE channel_id = ?').run(channelId).changes);
    },
  };
}

// ---- 承認・質問のカード（runtime.waiting の控え）------------------------------------
// 続きに要る状態だけを持つ。答えを待つ約束は保持役の子の控え（jsonrpc・claude-control）から作り直す。
// 件数は「答えていないカード」の数だけで、決着すると消える。カードの入力は大きくても切り詰める（core/server.mjs の compactWaitingPayload）。
// 欠けても失った記録は無い（起動で拾えなかったカードは、取り下げとして会話へ届ける）ので後から足す表。形式番号は上げない
// data の requesterUid は承認を呼んだ人（メンバーが始めたターン。第 2 段 A3）。無ければホストのオーナーが呼んだもの。
// 行は決着で消えるので、答えた人（answeredBy）は通知のあなた待ちの行に残す（core/notifications.mjs）
export function waitingCardTable(db, { ensure = true } = {}) {
  if (ensure) ensureLateTables(db);
  const row = r => ({ id: r.id, sessionId: r.session_id, origin: r.origin, toolName: r.tool_name, askedAt: r.asked_at, ...JSON.parse(r.data) });
  return {
    /** 起動で拾う行（出した順） */
    load() { return prepared(db, 'SELECT id, session_id, origin, tool_name, asked_at, data FROM waiting_cards ORDER BY asked_at').all().map(row); },
    /** 1 枚を置く（同じ id は置き換える。付け直しで出し直したカードは、元の askedAt を使う） */
    put(card) {
      const data = jsonOf({ payload: card.payload ?? null, target: card.target ?? '', detached: card.detached === true, outlivesTurn: card.outlivesTurn === true,
        ...(typeof card.requesterUid === 'string' && card.requesterUid ? { requesterUid: card.requesterUid } : {}) });
      prepared(db, 'INSERT INTO waiting_cards (id, session_id, origin, tool_name, asked_at, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET session_id = excluded.session_id, origin = excluded.origin, tool_name = excluded.tool_name, asked_at = excluded.asked_at, data = excluded.data')
        .run(card.id, card.sessionId ?? null, card.origin ?? null, card.toolName ?? null, card.askedAt, data);
    },
    remove(ids) {
      for (const id of ids ?? []) prepared(db, 'DELETE FROM waiting_cards WHERE id = ?').run(id);
    },
    count() { return Number(prepared(db, 'SELECT COUNT(*) AS n FROM waiting_cards').get().n); },
  };
}

// ---- 接続の共有 ---------------------------------------------------------------------------------
// 同じデータ置き場を使う store・usage・agent-tasks・conversations は 1 本の接続を数えて共有する。
// 最後の 1 つが離したら閉じる（Windows では開いたままのファイルがあるとデータ置き場を消せない）。
const open = new Map();   // 解決したディレクトリ -> { db, refs }

export function acquire(dir, prepare = () => {}) {
  assertNotGuarded(dir, 'open');
  const key = path.resolve(dir);
  let slot = open.get(key);
  if (!slot) {
    fs.mkdirSync(key, { recursive: true });
    prepare(key);
    slot = { db: openRaw(dbPath(key)), refs: 0 };
    open.set(key, slot);
  }
  slot.refs++;
  let released = false;
  return {
    db: slot.db,
    release() {
      if (released) return;
      released = true;
      if (--slot.refs > 0) return;
      open.delete(key);
      try { slot.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* 閉じるだけ */ }
      try { slot.db.close(); } catch { /* 閉じるだけ */ }
    },
  };
}

/**
 * この置き場の共有している接続を、持ち主が残っていても閉じる（WAL を本体へ戻してから）。引き継ぎ（無停止の更新 2d）で、データ置き場のロックを放す前に
 * 呼ぶ: 新しいサーバーがロックを取ってすぐ DB を開くので、旧サーバーの接続が（プロセスの終了まで）開いたままだと、閉じかけの WAL に当たって読めないことがある。
 * 閉じた後に acquire すれば開き直す。持ち主の release は何もしない
 */
export function closeAll(dir) {
  const key = path.resolve(dir);
  const slot = open.get(key);
  if (!slot) return false;
  open.delete(key);
  slot.refs = 0;
  try { slot.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* 閉じるだけ */ }
  try { slot.db.close(); } catch { /* 閉じるだけ */ }
  return true;
}

/** この置き場の共有している接続の数（0 なら閉じている。データ置き場を消す前の確認・テスト用） */
export const openCount = dir => open.get(path.resolve(dir))?.refs ?? 0;

/** 読み取り専用で開く（別のプロセスから見る・調査用）。無ければ null */
export function openReadOnly(dir) {
  const file = dbPath(dir);
  if (!fs.existsSync(file)) return null;
  return openRaw(file, { readOnly: true });
}
