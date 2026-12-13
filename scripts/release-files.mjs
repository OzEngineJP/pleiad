import { isDeepStrictEqual } from 'node:util';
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

// package ファイルは既存の version 欄だけを親と同じ値に戻して全体を比較する。
// scripts・依存・依存先の version など、ほかの値が違えば親の検査を使わない。
function onlyVersionChanged(file, parent, sha, cwd) {
  const read = ref => JSON.parse(execFileSync('git', ['show', `${ref}:${file}`], {
    cwd, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  let before, after;
  try {
    before = read(parent);
    after = read(sha);
  } catch {
    return false; // ファイルの追加・削除や JSON を読めない場合も自身の検査を使う
  }
  const fields = [[before, after]];
  if (file === 'package-lock.json') fields.push([before?.packages?.[''], after?.packages?.['']]);
  let changed = false;
  for (const [oldValue, newValue] of fields) {
    if (oldValue?.version === newValue?.version) continue;
    if (typeof oldValue?.version !== 'string' || typeof newValue?.version !== 'string') return false;
    newValue.version = oldValue.version;
    changed = true;
  }
  return changed && isDeepStrictEqual(before, after);
}

/**
 * 版の commit なら、その親の commit。版の commit とは、親が 1 つで、変えたファイルが版上げで変わるものだけの commit。
 * β・安定版では版上げだけの場合に親の merge_group / main push の CI を使う。
 * releases/ の下は原稿と断片の置き場なので丸ごと許す。一覧の外のファイルが 1 つでもあれば null（その commit 自身の CI だけを見る）。
 */
export function releaseCommitParent(sha, cwd = process.cwd()) {
  const line = execFileSync('git', ['rev-list', '--parents', '-n', '1', sha], { cwd, encoding: 'utf8' }).trim();
  const parts = line.split(/\s+/);
  if (parts.length !== 2 || parts[0] !== sha) return null;
  const raw = execFileSync('git', ['diff-tree', '--no-renames', '--no-commit-id', '--name-only', '-r', '-z', sha], { cwd, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const files = raw.split('\0').filter(Boolean);
  if (!files.length || !files.every(isReleaseOnlyPath)) return null;
  const parent = parts[1];
  for (const file of ['package.json', 'package-lock.json']) {
    if (files.includes(file) && !onlyVersionChanged(file, parent, sha, cwd)) return null;
  }
  return { parent, files };
}
