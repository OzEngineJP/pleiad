// 切り出しは release-cut.yml からだけ行う。β 公開と排他し、origin のブランチを番号の予約にも使う。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghApi, latestVerified, verifySha } from './verified-main.mjs';
import { loadRulesets, protectionErrors } from './release-alpha-guard.mjs';
import { compareVersions } from './release-info.mjs';
import { githubRepoOf } from './release-bump.mjs';
import { effectiveBetaBase } from './release-version.mjs';
import {
  BETA_BASE_FILE, betaBaseAfterStable, betaBaseText, bumpPackageJson, bumpPackageLock, readBetaBase, releaseCommitParent,
} from './release-files.mjs';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const versionAt = ref => JSON.parse(git('show', ref + ':package.json')).version;
const branch = version => 'refs/remotes/origin/release/' + version;

function checkVersion(version) {
  if (!stable.test(version)) throw new Error('正式版の番号 X.Y.Z を指定する');
}

export function checkSource(tag, sha, verifyBump = true) {
  const version = tag.slice(1);
  if (/^v\d+\.\d+\.\d+-beta\.\d+$/.test(tag)) {
    git('merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main');
    if (version.split('-')[0] !== effectiveBetaBase(process.cwd()).base) throw new Error('切り出し後の β の番号と一致しない');
    return;
  }
  checkVersion(version);
  if (tag !== 'v' + version || git('rev-parse', '--verify', branch(version)) !== sha || versionAt(sha) !== version
      || (verifyBump && !releaseCommitParent(sha)?.files.includes('releases/' + version + '.json'))) {
    throw new Error('正式版のタグ・版上げの commit・origin/release/' + version + ' の先頭が一致しない');
  }
}

export function pendingRelease() {
  const current = versionAt('origin/main');
  const versions = git('for-each-ref', '--format=%(refname:strip=4)', 'refs/remotes/origin/release/')
    .split(/\r?\n/).filter(v => stable.test(v)).sort(compareVersions);
  return versions.find(v => compareVersions(v, current) > 0);
}

export async function cut(version, sha, { api = ghApi, repo = process.env.GITHUB_REPOSITORY } = {}) {
  checkVersion(version);
  const ref = 'refs/heads/release/' + version;
  const errors = protectionErrors(await loadRulesets(api, repo), { branch: ref }, [
    { target: 'branch', what: '正式版', pattern: 'refs/heads/release/*', samples: [ref], rules: ['creation', 'deletion', 'non_fast_forward'] },
  ]);
  if (errors.length) throw new Error(errors.join('\n'));
  const pending = pendingRelease();
  if (pending) throw new Error(pending + ' を公開して main に戻してから切る');
  sha ||= await latestVerified({ api, repo });
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('緑の commit が無いか SHA が不正');
  git('merge-base', '--is-ancestor', sha, 'origin/main');
  const verified = await verifySha({ api, repo, sha });
  if (!verified.ok) throw new Error(verified.reason);
  const current = versionAt(sha);
  if (current !== versionAt('origin/main') || compareVersions(version, effectiveBetaBase(process.cwd()).base) < 0
      || git('tag', '--list', 'v' + version)) throw new Error('前の正式版を含む main の版から新しい番号で切る');
  git('cat-file', '-e', sha + ':scripts/release-branch.mjs');
  // 既に配った β より古い中身を、番号だけ新しい正式版として上書きしない。
  for (const tag of git('tag', '--list', 'v*-beta.*', '--no-merged', sha).split(/\r?\n/)) {
    if (/^v\d+\.\d+\.\d+-beta\.\d+$/.test(tag) && compareVersions(tag.slice(1), current) > 0)
      throw new Error(tag + ' を含む緑の commit を指定する');
  }
  git('push', '--force-with-lease=' + ref + ':', 'origin', sha + ':' + ref);
}

// origin/main から作った作業ブランチで実行する。依存の変更は main 側を保ち、生成物は作り直す。
export function restore(version) {
  checkVersion(version);
  const tag = 'v' + version;
  const sha = git('rev-parse', 'refs/tags/' + tag + '^{commit}');
  checkSource(tag, sha);
  const head = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain') || head !== git('rev-parse', 'origin/main') || pendingRelease() !== version)
    throw new Error('未反映の版を、変更の無い origin/main の先頭で戻す');
  const notes = 'releases/' + version + '.json';
  const marker = 'releases/unreleased/restore-' + version.replaceAll('.', '-') + '.json';
  if (fs.existsSync(notes) || fs.existsSync(marker)) throw new Error('原稿または断片が既にある');
  const current = versionAt(head);
  for (const [file, bump] of [['package.json', bumpPackageJson], ['package-lock.json', bumpPackageLock]]) {
    fs.writeFileSync(file, bump(fs.readFileSync(file, 'utf8'), current, version));
  }
  fs.writeFileSync(BETA_BASE_FILE, betaBaseText(betaBaseAfterStable(version, readBetaBase(process.cwd()))));
  git('restore', '--source=' + sha, '--', notes);
  // 断片の数にかかわらず比較は 2 回。切り出し後に main で編集・追加・削除したものは触らない。
  const parent = sha + '^';
  const files = (to, ...opts) => git('diff', '--no-renames', ...opts, '--name-only', '-z', parent, to, '--', 'releases/unreleased/').split('\0').filter(Boolean);
  const changed = new Set(files(head));
  for (const file of files(sha, '--diff-filter=D')) {
    if (!changed.has(file) && /^releases\/unreleased\/[^/]+\.json$/.test(file)) fs.unlinkSync(file);
  }
  fs.mkdirSync('releases/unreleased', { recursive: true });
  fs.writeFileSync(marker, '{ "visible": false }\n', { flag: 'wx' });
  execFileSync(process.execPath, ['scripts/release-info.mjs'], { stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, value, sha] = process.argv.slice(2);
  if (command === 'cut' && process.env.GITHUB_ACTIONS === 'true') await cut(value, sha);
  else if (command === 'check') checkSource(value, sha, process.argv[4] !== '--pinned');
  else if (command === 'audit') {
    const version = pendingRelease();
    if (version && git('tag', '--list', 'v' + version)) {
      const release = ghApi('repos/' + process.env.GITHUB_REPOSITORY + '/releases/tags/v' + version);
      if (release.published_at && !release.draft) throw new Error('正式版を main に戻してください。node scripts/release-branch.mjs restore ' + version);
    }
  } else if (command === 'restore') {
    checkVersion(value);
    const repo = githubRepoOf(git('remote', 'get-url', 'origin'));
    if (!repo) throw new Error('origin の GitHub リポジトリを特定できない');
    const release = ghApi('repos/' + repo + '/releases/tags/v' + value);
    if (!release.published_at || release.draft || release.prerelease) throw new Error('正式版が未公開');
    restore(value);
  } else throw new Error('release-branch.mjs restore X.Y.Z');
}
