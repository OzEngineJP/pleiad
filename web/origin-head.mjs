// 外で作った会話の頭（docs/specs/web.md）。
// 会話の一番上に弱い 1 行「Claude のターミナルで作った会話」を出し、閲覧用の会話（Antigravity）には本文の代わりに
// 一覧の記録から分かること（ステップ・最後の更新・作業ディレクトリ）を並べる。Pleiad で続けた後も同じ行を残す。
// 要素は呼び出し側から受け取る（block＝入れ物、paintFacts＝表の描画）。ここでは作らない。
import { t } from './i18n.mjs';
import { externalPlace, placeLine } from './row-origin.mjs';

/** 頭の行・表の印（paintHistoryBoundaries が発言と数え違えないよう、この属性で除く） */
export const ORIGIN_HEAD = 'data-origin-head';

/** 閲覧用の会話の、記録から分かること。値の無い項目は出さない */
export function originFacts(row, { relative }) {
  const facts = [];
  if (Number.isFinite(row?.stepCount)) facts.push([t('session.origin.facts.steps'), t('session.origin.facts.stepsValue', { count: row.stepCount })]);
  if (Number.isFinite(row?.lastModified)) facts.push([t('session.origin.facts.updated'), relative(row.lastModified)]);
  if (typeof row?.cwd === 'string' && row.cwd) facts.push([t('session.origin.facts.cwd'), row.cwd]);
  return facts;
}

/**
 * 頭を描き直す（paintCompactions のたびに、前の分を除いてから）。外で作った会話でなければ何も置かない。
 * floor は手前の発言をまだ描いていない印（区切りと同じ。手前が見えないのに頭だけが見えないように、全部描いた後に置く）。
 * 頭は渦巻き（.spine）の直後に置く。
 * @param {{ thread: HTMLElement, floor: unknown, row: any, label: string, logo: (id: string) => Node,
 *   append: (node: HTMLElement, key: string) => HTMLElement, relative: (at: number) => string,
 *   block: (className: string) => HTMLElement, paintFacts: (target: HTMLElement, facts: string[][]) => void }} o
 */
export function paintOriginHead({ thread, floor, row, label, logo, append, relative, block, paintFacts }) {
  for (const old of [...thread.children]) if (old.hasAttribute?.(ORIGIN_HEAD)) old.remove();
  const place = externalPlace(row);
  if (!place || floor) return;
  const line = block('origin-line');
  line.setAttribute(ORIGIN_HEAD, 'line');
  line.append(logo(row.backend), placeLine(label, place));
  const nodes = [line];
  const facts = row.viewOnly ? originFacts(row, { relative }) : [];
  if (facts.length) {
    const m = block('m');
    paintFacts(m, facts);
    const wrapped = append(m, 'origin-facts');
    wrapped.setAttribute(ORIGIN_HEAD, 'facts');
    nodes.push(wrapped);
  }
  const first = thread.firstElementChild;
  if (first?.classList?.contains('spine')) first.after(...nodes); else thread.prepend(...nodes);
}
