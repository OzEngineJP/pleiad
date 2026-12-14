// Devin CLI の会話の記録（DEVIN_SESSIONS_DIR/cli/sessions.db）の保持と縮小。
//
// Devin CLI には記録の保持期間も自動の削除も無い（`devin rm` と `/rm-session` で人が 1 件ずつ消すだけ）。Pleiad は Devin の置き場を
// <データ置き場>/devin/sessions に固定しているので、放っておくと全会話の本文とツールの出力が SQLite の 1 ファイルに溜まり続ける
// （実機で 57 日・1,400 会話が 13 GB。message_nodes が 8 割、tool_call_state が 2 割）。ここで古い会話を消し、空いた領域をファイルから返す。
//
// 消す: Devin の表（message_nodes・tool_call_state・検索の索引など多数）を Pleiad が直接消さず、公式の `devin rm <id> --force` に任せる
//   （Devin の更新で表の形が変わっても追従する。別のプロセスが開いている会話は Devin 自身が断る）。
// 縮める: `devin rm` は行を消すだけでファイルは縮まない（auto_vacuum は無効。freelist に溜まるだけ）。空きが十分に溜まったときだけ、
//   他のプロセスが開いていないことを排他ロックで確かめてから VACUUM INTO で作り直した写しに入れ替える。
// 会話を消した後の再開: 記録の本文は Pleiad の会話の記録が持っている。消えたネイティブの会話は、再開の前に devinSessionMissing で見つけ、
//   記録から新しい会話へ引き継ぐ（core/conversations.mjs の prepareTurn。Claude の transcript が無いときと同じ道）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadSqlite } from '../db.mjs';
import { run as runProcess } from '../process.mjs';

/** 最後の動きから、この期間を過ぎた会話を消す（Claude Code の既定の保持期間と同じ 30 日） */
export const DEVIN_SESSION_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** 1 回の掃除で `devin rm` に使う時間の上限。溜まった分は次の回に回す（1 件 1.5 秒ほど） */
export const DEVIN_SWEEP_BUDGET_MS = 20 * 60 * 1000;
const RM_TIMEOUT_MS = 2 * 60 * 1000;
/** 縮める条件: 空き領域がファイルの 25% 以上で、かつ 512 MB 以上（毎晩の少しの空きでは作り直さない） */
export const DEVIN_SHRINK_MIN_FREE_RATIO = 0.25;
export const DEVIN_SHRINK_MIN_FREE_BYTES = 512 * 1024 * 1024;
/** 縮めるとき、作り直しの写しのほかに空けておく容量 */
const SHRINK_DISK_MARGIN_BYTES = 256 * 1024 * 1024;
/** 孤児のロックファイルを消すまでの猶予（作った直後の会話のロックを消さない） */
const LOCK_GRACE_MS = 24 * 60 * 60 * 1000;
const SHRINK_TMP = 'sessions.db.shrink-tmp';

export const devinSessionsRoot = dataDir => path.join(dataDir, 'devin', 'sessions');
export const devinSessionsDbFile = dataDir => path.join(devinSessionsRoot(dataDir), 'cli', 'sessions.db');

function openReadOnly(file) {
  const { DatabaseSync } = loadSqlite();
  return new DatabaseSync(file, { readOnly: true });
}

/**
 * ネイティブの会話が DB から消えていると言い切れるか。消えていれば true、あれば false、DB が無い・読めない・表が無い（不明）は null。
 * 不明のときは「ある」側に倒す（外すと履歴が消えたように見える。conversations.mjs の nativeTranscriptMissing と同じ向き）
 */
export function devinSessionMissing({ dataDir, sessionId, dbFile = devinSessionsDbFile(dataDir), open = openReadOnly } = {}) {
  if (typeof sessionId !== 'string' || !sessionId || !fs.existsSync(dbFile)) return null;
  let db = null;
  try {
    db = open(dbFile);
    if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'sessions'").get()) return null;
    return !db.prepare('select 1 from sessions where id = ?').get(sessionId);
  } catch { return null; }
  finally { try { db?.close(); } catch {} }
}

/** 既定の `devin rm`。Devin 自身に消させる（別のプロセスが開いている会話は断られる）。--process-model in-process で常駐の役を起こさない */
function defaultRemover({ command, sessionsRoot }) {
  return async id => {
    const argv = typeof command === 'function' ? command() : command;
    if (!Array.isArray(argv) || !argv.length) throw new Error('devin is not installed');
    const result = await runProcess(argv[0], [...argv.slice(1), 'rm', id, '--force', '--process-model', 'in-process'],
      { env: { ...process.env, DEVIN_SESSIONS_DIR: sessionsRoot }, timeoutMs: RM_TIMEOUT_MS, maxOutputChars: 16 * 1024, windowsHide: true });
    return result.exitCode === 0 && !result.timedOut && !result.startError;
  };
}

/**
 * 古い会話を `devin rm` で消し、会話に結び付かないロックファイルを消し、空きが溜まっていればファイルを縮める。
 *   protect: 今使っている会話の id（消さない）／ remove: 1 件を消す関数（試験用の差し替え）／ shrink: 縮める関数（試験用）
 * 消せなかった会話（開いている・失敗）は数えて次の回に回す。例外は投げない（掃除が会話を止めない）
 */
export async function sweepDevinSessions({ dataDir, command, protect = [], now = Date.now(), keepMs = DEVIN_SESSION_KEEP_MS, budgetMs = DEVIN_SWEEP_BUDGET_MS,
  remove = null, shrink = shrinkDevinDb, canShrink = () => true } = {}) {
  const sessionsRoot = devinSessionsRoot(dataDir);
  const dbFile = devinSessionsDbFile(dataDir);
  const summary = { removed: 0, failed: 0, remaining: 0, locksRemoved: 0, shrink: null };
  if (!fs.existsSync(dbFile)) return summary;
  const rm = remove ?? defaultRemover({ command, sessionsRoot });
  const keep = new Set(protect);
  let old = [];
  try {
    const db = openReadOnly(dbFile);
    try {
      // last_activity_at は秒（Devin が会話の動きのたびに更新する）。古い順に消す
      old = db.prepare('select id from sessions where last_activity_at < ? order by last_activity_at').all(Math.floor((now - keepMs) / 1000)).map(r => r.id);
    } finally { db.close(); }
  } catch { return summary; }
  const deadline = Date.now() + budgetMs;
  for (const id of old.filter(id => !keep.has(id))) {
    if (Date.now() >= deadline) { summary.remaining++; continue; }
    try { if (await rm(id)) summary.removed++; else summary.failed++; }
    catch { summary.failed++; }
  }
  summary.locksRemoved = await removeOrphanLocks({ dbFile, locks: path.join(sessionsRoot, 'cli', 'session_locks'), now });
  if (summary.removed && canShrink()) summary.shrink = await Promise.resolve(shrink({ dbFile })).catch(error => ({ skipped: 'error', error: String(error?.message ?? error).slice(0, 120) }));
  else if (!summary.removed && canShrink()) summary.shrink = await Promise.resolve(shrink({ dbFile })).catch(() => null);
  return summary;
}

/**
 * session_locks/<id>.lock のうち、会話の DB に無い id のもの（作っただけで保存されなかった会話・消した会話）を消す。
 * ロックは会話を開く間だけ意味を持つ空に近いファイルで、Devin は消さない。Windows では開いている間は消せず、その場合は次の回に回す
 */
async function removeOrphanLocks({ dbFile, locks, now }) {
  let ids;
  try {
    const db = openReadOnly(dbFile);
    try { ids = new Set(db.prepare('select id from sessions').all().map(r => r.id)); } finally { db.close(); }
  } catch { return 0; }
  let names;
  try { names = await fsp.readdir(locks); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.lock') || ids.has(name.slice(0, -'.lock'.length))) continue;
    const file = path.join(locks, name);
    try {
      const info = await fsp.stat(file);
      if (!info.isFile() || now - info.mtimeMs < LOCK_GRACE_MS) continue;
      await fsp.unlink(file); removed++;
    } catch { /* 使用中など。次の回に消す */ }
  }
  return removed;
}

/**
 * 空き領域（freelist）が溜まった DB を VACUUM INTO で作り直した写しに入れ替える。次のどれかのときは何もしない（skipped に理由）:
 *   空きが少ない（small）・他のプロセスが開いている（busy。排他ロックを取れない）・容量が足りない（disk）・写しの検査に落ちた（verify）。
 * 元のファイルは、写しの検査が通るまで触らない。入れ替えの途中で失敗したら写しを消して元のまま残す
 */
export async function shrinkDevinDb({ dbFile, minFreeRatio = DEVIN_SHRINK_MIN_FREE_RATIO, minFreeBytes = DEVIN_SHRINK_MIN_FREE_BYTES, statfs = fsp.statfs } = {}) {
  const tmp = path.join(path.dirname(dbFile), SHRINK_TMP);
  const { DatabaseSync } = loadSqlite();
  let db = null, closed = false, swapped = false;
  const close = () => { if (db && !closed) { closed = true; try { db.close(); } catch {} } };
  try {
    await fsp.rm(tmp, { force: true });   // 前に落ちたときの残り
    db = new DatabaseSync(dbFile);
    // 排他ロック: WAL でも、他のプロセスが開いていればここで SQLITE_BUSY になる（Devin が動いている間は縮めない）
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    db.exec('BEGIN IMMEDIATE; COMMIT');
    const pageSize = db.prepare('PRAGMA page_size').get().page_size;
    const pages = db.prepare('PRAGMA page_count').get().page_count;
    const free = db.prepare('PRAGMA freelist_count').get().freelist_count;
    const freeBytes = free * pageSize;
    if (!pages || freeBytes < minFreeBytes || free / pages < minFreeRatio) return { skipped: 'small', freeBytes };
    const liveBytes = (pages - free) * pageSize;
    let available = null;
    try { const s = await statfs(path.dirname(dbFile)); available = Number(s.bavail) * Number(s.bsize); } catch {}
    if (!Number.isFinite(available) || available < liveBytes + SHRINK_DISK_MARGIN_BYTES) return { skipped: 'disk', freeBytes };
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy) return { skipped: 'busy' };
    const counts = d => ({ sessions: d.prepare('select count(*) c from sessions').get().c, nodes: d.prepare('select count(*) c from message_nodes').get().c });
    const before = counts(db);
    db.prepare('VACUUM INTO ?').run(tmp);
    const copy = new DatabaseSync(tmp);
    try {
      // Devin は WAL で開く。INTO の写しがどちらでも、入れ替える前に WAL にしておく
      copy.exec('PRAGMA journal_mode = WAL');
      const after = counts(copy);
      const check = copy.prepare('PRAGMA quick_check').get();
      if (after.sessions !== before.sessions || after.nodes !== before.nodes || Object.values(check ?? {})[0] !== 'ok') return { skipped: 'verify' };
    } finally { try { copy.close(); } catch {} }
    close();   // 排他ロックを手放してから入れ替える（Windows は開いたままだと置き換えられない）
    await fsp.rm(`${dbFile}-wal`, { force: true });
    await fsp.rm(`${dbFile}-shm`, { force: true });
    await fsp.rename(tmp, dbFile);
    swapped = true;
    return { shrunk: true, freedBytes: freeBytes };
  } catch (error) {
    // 他のプロセスが開いている（busy・locked）のは普通のこと。それ以外も元のまま残して次の回に回す
    const busy = /busy|locked/i.test(String(error?.message ?? error)) || ['ERR_SQLITE_ERROR'].includes(error?.code) && /locked|busy/i.test(String(error?.errstr ?? ''));
    return { skipped: busy ? 'busy' : 'error', ...(busy ? {} : { error: String(error?.message ?? error).slice(0, 120) }) };
  } finally {
    close();
    if (!swapped) await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}
