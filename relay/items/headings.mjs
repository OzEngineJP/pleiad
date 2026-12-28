// 空白だけの名前は操作で付けられない。記録も見出しと同じ権限・同じ取引で読み書きする。
export const RENAME_LOG = ' ';
const retention = 90 * 86400000;
const validName = s => typeof s === 'string' && s.trim() && s.length <= 200;

export function headingRenames(mirror, now = Date.now()) {
  const rows = mirror.get('heading', RENAME_LOG)?.data.renames;
  return Array.isArray(rows) ? rows.slice(-96).filter(r => validName(r?.from) && (r.to === null || validName(r.to))
    && Number.isSafeInteger(r.at) && r.at >= now - retention && r.at <= now + 60000) : [];
}

// 端末とホストで同じ変更を作る。器を作らず会話に直接付けた状態も記録する。
export function headingChange(mirror, from, to) {
  const now = Date.now();
  const previous = headingRenames(mirror, now).findLast(r => r.from === from)?.at;
  return m => {
    if (!validName(from) || from === to || (to && !validName(to))) return [];
    const rows = headingRenames(m, now);
    // 食い違いで作り直す間に同じ元の名前が動いたら、先に通った操作に従う。
    if (rows.findLast(r => r.from === from)?.at !== previous) return [];
    const at = Math.max(now, (rows.at(-1)?.at ?? 0) + 1);
    // 200 文字の名前が両方とも JSON で 6 倍になっても 256 KiB に収める。
    const renames = [...rows.slice(-95), { from, to: to || null, at }];
    const writes = [m.change('heading', RENAME_LOG, { icon: '', order: 0, renames })];
    const source = m.get('heading', from)?.data;
    if (!source) return writes;
    writes.push(m.change('heading', from, null));
    if (to) {
      const held = m.get('heading', to)?.data;
      const createdAt = [source.createdAt, held?.createdAt].filter(Boolean).sort()[0];
      writes.push(m.change('heading', to, {
        ...source, ...held, icon: held?.icon || source.icon,
        order: held ? Math.min(source.order, held.order) : source.order,
        ...(createdAt ? { createdAt } : {}),
      }));
    }
    return writes;
  };
}

// 状態を付けた時刻より後の操作を保存順にたどる。途中の名前には書き換えない。
export function renamedStatus(rows, status, since, joinedAt = 0) {
  let last;
  for (const row of rows) {
    if (row.from !== status || row.at < since || row.at <= joinedAt) continue;
    last = row;
    status = row.to;
  }
  return last;
}
