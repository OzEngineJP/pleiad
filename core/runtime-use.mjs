// 版ごとの実行場所（%LOCALAPPDATA%\agent-host-runtime。desktop/runtime.cjs）の「使用中の印」。
//
// 実行場所で走るプロセス（サーバー・保持役。docs/zero-downtime-update/design.md §3.5）は、起動時に run\<版>-<pid>.lock.db を
// 排他ロックで開いたまま持つ。掃除する側（main の desktop/runtime.cjs）は、その版の lock を全部開けられたら誰も使っていないとみなす。
// core/data-lock.mjs と同じく、**OS がプロセスの終了で必ず外すロック**で判断する（PID の生死は見ない。Windows は PID をすぐ使い回す）。
// 普通に終わるときは、process の exit で自分から外してファイルも消す（core/data-lock.mjs と同じ）。OS が外すのはハンドルを閉じる
// 終了の最後で、PID が終わったと見えた後も数 ms〜十数 ms は使用中に見える。落ちたときだけ OS に任せる。
// pleiad CLI のような短いプロセスは印を持たない。
import fs from 'node:fs';
import path from 'node:path';
import { loadSqlite } from './db.mjs';

export const RUN_DIR = 'run';
const LOCK_SUFFIX = '.lock.db';
/** ファイル名 <版>-<pid>.lock.db の分解（版にも - が入る: 0.9.1-0123456789ab） */
const LOCK_NAME = /^(.+)-(\d+)\.lock\.db$/;
/**
 * 前の版が残した SQLite の journal（<版>-<pid>.lock.db-journal）。印のファイルは pid ごとに新しく作るので、最初の書き込み（表を作る）で
 * journal ができ、EXCLUSIVE のロックモードでは閉じるまで消えない。プロセスが落ちる（強制終了）と印と一緒に残り、掃除が印だけを消して
 * journal は名前が合わずに溜まり続けた。今の版は journal をメモリに置く（ファイルを作らない）ので、残るのは前の版の分だけ
 */
const JOURNAL_NAME = /^(.+)-(\d+)\.lock\.db-journal$/;
const journalOf = file => `${file}-journal`;

/** 付けている印を外す関数（接続を持つ）。呼び出し側が外す関数を捨てても、接続（=ロック）が GC で閉じないよう、外すまでここで持つ（core/data-lock.mjs の held と同じ） */
const held = new Set();

process.on('exit', () => {
  for (const release of [...held]) release();
});

const isBusy = e => e?.errcode === 5 || e?.errcode === 6 || /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(String(e?.message ?? ''));

export const runtimeLockFile = (root, key, pid = process.pid) => path.join(root, RUN_DIR, `${key}-${pid}${LOCK_SUFFIX}`);

/** file を開いて排他ロックを取る。他のプロセスが持っていれば busy で投げる。取れたら接続（ロックを持つ）を返す */
function lockDatabase(file) {
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 0');
    // journal をファイルにしない（-journal を作らない）。印の中身は表 1 つで、書き込みの途中で落ちて壊れても、掃除が「SQLite でない」として消す
    db.exec('PRAGMA journal_mode = MEMORY');
    db.exec('PRAGMA locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE');
    db.exec('CREATE TABLE IF NOT EXISTS runtime_use (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER)');
    db.exec('COMMIT');   // EXCLUSIVE モードでは、コミットしても接続を閉じるまで排他ロックを持ち続ける
    return db;
  } catch (e) {
    try { db.close(); } catch { /* 閉じるだけ */ }
    throw e;
  }
}

/**
 * root の版 key を使っている印を付ける。戻り値は外す関数（何度呼んでもよい）。プロセスの exit で外し、落ちたときは OS が外す。
 * 印を付けられなくても（書き込めない置き場など）起動は止めず、null を返す。戻り値を捨てても印は外れない（接続はモジュールが持つ）
 */
export function markRuntimeInUse({ root, key, pid = process.pid }) {
  let db;
  try {
    fs.mkdirSync(path.join(root, RUN_DIR), { recursive: true });
    db = lockDatabase(runtimeLockFile(root, key, pid));
  } catch { return null; }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.delete(release);
    try { db.close(); } catch { /* 閉じるだけ */ }
    try { fs.rmSync(runtimeLockFile(root, key, pid), { force: true }); } catch { /* 残っても次の掃除が拾う */ }
    try { fs.rmSync(journalOf(runtimeLockFile(root, key, pid)), { force: true }); } catch { /* 残っても次の掃除が拾う */ }
  };
  held.add(release);
  return release;
}

/**
 * root の run\ にある、版 key の印を調べる。誰かが持っていれば true。
 * 持ち主のいない（プロセスが落ちて残った）印のファイルはここで消す。key を省くと、どの版でも使われているものがあるかを調べる
 */
export function isRuntimeInUse({ root, key } = {}) {
  const dir = path.join(root, RUN_DIR);
  let names;
  try { names = fs.readdirSync(dir); } catch { return false; }
  let inUse = false;
  const removeLock = file => {
    try { fs.rmSync(file, { force: true }); } catch { /* 消せなければ次回 */ }
    try { fs.rmSync(journalOf(file), { force: true }); } catch { /* 消せなければ次回 */ }
  };
  for (const name of names) {
    const match = LOCK_NAME.exec(name);
    if (!match || (key !== undefined && match[1] !== key)) continue;
    const file = path.join(dir, name);
    let db;
    // 持ち主がいれば busy で投げる（前の版の、journal をファイルに置く印も同じ。ロックはファイル本体に掛かる）。持ち主の journal には触らない
    try { db = lockDatabase(file); }
    catch (e) {
      if (isBusy(e)) { inUse = true; continue; }
      // SQLite のファイルでない（壊れた・途中で切れた）。持ち主はいないので消す
      removeLock(file);
      continue;
    }
    try { db.close(); } catch { /* 閉じるだけ */ }
    removeLock(file);
  }
  return inUse;
}

/**
 * 印の無い journal（前の版の掃除が印だけ消して残したもの）を消す。印が無ければ、それを持つプロセスもいない（印を開いている間は印が消えない。
 * Windows は開いているファイルを消せず、消えていれば持ち主は閉じた後）。消す直前にもう一度、印が無いことを確かめる。
 * 1 つ消すのに 0.3 ms ほどかかり、千個で 0.3 秒になる。main の起動の後の掃除から呼ぶので、1 つずつ await して止めない。戻り値は消した数
 */
export async function sweepOrphanJournals({ root, key } = {}) {
  const dir = path.join(root, RUN_DIR);
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const match = JOURNAL_NAME.exec(name);
    if (!match || (key !== undefined && match[1] !== key)) continue;
    const lockFile = path.join(dir, name.slice(0, -'-journal'.length));
    if (fs.existsSync(lockFile)) continue;   // 印がある: isRuntimeInUse が、持ち主がいなければ印と一緒に消す
    try { await fs.promises.rm(path.join(dir, name)); removed++; } catch { /* もう無い・使用中（消せない）なら次回 */ }
  }
  return removed;
}

/** run\ に残っている印のうち、版 key の一覧（掃除が、使われていない版の印だけを見分けるため） */
export function listRuntimeLockKeys(root) {
  try { return [...new Set(fs.readdirSync(path.join(root, RUN_DIR)).map(name => LOCK_NAME.exec(name)?.[1]).filter(Boolean))]; } catch { return []; }
}
