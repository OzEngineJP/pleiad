// 切り替えの動きの lint（tests/lint-motion.mjs のラチェット）と、その自己診断（Issue #184 段 1）。
// 口（web/motion.mjs）の外で 1 コマに出入りする書き方・動きの値の直書きが、ファイル × 種類ごとの基準より増えていないことを見る。減るのは許す。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lintRepo, selftest, totalByKind } from '../lint-motion.mjs';

export const name = 'motion-lint';
export const title = '切り替えの動き: 口の外の hidden・display・ダイアログ・animate・reduced の判定・長さの直書きが基準より増えていない';

export default function (t) {
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));

  // ラチェットが実際に落とす・許す: 一時の木に書いて、基準と同じ・増えた・減ったの各場合を流す
  const root = mkdtempSync(path.join(tmpdir(), 'motion-lint-'));
  try {
    mkdirSync(path.join(root, 'web'));
    const baselineFile = path.join(root, 'baseline.json');
    writeFileSync(path.join(root, 'web', 'a.mjs'), 'panel.hidden = true;\n');
    writeFileSync(baselineFile, JSON.stringify({ files: { 'web/a.mjs': { hidden: 1 } } }));
    t.ok('基準と同じ件数は通る', lintRepo({ root, baselineFile }).problems.length === 0);
    // ビルドの出力（npm run build:web → web/generated。名前にハッシュが付く）と web/vendor は数えない。CI はビルドしてから流す（#643 の後に main が赤くなった）
    mkdirSync(path.join(root, 'web', 'generated', 'assets'), { recursive: true });
    mkdirSync(path.join(root, 'web', 'vendor'));
    writeFileSync(path.join(root, 'web', 'generated', 'assets', 'Settings-CsmSLIZP.mjs'), 'a.hidden = true;\nb.animate([], { duration: 240 });\n');
    writeFileSync(path.join(root, 'web', 'vendor', 'lib.mjs'), 'a.hidden = true;\n');
    t.ok('ビルドの出力（web/generated）と web/vendor は数えない', lintRepo({ root, baselineFile }).problems.length === 0);
    for (const dir of ['generated', 'vendor']) rmSync(path.join(root, 'web', dir), { recursive: true, force: true });
    writeFileSync(path.join(root, 'web', 'a.mjs'), 'panel.hidden = true;\nother.hidden = false;\n');
    t.ok('hidden を増やすと落ちる', lintRepo({ root, baselineFile }).problems.length === 1);
    writeFileSync(path.join(root, 'web', 'a.mjs'), 'panel.hidden = true;\nel.animate([], { duration: 240 });\n');
    t.ok('別の種類を足すと、件数が同じでも落ちる', lintRepo({ root, baselineFile }).problems.length === 2);
    writeFileSync(path.join(root, 'web', 'a.mjs'), 'panel.classList.add("on");\n');
    const down = lintRepo({ root, baselineFile });
    t.ok('減らすのは通り、基準を下げられると知らせる', down.problems.length === 0 && down.reduced.length === 1);
    t.ok('基準が無ければ落ちる', lintRepo({ root, baselineFile: path.join(root, 'none.json') }).problems.length === 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const result = lintRepo();
  for (const problem of result.problems.slice(0, 20)) {
    t.note(problem.message);
    for (const line of (problem.where ?? []).slice(0, 10)) t.note(`    ${line}`);
  }
  t.ok('口の外の切り替え・動きの値の直書きが基準より増えていない', result.problems.length === 0,
    result.problems.length ? `${result.problems.length} 件。node tests/lint-motion.mjs で全部` : `${result.total} 件（基準以下）${JSON.stringify(totalByKind(result.counts))}`);
  if (result.reduced.length) {
    t.note(`基準より減った ${result.reduced.length} 件。node tests/lint-motion.mjs --update-baseline で基準を下げられる`);
  }
}
