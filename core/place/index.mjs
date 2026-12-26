// 正本の置き場の選び方（docs/specs/remote-relay.md）。ワークスペースごとに写し（relay/items/mirror.mjs）を 1 つ持ち、今のつなぎ先へつなぐ。
//
//   place.db         PC の中の正本。移行後も受け取られなかった物だけ読む
//   place-mirror.db  ワークスペースごとの、つなぎ先・ためた書き込み・写し。つなぎ先の設定の正はここ（替えるのと、ためた分の引き継ぎを 1 回の取引にするため）
//
// つなぎ先（target）の名前は、'pc'・'none' と、サーバーが provide する時に決める文字列（移行の印 closed の to と同じ）。
// 置き場の資格と通信は provide する側が持ち、ここは知らない。
import path from 'node:path';
import { childOfBot, ItemError } from '../../relay/items/contract.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';
import { loadSqlite } from '../db.mjs';
import { OWNER } from '../rows/place.mjs';
import { assertNotGuarded } from '../test-guard.mjs';

/** つなぎ先の名前: PC の中 */
export const PC = 'pc';
/** 誰のデータも開いていない時（ログインの画面・入っていない組織）のつなぎ先。空で、書けない */
export const NONE = 'none';
const nothing = {
  read: async () => ({ epoch: NONE, seq: 0, items: [], removed: [], more: false }),
  write: async () => { throw new ItemError('FORBIDDEN'); },
  watch: async () => () => {},
};
export const viewer = Object.freeze({ uid: OWNER });
export const scopeOf = workspaceId => ({ workspaceId, ownerUid: OWNER });

// workspace の '' は個人
const SCHEMA = `
  PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS mirrors (workspace TEXT PRIMARY KEY, target TEXT NOT NULL, queue TEXT NOT NULL, copy TEXT) WITHOUT ROWID;
`;

/**
 * 開いて、PC の中の正本を読み終えてから返す。ほかのつなぎ先は、前に読んだ写しのまま返り、provide されてから追いつく。
 * @param {{ dataDir: string, teams?: string[], kinds?: string[]|null, openDb?: ((name: string) => import('node:sqlite').DatabaseSync|null)|null, onError: (code: string) => void }} o kinds: 写しに読む種類を絞る（止まっているホストの読み手）。openDb: 名前から読むだけの接続を返す（無ければ null）。渡すと dataDir には何も書かない（止まっているホストの読み手）。teams: PC に物がある組織。まだ開いたことが無くても、ここで開く。onError: 続けられる失敗。続けて同じなら 1 回だけ。中身を含みうる文は渡さず、種類だけ
 */
export async function openPlaces({ dataDir, teams = [], kinds = null, openDb = null, onError }) {
  assertNotGuarded(dataDir, 'open the place in');
  const { DatabaseSync } = loadSqlite();
  // 静的に読むと、node:sqlite の警告が loadSqlite より先に出る
  const { openItemStore } = await import('../../relay/items/sqlite.mjs');
  // 読むだけの時に無いファイルは、メモリの空の DB で足りる
  const fileOf = name => (openDb ? ':memory:' : path.join(dataDir, name));
  const pc = openItemStore({ file: fileOf('place.db'), held: openDb?.('place.db'), capBytes: Infinity });   // 合計の上限は、Plus と自分のサーバーの物
  let db;
  try {
    db = openDb?.('place-mirror.db');
    if (!db) {
      db = new DatabaseSync(fileOf('place-mirror.db'));
      db.exec(SCHEMA);
    }
  } catch (error) {
    pc.close();
    db?.close();
    throw error;
  }
  const sql = {
    all: db.prepare('SELECT workspace FROM mirrors'),
    get: db.prepare('SELECT target, queue, copy FROM mirrors WHERE workspace = ?'),
    put: db.prepare('INSERT INTO mirrors VALUES (?, ?, ?, ?) ON CONFLICT (workspace) DO UPDATE SET target = excluded.target, queue = excluded.queue, copy = excluded.copy'),
    putQueue: db.prepare('UPDATE mirrors SET queue = ? WHERE workspace = ?'),
  };

  const places = new Map([[PC, pc], [NONE, nothing]]);
  const mirrors = new Map();   // workspaceId → { mirror, ready }
  const listeners = new Set();

  function diskOf(workspace) {
    const fresh = { target: PC, queue: '[]', copy: null };
    if (!openDb && !sql.get.get(workspace)) sql.put.run(workspace, fresh.target, fresh.queue, fresh.copy);
    return {
      load() {
        const { target, queue, copy } = sql.get.get(workspace) ?? fresh;
        return { key: target, queue: JSON.parse(queue), copy: JSON.parse(copy) };
      },
      save({ key, queue, copy }) {
        if (openDb) return;
        // PC の中の正本は隣のファイルにあるので、写しを残さない
        if (copy) sql.put.run(workspace, key, JSON.stringify(queue), key === PC ? null : JSON.stringify(copy()));
        else sql.putQueue.run(JSON.stringify(queue), workspace);
      },
    };
  }

  function open(workspaceId) {
    let said = null;
    const mirror = createMirror({
      key: PC, scope: scopeOf(workspaceId), viewer, kinds, disk: diskOf(workspaceId ?? ''),
      onError(error) {
        const code = String(error?.code ?? error?.name ?? 'Error');
        if (code !== said) onError(code);
        said = code;
      },
    });
    // 移行で残った物は、書き込みの基準や Plus の写しには混ぜない。
    let local;
    const active = () => local?.target === mirror.key;
    const view = Object.create(mirror);
    view.get = (kind, id) => mirror.get(kind, id) ?? (active() ? local.items.get(kind)?.get(id) : undefined);
    view.list = (kind) => {
      const list = mirror.list(kind);
      if (active()) for (const item of local.items.get(kind)?.values() ?? []) {
        if (!mirror.get(kind, item.id)) list.push(item);
      }
      return list;
    };
    function forget(source, marks) {
      source.onTaken(marks);
      for (const { kind, id } of marks) source.items.get(kind).delete(id);
    }
    view.write = async build => {
      if (!active()) return mirror.write(build);
      const source = local;
      let removed;
      const result = await mirror.write(() => {
        if (!active() || local !== source) throw new ItemError('CONFLICT');
        // 食い違いで作り直すたびに、今も PC だけにある削除対象を分ける。
        removed = [];
        return build(view).filter(({ kind, id, data }, index) => {
          if (data !== null || !source.items.get(kind)?.has(id) || mirror.get(kind, id)) return true;
          removed.push({ kind, id, index });
          return false;
        });
      });
      // 一緒に送る変更が断られた時は、PC の物も残す。
      if (removed.length) {
        const marks = removed.map(({ kind, id }) => ({ kind, id }));
        // Plus と同じく bot の子も消す。返す版の数は明示された変更の分だけ。
        const bots = new Set(marks.filter(m => m.kind === 'bot').map(m => m.id));
        if (bots.size) {
          const explicit = new Set(marks.map(({ kind, id }) => source.items.get(kind).get(id)));
          for (const [kind, items] of source.items) {
            if (!childOfBot(kind)) continue;
            for (const item of items.values()) {
              if (bots.has(item.data.botId) && !explicit.has(item)) marks.push({ kind, id: item.id });
            }
          }
        }
        forget(source, marks);
        if (active() && local === source) changed(marks);
        // Plus に無い物の版は 0。返す番号の並びを要求に合わせる。
        for (const { index } of removed) result.revs?.splice(index, 0, 0);
      }
      return result;
    };
    function changed(marks) {
      // 一度 Plus に入った物は、以後見えなくなっても古い参加者の並びなどを復活させない。
      if (active()) {
        const taken = [];
        for (const [kind, items] of local.items) for (const { id, data } of items.values()) {
          if (mirror.get(kind, id)?.rev > 0 || mirror.isRemoved(kind, id)
            || (childOfBot(kind) && mirror.isRemoved('bot', data.botId))) taken.push({ kind, id });
        }
        if (taken.length) forget(local, taken);
      }
      said = null;
      for (const listener of listeners) listener(workspaceId, marks);
    }
    mirror.onChange(changed);
    view.forHost = id => {
      if (active()) local.onHost(id);
      return mirror;
    };
    function setLeft(target, left, onTaken, onHost) {
      const items = new Map();
      for (const { kind, id, rev, data } of left) {
        if (!items.has(kind)) items.set(kind, new Map());
        items.get(kind).set(id, { id, rev, data, localOnly: true });
      }
      local = left.length ? { target, items, onTaken, onHost } : null;
      if (mirror.key === target) changed(null);
    }
    const entry = { mirror: view, setLeft, ready: mirror.connect(places.get(mirror.key) ?? null) };
    mirrors.set(workspaceId, entry);
    return entry;
  }

  const of = (workspaceId) => { const { mirror } = mirrors.get(workspaceId) ?? open(workspaceId); return mirror; };

  function close() {
    for (const { mirror } of mirrors.values()) try { mirror.close(); } catch (error) { onError(String(error?.code ?? error?.name)); }
    db.close();
    pc.close();
  }

  try {
    open(null);
    for (const workspace of new Set([...sql.all.all().map(row => row.workspace), ...teams])) if (workspace !== '') open(workspace);
    for (const { mirror, ready } of mirrors.values()) if (mirror.key === PC && !await ready) throw new Error('place: could not read place.db');
  } catch (error) {
    close();
    throw error;
  }

  return {
    /** そのワークスペースの写し（null は個人）。初めてのワークスペースは空で始まり、読めたら onChange(null) が来る */
    of,
    /** 元の持ち主が同じ組織を開いている間だけ、PC に残った物を補う */
    setLeft(workspaceId, target, items, onTaken, onHost) {
      (mirrors.get(workspaceId) ?? open(workspaceId)).setLeft(target, items, onTaken, onHost);
    },
    /** 一度でも of で開いた、全部のワークスペースの物 */
    all: kind => [...mirrors].flatMap(([workspaceId, { mirror }]) => mirror.list(kind).map(item => ({ workspaceId, ...item }))),
    /** 一度でも of で開いたワークスペース（null は個人） */
    workspaces: () => [...mirrors.keys()],
    /** 今のつなぎ先で、確かに消された物か。手元に残した物を消す前に見る（relay/items/mirror.mjs の isRemoved） */
    isRemoved: (workspaceId, kind, id) => of(workspaceId).isRemoved(kind, id),
    /** 全部のワークスペースの mirror.onChange をまとめて受ける @param {(workspaceId: string|null, marks: { kind: string, id: string }[]|null) => void} listener 返り値でやめる */
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /** つなぎ先の置き場を渡す。使えなくなったら null（ログアウトなど）。そのつなぎ先を使っているワークスペースがつながり直す */
    provide(target, place) {
      if (place) places.set(target, place); else places.delete(target);
      for (const { mirror } of mirrors.values()) if (mirror.key === target) void mirror.connect(place);
    },
    /** つなぎ先の置き場（relay/items/contract.mjs の Place）。無ければ undefined。移行が、行き先と元を直に読み書きするのに使う */
    placeOf: target => places.get(target),
    /** 今のつなぎ先の名前 */
    targetOf: workspaceId => of(workspaceId).key,
    /** ほかの道で届かなかった時に、そのワークスペースの写しのつながりを確かめ直す */
    check: workspaceId => of(workspaceId).check(),
    /** つなぎ先を替える。行き先を全部読めなければ、何も変えずに投げる。元に closed があれば、ためた分も持っていく。unless は mirror.mjs の switchTo と同じ */
    async switchTo(workspaceId, target, unless) {
      const place = places.get(target);
      if (!place) throw new ItemError('OFFLINE');
      await of(workspaceId).switchTo(target, place, unless);
    },
    close,
  };
}
