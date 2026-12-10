// 会話の一覧（WS の listSessions）を、画面が一覧を開いていない間だけ小さく返す（window）。
// 一覧を開いたら画面は window を付けずに頼み直し、全部を受ける（並び・フィルター・未読の印は今までどおり）。
// 古いホストは window を知らずに全部を返し、画面はどちらの返事も同じに扱う。
// 返す行（元の並びのまま）:
//   - 先頭から size 件（いちばん最近動いたもの。端末の起動時に「いちばん新しい会話」を開く元）
//   - 未読の完了・中断した会話（開いた脇の ≡ の印の数に入る）
//   - keep の会話（今開いている・開いていた会話）と、その親の鎖、その根の下の子すべて（子の一覧・親の引き）
//   - 返す行すべての親の鎖（親が無い子は一覧で根として出てしまうので、親は必ず付ける）

export const WINDOW_MAX = 500;

const parentIdOf = row => row?.delegation?.parentSessionId ?? row?.parent?.sessionId ?? null;

function needsAttention(row) {
  if (row?.interrupted) return true;
  return Number.isFinite(row?.completedAt) && !(Number.isFinite(row.readAt) && row.readAt >= row.completedAt);
}

/**
 * @param {Array<object>} rows 一覧の行（新しい順）
 * @param {{ size?: number, keep?: unknown[] }} o
 * @returns {Array<object>} 絞った行（元の並び）。size が無効なら rows そのまま
 */
export function windowRows(rows, { size, keep = [] } = {}) {
  const limit = Number.isInteger(size) && size > 0 ? Math.min(size, WINDOW_MAX) : 0;
  if (!limit || rows.length <= limit) return rows;
  const byId = new Map(rows.map(row => [row.id, row]));
  const children = new Map();
  for (const row of rows) {
    const parent = parentIdOf(row);
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row.id);
  }
  const include = new Set();
  rows.forEach((row, index) => { if (index < limit || needsAttention(row)) include.add(row.id); });
  const wanted = (Array.isArray(keep) ? keep : []).filter(id => typeof id === 'string' && byId.has(id)).slice(0, 20);
  for (const id of wanted) include.add(id);
  const ancestors = id => {
    const chain = [];
    const seen = new Set([id]);
    for (let parent = parentIdOf(byId.get(id)); parent && byId.has(parent) && !seen.has(parent); parent = parentIdOf(byId.get(parent))) {
      seen.add(parent);
      chain.push(parent);
    }
    return chain;
  };
  // keep の根の下は、孫まで全部（子のモーダル・親の引きが、一覧を開かなくても働く）
  const down = [];
  for (const id of wanted) {
    const chain = ancestors(id);
    down.push(chain.at(-1) ?? id);
    for (const parent of chain) include.add(parent);
  }
  const walked = new Set();
  const stack = [...new Set(down)];
  while (stack.length) {
    const id = stack.pop();
    if (walked.has(id)) continue;
    walked.add(id);
    for (const child of children.get(id) ?? []) {
      include.add(child);
      stack.push(child);
    }
  }
  for (const id of [...include]) for (const parent of ancestors(id)) include.add(parent);
  return rows.filter(row => include.has(row.id));
}
