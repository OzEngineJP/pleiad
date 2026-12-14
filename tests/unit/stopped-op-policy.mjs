// web/ が呼ぶ op は、止まったクラウドに対する扱い（web/stopped-op-policy.mjs）の 3 つのどれか 1 つに必ず入っている。
// 新しい op を web/ から呼ぶのに分類を忘れると、ここで落ちる（黙って失敗する・握りつぶされるのを CI で止める）。
// 検査の本体は tests/lint-stopped-ops.mjs（node tests/lint-stopped-ops.mjs でも回せる）。自己診断も一緒に回す。
import { lintRepo, selftest } from '../lint-stopped-ops.mjs';

export const name = 'stopped-op-policy';
export const title = '止まったクラウド: web/ が呼ぶ op は全部、読める・起こす・使えないのどれかに分類されている';

export default function (t) {
  const lines = [];
  t.ok('lint の自己診断が通る（分類の無い op を足すと落ちる）', selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith('FAIL')).join(' / '));

  const { problems, called, entries } = lintRepo();
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  t.ok('web/ が呼ぶ op が全部分類されていて、表が印・stopped-read・文言と食い違わない', problems.length === 0,
    problems.length ? `${problems.length} 件（node tests/lint-stopped-ops.mjs で全部）` : `web/ が呼ぶ op ${called.size} 個 / 表 ${entries.length} 個`);
}
