// Devin の会話の記録（sessions.db）の保持と縮小（core/backends/devin-retention.mjs）。
// Devin CLI は保持も削除もしないので、夜の整理で古い会話を消し、空きをファイルから返す。実機の DB には触れず、合成の DB だけで確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSqlite } from '../../core/db.mjs';
import { createDevinBackend } from '../../core/backends/devin.mjs';
import {
  DEVIN_SESSION_KEEP_MS, devinSessionMissing, devinSessionsDbFile, devinSessionsRoot, shrinkDevinDb, sweepDevinSessions,
} from '../../core/backends/devin-retention.mjs';
import { startStorageSweeps, sweepBackendStorage } from '../../core/storage-sweep.mjs';

export const name = 'devin-retention';
export const title = 'Devin の記録: 30 日で古い会話を消す・使用中は消さない・孤児のロックを消す・空きをファイルから返す・消えた会話は記録から引き継ぐ';

const DAY = 24 * 60 * 60;
const NOW_MS = Date.parse('2026-12-14T00:00:00Z');
const NOW = Math.floor(NOW_MS / 1000);

export default async function (t) {
  const { DatabaseSync } = loadSqlite();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-devin-retention-'));
  const dataDir = path.join(dir, 'data');
  const root = devinSessionsRoot(dataDir);
  const dbFile = devinSessionsDbFile(dataDir);
  const locks = path.join(root, 'cli', 'session_locks');
  fs.mkdirSync(locks, { recursive: true });
  const schema = `create table sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, main_chain_id INTEGER);
                  create table message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, chat_message TEXT NOT NULL)`;
  const build = (file, sessions, { blob = 2000, rowsEach = 4 } = {}) => {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(schema);
    for (const [id, ageDays] of sessions) {
      db.prepare('insert into sessions values (?,?,?,?,?)').run(id, '', NOW - ageDays * DAY, NOW - ageDays * DAY, 0);
      for (let i = 0; i < rowsEach; i++) db.prepare('insert into message_nodes (session_id, node_id, chat_message) values (?,?,?)').run(id, i, 'x'.repeat(blob));
    }
    db.close();
  };
  const ids = file => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare('select id from sessions order by id').all().map(r => r.id); } finally { db.close(); } };
  // 試験用の `devin rm`: 本物と同じく行を消すだけ（ファイルは縮まない）
  const fakeRemove = (calls, { refuse = [] } = {}) => async id => {
    calls.push(id);
    if (refuse.includes(id)) return false;
    const db = new DatabaseSync(dbFile);
    try { db.prepare('delete from message_nodes where session_id = ?').run(id); db.prepare('delete from sessions where id = ?').run(id); } finally { db.close(); }
    return true;
  };

  try {
    // ---- 既定の期間は Claude Code の既定（30 日）と同じ ----
    t.ok('保持の既定は 30 日（Claude と同じ）', DEVIN_SESSION_KEEP_MS === 30 * DAY * 1000);

    // ---- 消えた会話の見つけ方（再開の前の確認） ----
    t.ok('DB が無ければ不明（null）。ある側に倒す', devinSessionMissing({ dataDir, sessionId: 'a' }) === null);
    build(dbFile, [['fresh', 1], ['old', 40], ['older', 90], ['mid', 29], ['busy', 60]]);
    t.ok('DB にある会話は missing ではない', devinSessionMissing({ dataDir, sessionId: 'fresh' }) === false);
    t.ok('DB に無い会話は missing', devinSessionMissing({ dataDir, sessionId: 'gone' }) === true);
    t.ok('id が空・文字列でなければ不明', devinSessionMissing({ dataDir, sessionId: '' }) === null && devinSessionMissing({ dataDir, sessionId: null }) === null);
    t.ok('読めない DB は不明（外さない）', devinSessionMissing({ dataDir, sessionId: 'fresh', open: () => { throw new Error('locked'); } }) === null);
    const noSessions = path.join(dir, 'other.db');
    { const db = new DatabaseSync(noSessions); db.exec('create table x (a)'); db.close(); }
    t.ok('sessions 表が無い DB は不明', devinSessionMissing({ dataDir, sessionId: 'a', dbFile: noSessions }) === null);

    // ---- 古い会話を消す・使用中は消さない・失敗は数える ----
    for (const id of ['fresh', 'old', 'older', 'mid', 'busy', 'orphan-old', 'orphan-new']) fs.writeFileSync(path.join(locks, `${id}.lock`), '1234');
    const aged = new Date(NOW_MS - 3 * DAY * 1000);
    fs.utimesSync(path.join(locks, 'orphan-old.lock'), aged, aged);
    fs.utimesSync(path.join(locks, 'old.lock'), aged, aged);
    const calls = [];
    const summary = await sweepDevinSessions({ dataDir, now: NOW_MS, protect: ['older'], remove: fakeRemove(calls, { refuse: ['busy'] }), shrink: async () => ({ skipped: 'small' }) });
    t.ok('30 日を過ぎた会話だけを、古い順に消す（古い順: older → busy → old。older は使用中で飛ばす）',
      JSON.stringify(calls) === JSON.stringify(['busy', 'old']), JSON.stringify(calls));
    t.ok('使用中の会話・30 日以内の会話は残り、消せなかった会話は失敗に数える',
      JSON.stringify(ids(dbFile)) === JSON.stringify(['busy', 'fresh', 'mid', 'older']) && summary.removed === 1 && summary.failed === 1, JSON.stringify(summary));
    t.ok('会話の無いロック（猶予を過ぎたもの）だけ消す。消した会話のロックも孤児として消え、残る会話・作ったばかりのロックは残る',
      JSON.stringify(fs.readdirSync(locks).sort()) === JSON.stringify(['busy.lock', 'fresh.lock', 'mid.lock', 'older.lock', 'orphan-new.lock']) && summary.locksRemoved === 2,
      JSON.stringify(fs.readdirSync(locks).sort()));

    // ---- 1 回の掃除の時間の上限（残りは次の回） ----
    build(path.join(dir, 'budget.db'), [['b1', 50], ['b2', 51], ['b3', 52]]);
    fs.copyFileSync(path.join(dir, 'budget.db'), dbFile);
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dbFile}${ext}`, { force: true });
    let ticks = 0;
    const slow = async id => { ticks++; await new Promise(r => setTimeout(r, 30)); return fakeRemove([])(id); };
    const limited = await sweepDevinSessions({ dataDir, now: NOW_MS, budgetMs: 40, remove: slow, shrink: async () => ({ skipped: 'small' }) });
    t.ok('時間の上限を過ぎたら残りを次の回に回す', limited.remaining >= 1 && limited.removed >= 1 && limited.removed + limited.remaining === 3 && ticks === limited.removed, JSON.stringify(limited));

    // ---- DB が無い・開けない ----
    const empty = await sweepDevinSessions({ dataDir: path.join(dir, 'nowhere'), now: NOW_MS, remove: async () => { throw new Error('unreachable'); } });
    t.ok('DB が無ければ何もせず、例外も投げない', empty.removed === 0 && empty.failed === 0);

    // ---- 消した後にファイルを縮める ----
    const shrinkDb = path.join(dir, 'shrink', 'sessions.db');
    fs.mkdirSync(path.dirname(shrinkDb), { recursive: true });
    build(shrinkDb, [['keep', 1], ['gone1', 50], ['gone2', 60]], { blob: 200_000, rowsEach: 10 });
    const bigBefore = fs.statSync(shrinkDb).size;
    { const db = new DatabaseSync(shrinkDb); db.exec("delete from message_nodes where session_id like 'gone%'; delete from sessions where id like 'gone%'"); db.close(); }
    t.ok('行を消しただけではファイルは縮まない（`devin rm` と同じ）', fs.statSync(shrinkDb).size >= bigBefore * 0.9, `${fs.statSync(shrinkDb).size} / ${bigBefore}`);
    const roomy = async () => ({ bavail: 1e9, bsize: 4096 });
    const tight = async () => ({ bavail: 10, bsize: 4096 });
    const smallFree = await shrinkDevinDb({ dbFile: shrinkDb, statfs: roomy });   // 既定の閾値（512 MB）には届かない
    t.ok('空きが閾値に届かなければ作り直さない', smallFree.skipped === 'small', JSON.stringify(smallFree));
    const noRoom = await shrinkDevinDb({ dbFile: shrinkDb, minFreeBytes: 1, minFreeRatio: 0.1, statfs: tight });
    t.ok('ディスクの空きが足りなければ作り直さず、元のファイルのまま', noRoom.skipped === 'disk' && !fs.existsSync(`${shrinkDb}.shrink-tmp`), JSON.stringify(noRoom));

    // 別の接続が開いている間（Devin が動いている）は縮めない
    const holder = new DatabaseSync(shrinkDb);
    holder.exec('BEGIN'); holder.prepare('select count(*) from sessions').get();
    const heldSize = fs.statSync(shrinkDb).size;
    const busy = await shrinkDevinDb({ dbFile: shrinkDb, minFreeBytes: 1, minFreeRatio: 0.1, statfs: roomy });
    holder.exec('COMMIT'); holder.close();
    t.ok('ほかのプロセスが開いている間は縮めず、写しも残さない', busy.skipped === 'busy' && fs.statSync(shrinkDb).size === heldSize && !fs.existsSync(`${shrinkDb}.shrink-tmp`), JSON.stringify(busy));

    const original = fs.statSync(shrinkDb, { bigint: true }).ino;
    const shrunk = await shrinkDevinDb({ dbFile: shrinkDb, minFreeBytes: 1, minFreeRatio: 0.1, statfs: roomy });
    t.ok('排他解除後に会話のファイルを別の写しに置き換えない', fs.statSync(shrinkDb, { bigint: true }).ino === original);
    const after = fs.statSync(shrinkDb).size;
    t.ok('空きが溜まっていて他に開く者がいなければ、ファイルを縮める', shrunk.shrunk === true && after < bigBefore * 0.4, `${after} / ${bigBefore} ${JSON.stringify(shrunk)}`);
    t.ok('縮めた後も残した会話と行は同じで、写し・古い WAL は残らない',
      JSON.stringify(ids(shrinkDb)) === JSON.stringify(['keep'])
      && (() => { const db = new DatabaseSync(shrinkDb, { readOnly: true }); try { return db.prepare('select count(*) c from message_nodes').get().c === 10; } finally { db.close(); } })()
      && !fs.existsSync(`${shrinkDb}.shrink-tmp`));
    { // Devin が WAL で開き直せる（journal_mode が WAL のまま）
      const db = new DatabaseSync(shrinkDb);
      try { t.ok('縮めた DB は WAL のまま', db.prepare('PRAGMA journal_mode').get().journal_mode === 'wal'); } finally { db.close(); }
    }

    // ---- 掃除から縮小までが 1 本でつながる（消した後に縮める。消すものが無い夜も、溜まった空きは縮める） ----
    fs.copyFileSync(path.join(dir, 'budget.db'), dbFile);
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dbFile}${ext}`, { force: true });
    {
      const other = path.join(dir, 'resume');
      const file = devinSessionsDbFile(other);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      build(file, [['first', 60], ['recent', 50], ['active', 40]]);
      const calls = [];
      const protect = new Set();
      await sweepDevinSessions({ dataDir: other, now: NOW_MS, protect, remove: async id => {
        calls.push(id);
        protect.add('active');
        const db = new DatabaseSync(file);
        try { db.prepare("update sessions set last_activity_at = ? where id = 'recent'").run(NOW); } finally { db.close(); }
        return true;
      } });
      t.ok('整理中に再開した会話と使用中になった会話は消さない', calls.join() === 'first', calls.join());
    }
    let shrinkCalls = 0;
    await sweepDevinSessions({ dataDir, now: NOW_MS, remove: fakeRemove([]), shrink: async () => { shrinkCalls++; return { shrunk: true }; } });
    t.ok('消した夜は縮小を試す', shrinkCalls === 1);
    await sweepDevinSessions({ dataDir, now: NOW_MS, remove: fakeRemove([]), shrink: async () => { shrinkCalls++; return { skipped: 'small' }; } });
    t.ok('消すものが無い夜も、溜まった空きがあれば縮小を試す（前の夜に縮められなかった分）', shrinkCalls === 2);
    await sweepDevinSessions({ dataDir, now: NOW_MS, remove: fakeRemove([]), canShrink: () => false, shrink: async () => { shrinkCalls++; return {}; } });
    t.ok('走っているターンがあるときは縮めない', shrinkCalls === 2);

    // ---- 接続先（Devin）が口を持つ: 夜の整理と、再開の前の確認 ----
    const backend = createDevinBackend({ dataDir, command: () => ['devin-fixture'] });
    t.ok('Devin の接続先が sweepStorage と transcriptFileMissing を持つ', typeof backend.sweepStorage === 'function' && typeof backend.transcriptFileMissing === 'function');
    build(path.join(dir, 'backend.db'), [['live', 2], ['stale', 80]]);
    fs.copyFileSync(path.join(dir, 'backend.db'), dbFile);
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dbFile}${ext}`, { force: true });
    const backendCalls = [];
    const result = await backend.sweepStorage({ now: NOW_MS, remove: fakeRemove(backendCalls), shrink: async () => ({ skipped: 'small' }) });
    t.ok('接続先の夜の整理が古い会話だけを消す', JSON.stringify(backendCalls) === JSON.stringify(['stale']) && result.removed === 1, JSON.stringify(result));
    t.ok('接続先の transcriptFileMissing は消えた会話を見つける', await backend.transcriptFileMissing('stale') === true && await backend.transcriptFileMissing('live') === false);

    t.ok('発言の無い会話は、行が無くても消えたとは言わない（Devin は最初の発言まで行を作らない）', await backend.transcriptFileMissing('stale', { hasMessages: false }) === false);

    // ---- 夜の整理は、口を持つ接続先すべてに対して、起動の後と 1 日ごとに呼ぶ（core/storage-sweep.mjs） ----
    const seen = [];
    const stop = startStorageSweeps({
      firstMs: 20, everyMs: 60,
      listBackends: () => [
        { id: 'a', sweepStorage: async () => { seen.push('a'); return { removed: 1 }; } },
        { id: 'broken', sweepStorage: async () => { seen.push('broken'); throw new Error('boom'); } },
        { id: 'plain' },
        { id: 'z', sweepStorage: () => { seen.push('z'); } },
      ],
    });
    await new Promise(r => setTimeout(r, 90));
    stop();
    t.ok('起動の後に 1 回、そのあとも繰り返し呼ぶ。口を持たない接続先は飛ばし、1 つの失敗でほかを止めない',
      seen.length >= 6 && seen.slice(0, 3).join() === 'a,broken,z', seen.join());
    const afterStop = seen.length;
    await new Promise(r => setTimeout(r, 90));
    t.ok('止めたあとは呼ばない', seen.length === afterStop);
    const swept = await sweepBackendStorage([{ id: 'a', sweepStorage: async () => ({ removed: 2 }) }, { id: 'plain' }]);
    t.ok('結果は接続先の id ごとに返る', JSON.stringify(swept) === JSON.stringify({ a: { removed: 2 } }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
