// 直書きの待ち時間の lint（tests/lint-magic-numbers.mjs のラチェット）と、その自己診断。
// 出来事で分かることを時間の見込みで代用しない（#307）。ファイルごとの件数が基準より増えていないことを見る。減るのは許す。
import { lintRepo, selftest } from '../lint-magic-numbers.mjs';

export const name = 'magic-numbers-lint';
export const title = '直書きの待ち時間（setTimeout・Date.now() + 数・sleep・再試行の数）が基準より増えていない';

export default function (t) {
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));

  const result = lintRepo();
  for (const problem of result.problems.slice(0, 20)) {
    t.note(problem.message);
    for (const line of (problem.where ?? []).slice(0, 10)) t.note(`    ${line}`);
  }
  t.ok('直書きの待ち時間が基準より増えていない', result.problems.length === 0,
    result.problems.length ? `${result.problems.length} 件。node tests/lint-magic-numbers.mjs で全部` : `${result.total} 件（基準以下）`);
  if (result.reduced.length) {
    t.note(`基準より減ったファイル ${result.reduced.length} 件。node tests/lint-magic-numbers.mjs --update-baseline で基準を下げられる`);
  }
}
