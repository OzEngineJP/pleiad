// 自前の中継の保存先（SQLite 1 ファイル）。一覧の行の置き場（contract.mjs の Place）と、端末のトークンのハッシュ。
// 中継は 1 人の持ち物なので、行の持ち主とワークスペースは 1 つだけで、区切りはホストで足りる。
// 誰がどのホストの行を読めるかは、端末のトークンで決まる（Viewer.hostIds）。
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { canReadRow, keepRow, rowBytes } from './contract.mjs';

/** 中継の持ち主 */
export const OWNER = 'owner';

/** 覚えておく変化の数。これより前から聞かれたら、読み直してもらう */
const CHANGES_MAX = 5000;
const VERSION = 1;
const SCHEMA = `
  CREATE TABLE rows (
    host_id TEXT NOT NULL, id TEXT NOT NULL, activity_at INTEGER NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (host_id, id)
  );
  CREATE INDEX rows_order ON rows (activity_at, host_id, id);
  CREATE TABLE reads (host_id TEXT NOT NULL, id TEXT NOT NULL, read_at INTEGER NOT NULL, PRIMARY KEY (host_id, id));
  CREATE TABLE devices (host_id TEXT NOT NULL, id TEXT NOT NULL, token_hash BLOB NOT NULL, PRIMARY KEY (host_id, id));
  CREATE TABLE hosts (id TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
  CREATE TABLE totals (bytes INTEGER NOT NULL, older_than INTEGER);
  INSERT INTO totals VALUES (0, NULL);
  CREATE TRIGGER rows_added AFTER INSERT ON rows BEGIN UPDATE totals SET bytes = bytes + new.bytes; END;
  CREATE TRIGGER rows_changed AFTER UPDATE ON rows BEGIN UPDATE totals SET bytes = bytes + new.bytes - old.bytes; END;
  CREATE TRIGGER rows_dropped AFTER DELETE ON rows BEGIN
    UPDATE totals SET bytes = bytes - old.bytes;
    DELETE FROM reads WHERE host_id = old.host_id AND id = old.id;
  END;
  PRAGMA user_version = ${VERSION};
`;

/** @param {{ file: string, capBytes: number }} o */
export function openRowStore({ file, capBytes }) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > VERSION) throw new Error(`保存先が、この中継より新しい版で作られている（${version} > ${VERSION}）`);
    if (version === 0) transaction(() => db.exec(SCHEMA));
  } catch (error) {
    db.close();
    throw error;
  }

  const sql = {
    hostRows: db.prepare('SELECT id, hash FROM rows WHERE host_id = ?'),
    hostReads: db.prepare('SELECT id, read_at FROM reads WHERE host_id = ?'),
    row: db.prepare('SELECT r.host_id, r.hash, r.data, d.read_at FROM rows r LEFT JOIN reads d ON d.host_id = r.host_id AND d.id = r.id WHERE r.host_id = ? AND r.id = ?'),
    put: db.prepare(`INSERT INTO rows VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (host_id, id)
      DO UPDATE SET activity_at = excluded.activity_at, hash = excluded.hash, bytes = excluded.bytes, data = excluded.data`),
    drop: db.prepare('DELETE FROM rows WHERE host_id = ? AND id = ?'),
    read: db.prepare('INSERT INTO reads VALUES (?, ?, ?) ON CONFLICT (host_id, id) DO UPDATE SET read_at = excluded.read_at WHERE excluded.read_at > read_at'),
    totals: db.prepare('SELECT bytes, older_than FROM totals'),
    olderThan: db.prepare('UPDATE totals SET older_than = max(coalesce(older_than, 0), ?)'),
    oldest: db.prepare('SELECT host_id, id, activity_at, bytes, data FROM rows ORDER BY activity_at, host_id, id'),
    device: db.prepare('SELECT token_hash FROM devices WHERE host_id = ? AND id = ?'),
    dropDevices: db.prepare('DELETE FROM devices WHERE host_id = ?'),
    addDevice: db.prepare('INSERT INTO devices VALUES (?, ?, ?)'),
    seen: db.prepare('INSERT INTO hosts VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET seen_at = excluded.seen_at'),
    seenAt: db.prepare('SELECT seen_at FROM hosts WHERE id = ?'),
  };

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // 変化の記録はメモリだけに持ち、epoch は開くたびに変える。保存先をバックアップから戻すには中継を止めるので、戻した後は必ず違う epoch になる
  const opened = randomUUID();
  const epochOf = viewer => createHash('sha256').update(JSON.stringify([opened, ...[...viewer.hostIds].sort()])).digest('base64url');
  const log = [];   // 変わった順の { hostId, id }。最後が seq 番
  let seq = 0;
  const watchers = new Set();
  const readable = viewer => hostId => canReadRow(viewer, { workspaceId: null, ownerUid: OWNER, hostId });

  /** 書き込みが済んだ後に、変わった行と消えた行を記録して知らせる */
  function changed(keys) {
    for (const { hostId, id } of keys) log.push({ hostId, id });
    seq += keys.length;
    if (log.length > CHANGES_MAX) log.splice(0, log.length - CHANGES_MAX);
    for (const { viewer, onChange } of watchers) {
      const mine = readable(viewer);
      if (keys.some(key => mine(key.hostId))) onChange();
    }
  }

  function rowOf({ host_id: hostId, data, read_at: readAt }) {
    return { ...JSON.parse(data), hostId, readAt: readAt ?? 0 };
  }

  /** 上限を超えた分を古い行から消し、消した行を返す */
  function evict() {
    let over = sql.totals.get().bytes - capBytes;
    if (over <= 0) return [];
    const old = [];
    for (const row of sql.oldest.iterate()) {
      if (keepRow(JSON.parse(row.data))) continue;
      old.push(row);
      over -= row.bytes;
      if (over <= 0) break;
    }
    for (const row of old) sql.drop.run(row.host_id, row.id);
    if (old.length) sql.olderThan.run(old.at(-1).activity_at);
    return old.map(row => ({ hostId: row.host_id, id: row.id }));
  }

  return {
    async check({ hostId }, entries) {
      const needed = [], reads = [], touched = [];
      transaction(() => {
        const held = new Map(sql.hostRows.all(hostId).map(r => [r.id, r.hash]));
        const readAt = new Map(sql.hostReads.all(hostId).map(r => [r.id, r.read_at]));
        const { older_than: olderThan } = sql.totals.get();
        for (const entry of entries) {
          const hash = held.get(entry.id);
          held.delete(entry.id);
          if (hash === undefined ? entry.activityAt > (olderThan ?? -1) || keepRow(entry) : hash !== entry.hash) needed.push(entry.id);
          if (hash === undefined) continue;
          const here = readAt.get(entry.id) ?? 0;
          if (here > entry.readAt) reads.push({ id: entry.id, readAt: here });
          else if (sql.read.run(hostId, entry.id, entry.readAt).changes) touched.push({ hostId, id: entry.id });
        }
        for (const id of held.keys()) {
          sql.drop.run(hostId, id);
          touched.push({ hostId, id });
        }
      });
      changed(touched);
      return { need: needed, reads };
    },

    async put({ hostId }, rows) {
      const skipped = [], touched = [];
      const evicted = transaction(() => {
        const { older_than: olderThan } = sql.totals.get();
        for (const sent of rows) {
          const { readAt, hash, ...row } = sent;
          const held = sql.row.get(hostId, row.id);
          if (!held && row.activityAt <= (olderThan ?? -1) && !keepRow(row)) {
            skipped.push(row.id);
            continue;
          }
          if (held?.hash !== hash) sql.put.run(hostId, row.id, row.activityAt, hash, rowBytes(sent), JSON.stringify(row));
          if (sql.read.run(hostId, row.id, readAt).changes || held?.hash !== hash) touched.push({ hostId, id: row.id });
        }
        return evict();
      });
      changed([...touched, ...evicted]);
      return { skipped };
    },

    async remove({ hostId }, ids) {
      changed(transaction(() => ids.filter(id => sql.drop.run(hostId, id).changes)).map(id => ({ hostId, id })));
    },

    async list(viewer, { cursor, limit }) {
      const hosts = viewer.hostIds.filter(readable(viewer));
      const found = db.prepare(`SELECT r.host_id, r.data, d.read_at FROM rows r LEFT JOIN reads d ON d.host_id = r.host_id AND d.id = r.id
        WHERE r.host_id IN (${hosts.map(() => '?').join(', ')}) ${cursor ? 'AND (r.activity_at, r.host_id, r.id) < (?, ?, ?)' : ''}
        ORDER BY r.activity_at DESC, r.host_id DESC, r.id DESC LIMIT ?`).all(...hosts, ...(cursor ?? []), limit + 1);
      const rows = found.slice(0, limit).map(rowOf);
      const last = rows.at(-1);
      return { epoch: epochOf(viewer), seq, rows, next: found.length > limit ? [last.activityAt, last.hostId, last.id] : null, olderThan: sql.totals.get().older_than };
    },

    async changes(viewer, { epoch, since }) {
      if (epoch !== epochOf(viewer) || since > seq || since < seq - log.length) return { reset: true };
      const mine = readable(viewer);
      const keys = new Map(log.slice(log.length - (seq - since)).filter(c => mine(c.hostId)).map(c => [`${c.hostId}\n${c.id}`, c]));
      const rows = [], removed = [];
      for (const { hostId, id } of keys.values()) {
        const row = sql.row.get(hostId, id);
        if (row) rows.push(rowOf(row));
        else removed.push({ hostId, id });
      }
      return { epoch, seq, rows, removed };
    },

    async read(viewer, reads) {
      const mine = readable(viewer);
      changed(transaction(() => reads.filter(({ hostId, id, readAt }) =>
        mine(hostId) && sql.row.get(hostId, id) && sql.read.run(hostId, id, readAt).changes)));
    },

    async watch(viewer, onChange) {
      const watcher = { viewer, onChange };
      watchers.add(watcher);
      return () => { watchers.delete(watcher); };
    },

    // ── 端末の照合（中継だけが使う） ──
    /** ホストの端末の一覧を、送られてきた物（deviceId → SHA-256(トークン)）に揃える */
    saveDevices(hostId, devices) {
      transaction(() => {
        sql.dropDevices.run(hostId);
        for (const [id, hash] of devices) sql.addDevice.run(hostId, id, hash);
      });
    },
    /** 端末のトークンの SHA-256（無ければ null） */
    deviceHash(hostId, deviceId) {
      const row = sql.device.get(hostId, deviceId);
      return row ? Buffer.from(row.token_hash) : null;
    },
    hostSeen(hostId, at) { sql.seen.run(hostId, at); },
    seenAt: hostId => sql.seenAt.get(hostId)?.seen_at ?? null,
    close() { watchers.clear(); db.close(); },
  };
}
