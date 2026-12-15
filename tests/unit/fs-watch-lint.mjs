// fs.watch の error の lint（tests/lint-fs-watch.mjs）と、その自己診断。
// watcher の 'error' を受けない fs.watch は、フォルダーが消えたときなどに uncaughtException でサーバーを落とす。
import { lintRepo, selftest } from '../lint-fs-watch.mjs';

export const name = 'fs-watch-lint';
export const title = 'core/・desktop/ の fs.watch は error の受け手を持つ';

export default function (t) {
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));

  const result = lintRepo();
  for (const problem of result.problems) t.note(problem.message);
  t.ok('fs.watch を呼ぶファイルは error の受け手を持つ', result.problems.length === 0,
    result.problems.length ? `${result.problems.length} 件。node tests/lint-fs-watch.mjs で全部` : `${result.watchedFiles.length} ファイル`);
}
