import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';
import { DB_FILE, acquire, checkDb, createDb, dbPath, openRaw, transaction } from './db.mjs';
import { WORKSPACE_SCHEMA, checkWorkspaceSchema } from './workspace-data/schema.mjs';
import { acquireDataLock } from './data-lock.mjs';
import { assertNotGuarded } from './test-guard.mjs';
import { migrateSchema6To7, migrateSchema7To8, writeSchemaFile } from './schema-migration.mjs';
import { migrateSchema9To10 } from './dm-threads-migration.mjs';

// 形式番号を上げる変更は、バックアップ → 移行 → 突き合わせ → 番号の更新を、ここと同じ形（core/schema-migration.mjs）で足す。
// 6 以前（記録ごとの JSON・SQLite への移し替え・記憶の履歴・ToDo・ワークスペース・共通の記憶の層の廃止）は、最低の対応版（MIN_SUPPORTED）の
// 時点で済んだ形で、移行は持たない。
// 7: bot のスレッドの ToDo を「bot とスレッド」の持ち主（scopeKind 'thread'）へまとめる。旧版は会話ごとに読み書きするので起動を拒否する。
// 8: ルーティンが立てたスレッドの会話の ToDo も「bot とスレッド」の持ち主（scopeKind 'thread'）へまとめる（人が立てたスレッドと同じ）。旧版は会話ごとに読み書きするので起動を拒否する。
// 9: 会話の本文のファイル（conversations/<id>.json）を zstd で圧縮して書く（core/conversation-file.mjs）。旧版は中身を読めず、使っている図の片付け
//    （core/viz-bundle.mjs）が参照を見つけられずに消すので、起動を拒否する。DB は変えないので番号だけを書き、写しは作らない（平文のファイルも読める）。
// 10: bot との DM を、チャンネルと同じ「投稿ごとにスレッド」にする（core/dm-threads-migration.mjs）。旧版は DM の会話を bots.json の dmSessionId で引き、
//    スレッドの外で続けるので、起動を拒否する。
// 11: bot・チャンネル・見出し・記憶・ルーティン・bot の ToDo の正本を place.db に置く。10 からの作り変えは、ログイン中の人とホストの番号が要るので、
//    ここではなくサーバーの起動（core/place/first-run.mjs）がする。旧版は前のファイルを読み書きするので、起動を拒否する。
export const DATA_SCHEMA = 11;
/** ここの移行で上がる所まで。残りはサーバーの起動が上げる */
export const FILES_SCHEMA = 10;

/**
 * 最低の対応版（宣言はここ 1 か所）。version の版が書いたデータ置き場（形式番号が dataSchema）から上がれる。
 * それより前の版が書いた置き場は移行せず、ensureDataSchemaSync が data.schemaTooOld で止める（データには触れない）。
 * 上げるときは、その版の DATA_SCHEMA を dataSchema に書き、それより前の移行（core/schema-migration.mjs など）を消す。
 */
export const MIN_SUPPORTED = Object.freeze({ version: '0.48.0', dataSchema: 6 });

/**
 * 形式番号を導入する前の版（形式 1）が記録を書いていた JSON。今は読まない。置き場からの相対パス。
 * 残っていれば、対応していない古い置き場の印（priorUseOf と ensureDataSchemaSync が見る）
 */
export const LEGACY_FILES = Object.freeze(['sessions.json', 'agent-tasks.json', 'usage.json', 'conversations.json', 'channels/threads.json', 'memory/learn-state.json']);
const legacyFiles = dir => LEGACY_FILES.filter(name => fs.existsSync(path.join(dir, name)));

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
 * （作って起動すると、記録が消えたことに気付かずに新しい記録を書き始める）
 */
function verifyCurrent(directory) {
  const reason = checkDb(dbPath(directory));
  if (reason) throw new Error(t('data.dbInvalid', { reason }));
  try {
    const db = openRaw(dbPath(directory), { readOnly: true });
    try { checkWorkspaceSchema(db); } finally { db.close(); }
  }
  catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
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
 * 戻り値は写しを取って移行したときの { backup, counts }、それ以外は null。options はテストが失敗を差し込むためのもの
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
  // 最低の対応版より前の形式（1 以下を含む）は移行せず止める。形式番号が無くても、形式 1 の JSON が残っていれば同じ
  if (schema !== undefined ? schema < MIN_SUPPORTED.dataSchema : legacyFiles(directory).length) throw new Error(t('data.schemaTooOld', { version: MIN_SUPPORTED.version }));
  if (schema >= FILES_SCHEMA) return verifyCurrent(directory);

  // 形式番号が無い置き場（新しい置き場）は、作り変える物が無いので今の形式で作る。MIN_SUPPORTED.dataSchema 以上の古い置き場は、FILES_SCHEMA まで移す
  const unlock = acquireDataLock(directory);
  try {
    if (schema === undefined) { createFresh(directory); return null; }
    let result;
    try {
      if (schema <= 6) result = migrateSchema6To7(directory, options);
      const routineThreads = schema <= 7 ? migrateSchema7To8(directory, options) : null;
      result ??= routineThreads;
      // 8 → 9 は番号だけ。会話のファイルは、保存と裏の圧縮（core/conversations.mjs の startConversationCompression）で 1 件ずつ新しい形になる
      const dmThreads = migrateSchema9To10(directory, { ...options, from: Math.max(schema, 8) });
      result ??= dmThreads;
    } catch (e) { throw new Error(t('data.migrationFailed', { reason: reasonOf(e) }), { cause: e }); }
    verifyCurrent(directory);
    return result ?? null;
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

/** 止まったデータ置き場を、移行も書き込みもせずにそのまま読める形式番号の下限（6→7・7→8 は ToDo の行だけを変え、8→9 の前の平文の会話も読める。9→10 の前の DM は、投稿がスレッドにまとまらずに並ぶ） */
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
export function openDataReadOnly(directory, { scratchDir, readFile = null, copyFile } = {}) {
  assertNotGuarded(directory, 'read');
  if (!scratchDir) throw new Error('openDataReadOnly: scratchDir is required');
  if (typeof copyFile !== 'function') throw new Error('openDataReadOnly: copyFile is required');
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
  let db = null;
  try {
    const copied = copyFile(sourceDb, targetDb);
    if (!copied) {
      cleanup();
      return { ok: true, schema: check.schema, db: null, release() {} };
    }
    copyFile(sourceWal, targetWal);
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
