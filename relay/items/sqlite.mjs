// 中継側の正本の置き場（SQLite 1 ファイル。contract.mjs の Place）。PC の中と、自前の中継で同じ物を使う。
// 一覧の行の保存先（../rows/sqlite.mjs）は作り直せる写し、こちらは正本なので、ファイルを分け、書き込みごとにディスクへ書き切る。
// 持ち主は 1 人だけ。チームの区切りを持つのは PC の中だけで、誰に見せるかはホストの操作の関所が決める（canReadItem は使わない）。
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { childOfBot, CLOSED, itemBytes, ItemError, LIMITS } from './contract.mjs';

const VERSION = 1;
// data が NULL の行は、消えた物の印。workspace の '' は個人
const SCHEMA = `
  CREATE TABLE items (
    workspace TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL UNIQUE, bot_id TEXT, bytes INTEGER NOT NULL, data TEXT,
    PRIMARY KEY (workspace, kind, id)
  );
  CREATE INDEX items_changed ON items (workspace, rev);
  CREATE INDEX items_of_bot ON items (workspace, bot_id) WHERE bot_id IS NOT NULL;
  PRAGMA user_version = ${VERSION};
`;

/** @param {{ file?: string, held?: DatabaseSync|null, capBytes?: number, now?: () => number }} o held: 読むだけで開いてある接続（止まったホストの読み手）。file の代わりに使う */
export function openItemStore({ file, held = null, capBytes = LIMITS.placeBytes, now = Date.now }) {
  const db = held ?? new DatabaseSync(file);
  try {
    if (!held) db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > VERSION) throw new Error(`正本の保存先が、このアプリより新しい版で作られている（${version} > ${VERSION}）`);
    if (version === 0) transaction(() => db.exec(SCHEMA));
  } catch (error) {
    db.close();
    throw error;
  }

  const sql = {
    item: db.prepare('SELECT rev, data FROM items WHERE workspace = ? AND kind = ? AND id = ?'),
    put: db.prepare(`INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace, kind, id)
      DO UPDATE SET rev = excluded.rev, bot_id = excluded.bot_id, bytes = excluded.bytes, data = excluded.data`),
    children: db.prepare('SELECT kind, id FROM items WHERE workspace = ? AND bot_id = ?'),
    bytes: db.prepare('SELECT coalesce(sum(bytes), 0) AS bytes FROM items'),
    last: db.prepare('SELECT coalesce(max(rev), 0) AS rev FROM items'),
    lastOf: db.prepare('SELECT coalesce(max(rev), 0) AS rev FROM items WHERE workspace = ?'),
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

  // 開くたびに変える。バックアップから戻すには閉じるので、戻した後は必ず違う epoch になる
  const epoch = randomUUID();
  const watchers = new Set();
  const workspaceOf = scope => scope.workspaceId ?? '';

  /** 書く前に見つけた食い違い。何も書かずに返す */
  function conflictsOf(workspace, items) {
    const closed = sql.item.get(workspace, CLOSED, CLOSED);
    if (closed?.data && items.some(item => item.kind !== CLOSED)) return [{ kind: CLOSED, id: CLOSED, rev: closed.rev }];
    const out = [];
    const bots = new Map(items.filter(item => item.kind === 'bot').map(item => [item.id, item.data !== null]));
    const missing = new Set();
    for (const { kind, id, base, json, data, held } of items) {
      if (json !== held.data && base !== held.rev) out.push({ kind, id, rev: held.rev });
      if (!data || !childOfBot(kind) || missing.has(data.botId)) continue;
      const bot = sql.item.get(workspace, 'bot', data.botId);
      if (bots.get(data.botId) ?? Boolean(bot?.data)) continue;
      missing.add(data.botId);
      out.push({ kind: 'bot', id: data.botId, rev: bot?.rev ?? 0 });
    }
    return out;
  }

  return {
    async read(scope, _viewer, { kinds, epoch: known, since, limit }) {
      const workspace = workspaceOf(scope);
      const last = sql.lastOf.get(workspace).rev;
      if ((known !== null && known !== epoch) || since > last) return { reset: true };
      const rows = db.prepare(`SELECT kind, id, rev, bytes, data FROM items WHERE workspace = ? AND rev > ?
        ${kinds ? `AND kind IN (${kinds.map(() => '?').join(', ')})` : ''} ORDER BY rev LIMIT ?`).iterate(workspace, since, ...(kinds ?? []), limit + 1);
      const page = [];
      let more = false, bytes = 0;
      for (const row of rows) {
        bytes += row.bytes;
        more = page.length === limit || (page.length > 0 && bytes > LIMITS.readBytes);
        if (more) break;
        page.push(row);
      }
      return {
        epoch,
        seq: more ? page.at(-1).rev : last,
        items: page.filter(r => r.data !== null).map(({ kind, id, rev, data }) => ({ kind, id, rev, data: JSON.parse(data) })),
        removed: page.filter(r => r.data === null).map(({ kind, id, rev }) => ({ kind, id, rev })),
        more,
      };
    },

    async write(scope, _viewer, sent) {
      const workspace = workspaceOf(scope);
      let changed = false;
      const result = transaction(() => {
        const items = sent.map(item => ({
          ...item, json: item.data === null ? null : JSON.stringify(item.data), held: sql.item.get(workspace, item.kind, item.id) ?? { rev: 0, data: null },
        }));
        const conflicts = conflictsOf(workspace, items);
        if (conflicts.length) return { conflicts };

        const before = sql.bytes.get().bytes;
        let rev = Math.max(sql.last.get().rev, now() - 1);
        const put = (kind, id, botId, json) => {
          sql.put.run(workspace, kind, id, ++rev, botId, json === null ? 0 : itemBytes(json), json);
          changed = true;
          return rev;
        };
        const revs = items.map(({ kind, id, data, json, held }) => {
          if (json === held.data) return held.rev;
          if (kind === 'bot' && json === null) for (const child of sql.children.all(workspace, id)) put(child.kind, child.id, null, null);
          return put(kind, id, data && childOfBot(kind) ? data.botId : null, json);
        });
        const after = sql.bytes.get().bytes;
        if (after > capBytes && after > before) throw new ItemError('FULL');
        return { seq: sql.lastOf.get(workspace).rev, revs };
      });
      if (changed) for (const watcher of watchers) if (watcher.workspace === workspace) watcher.onChange();
      return result;
    },

    async watch(scope, _viewer, onChange) {
      const watcher = { workspace: workspaceOf(scope), onChange };
      watchers.add(watcher);
      return () => { watchers.delete(watcher); };
    },

    close() { watchers.clear(); db.close(); },
  };
}
