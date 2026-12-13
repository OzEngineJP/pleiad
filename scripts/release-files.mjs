import { execFileSync } from 'node:child_process';

// release-bump.mjs と release-ci-gate.mjs が共用する、版の commit で変わってよいファイルの一覧。
// releases/ の下は丸ごと版のための原稿・断片として扱う（自動公開は releases/unreleased/ の断片を消すことがある）。
const RELEASE_VERSION_FILES = Object.freeze([
  'package.json',
  'package-lock.json',
  'web/release-info.json',
  'web/release-info-full.json',
]);

export function releaseBumpFiles(version) {
  return [...RELEASE_VERSION_FILES, `releases/${version}.json`];
}

function isReleaseOnlyPath(file) {
  return RELEASE_VERSION_FILES.includes(file) || file.startsWith('releases/');
}

/**
 * 版の commit なら、その親の commit。版の commit とは、親が 1 つで、変えたファイルが版上げで変わるものだけの commit。
 * release-bump.mjs が直接 main へ push する版の commit 自身には test.yml の run が無いので、β・安定版では親の merge_group / main push の CI を使う。
 * releases/ の下は原稿と断片の置き場なので丸ごと許す。一覧の外のファイルが 1 つでもあれば null（その commit 自身の CI だけを見る）。
 */
export function releaseCommitParent(sha, cwd = process.cwd()) {
  const line = execFileSync('git', ['rev-list', '--parents', '-n', '1', sha], { cwd, encoding: 'utf8' }).trim();
  const parts = line.split(/\s+/);
  if (parts.length !== 2 || parts[0] !== sha) return null;
  const raw = execFileSync('git', ['diff-tree', '--no-renames', '--no-commit-id', '--name-only', '-r', '-z', sha], { cwd, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const files = raw.split('\0').filter(Boolean);
  if (!files.length) return null;
  return files.every(isReleaseOnlyPath) ? { parent: parts[1], files } : null;
}
