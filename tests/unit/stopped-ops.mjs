// 画面から呼べる op は、止まったクラウドでの扱い（defineOp の whenStopped）が必ず 1 つに決まり、web/ の写しと食い違わない。
// web/ のソースは読まず、registry と web/ のモジュールの export だけを突き合わせる。
// 検査の本体は tests/lint-stopped-ops.mjs（node tests/lint-stopped-ops.mjs でも回せる）。自己診断も一緒に回す。
import { lintRepo, selftest } from '../lint-stopped-ops.mjs';
import { stoppedTreatment } from '../../web/stopped-treatment.mjs';
import { treatmentOf } from '../../web/stopped-when.mjs';

export const name = 'stopped-ops';
// web/stopped-ops.generated.mjs（写し）と比べる。本文に写しの名前が出ないので、名乗る（PR の速い検査が必ず流す性質。tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['snapshot'];
export const title ='止まったクラウド: 画面の op は、whenStopped で読める・起こす・使えないのどれかに決まっている（web/ の写しも同じ）';

export default async function (t) {
  const lines = [];
  t.ok('lint の自己診断が通る（whenStopped の無い・壊れた画面の op は定義で落ちる）', selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith('FAIL')).join(' / '));

  const { problems, ops } = await lintRepo();
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  t.ok('どの呼び方でも扱いが 1 つに決まり、stopped-read・文言・web/ の写しと食い違わない', problems.length === 0,
    problems.length ? `${problems.length} 件（node tests/lint-stopped-ops.mjs で全部）` : `画面の op ${ops.size} 個`);

  // web/ の窓口（写しから引く）が、定義の欄から直接決めた扱いと同じになる
  const differ = [...ops.values()].filter((op) => ['ui', 'background'].some((form) => {
    const options = form === 'background' ? { background: true } : undefined;
    return stoppedTreatment(op.id, {}, options) !== treatmentOf(op.whenStopped, {}, options);
  })).map((op) => op.id);
  t.ok('web/ の窓口は、定義の whenStopped と同じ扱いを返す', differ.length === 0, differ.slice(0, 8).join(' '));
  t.ok('知らない op（古いホスト）は書く op とみなして起こす', stoppedTreatment('planted.unknown', {}) === 'wake');
}
