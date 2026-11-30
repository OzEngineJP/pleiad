// git パネルの差分の組み立て（docs/design-system.md「git の動き」、ADR 0135）。行番号（旧・新）・語の強調・変わっていない行の畳みと展開・
// インライン / 左右。色は --diff-*（差分と状態の文字だけに使う族）。DOM に触れない buildItems / wordRange と、文字列を返す diffHTML。
import { t } from './i18n.mjs';
import { gapIcon } from './icons.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

import { buildItems, gapSection, pairRows } from './git-diff-model.mjs';
export { buildItems, wordRange } from './git-diff-model.mjs';

const code = (r) => {
  if (!r.w || r.w[1] <= r.w[0]) return esc(r.s);
  return `${esc(r.s.slice(0, r.w[0]))}<span class="wd">${esc(r.s.slice(r.w[0], r.w[1]))}</span>${esc(r.s.slice(r.w[1]))}`;
};
const sign = (type) => (type === 'a' ? '+' : type === 'd' ? '−' : ' ');
const inlineRow = (r) => `<div class="dl ${r.t}"><span class="ln o">${r.o ?? ''}</span><span class="ln n">${r.n ?? ''}</span><span class="sg">${sign(r.t)}</span><span class="code">${code(r)}</span></div>`;
const half = (r, side) => (r
  ? `<div class="hc ${r.t}"><span class="ln">${side === 'L' ? r.o : r.n}</span><span class="sg">${sign(r.t)}</span><span class="code">${code(r)}</span></div>`
  : '<div class="hc f" aria-hidden="true"><span class="ln"></span><span class="sg"></span><span class="code"> </span></div>');

/** 左右の行（削除の連なりと続く追加の連なりを横に組にする） */
function sideRows(rows) {
  return pairRows(rows).map(([left, right]) => half(left, 'L') + half(right, 'R')).join('');
}

/** 畳みの行の文。節の見出し（直前の関数）が分かれば添える */
function gapLabel(g, after) {
  // 直前の関数は、続くハンクの見出し（git の funcname。言語によらない）を使う。無ければ JS の関数・クラスの行を探す
  const section = gapSection(g, after);
  return `<span>${gapIcon}${esc(t('git.gapLines', { count: g.to - g.from + 1 }))}${section ? ` · <code>${esc(section)}</code>` : ''}</span>`;
}

/**
 * 差分の本文の HTML。mode は 'inline' | 'side'、open は開いた畳みの番号の Set。
 * 変更のかたまりの先頭の行に data-ch（前の変更・次の変更の移動先）を付ける。changes は変更のかたまりの数
 */
export function diffHTML(diff, { mode = 'inline', open = new Set() } = {}) {
  const items = buildItems(diff);
  const after = diff.after ?? null;
  let html = '', gi = 0, ci = 0;
  for (const it of items) {
    if (it.gap) {
      const id = gi++;
      if (open.has(id) && after) {
        const rows = Array.from({ length: it.to - it.from + 1 }, (_, x) => ({ t: 'c', s: after[it.from - 1 + x] ?? '', o: it.from + x + it.delta, n: it.from + x }));
        html += `<div class="dgap-lines">${mode === 'side' ? sideRows(rows) : rows.map(inlineRow).join('')}</div>`;
      } else html += `<button type="button" class="dgap" data-gap="${id}" aria-expanded="false"${after ? '' : ' disabled'} title="${esc(t('git.gapOpen'))}">${gapLabel(it, after)}</button>`;
      continue;
    }
    if (mode === 'side') {
      let i = 0;
      while (i < it.rows.length) {
        if (it.rows[i].t === 'c') { html += half(it.rows[i], 'L') + half(it.rows[i], 'R'); i++; continue; }
        let j = i; while (j < it.rows.length && it.rows[j].t !== 'c') j++;
        html += sideRows(it.rows.slice(i, j)).replace('<div class="hc', `<div data-ch="${ci++}" class="hc`);
        i = j;
      }
    } else {
      let prev = 'c';
      for (const r of it.rows) {
        html += r.t !== 'c' && prev === 'c' ? inlineRow(r).replace('<div class="dl', `<div data-ch="${ci++}" class="dl`) : inlineRow(r);
        prev = r.t;
      }
    }
  }
  return { html: mode === 'side' ? `<div class="sbs">${html}</div>` : `<div class="din">${html}</div>`, changes: ci, gaps: gi };
}
