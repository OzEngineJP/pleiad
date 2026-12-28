// 音声入力の整えた文で、変わった字の範囲（色を付ける所）と、書き続けた後の「話した所」の位置（承認済み 2026-12-28）。画面の部品に依らない計算だけを置く。

/**
 * before の中の範囲 [from, to) が、after へ変わった後もそのまま残る位置。範囲の中が直されていたら null。
 * 後ろの書き足し（範囲の終わりまで先頭が一致）か、前の書き足し（範囲の先頭から末尾が一致）を見る
 */
export function trackSpan(before, after, [from, to]) {
  const shift = after.length - before.length;
  const head = after.startsWith(before.slice(0, to)), tail = after.endsWith(before.slice(from));
  // 同じ文が並んで両方に当てはまると、どちらが話した所か決められない
  if (head && tail && shift) return null;
  return head ? [from, to] : tail ? [from + shift, to + shift] : null;
}

/**
 * after の中の、before から増えた（置き換わった）字の範囲 [from, to)（UTF-16 の位置）。消しただけの所には付けない。
 * 変わらない 1 字を挟んで並ぶ範囲はつなぐ（読点・句点は挟まない）
 */
export function changedSpans(before, after) {
  const a = Array.from(before), b = Array.from(after);
  const cols = b.length + 1;
  const common = new Uint16Array((a.length + 1) * cols);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    common[i * cols + j] = a[i] === b[j] ? common[(i + 1) * cols + j + 1] + 1 : Math.max(common[(i + 1) * cols + j], common[i * cols + j + 1]);
  }
  const fresh = new Array(b.length).fill(false);
  for (let i = 0, j = 0; j < b.length;) {
    if (i < a.length && a[i] === b[j]) { i++; j++; }
    else if (i < a.length && common[(i + 1) * cols + j] >= common[i * cols + j + 1]) i++;
    else fresh[j++] = true;
  }
  for (let j = 1; j + 1 < b.length; j++) if (!fresh[j] && fresh[j - 1] && fresh[j + 1] && !'、。'.includes(b[j])) fresh[j] = true;
  const spans = [];
  let at = 0;
  b.forEach((ch, j) => {
    if (fresh[j]) {
      if (spans.at(-1)?.[1] === at) spans.at(-1)[1] += ch.length;
      else spans.push([at, at + ch.length]);
    }
    at += ch.length;
  });
  return spans;
}
