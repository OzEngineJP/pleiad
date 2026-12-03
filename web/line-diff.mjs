// 行単位の差分と、その見せ方（会話の文脈・フックの写し・同期で届いた変更で使う）。色ではなく − / + の記号と面の階調で見せる（.scx-lines）
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

import { visibleDiffLines } from './line-diff-model.mjs';
export { lineDiff } from './line-diff-model.mjs';

export function diffView(ops, present) {
  const box = el('div', 'scx-lines');
  if (present) {
    present(box, ops);
    return box;
  }
  for (const o of visibleDiffLines(ops)) {
    if ('skip' in o) {
      box.append(el('div', 'skip', t('sessionContext.diff.same', { count: o.skip })));
      continue;
    }
    const row = el('div', o.t === '-' ? 'del' : o.t === '+' ? 'add' : '');
    row.append(el('span', 'g', o.t === '-' ? '−' : o.t === '+' ? '+' : ''), el('span', null, o.s || ' '));
    box.append(row);
  }
  return box;
}
