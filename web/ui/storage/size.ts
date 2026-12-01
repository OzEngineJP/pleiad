/**
 * 保存容量の表記。10 進（1 GB = 1000 MB = 1,000,000 KB）で、画面の数字を Plus の管理画面とそろえる。
 * - 999.5 MB 以上は GB（10 GB 未満は小数 1 桁、末尾の .0 は落とす）
 * - 99.5 MB 以上は整数の MB
 * - それ未満は小数 1 桁の MB（末尾の .0 は落とす）
 * - 0.1 MB 未満は KB
 */
const trim = (value: string) => value.replace(/\.0$/, '');

export function formatStorageSize(bytes: number): string {
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const mb = size / 1e6;
  if (mb >= 999.5) {
    const gb = mb / 1000;
    return trim(gb >= 9.95 ? gb.toFixed(0) : gb.toFixed(1)) + ' GB';
  }
  if (mb >= 99.5) return Math.round(mb) + ' MB';
  if (mb >= 0.1) return trim(mb.toFixed(1)) + ' MB';
  const kb = size / 1e3;
  return (kb >= 9.95 ? Math.round(kb) + '' : trim(kb.toFixed(1))) + ' KB';
}
