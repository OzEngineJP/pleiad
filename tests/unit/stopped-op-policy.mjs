// 画面から呼べる op は、止まったクラウドに対する扱い（web/stopped-op-policy.mjs）が必ず決まっている。
// 書く op は印（risk）から既定で「起こす」、読む op は表に書く。新しい読む op を足して分類を忘れると、ここで落ちる
// （黙って失敗する・握りつぶされるのを CI で止める）。web/ のソースは読まず、registry と表の export だけを突き合わせる。
// 検査の本体は tests/lint-stopped-ops.mjs（node tests/lint-stopped-ops.mjs でも回せる）。自己診断も一緒に回す。
import { lintRepo, selftest } from '../lint-stopped-ops.mjs';

export const name = 'stopped-op-policy';
export const title = '止まったクラウド: 画面の op は、読める・起こす・使えないのどれかに決まっている（読む op は全部表に分類済み）';

export default function (t) {
  const lines = [];
  t.ok('lint の自己診断が通る（表に無い読む op を足すと落ちる）', selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith('FAIL')).join(' / '));

  const { problems, ops, entries } = lintRepo();
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  t.ok('読む op が全部分類されていて、表が印・stopped-read・文言と食い違わない', problems.length === 0,
    problems.length ? `${problems.length} 件（node tests/lint-stopped-ops.mjs で全部）` : `画面の op ${ops.size} 個 / 表 ${entries.length} 個`);
}
