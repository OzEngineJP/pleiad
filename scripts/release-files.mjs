import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';

// release-bump.mjs・release-version.mjs・release-ci-gate.mjs が共用する、版の commit で変わってよいファイルの一覧。
// releases/ の下は丸ごと版のための原稿・断片として扱う（正式版の commit は releases/unreleased/ の断片を消す）。
// release-beta-base.json は先行版の番号の起点で、正式版の commit が次の起点に書き換える。
export const BETA_BASE_FILE = 'scripts/release-beta-base.json';
const RELEASE_VERSION_FILES = Object.freeze([
  'package.json',
  'package-lock.json',
  'web/release-info.json',
  'web/release-info-full.json',
]);

/** 版の文字列を載せた 4 つのファイル。先行版のビルドではここだけを作業ツリーで書き換える（commit しない） */
export const STAMPED_FILES = RELEASE_VERSION_FILES;

export function releaseBumpFiles(version) {
  return [...RELEASE_VERSION_FILES, `releases/${version}.json`];
}

// ---------------------------------------------------------------------------------------------------------------------
// 版の書き換え（行の中だけを置き換える。改行・字下げには触れない）

const TOP_VERSION = /^(  "version": ")([^"\r\n]*)(")/m;
const LOCK_ROOT_VERSION = /("packages": \{\r?\n    "": \{\r?\n(?:      [^\r\n]*\r?\n)*?      "version": ")([^"\r\n]*)(")/;

function replaceOnce(raw, re, from, to, what) {
  const m = re.exec(raw);
  if (!m) throw new Error(`${what}: version の行が見つからない`);
  if (m[2] !== from) throw new Error(`${what}: version が ${from} でない（${m[2]}）`);
  return raw.slice(0, m.index) + m[1] + to + m[3] + raw.slice(m.index + m[0].length);
}

/** package.json の version（1 か所）を from から to に */
export const bumpPackageJson = (raw, from, to) => replaceOnce(raw, TOP_VERSION, from, to, 'package.json');
/** package-lock.json の version（先頭と packages[""] の 2 か所）を from から to に */
export const bumpPackageLock = (raw, from, to) => replaceOnce(replaceOnce(raw, TOP_VERSION, from, to, 'package-lock.json（先頭）'), LOCK_ROOT_VERSION, from, to, 'package-lock.json（packages[""]）');

// ---------------------------------------------------------------------------------------------------------------------
// 先行版の番号の起点（scripts/release-beta-base.json）。{ base, anchor, number }
//   先行版の版 = `<base>-beta.<number + first-parent で anchor から進んだ commit 数>`

const BASE_RE = /^\d+\.\d+\.\d+$/;

export function readBetaBase(root) {
  const data = JSON.parse(fs.readFileSync(path.join(root, ...BETA_BASE_FILE.split('/')), 'utf8'));
  if (!BASE_RE.test(data.base ?? '') || typeof data.anchor !== 'string' || !/^v\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(data.anchor)
    || !Number.isInteger(data.number) || data.number < 0) throw new Error(`${BETA_BASE_FILE} の形が違う: ${JSON.stringify(data)}`);
  return { base: data.base, anchor: data.anchor, number: data.number };
}

export const betaBaseText = ({ base, anchor, number }) => JSON.stringify({ base, anchor, number }, null, 2) + '\n';

/** 正式版 X.Y.Z を出すときの、次の先行版の起点。X.Y.(Z+1)-beta.1 から始まる */
export function betaBaseAfterStable(stableVersion) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(stableVersion);
  if (!m) throw new Error(`正式版の形が違う: ${stableVersion}`);
  return { base: `${m[1]}.${m[2]}.${Number(m[3]) + 1}`, anchor: `v${stableVersion}`, number: 0 };
}

function isReleaseOnlyPath(file) {
  return RELEASE_VERSION_FILES.includes(file) || file === BETA_BASE_FILE || file.startsWith('releases/');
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
