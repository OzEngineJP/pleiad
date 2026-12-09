// ToDo の題（core と画面が同じ決まりで使う。DOM を持たない）。
// 題は AI か人が付けたとき（item.title）だけ保存する。無い項目は本文から作って見せる（保存しない）:
// 本文の最初の行の、最初の「。」か「（」の手前まで。長ければ DERIVED_TITLE_MAX 字で切って「…」。「、」では切らない。
// 本文がそのまま題に収まる（切っていない）ときは、本文を空として見せる（同じ字を 2 回見せない）。

/** 作った題の長さの上限（字。超えたらここで切って「…」）。docs/specs/web.md の ToDo の節 */
export const DERIVED_TITLE_MAX = 30;

const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();

/** 本文から作る題と、本文の全部が題に入ったか（whole）。Markdown の見出し・箇条の印は外す */
export function deriveTitle(text) {
  const first = String(text ?? '').split(/\r?\n/).map(line => line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, '').trim()).find(Boolean) ?? '';
  const line = oneLine(first);
  const stop = line.search(/[。（]/);
  const head = stop > 0 ? line.slice(0, stop) : line;
  const chars = [...head];
  const cut = chars.length > DERIVED_TITLE_MAX;
  const title = cut ? `${chars.slice(0, DERIVED_TITLE_MAX).join('')}…` : head;
  return { title, whole: !cut && head === oneLine(text) };
}

/** 項目の題（付けた題、無ければ本文から作った題） */
export function todoTitle(item) {
  const given = oneLine(item?.title);
  return given || deriveTitle(item?.text).title;
}

/** ページに出す本文。題が無く、本文がそのまま題になったときは空 */
export function todoBody(item) {
  const text = String(item?.text ?? '');
  if (oneLine(item?.title)) return text;
  return deriveTitle(text).whole ? '' : text;
}
