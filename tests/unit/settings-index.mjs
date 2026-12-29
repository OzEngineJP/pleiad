// 設定の検索が探す欄の一覧。画面のソースから作ったものと同じで、どの欄もページからたどれ、名前が辞書にある。
// 検査の本体は tests/lint-settings-index.mjs（node tests/lint-settings-index.mjs でも回せる）。自己診断も一緒に回す。
import { lintRepo, selftest } from '../lint-settings-index.mjs';

export const name = 'settings-index';
// web/settings-index.generated.mjs（写し）と比べる。本文に写しの名前が出ないので、名乗る（tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['snapshot'];
export const title = '設定の検索の一覧: 画面の行・節の名前を全部拾い、古い一覧・読めない名前・たどれない欄を見つける';

export default function (t) {
  const lines = [];
  t.ok('lint の自己診断が通る（読めない名前・たどれない欄・辞書に無い名前を見つける）', selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith('FAIL')).join(' / '));
  const { problems, fields } = lintRepo();
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  t.ok('一覧は画面のソースと同じ', problems.length === 0, problems.length ? `${problems.length} 件（node tests/lint-settings-index.mjs で全部）` : '');
  t.ok('一覧は空でない', fields > 0);
}
