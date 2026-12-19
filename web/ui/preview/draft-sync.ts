// 窓ごとにまだ届いていない下書きがある。変更した行と消した行だけを送る。
export type Changes<T> = { removed: string[]; rows: { id: string; index: number; value: T; last: boolean }[] };

export function changes<T>(before: T[], after: T[], key: (value: T) => string): Changes<T> {
  const old = new Map(before.map(value => [key(value), value]));
  const rows: Changes<T>['rows'] = [];
  after.forEach((value, index) => {
    const id = key(value);
    if (old.get(id) !== value) rows.push({ id, index, value, last:index === after.length - 1 });
    old.delete(id);
  });
  return { removed:[...old.keys()], rows };
}

export function applyChanges<T>(current: T[], delta: Changes<T>, key: (value: T) => string) {
  const removed = new Set(delta.removed);
  const next = current.filter(value => !removed.has(key(value)));
  for (const { id, index, value, last } of delta.rows) {
    const at = next.findIndex(item => key(item) === id);
    if (at >= 0) { next[at] = value; continue; }
    // 同じ末尾に同時に足したときも、両方の窓でコメント番号と重なり順をそろえる。
    let pos = index;
    while (last && pos < next.length && key(next[pos]) < id) pos++;
    next.splice(pos, 0, value);
  }
  return next;
}

export const windowId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
