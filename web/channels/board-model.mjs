// チャンネルのボードの中身。DOM を持たない。
// 並びは 状態なし → チャンネルの状態（組の順） → アーカイブ。スレッドは channels.threads の行（本文は読まない）を状態ごとに分け、最後の動き（activeAt）の新しい順。
// 組に無い状態の id（消した直後・古い行）は状態なしに入れる。
// 印は脇のスレッドの行と同じ印の状態（web/sidebar-rows.mjs の threadMarkState）。畳んだ節の見出しは脇のチャンネルの行と同じまとめ方（combineMarkStates）。
// 列は人の決めた状態のまま。実行の状態（作業中・あなた待ち・失敗など）は印だけで出す。
import { ARCHIVE_STATUS } from './thread-statuses.mjs';
import { threadMarkState } from '../sidebar-rows.mjs';
import { combineMarkStates } from '../sidebar-marks.mjs';

/** 印の状態の既定。走っている会話の集合を持たないので、行の state・live から読む（ほかのホストの行と同じ） */
const rowMarkOf = (row) => threadMarkState(row, {}, { remote: true });

/**
 * ボードの列（縦の一覧では節）
 * @param {object} o
 * @param {Iterable<object>} o.rows channels.threads の行
 * @param {{ id: string, name: string, icon?: string }[]} o.statuses チャンネルの状態（状態なし・アーカイブを除く）
 * @param {string|null} [o.channelCwd] チャンネルの作業場所（カードには、これと違うときだけ作業場所を出す）
 * @param {(row: object) => object} [o.markOf] 行の印の状態（rowMarkState の形）。呼ぶ側は走っている会話の集合を見て渡す
 * @param {Record<string, number>} [o.totals] 状態ごとの本当の件数（channels.threads の statusTotals）。無ければ読めた枚数
 * @param {Record<string, { hasMore?: boolean, page?: number }>} [o.paging] 状態ごとの続きの有無と読み込みの版
 * @returns {{ id: string, name: string, icon?: string, kind: 'none'|'status'|'archive', cards: object[], mark: object|null, total: number, hasMore: boolean, page: number }[]}
 */
export function boardGroups({ rows, statuses, channelCwd = null, markOf = rowMarkOf, totals = null, paging = {} }) {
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
      unread: Boolean(r.unread),
      mark: markOf(r),
      at: r.activeAt ?? r.lastAt ?? r.rootAt ?? 0,
    });
  }
  for (const g of groups) {
    g.cards.sort((a, b) => b.at - a.at);
    // アーカイブの印は数えない（終わったものの未読で目を引かない）
    g.mark = g.kind === 'archive' ? null : combineMarkStates(g.cards, (c) => c.mark);
    g.total = totals ? totals[g.id] ?? 0 : g.cards.length;
    g.hasMore = Boolean(paging?.[g.id]?.hasMore);
    g.page = paging?.[g.id]?.page ?? 0;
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
