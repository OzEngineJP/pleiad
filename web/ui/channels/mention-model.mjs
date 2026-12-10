// 入力欄の「@」の補完の判定（画面を持たない純関数）。MentionList.tsx が使う。
// 判定: 行頭・空白・CJK・開き括弧の直後の `@` だけ（メールの形や URL の中では出さない）。
const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

/** カーソル位置の `@名前` を取り出す。候補を出す条件を満たさなければ null */
export function mentionToken(value, caret = String(value ?? '').length, end = caret) {
  const text = String(value ?? '');
  if (caret !== end || caret < 0 || caret > text.length) return null;
  const start = text.lastIndexOf('@', caret - 1);
  if (start < 0 || start >= caret) return null;
  if (start && !/[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（(「『、。，,]/u.test(text[start - 1])) return null;
  const query = text.slice(start + 1, caret);
  if (/[\s@]/.test(query) || query.length > 40) return null;
  // 名前の途中（後ろに名前の続きがある）なら、続きまで置き換える
  const tail = /^[^\s@]*/.exec(text.slice(caret))[0];
  return { query, start, end: caret + tail.length };
}

/**
 * 候補の絞り込み。名前の前方一致 → 部分一致。元の並び（メンバーの並び）は保つ。
 * @param {{ name: string }[]} candidates
 */
export function filterCandidates(candidates, query) {
  const needle = fold(query);
  const rank = (c) => {
    const name = fold(c.name);
    if (!needle || name.startsWith(needle)) return 0;
    return name.includes(needle) ? 1 : -1;
  };
  return candidates.map((c, i) => ({ c, r: rank(c), i })).filter((x) => x.r >= 0).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c);
}
