// 通常の変更と初期同期で同じ版を使う。削除後は本文・図形を捨て、印と版だけ残す。
type Version = { n: number; sender: string; deleted: boolean };
type Row<T> = { id: string; version: Version; index: number; value: T; last: boolean };
export type Changes<T> = { removed: { id: string; version: Version }[]; rows: Row<T>[] };

// 同じ版の競合では削除を優先し、同種なら窓の印で順を決める。
function newer(a: Version, b: Version) {
  if (a.n !== b.n) return a.n > b.n;
  if (a.deleted !== b.deleted) return a.deleted;
  return a.sender > b.sender;
}

export function draftSync<T>(store: Map<string, T[]>, key: (value: T) => string, sender: string) {
  const versions = new Map<string, Map<string, Version>>();
  function history(group: string) {
    let map = versions.get(group);
    if (!map) versions.set(group, map = new Map());
    return map;
  }

  function changes(group: string, after: T[], removal: 'delete' | 'sent' = 'delete'): Changes<T> {
    const map = history(group);
    const old = new Map(store.get(group)?.map(value => [key(value), value]));
    const advance = (id: string, deleted: boolean) => {
      // 送信完了は送った版を消す。版を進めると、別窓で書いた次の版と並び、削除が勝ってしまう。
      const n = map.get(id)?.n ?? 0;
      const version = { n:deleted && removal === 'sent' ? n : n + 1, sender, deleted };
      map.set(id, version);
      return version;
    };
    const rows: Row<T>[] = [];
    after.forEach((value, index) => {
      const id = key(value);
      if (old.get(id) !== value) rows.push({ id, index, value, last:index === after.length - 1, version:advance(id, false) });
      old.delete(id);
    });
    return { removed:[...old.keys()].map(id => ({ id, version:advance(id, true) })), rows };
  }

  function* snapshots(): Generator<[string, Changes<T>]> {
    for (const [group, map] of versions) {
      const list = store.get(group) ?? [];
      const rows = list.map((value, index) => {
        const id = key(value);
        return { id, index, value, last:index === list.length - 1, version:map.get(id)! };
      });
      const removed = [...map].filter(([, v]) => v.deleted).map(([id, version]) => ({ id, version }));
      yield [group, { rows, removed }];
    }
  }

  function apply(group: string, delta: Changes<T>) {
    const map = history(group);
    const accept = ({ id, version }: { id: string; version: Version }) => {
      const old = map.get(id);
      if (old && !newer(version, old)) return false;
      map.set(id, version);
      return true;
    };
    const removed = new Set(delta.removed.filter(accept).map(row => row.id));
    const rows = delta.rows.filter(accept);
    const current = store.get(group) ?? [];
    const next = current.filter(value => !removed.has(key(value)));
    if (!rows.length && next.length === current.length) return;
    for (const { id, index, value, last } of rows) {
      const at = next.findIndex(item => key(item) === id);
      if (at >= 0) { next[at] = value; continue; }
      // 同じ末尾に同時に足したときも、両方の窓でコメント番号と重なり順をそろえる。
      let pos = index;
      while (last && pos < next.length && key(next[pos]) < id) pos++;
      next.splice(pos, 0, value);
    }
    return next;
  }
  return { changes, snapshots, apply };
}

export const windowId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
