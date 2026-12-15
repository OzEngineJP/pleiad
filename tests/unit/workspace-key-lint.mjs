// ワークスペースの鍵の lint（scripts/lint-workspace-key.mjs）と、その自己診断。
// 「個人」の書き方と「自分の個人」の決め方は web/workspace-key.mjs だけが持つ。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lintRepo, selftest, MOUTH } from '../../scripts/lint-workspace-key.mjs';

export const name = 'workspace-key-lint';
export const title = '個人の書き方と自分の個人の決め方は鍵の口だけが持つ';

export default async function (t) {
  const result = lintRepo();
  t.ok(`kind === 'personal'・?? 'personal'・workspaceId ?? null は口（${MOUTH.join('・')}）の外で書かない`,
    result.problems.length === 0, result.problems.map((problem) => problem.message).join('\n'));
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));
  const root = mkdtempSync(path.join(tmpdir(), 'workspace-key-lint-'));
  try {
    mkdirSync(path.join(root, 'web/generated/assets'), { recursive: true });
    for (const file of ['web/source.mjs', 'web/generated/assets/client.mjs']) {
      writeFileSync(path.join(root, file), "if (kind === 'personal') run();");
    }
    const { problems } = lintRepo(root);
    t.ok('ビルド後も元のコードの違反だけを報告する',
      problems.length === 1 && problems[0].file === 'web/source.mjs', JSON.stringify(problems));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
