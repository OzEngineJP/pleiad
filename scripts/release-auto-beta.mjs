// main に入った commit から次の先行版（beta）を自動で作る。
// 使うのは .github/workflows/auto-beta-release.yml。手元では --dry-run で、何も書かずに判定だけを確かめられる。
//
//   node scripts/release-auto-beta.mjs --repo owner/repo --sha <40hex> [--wait-minutes 45] [--interval-seconds 30] [--dry-run]
//
// 流れ: main の先端か → 最後の v* タグより先で出荷物が変わったか → ci-gate と同じ判定で緑か →
// releases/unreleased の断片を集約 → release-bump --push で版の commit とタグを作り、main とタグを atomic に送る。
// タグが先にあった・main が先に進んだときは何も出さず 0 で終わる（次の push の実行に任せる）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import releaseChannel from '../desktop/release-channel.cjs';
import { compareVersions } from './release-info.mjs';
import { VERSION_RE, localDate } from './release-bump.mjs';
import { aggregateNotes, isShippingPath, readFragments } from './release-notes-fragments.mjs';
import { githubRequest, parseDuration, waitForCommitCi } from './release-ci-gate.mjs';

export class UsageError extends Error {}

export function parseArgs(argv) {
  const o = { repo: null, sha: null, waitMinutes: '45', intervalSeconds: '30', dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} に値が無い`);
      return v;
    };
    if (a === '--repo') o.repo = value();
    else if (a === '--sha') o.sha = value();
    else if (a === '--wait-minutes') o.waitMinutes = value();
    else if (a === '--interval-seconds') o.intervalSeconds = value();
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new UsageError(`知らないオプション: ${a}`);
  }
  if (o.help) return o;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo ?? '')) throw new UsageError('--repo owner/repo が要る');
  if (!/^[0-9a-f]{40}$/.test(o.sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する');
  parseDuration('wait-minutes', o.waitMinutes, 45);
  parseDuration('interval-seconds', o.intervalSeconds, 30, { positive: true });
  return o;
}

const versionOfTag = (tag) => releaseChannel.versionOfTag(tag);

/** タグ名（vX.Y.Z / vX.Y.Z-beta.N）のうち最新の β・安定版。α は除外 */
export function latestReleaseVersion(tags) {
  const versions = (tags ?? []).map(versionOfTag).filter((v) => v && VERSION_RE.test(v) && releaseChannel.releaseKind(v) !== 'alpha');
  return versions.length ? versions.sort(compareVersions).at(-1) : null;
}

/** 最新が X.Y.Z-beta.N なら X.Y.Z-beta.(N+1)。最新が正式版 X.Y.Z なら X.Y.(Z+1)-beta.1 */
export function nextBetaVersion(latest) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(latest ?? '');
  if (!m) throw new Error(`最新の版の形が違う: ${latest}`);
  const [, major, minor, patch, beta] = m;
  return beta ? `${major}.${minor}.${patch}-beta.${Number(beta) + 1}` : `${major}.${minor}.${Number(patch) + 1}-beta.1`;
}

export const shippingChanges = (files) => (files ?? []).filter(isShippingPath);

function run(cmd, args, { cwd, allowFail = false, inherit = false, env = process.env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && cmd === 'npm' });
  if (r.error) throw r.error;
  const out = { ok: r.status === 0, code: r.status, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
  if (!out.ok && !allowFail) throw new Error(`${cmd} ${args.join(' ')} failed (${out.code})${out.err ? `\n${out.err}` : ''}`);
  return out;
}

function planRelease({ tags, changedFiles }) {
  const latest = latestReleaseVersion(tags);
  if (!latest) return { release: false, reason: 'β・安定版のタグが見つからない' };
  const shipping = shippingChanges(changedFiles);
  if (!shipping.length) return { release: false, reason: '最後の版から出荷物は変わっていない', latest };
  return { release: true, latest, version: nextBetaVersion(latest), shipping };
}

export async function main(argv, io = {}) {
  const root = io.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = io.out ?? ((s) => console.log(s));
  const err = io.err ?? ((s) => console.error(s));
  let o;
  try { o = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(`${e.message}\nusage: node scripts/release-auto-beta.mjs --repo owner/repo --sha <40hex> [--wait-minutes 45] [--interval-seconds 30] [--dry-run]`);
    return 2;
  }
  if (o.help) { out('usage: node scripts/release-auto-beta.mjs --repo owner/repo --sha <40hex> [--wait-minutes 45] [--interval-seconds 30] [--dry-run]'); return 0; }
  // App のトークンは版上げ処理にだけ引き継ぐ。公開リポジトリの取得には認証不要。
  const { PLY_RELEASE_PUSH_TOKEN, ...readEnv } = process.env;
  const git = (args, opts = {}) => run('git', args, { cwd: root, env: readEnv, ...opts });
  const skip = (reason) => { out(`auto-beta: 出さない: ${reason}`); return 0; };

  git(['fetch', 'origin', 'main', '--tags']);
  const mainTip = git(['rev-parse', 'origin/main']).out;
  if (mainTip !== o.sha) return skip(`対象 ${o.sha.slice(0, 8)} は main の先端ではない（先端 ${mainTip.slice(0, 8)}。新しい push の実行に任せる）`);

  const inspect = () => {
    const tags = git(['tag', '--merged', o.sha, '--list', 'v*']).out.split(/\r?\n/).filter(Boolean);
    const latest = latestReleaseVersion(tags);
    if (!latest) return { tags, changed: [], plan: { release: false, reason: 'β・安定版のタグが見つからない' } };
    const count = Number(git(['rev-list', '--count', `${releaseChannel.releaseTag(latest)}..${o.sha}`]).out);
    if (!count) return { tags, changed: [], plan: { release: false, reason: `最後の版 ${latest} より先の commit が無い`, latest } };
    const changed = git(['diff', '--no-renames', '--name-only', '-z', `${releaseChannel.releaseTag(latest)}..${o.sha}`, '--']).out.split('\0').filter(Boolean);
    return { tags, changed, plan: planRelease({ tags, changedFiles: changed }) };
  };
  let state = inspect();
  if (!state.plan.release) return skip(state.plan.reason);
  out(`auto-beta: 対象 ${o.sha.slice(0, 8)}、最後の版 ${state.plan.latest}、出荷物の変更 ${state.plan.shipping.length} 件`);

  const token = process.env.GITHUB_TOKEN;
  if (!token) return o.dryRun ? skip('--dry-run: GITHUB_TOKEN が無いので CI の判定は飛ばす') : (err('GITHUB_TOKEN is required (actions: read)'), 1);
  if (token) {
    const deadlineMs = parseDuration('wait-minutes', o.waitMinutes, 45) * 60_000;
    const intervalMs = parseDuration('interval-seconds', o.intervalSeconds, 30, { positive: true }) * 1000;
    const request = githubRequest({ token, apiUrl: process.env.GITHUB_API_URL || undefined, timeoutMs: 20_000 });
    const result = await waitForCommitCi({
      request, repo: o.repo, sha: o.sha,
      deadlineMs, intervalMs, missingGraceMs: 5 * 60_000,
      log: (s) => out(`auto-beta: ci-gate: ${s}`),
    });
    out(`auto-beta: ci-gate: ${result.verdict} (${result.reason})`);
    if (result.verdict !== 'reuse') return skip(`ci-gate が緑と判定していない（${result.verdict}: ${result.reason}）`);
  }

  // CI を待っている間に main やタグが動くことがある。公開の直前にもう一度確かめる
  git(['fetch', 'origin', 'main', '--tags']);
  if (git(['rev-parse', 'origin/main']).out !== o.sha) return skip('CI を待っている間に main が進んだ（新しい push の実行に任せる）');
  state = inspect();
  if (!state.plan.release) return skip(state.plan.reason);

  const fragments = readFragments(root);
  if (fragments.errors.length) { err(`release notes fragments are invalid:\n${fragments.errors.join('\n')}`); return 1; }
  if (!fragments.fragments.length) return skip('出荷物の変更があるのに releases/unreleased の断片が無い（この仕組みを入れる前の変更だけでは、利用者向けの文を機械的に作れない）');
  const notes = aggregateNotes({ version: state.plan.version, date: localDate(), fragments: fragments.fragments });
  if (o.dryRun) {
    out(`auto-beta: dry-run: ${state.plan.latest} の次に ${state.plan.version} を出す。断片 ${fragments.fragments.length} 件、見出し「${notes.title}」`);
    return 0;
  }

  const tag = releaseChannel.releaseTag(state.plan.version);
  if (git(['tag', '--list', tag]).out) return skip(`${tag} は作成済み`);
  git(['checkout', '-B', 'main', o.sha]);
  fs.writeFileSync(path.join(root, 'releases', `${state.plan.version}.json`), JSON.stringify(notes, null, 2) + '\n', { flag: 'wx' });
  const bump = run(process.execPath, ['scripts/release-bump.mjs', state.plan.version, '--consume-notes-fragments', '--push'], { cwd: root, allowFail: true, inherit: true });
  if (bump.ok) {
    out(`auto-beta: ${state.plan.version} を main とタグ ${tag} に送った。Evaluation release が公開を進める`);
    return 0;
  }
  // 版上げの前提検査中にも競合しうる。手元のタグと衝突しないよう、リモートを直接読む。
  const refs = git(['ls-remote', 'origin', 'refs/heads/main', `refs/tags/${tag}`]).out;
  if (refs.includes(`refs/tags/${tag}`) || !refs.includes(`${o.sha}\trefs/heads/main`)) return skip('先に main かタグが更新された');
  err(`release-bump が失敗した（exit ${bump.code}）。版上げと push のログを確かめる`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
