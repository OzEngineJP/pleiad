// BASE=<sha> PR_HEAD=<sha> node scripts/ci-chromium-install-changed.mjs
// PR が CI の Chromium の入れ方を変えたかを、GITHUB_OUTPUT の changed=true|false に書く（test.yml の decision-ledger → browser.if）。
// 入れ方が変わるとフォントなどの描画が変わりうるので、PR では外している browser もそのときだけ PR で流す。
// 対象: scripts/ci-install-chromium.mjs・.github/actions/install-chromium・.github/actions/drop-microsoft-apt、test.yml の Playwright の入れ方に触れる行。
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { BASE, PR_HEAD, GITHUB_OUTPUT } = process.env;
const git = args => {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} が失敗しました: ${result.stderr}`);
  return result.stdout;
};

const FILES = /^(scripts\/ci-install-chromium\.mjs|\.github\/actions\/(install-chromium|drop-microsoft-apt)\/)/m;
const WORKFLOW_LINES = /^[+-].*(install-chromium|playwright|apt-get|PW_CHROMIUM)/m;

export function chromiumInstallChanged(names, workflowDiff) {
  return FILES.test(names) || WORKFLOW_LINES.test(workflowDiff);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (!BASE || !PR_HEAD) throw new Error('BASE と PR_HEAD が要ります');
  const changed = chromiumInstallChanged(
    git(['diff', '--name-only', `${BASE}...${PR_HEAD}`]),
    git(['diff', '-U0', `${BASE}...${PR_HEAD}`, '--', '.github/workflows/test.yml']),
  );
  console.log(`Chromium の入れ方の変更: ${changed}`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `changed=${changed}\n`);
}
