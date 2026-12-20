import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const name = 'git-panel-isolation';
export const title = 'Git パネルの試験用コミットを親のリポジトリから隔離する';

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-panel-'));
  try {
    const work = path.join(root, 'work');
    const other = path.join(root, 'other.git');
    const run = spawnSync(process.execPath, ['tests/lib/git-panel-seed.mjs', root, work], {
      env: { ...process.env, GIT_DIR: other, GIT_WORK_TREE: work }, encoding: 'utf8',
    });
    t.ok('試験用の場所だけに履歴を作る', run.status === 0 && !fs.existsSync(other)
      && fs.existsSync(path.join(work, '.git', 'HEAD')), run.stderr);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
