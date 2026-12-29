// データ置き場の形式の移行（形式 6 → 7 → 8。8 → 9 は番号だけ。9 → 10 は core/dm-threads-migration.mjs）。最低の対応版（core/data-schema.mjs の MIN_SUPPORTED）より前の形式の移行は持たない。
//
// 手順（docs/desktop-releases.md）。起動時、書き込みを始める前に 1 回だけ走る:
//   1. DB 全体と data-schema.json を backup-schema<元の番号>-<日時>/ へ写す
//   2. 1 つのトランザクションで移し、読み戻して確かめる（違えば失敗）
//   3. 成功してから data-schema.json を新しい番号にする
// 失敗したら番号は元のまま（移した内容は取り消される）。全部同期で動く。起動の途中の 1 回きりで、その間に別の書き込みは無い。
// 1 回の更新で何段か続けて上がるとき、控えは最初の 1 つにまとめる。後の段は、まだ入っていないファイルだけを足し、DB・data-schema.json・既にあるファイルは上書きしない。
// 控えは最新の 1 つだけ残し、変換の走らなかった起動の後に古いものを消す（pruneSchemaBackups）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertNotGuarded } from './test-guard.mjs';
import { dbPath, checkDb, loadSqlite, transaction } from './db.mjs';
import { acquireDataLock } from './data-lock.mjs';
import { TRANSIENT_RENAME } from './atomic-file.mjs';

const exists = file => { try { fs.accessSync(file); return true; } catch { return false; } };
const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
/** 下の createSchemaBackup が作る控えの名前: backup-schema<元の番号>-<stamp>[-<連番 2 以上>] */
const BACKUP_NAME = /^backup-schema([1-9]\d*)-(\d{8}-\d{6})(?:-([2-9]|[1-9]\d+))?$/;
/** このプロセスで形の変換を走らせた置き場 → 最初に作った控え。その起動では控えを消さない */
const migratedDirs = new Map();

/** 置き換えを待ってやり直す時間（ms）。同期で待つ間はほかの処理も止まるので、合計 150 ms で諦める */
const REPLACE_DELAYS = [10, 20, 40, 80];
const still = new Int32Array(new SharedArrayBuffer(4));
/** ファイルを 1 回で置き換える（一時ファイルへ書いてから rename。同期）。Windows では、ほかのプログラムが開いている間は置き換えられないので、短く待つ（atomic-file.mjs） */
export function replaceFileSync(file, text) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    for (let tries = 0; ; tries++) {
      try { fs.renameSync(tmp, file); break; } catch (error) {
        if (tries >= REPLACE_DELAYS.length || !TRANSIENT_RENAME.includes(error?.code)) throw error;
        Atomics.wait(still, 0, 0, REPLACE_DELAYS[tries]);
      }
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

/** 中間の番号だけ、最初の控えの名前も同じ置き換えで残す。移行完了時は番号だけに戻す */
export function writeSchemaFile(dir, schema, firstBackup) {
  assertNotGuarded(dir, 'write the format number in');
  const backup = firstBackup && path.basename(firstBackup);
  replaceFileSync(path.join(dir, 'data-schema.json'), JSON.stringify({ schema, backup }) + '\n');
}

/** DB の確定後、番号が進む前に止まった場合は、DB に一緒に書いた名前を使う */
export function firstSchemaBackup(dir, committedName) {
  let name = committedName;
  const current = migratedDirs.get(path.resolve(dir));
  if (current) name = path.basename(current);
  if (name === undefined) {
    try { name = JSON.parse(fs.readFileSync(path.join(dir, 'data-schema.json'), 'utf8')).backup; }
    catch { return undefined; }
  }
  if (typeof name !== 'string' || !BACKUP_NAME.test(name)) return undefined;
  const backup = path.join(dir, name);
  return fs.lstatSync(backup, { throwIfNoEntry: false })?.isDirectory() ? backup : undefined;
}

/**
 * 移行の前の控え backup-schema<元の番号>-<日時>/ を作る。DB 全体と data-schema.json、files（置き場からの相対パス。無いものは飛ばす）を写す。
 * texts（相対パス → 中身）は、今のファイルではなく渡された中身で残す（途中で止まった移行のやり直しで、足した行を除いた元の中身を渡す）。
 * 今回の更新ですでに控えを作っていれば、再起動後もまだ入っていない files・texts だけを足す（DB・data-schema.json・既にあるファイルは上書きしない）。
 * ファイルの写しに失敗したらそのファイルは消す（同じプロセスでのやり直しで、途中まで写した物を完全な物と間違えない）。作る途中で失敗したら、その回に作ったフォルダーは消す。
 * この起動では控えを消さない印も付ける（pruneSchemaBackups）。db は開いている接続。返りは控えのフォルダー
 */
export function createSchemaBackup(dir, db, { from, now, files = [], texts = {} }) {
  const key = path.resolve(dir);
  const first = firstSchemaBackup(dir);
  let backup = first;
  if (!backup) {
    backup = path.join(dir, `backup-schema${from}-${stamp(now)}`);
    for (let n = 2; exists(backup); n++) backup = path.join(dir, `backup-schema${from}-${stamp(now)}-${n}`);
  }
  const writeOne = (target, write) => {
    try { write(target); } catch (error) {
      try { fs.rmSync(target, { force: true }); } catch { /* 元の失敗を返す */ }
      throw error;
    }
  };
  let created = false;
  try {
    if (!first) {
      fs.mkdirSync(backup);
      created = true;
      db.prepare('VACUUM INTO ?').run(dbPath(backup));
    }
    for (const name of ['data-schema.json', ...files]) {
      const target = path.join(backup, name);
      if (exists(target) || !exists(path.join(dir, name))) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeOne(target, file => fs.copyFileSync(path.join(dir, name), file));
    }
    for (const [name, text] of Object.entries(texts)) {
      const target = path.join(backup, name);
      if (exists(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeOne(target, file => fs.writeFileSync(file, text, 'utf8'));
    }
    migratedDirs.set(key, backup);
    return backup;
  } catch (error) {
    if (created) {
      try { fs.rmSync(backup, { recursive: true, force: true }); } catch { /* 元の失敗を返す */ }
    }
    throw error;
  }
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
  const db = new (loadSqlite().DatabaseSync)(dbPath(dir));
  try {
    const backup = createSchemaBackup(dir, db, { from, now });
    transaction(db, () => mergeThreadTodoRows(db, { afterTodosMerge, kind, requireChannel }));
    writeSchemaFile(dir, to, backup);
    return { backup, counts: {} };
  } finally { db.close(); }
}

/** 会話ごとの ToDo を「bot とスレッド」の持ち主へまとめ、読み戻して確かめる（呼ぶ側のトランザクションの中で動く） */
export function mergeThreadTodoRows(db, { afterTodosMerge, kind, requireChannel = false }) {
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
}

/**
 * 更新前の控えを、最新の 1 つ（名前の日時。同じ日時なら元の番号、次に連番が大きい方）を残して消す。
 * 呼ぶのは、今の版の形で開けて起動し終えた後だけ（core/server.mjs）。このプロセスで変換を走らせた置き場は何も消さない（次の起動で消す）。
 * 消すのは dir の直下の、名前の形に完全に一致する本物のフォルダーだけ（リンク・ジャンクションは数えず、消さない）。
 * 消せない物があっても残りは消し、failed に返す。options.remove はテストが失敗を差し込むためのもの
 */
export async function pruneSchemaBackups(dir, { remove = target => fs.promises.rm(target, { recursive: true, force: true }) } = {}) {
  assertNotGuarded(dir, 'delete old backups in');
  const removed = [], failed = [];
  if (migratedDirs.has(path.resolve(dir))) return { removed, failed };
  const unlock = acquireDataLock(dir);
  try {
    const old = (await fs.promises.readdir(dir, { withFileTypes: true }))
      .flatMap(entry => {
        const match = entry.isDirectory() && BACKUP_NAME.exec(entry.name);
        return match ? [{ name: entry.name, from: Number(match[1]), at: match[2], n: Number(match[3] ?? 1) }] : [];
      })
      .sort((a, b) => a.at.localeCompare(b.at) || a.from - b.from || a.n - b.n)
      .slice(0, -1);
    for (const { name } of old) {
      try { await remove(path.join(dir, name)); removed.push(name); }
      catch (error) { failed.push({ name, error }); }
    }
    return { removed, failed };
  } finally { unlock(); }
}
