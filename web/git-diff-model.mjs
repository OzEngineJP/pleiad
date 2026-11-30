/** 削除の行と追加の行の、共通の頭と尻を除いた所 [from, to)（同じ・全部違うときは null） */
export function wordRange(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  // 絵文字などのサロゲートペアの間で切らない（頭は上位サロゲートの手前へ、尻は下位サロゲートの手前を含める）
  const high = (c) => c >= 0xD800 && c <= 0xDBFF, low = (c) => c >= 0xDC00 && c <= 0xDFFF;
  if (p > 0 && high(a.charCodeAt(p - 1))) p--;
  if (q > 0 && low(a.charCodeAt(a.length - q))) q--;
  return p + q < Math.max(a.length, b.length) ? { a: [p, a.length - q], b: [p, b.length - q] } : null;
}

/**
 * 差分（core の { hunks: [{ oldStart, oldCount, newStart, newCount, section, lines }] }）→ 並び。
 * 要素は { rows: [{ t: 'a'|'d'|'c', s, o?, n?, w? }] }（変更のかたまり）か { gap: true, from, to, delta }（変わっていない行。新側の from〜to）。
 * after（差分の後ろ側のファイルの全行）があれば、畳みの前後も作る。無ければ、ハンクの間だけ畳む（開けない）
 */
/** @typedef {{t: 'a' | 'd' | 'c', s: string, o?: number, n?: number, w?: number[]}} DiffRow */
/** @typedef {{oldCount: number, oldStart: number, newCount: number, newStart: number, section?: string, lines: {t: string, s: string}[]}} DiffHunk */
/** @typedef {{after?: string[] | null, hunks?: DiffHunk[], binary?: boolean, truncated?: boolean}} GitDiff */
/** @typedef {{gap: true, from: number, to: number, delta: number, section: string} | {gap?: false, rows: DiffRow[]}} DiffItem */
/** @param {GitDiff} diff @returns {DiffItem[]} */
export function buildItems(diff) {
  /** @type {DiffItem[]} */
  const items = [];
  let prevN = 0, lastDelta = 0;
  const after = diff.after ?? null;
  const gap = (from, to, delta, section = '') => { if (to >= from) items.push({ gap: true, from, to, delta, section }); };
  for (const h of diff.hunks ?? []) {
    // 「-3,0」「+3,0」は「3 行目の後ろ」の意味なので、行は 4 行目から数える
    let o = h.oldCount === 0 ? h.oldStart + 1 : h.oldStart;
    let n = h.newCount === 0 ? h.newStart + 1 : h.newStart;
    if (n > prevN + 1) gap(prevN + 1, n - 1, o - n, h.section ?? '');
    /** @type {DiffRow[]} */
    const rows = [];
    for (const line of h.lines) {
      if (line.t === '+') rows.push({ t: 'a', s: line.s, n: n++ });
      else if (line.t === '-') rows.push({ t: 'd', s: line.s, o: o++ });
      else rows.push({ t: 'c', s: line.s, o: o++, n: n++ });
    }
    for (let i = 0; i < rows.length;) {
      if (rows[i].t !== 'd') { i++; continue; }
      let j = i; while (j < rows.length && rows[j].t === 'd') j++;
      let k = j; while (k < rows.length && rows[k].t === 'a') k++;
      for (let x = 0; x < Math.min(j - i, k - j); x++) {
        const range = wordRange(rows[i + x].s, rows[j + x].s);
        if (range) { rows[i + x].w = range.a; rows[j + x].w = range.b; }
      }
      i = k;
    }
    items.push({ rows });
    prevN = n - 1;
    lastDelta = o - n;
  }
  if (after && after.length > prevN) gap(prevN + 1, after.length, lastDelta);
  return items;
}

/** @param {DiffRow[]} rows @returns {[DiffRow | undefined, DiffRow | undefined][]} */
export function pairRows(rows) {
  const pairs = [];
  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    if (row.t === 'c') {
      pairs.push([row, row]);
      index++;
      continue;
    }
    const removed = [], added = [];
    while (rows[index]?.t === 'd') removed.push(rows[index++]);
    while (rows[index]?.t === 'a') added.push(rows[index++]);
    for (let pair = 0; pair < Math.max(removed.length, added.length); pair++) pairs.push([removed[pair], added[pair]]);
  }
  return pairs;
}

/** @param {Extract<DiffItem, {gap: true}>} gap @param {GitDiff['after']} after */
export function gapSection(gap, after) {
  const section = gap.section || after?.slice(0, gap.from - 1).findLast(line => /^(export )?(default )?(async )?(function|class) /.test(line));
  return section?.trim().slice(0, 60);
}

