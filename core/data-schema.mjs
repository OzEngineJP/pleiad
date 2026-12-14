import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';
import { DB_FILE, acquire, checkDb, createDb, dbPath, openRaw, transaction } from './db.mjs';
import { WORKSPACE_SCHEMA, checkWorkspaceSchema } from './workspace-data/schema.mjs';
import { acquireDataLock } from './data-lock.mjs';
import { assertNotGuarded } from './test-guard.mjs';
import { LEGACY_FILES, migrateSchema1To2, finishSchema1To2, migrateSchema2To3, migrateSchema3To4, migrateSchema4To5, migrateSchema5To6, migrateSchema6To7, migrateSchema7To8, finishMemoryLogMigration, legacyFiles, removeLegacy, writeSchemaFile } from './schema-migration.mjs';

// 2: 件数とともに増える記録は SQLite（pleiad.db）の行。1 は記録ごとの JSON ファイル。
// 形式番号を上げる変更は、バックアップ → 移行 → 突き合わせ → 番号の更新を、ここと同じ形（core/schema-migration.mjs）で足す。
// 3: bot 削除後の閲覧用状態と、行単位で消せる記憶履歴。旧版の起動を拒否する。
// 4: 会話の ToDo（todos・todo_scopes の表）。旧版は ToDo を知らずに会話を消し、ToDo だけが残るので起動を拒否する。
// 5: 手元のページとデータベース、本文、索引、添付の目録。
// 6: 全 bot 共通の記憶の層（user）を無くす。旧版は user の層を前提に動くので起動を拒否する。
// 7: bot のスレッドの ToDo を「bot とスレッド」の持ち主（scopeKind 'thread'）へまとめる。旧版は会話ごとに読み書きするので起動を拒否する。
// 8: ルーティンが立てたスレッドの会話の ToDo も「bot とスレッド」の持ち主（scopeKind 'thread'）へまとめる（人が立てたスレッドと同じ）。旧版は会話ごとに読み書きするので起動を拒否する。
export const DATA_SCHEMA = 8;

const reasonOf = e => String(e?.message ?? e);

/**
 * 前の版がこのデータ置き場を使った跡（今までの利用者か。core/prefs-migrations.mjs の承認モードの始まり）。置き場からの相対パス。
 * どの版もサーバーの最初の起動で、会話の記録の DB（pleiad.db）と形式番号（data-schema.json）を作る。形式番号の前の版は、会話の記録などを
 * JSON（LEGACY_FILES）に書いた。設定を保存していれば prefs.json もある。ロック（pleiad.lock.db）・ログのように、新しい置き場でも
 * この起動が先に作るものは見ない
 */
export const PRIOR_USE_FILES = Object.freeze(['prefs.json', 'data-schema.json', DB_FILE, ...LEGACY_FILES]);

/**
 * 跡が 1 つでもあれば true（同期・読むだけ）。新しい置き場でも ensureDataSchema が DB と形式番号を作り、Devin の移行が prefs.json を作るので、
 * それより前に呼ぶ。無いと言い切れないとき（読めない等）は、ある（今までの利用者。確認のあるモードの側）とする
 */
export function priorUseOf(directory) {
  return PRIOR_USE_FILES.some(name => {
    try { fs.statSync(path.join(directory, name)); return true; }
    catch (e) { return e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR'; }
  });
}

/** 新しく入れた置き場の印（最初の起動が、データの形を作る前に書く）。置き場からの相対パス */
export const FRESH_MARK = 'fresh-install.json';

/**
 * 今までの利用者か（同期。最初の起動の最初に、ensureDataSchema より前に呼ぶ）。
 * 前の版の跡（priorUseOf）だけで決めると、新しく入れた人の最初の起動が途中で落ちたとき、この版が作った DB・形式番号・設定を、
 * 次の起動が前の版の跡と取り違える。そこで、跡が無い置き場では、データの形を作る前に印（FRESH_MARK）を書き、印のある置き場は、
 * ほかのファイルがいくつ増えても新しい人のままにする。印を書けなくても起動は止めない（この起動だけ新しい人として扱う）
 */
export function usedBeforeOf(directory) {
  const mark = path.join(directory, FRESH_MARK);
  try { fs.statSync(mark); return false; }
  catch (e) { if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') return true; }
  if (priorUseOf(directory)) return true;
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(mark, JSON.stringify({ createdAt: new Date().toISOString() }), { flag: 'wx' });
  } catch { /* 書けなくても、この起動は新しい人として進む */ }
  return false;
}

/**
 * 現行形式の置き場の確認。DB が無い・形式番号（user_version）が違う・必要な表が無いなら、空の DB を作らずに止める
 * （作って起動すると、記録が消えたことに気付かずに新しい記録を書き始める）。
 * 前の移行で元の JSON を外し切れなかった（Windows の削除拒否など）なら、写しにあることを確かめてから外し直す。外せなくても止めない
 */
function verifyCurrent(directory, options) {
  const reason = checkDb(dbPath(directory));
  if (reason) throw new Error(t('data.dbInvalid', { reason }));
  try {
    const db = openRaw(dbPath(directory), { readOnly: true });
    try { checkWorkspaceSchema(db); } finally { db.close(); }
    finishMemoryLogMigration(directory, options);
  }
  catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
  const left = legacyFiles(directory);
  if (left.length) removeLegacy(directory, left, options);
  return null;
}

/**
 * 新しい置き場（JSON も DB も無い）だけが、DB を新しく作ってよい。DB だけがあれば、使えるものか確かめる。形式番号は最後
 */
function createFresh(directory) {
  const file = dbPath(directory);
  if (fs.existsSync(file)) {
    const reason = checkDb(file);
    if (reason) throw new Error(t('data.dbInvalid', { reason }));
    const db = openRaw(file);
    try { transaction(db, () => { db.exec(WORKSPACE_SCHEMA); checkWorkspaceSchema(db); }); }
    finally { db.close(); }
  } else {
    try { createDb(file).close(); }
    catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) })); }
  }
  try { writeSchemaFile(directory, DATA_SCHEMA); }
  catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) })); }
}

/**
 * データ置き場の形式を確かめ、古ければ移行する（同期）。書き込みを始める前に呼ぶこと。
 * 読めない・未知（新しい版で作られた）形式・形式 2 なのに DB が使えないなら、データに触れずに投げる。
 * 移行に失敗したときも元のデータは変えない。移行と新規作成の間は、置き場のロックを取る（別のプロセスが同時に触らない）。
 * 戻り値は移行したときの { backup, counts }、何もしなかったときは null。options はテストが失敗を差し込むためのもの
 */
export function ensureDataSchemaSync(directory, options = {}) {
  assertNotGuarded(directory, 'check or migrate');
  const file = path.join(directory, 'data-schema.json');
  let schema;
  try {
    schema = JSON.parse(fs.readFileSync(file, 'utf8')).schema;
    if (!Number.isInteger(schema)) throw new Error('Invalid schema');
  } catch (e) { if (e.code !== 'ENOENT') throw new Error(t('data.schemaUnreadable')); }
  if (schema !== undefined && schema > DATA_SCHEMA) throw new Error(t('data.schemaMismatch'));
  if (schema !== undefined && schema < 1) throw new Error(t('data.schemaMismatch'));
  if (schema === DATA_SCHEMA) return verifyCurrent(directory, options);

  // 形式番号が無い置き場（形式番号を導入する前の版・新しい置き場）と形式 1 は、同じ扱いで移行する
  const unlock = acquireDataLock(directory);
  try {
    if (schema === 2 || schema === 3 || schema === 4 || schema === 5 || schema === 6 || schema === 7) {
      let result;
      try {
        if (schema === 2) result = migrateSchema2To3(directory, options);
        if (schema <= 3) {
          const todos = migrateSchema3To4(directory, options);
          result ??= todos;
        }
        if (schema <= 4) {
          const workspace = migrateSchema4To5(directory, options);
          result ??= workspace;
        }
        if (schema <= 5) {
          const memory = migrateSchema5To6(directory, options);
          result ??= memory;
        }
        if (schema <= 6) {
          const threads = migrateSchema6To7(directory, options);
          result ??= threads;
        }
        const routineThreads = migrateSchema7To8(directory, options);
        result ??= routineThreads;
      } catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
      verifyCurrent(directory, options);
      return result;
    }
    if (!legacyFiles(directory).length) { createFresh(directory); return null; }
    let result;
    try { result = migrateSchema1To2(directory, options); }
    catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
    try { finishSchema1To2(directory, result.present, options); }
    catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
    try { migrateSchema2To3(directory, options); migrateSchema3To4(directory, options); migrateSchema4To5(directory, options); migrateSchema5To6(directory, options); migrateSchema6To7(directory, options); migrateSchema7To8(directory, options); }
    catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
    return { backup: result.backup, counts: result.counts };
  } finally { unlock(); }
}

export async function ensureDataSchema(directory, options) {
  return ensureDataSchemaSync(directory, options);
}

/**
 * データ置き場の DB を開く（接続は同じ置き場で共有。離すときは release()）。置き場のロックを取り（別のプロセスが持っていれば投げる）、
 * 形式を確かめ、古ければ移行してから開くので、どのモジュールが最初に触っても、書き込みの前に済む
 * （移行したことの表示は、起動する core/server.mjs が ensureDataSchema の戻り値で出す）。
 */
export function openData(directory) {
  const unlock = acquireDataLock(directory);
  try {
    const handle = acquire(directory, dir => { ensureDataSchemaSync(dir); });
    return { db: handle.db, release() { handle.release(); unlock(); } };
  } catch (e) { unlock(); throw e; }
}

/** 止まったデータ置き場を、移行も書き込みもせずにそのまま読める形式番号の下限（6→7・7→8 は ToDo の行だけを変える） */
export const READ_ONLY_MIN_SCHEMA = 6;

/**
 * 読み取り専用の形式確認。ロックも移行も書き込みも一切しない。
 * data-schema.json が 6..DATA_SCHEMA なら ok: true。形式不明なら開かない。
 */
export function checkDataSchemaReadOnly(directory, { readFile = null } = {}) {
  assertNotGuarded(directory, 'read');
  const file = path.join(directory, 'data-schema.json');
  let raw = null;
  try {
    raw = readFile ? readFile(file) : fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') {
      if (e?.code === 'UNSAFE_PATH' || e?.code === 'TOO_LARGE') throw e;
      return { ok: false, reason: 'schema_unreadable', supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
    }
  }
  if (raw !== null) {
    let schema;
    try {
      schema = JSON.parse(raw).schema;
      if (!Number.isInteger(schema)) throw new Error('Invalid schema');
    } catch {
      return { ok: false, reason: 'schema_unreadable', supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
    }
    if (schema < READ_ONLY_MIN_SCHEMA) {
      return { ok: false, reason: 'schema_too_old', schema, supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
    }
    if (schema > DATA_SCHEMA) {
      return { ok: false, reason: 'schema_too_new', schema, supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
    }
    return { ok: true, schema };
  }
  if (legacyFiles(directory).length) {
    return { ok: false, reason: 'schema_too_old', schema: 1, supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
  }
  return { ok: false, reason: 'schema_unreadable' };
}

/**
 * データ置き場の DB を、置き場に一切書かずに読み取り専用で開く（pleiad.db と -wal を scratchDir へ写してから開く）。
 * ロック（pleiad.lock.db）・形式の移行・表の追加は一切行わない。DB が無ければ db: null で返す。
 */
export function openDataReadOnly(directory, { scratchDir, readFile = null, copyFile = null } = {}) {
  assertNotGuarded(directory, 'read');
  if (!scratchDir) throw new Error('openDataReadOnly: scratchDir is required');
  const check = checkDataSchemaReadOnly(directory, { readFile });
  if (!check.ok) return check;
  const sourceDb = dbPath(directory);
  const sourceWal = `${sourceDb}-wal`;
  const scratch = fs.realpathSync(scratchDir);
  const rel = path.relative(fs.realpathSync(directory), scratch);
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) {
    throw new Error('scratchDir must be outside the data directory');
  }
  const tempDir = fs.mkdtempSync(path.join(scratch, 'pleiad-ro-'));
  const cleanup = () => { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* 掃除だけ */ } };
  const targetDb = dbPath(tempDir);
  const targetWal = `${targetDb}-wal`;
  const copy = (from, to) => {
    if (copyFile) return copyFile(from, to);
    if (!fs.existsSync(from)) return false;
    fs.copyFileSync(from, to);
    return true;
  };
  let db = null;
  try {
    const copied = copy(sourceDb, targetDb);
    if (!copied) {
      cleanup();
      return { ok: true, schema: check.schema, db: null, release() {} };
    }
    copy(sourceWal, targetWal);
    const reason = checkDb(targetDb);
    if (reason) {
      cleanup();
      return { ok: false, reason: 'db_invalid', supportedRange: [READ_ONLY_MIN_SCHEMA, DATA_SCHEMA] };
    }
    db = openRaw(targetDb, { readOnly: true });
    db.exec('PRAGMA query_only = ON');
    let released = false;
    return {
      ok: true,
      schema: check.schema,
      db,
      release() {
        if (released) return;
        released = true;
        try { db.close(); } catch { /* 閉じるだけ */ }
        cleanup();
      },
    };
  } catch (e) {
    try { db?.close(); } catch { /* 閉じるだけ */ }
    cleanup();
    throw e;
  }
}
