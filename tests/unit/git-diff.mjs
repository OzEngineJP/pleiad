// git パネルの差分の組み立て（web/git-diff-model.mjs）: 行番号・語の強調・畳みの範囲・左右の組。
import { buildItems, pairRows, wordRange } from '../../web/git-diff-model.mjs';

export const name = 'git-diff';
export const title = 'git の差分: 行番号・語の強調・畳みの前後・左右の組';

const after = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
const diff = { after, hunks: [
  { oldStart: 3, oldCount: 3, newStart: 3, newCount: 4, lines: [{ t: ' ', s: 'line 3' }, { t: '-', s: 'const TAX = 0.1;' }, { t: '+', s: 'const TAX = 0.08;' }, { t: '+', s: 'new' }, { t: ' ', s: 'line 5' }] },
  { oldStart: 30, oldCount: 2, newStart: 31, newCount: 2, lines: [{ t: ' ', s: 'line 31' }, { t: '-', s: 'a' }, { t: '+', s: 'b' }] },
] };

export default async function (t) {
  const w = wordRange('const TAX = 0.1;', 'const TAX = 0.08;');
  t.ok('語の強調: 共通の頭と尻を除いた所', w.a.join() === '14,15' && w.b.join() === '14,16', JSON.stringify(w));
  t.ok('語の強調: 同じ行・全く違う行は null でなくても範囲が全体', wordRange('a', 'a') === null);
  const items = buildItems(diff);
  t.ok('畳み: 先頭・ハンクの間・末尾を作る', items.filter((i) => i.gap).map((g) => `${g.from}-${g.to}`).join() === '1-2,7-30,33-40', JSON.stringify(items.filter((i) => i.gap)));
  const rows = items.find((i) => i.rows).rows;
  t.ok('行番号: 文脈は旧新の両方・削除は旧・追加は新', rows[0].o === 3 && rows[0].n === 3 && rows[1].o === 4 && rows[1].n === undefined && rows[2].n === 4 && rows[3].n === 5 && rows[4].o === 5 && rows[4].n === 6, JSON.stringify(rows.map((r) => [r.t, r.o, r.n])));
  t.ok('畳みの旧新のずれ（delta = 旧 − 新）', items.find((i) => i.gap && i.from === 7).delta === -1 && items.find((i) => i.gap && i.from === 1).delta === 0);
  const pairs = pairRows(rows);
  t.ok('左右: 削除と追加を横に組にし、余る側は空き', pairs.some(([left, right]) => left?.t === 'd' && right?.t === 'a') && pairs.some(([left, right]) => !left && right?.t === 'a'), JSON.stringify(pairs));
  const added = buildItems({ hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 2, lines: [{ t: '+', s: 'x' }, { t: '+', s: 'y' }] }], after: ['x', 'y'] });
  t.ok('新規ファイル: 畳みなし・全行が追加', added.filter((i) => i.gap).length === 0 && added[0].rows.every((r) => r.t === 'a') && added[0].rows.length === 2);
  const removed = buildItems({ hunks: [{ oldStart: 1, oldCount: 2, newStart: 0, newCount: 0, lines: [{ t: '-', s: 'x' }, { t: '-', s: 'y' }] }] });
  t.ok('削除だけのファイル: 旧の番号が 1 から', removed[0].rows[0].o === 1 && removed[0].rows[1].o === 2 && removed.length === 1);
}
