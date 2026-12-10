// チャンネルのボード（docs/design-system.md「チャンネルのボード」）の中身。DOM を持たない。
// 並びは 状態なし → ワークスペースの状態（組の順） → アーカイブ。スレッドは channels.threads の行（本文は読まない）を状態ごとに分け、最後の動き（activeAt）の新しい順。
// 組に無い状態の id（消した直後・古い行）は状態なしに入れる。印は一番強いもの 1 つ: あなた待ち ◆ > 作業中 > 未読。
import { ARCHIVE_STATUS } from './thread-statuses.mjs';

/** 印の強さ（大きいほど強い） */
const RANK = { '': 0, unread: 1, working: 2, waiting: 3 };

/**
 * スレッドの行の印
 * @param {{ state?: string, live?: Record<string, string>, unread?: boolean }} row
 * @returns {'waiting'|'working'|'unread'|''}
 */
export function rowMark(row) {
  const live = Object.values(row?.live ?? {});
  if (row?.state === 'waiting' || live.includes('waiting')) return 'waiting';
  if (row?.state === 'working' || live.includes('working')) return 'working';
  return row?.unread ? 'unread' : '';
}

/** いくつかの印のうち一番強いもの（畳んだ節の見出しに 1 つだけ出す） */
export function strongestMark(marks) {
  let best = '';
  for (const m of marks) if ((RANK[m] ?? 0) > RANK[best]) best = m;
  return best;
}

/**
 * ボードの列（縦の一覧では節）
 * @param {object} o
 * @param {Iterable<object>} o.rows channels.threads の行
 * @param {{ id: string, name: string, icon?: string }[]} o.statuses ワークスペースの状態（状態なし・アーカイブを除く）
 * @param {string|null} [o.channelCwd] チャンネルの作業場所（カードには、これと違うときだけ作業場所を出す）
 * @returns {{ id: string, name: string, icon?: string, kind: 'none'|'status'|'archive', cards: object[], mark: string }[]}
 */
export function boardGroups({ rows, statuses, channelCwd = null }) {
  const groups = [
    { id: '', name: '', kind: 'none', cards: [] },
    ...statuses.map((s) => ({ id: s.id, name: s.name, ...(s.icon ? { icon: s.icon } : {}), kind: 'status', cards: [] })),
    { id: ARCHIVE_STATUS, name: '', kind: 'archive', cards: [] },
  ];
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const r of rows) {
    const g = byId.get(r.statusId ?? '') ?? byId.get('');
    g.cards.push({
      threadId: r.threadId,
      title: r.title ?? '',
      cwd: r.cwd && r.cwd !== channelCwd ? r.cwd : '',
      count: r.count ?? 0,
      files: r.files ?? 0,
      unread: Boolean(r.unread),
      mark: rowMark(r),
      at: r.activeAt ?? r.lastAt ?? r.rootAt ?? 0,
    });
  }
  for (const g of groups) {
    g.cards.sort((a, b) => b.at - a.at);
    // アーカイブの印は数えない（終わったものの未読で目を引かない）
    g.mark = g.kind === 'archive' ? '' : strongestMark(g.cards.map((c) => c.mark));
  }
  return groups;
}

/**
 * 状態の並べ替えの行き先（moveStatus の beforeId）。dir は -1 = 左・上、1 = 右・下。動けなければ undefined
 * @param {{ id: string }[]} statuses
 * @param {string} statusId
 * @param {-1|1} dir
 * @returns {string|null|undefined} 前に置く状態の id（null は末尾）
 */
export function moveTarget(statuses, statusId, dir) {
  const i = statuses.findIndex((s) => s.id === statusId);
  if (i < 0) return undefined;
  const j = i + dir;
  if (j < 0 || j >= statuses.length) return undefined;
  if (dir < 0) return statuses[j].id;
  return statuses[j + 1]?.id ?? null;
}
