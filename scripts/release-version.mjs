// main への push ごとに出す先行版（β）の、版の決め方・ビルドの印付け・公開の可否。npm の部品に依存しない（plan・stamp の job は npm ci をしない）。
// 使うのは .github/workflows/evaluation-release.yml。版の commit は作らない（docs/desktop-releases.md「先行版」）。
//
//   node scripts/release-version.mjs plan --sha <40hex> [--before <40hex>]
//       この push で先行版を出すか、版は何かを決める。GITHUB_OUTPUT に release / tag / version / since を書く
//   node scripts/release-version.mjs stamp --tag v<版> --sha <40hex> --since <タグ>
//       ビルドする job の作業ツリーだけに版を書く（commit しない）。ローカルのタグ・原稿・package*.json・release-info*.json
//   node scripts/release-version.mjs publish-guard --tag v<版> --sha <40hex> --repo owner/repo
//       公開の直前。より新しい先行版が公開済みなら skip=true。古い draft を消し、タグを GitHub に作る。タグを作れるのは App だけなので、タグの作成だけ環境変数 RELEASE_TAG_TOKEN（App のトークン）で行う
//   node scripts/release-version.mjs cancel-older --repo owner/repo --run-id <id>
//       公開に入っていない古い main の run を取り消す（macOS の並列枠を詰まらせない）。失敗しても公開を止めない
//
// 版 = `<base>-beta.<number + 起点（anchor のタグ）から sha まで first-parent で進んだ commit 数>`（scripts/release-beta-base.json）。
// 番号は git の履歴だけで決まるので、どの job でも同じになり、新しい commit ほど必ず大きい。飛ぶことは許す。減る・重なることは許さない。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import releaseChannel from '../desktop/release-channel.cjs';
import { compareVersions } from '../web/versions.mjs';
import {
  STAMPED_FILES, bumpPackageJson, bumpPackageLock, readBetaBase, releaseCommitParent,
} from './release-files.mjs';
import { UNRELEASED_DIR, aggregateNotes, isShippingPath, validateFragment } from './release-notes-fragments.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = /^0+$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-(?:beta|alpha)\.\d+)?$/;
export class UsageError extends Error {}

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(root, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  const res = { ok: r.status === 0, out: String(r.stdout ?? '').trim(), raw: String(r.stdout ?? ''), err: String(r.stderr ?? '').trim() };
  if (!res.ok && !allowFail) throw new Error(`git ${args.join(' ')} が失敗した（exit ${r.status}）${res.err ? `\n${res.err}` : ''}`);
  return res;
}

const versionOfTag = (tag) => releaseChannel.versionOfTag(tag);
const isBetaOrStable = (version) => version && VERSION_RE.test(version) && releaseChannel.releaseKind(version) !== 'alpha';

/** タグ名のうち最新の β・安定版の版。α は除く */
export function latestReleaseVersion(tags) {
  const versions = (tags ?? []).map(versionOfTag).filter(isBetaOrStable);
  return versions.length ? versions.sort(compareVersions).at(-1) : null;
}

export const shippingChanges = (files) => (files ?? []).filter(isShippingPath);

/** 先行版の版。count は anchor から sha まで first-parent で進んだ commit 数（1 以上） */
export function betaVersion({ base, number }, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`先行版にできる commit が無い（起点からの数 ${count}）`);
  return `${base}-beta.${number + count}`;
}

/** sha までに含まれる β・安定版のタグのうち最新のもの（タグ名）。無ければ null */
export function latestMergedTag(root, sha) {
  const tags = git(root, ['tag', '--merged', sha, '--list', 'v*']).out.split(/\r?\n/).filter(Boolean);
  const latest = latestReleaseVersion(tags);
  return latest ? releaseChannel.releaseTag(latest) : null;
}

function changedFiles(root, from, to) {
  return git(root, ['diff', '--no-renames', '--name-only', '-z', from, to, '--']).raw.split('\0').filter(Boolean);
}

/**
 * この push（before..sha）で先行版を出すか。
 * 出さない: 出荷物が変わっていない / 版の commit だけ（正式版・旧形式の β の commit）/ 起点そのもの。
 * 版が最新の公開済みタグ以下になる形は、番号が減る・重なる危険なので止める（例外）
 */
export function planBeta({ root = defaultRoot, sha, before = null }) {
  if (!SHA_RE.test(sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する');
  const base = readBetaBase(root);
  const anchor = git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${base.anchor}^{commit}`], { allowFail: true });
  if (!anchor.ok) throw new Error(`起点のタグ ${base.anchor} が無い（scripts/release-beta-base.json。fetch-depth: 0 でタグごと取る）`);
  if (!git(root, ['merge-base', '--is-ancestor', anchor.out, sha], { allowFail: true }).ok) throw new Error(`起点のタグ ${base.anchor} が ${sha.slice(0, 8)} の祖先でない`);
  const count = Number(git(root, ['rev-list', '--first-parent', '--count', `${anchor.out}..${sha}`]).out);
  if (count < 1) return { release: false, reason: `起点（${base.anchor}）そのもの。先行版は出さない` };
  const version = betaVersion(base, count);
  const tag = releaseChannel.releaseTag(version);
  const since = latestMergedTag(root, sha);
  if (since) {
    const sinceVersion = versionOfTag(since);
    if (compareVersions(version, sinceVersion) <= 0) throw new Error(`版 ${version} が最新のタグ ${since} 以下になる。scripts/release-beta-base.json の起点が古い（番号は増える方向にしか進めない）`);
  }
  const prior = before && !ZERO_SHA.test(before) && git(root, ['cat-file', '-e', `${before}^{commit}`], { allowFail: true }).ok ? before : since;
  const files = prior ? changedFiles(root, prior, sha) : [];
  if (prior && !shippingChanges(files).length) return { release: false, reason: '出荷物は変わっていない', version, tag, since };
  // 版の commit（正式版・手で打った β）だけの push は、その版のタグの run が公開する
  if (prior === before && Number(git(root, ['rev-list', '--count', `${before}..${sha}`]).out) === 1 && releaseCommitParent(sha, root)) {
    return { release: false, reason: '版の commit だけ', version, tag, since };
  }
  return { release: true, version, tag, since: since ?? '', shipping: shippingChanges(files).length };
}

// ---------------------------------------------------------------------------------------------------------------------
// 原稿

/** sha の commit 日（JST）。どの job でも同じ日付になる */
export function commitDateJst(root, sha) {
  const unix = Number(git(root, ['show', '-s', '--format=%ct', sha]).out);
  return new Date(unix * 1000 + 9 * 3600_000).toISOString().slice(0, 10);
}

/** since..sha で足された断片（sha の木に残っているもの）を読む。{ fragments, errors } */
export function fragmentsAddedSince(root, since, sha) {
  const added = since
    ? git(root, ['diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', since, sha, '--', `${UNRELEASED_DIR}/`]).raw.split('\0').filter(Boolean)
    : git(root, ['ls-tree', '-r', '--name-only', '-z', sha, '--', `${UNRELEASED_DIR}/`]).raw.split('\0').filter(Boolean);
  const errors = [];
  const fragments = [];
  for (const rel of added.filter((f) => f.endsWith('.json')).sort((a, b) => a.localeCompare(b, 'en'))) {
    // 作業ツリーでなく sha の木から読む。足された後に消えたもの（正式版の commit が消す）は無い
    const shown = git(root, ['show', `${sha}:${rel}`], { allowFail: true });
    if (!shown.ok) continue;
    const text = shown.raw;
    const errs = validateFragment(rel, text);
    errors.push(...errs);
    if (!errs.length) fragments.push({ file: rel, ...JSON.parse(text) });
  }
  return { fragments, errors };
}

/** この先行版の原稿。since（前に公開した版のタグ）より後に足された断片だけで作る */
export function betaNotes({ root = defaultRoot, version, since, sha }) {
  const { fragments, errors } = fragmentsAddedSince(root, since, sha);
  if (errors.length) throw new Error(`リリースノートの断片が正しくない:\n${errors.join('\n')}`);
  return aggregateNotes({ version, date: commitDateJst(root, sha), fragments });
}

/**
 * 起点より後で sha までに公開済みの β のタグ（現在の版は除く）を版の昇順に。since は 1 つ前のタグ（β・安定版）。
 * git のタグと履歴だけで決まるので、どの job でも同じになる
 */
export function priorBetaChain(root, sha, currentVersion) {
  const anchorVersion = versionOfTag(readBetaBase(root).anchor);
  const tags = git(root, ['tag', '--merged', sha, '--list', 'v*']).out.split(/\r?\n/).filter(Boolean)
    .filter((t) => isBetaOrStable(versionOfTag(t)))
    .sort((a, b) => compareVersions(versionOfTag(a), versionOfTag(b)));
  const chain = [];
  for (let i = 1; i < tags.length; i++) {
    const version = versionOfTag(tags[i]);
    if (releaseChannel.releaseKind(version) !== 'beta') continue;
    if (compareVersions(version, anchorVersion) <= 0 || compareVersions(version, currentVersion) >= 0) continue;
    chain.push({ tag: tags[i], version, since: tags[i - 1] });
  }
  return chain;
}

/** 途中の β の原稿。そのタグまでに（前のタグより後に）足された断片で作る。正しくない断片は読み飛ばす（今の公開を止めない） */
export function priorBetaNotes({ root = defaultRoot, entry }) {
  const rev = `${entry.tag}^{commit}`;
  const { fragments } = fragmentsAddedSince(root, entry.since, rev);
  return aggregateNotes({ version: entry.version, date: commitDateJst(root, rev), fragments });
}

// ---------------------------------------------------------------------------------------------------------------------
// ビルドの印付け

/**
 * ビルドする job の作業ツリーに版を書く。commit しない:
 * ローカルのタグ（sha を指す）・releases/<版>.json（未追跡）・package*.json と release-info*.json の版（skip-worktree で「変更なし」に見せる）。
 * こうすると、既存の検査（タグ = HEAD・package.json の版 = タグ・git status が clean・release-info.json に差分なし）が変わらず通る
 */
export function stampBeta({ root = defaultRoot, tag, sha, since = '' }) {
  if (!SHA_RE.test(sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する');
  const version = versionOfTag(tag);
  if (!isBetaOrStable(version) || releaseChannel.releaseKind(version) !== 'beta') throw new UsageError(`--tag は v<X.Y.Z-beta.N> の形にする（${tag}）`);
  if (git(root, ['rev-parse', 'HEAD']).out !== sha) throw new Error(`checkout が ${sha.slice(0, 8)} でない`);
  const existing = git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { allowFail: true });
  if (existing.ok && existing.out !== sha) throw new Error(`タグ ${tag} が ${existing.out.slice(0, 8)} を指している（${sha.slice(0, 8)} でない）`);
  if (!existing.ok) git(root, ['tag', tag, sha]);

  const notes = betaNotes({ root, version, since: since || null, sha });
  fs.writeFileSync(path.join(root, 'releases', `${version}.json`), JSON.stringify(notes, null, 2) + '\n');
  // 手で出した旧形式の β は原稿が commit にある。それより後に自動で出した途中の β は原稿が無いので、ここで組み立てて更新履歴に載せる
  for (const entry of priorBetaChain(root, sha, version)) {
    const file = path.join(root, 'releases', `${entry.version}.json`);
    if (fs.existsSync(file)) continue;
    fs.writeFileSync(file, JSON.stringify(priorBetaNotes({ root, entry }), null, 2) + '\n');
  }

  const pkgPath = path.join(root, 'package.json');
  const lockPath = path.join(root, 'package-lock.json');
  const current = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
  if (current !== version) {
    fs.writeFileSync(pkgPath, bumpPackageJson(fs.readFileSync(pkgPath, 'utf8'), current, version));
    fs.writeFileSync(lockPath, bumpPackageLock(fs.readFileSync(lockPath, 'utf8'), current, version));
  }
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'release-info.mjs')], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error(`release-info.mjs が失敗した\n${r.stdout}${r.stderr}`);
  git(root, ['update-index', '--skip-worktree', '--', ...STAMPED_FILES]);
  return { version, tag, notes };
}

// ---------------------------------------------------------------------------------------------------------------------
// 公開の可否

/** 公開済みの Release（draft を除く）のタグから、β・安定版の最新の版 */
export function latestPublishedVersion(releases) {
  return latestReleaseVersion((releases ?? []).filter((r) => !r.draft).map((r) => r.tag_name));
}

/**
 * 公開の直前の判定。gh(args) は { ok, out, err } を返す（試験では差し替える）。
 * 返り値の skip が true なら公開しない（同じかより新しい先行版が公開済み）。draft の掃除とタグの作成はここで行う。
 * タグの作成だけ ghTag（App のトークン）で行う。リポジトリの守りが、タグの作成を App と管理者以外に許さない
 */
export function publishGuard({ tag, sha, repo, gh, ghTag = gh }) {
  const version = versionOfTag(tag);
  if (!isBetaOrStable(version)) throw new UsageError(`--tag の形が違う: ${tag}`);
  const run = (args, { allowFail = false } = {}) => {
    const r = gh(args);
    if (!r.ok && !allowFail) throw new Error(`gh ${args.join(' ')} が失敗した${r.err ? `\n${r.err}` : ''}`);
    return r;
  };
  const listed = run(['api', `repos/${repo}/releases?per_page=100`]);
  const releases = JSON.parse(listed.out || '[]');
  const published = latestPublishedVersion(releases);
  if (published && compareVersions(published, version) >= 0) {
    return { skip: true, reason: `${published} が公開済み（${version} は出さない）` };
  }
  // 前の公開が途中で止まって残った draft（同じタグ）は消して作り直す。draft は id で消す（タグでは引けない）
  for (const stale of releases.filter((r) => r.draft && r.tag_name === tag)) run(['api', '-X', 'DELETE', `repos/${repo}/releases/${stale.id}`]);
  const refs = JSON.parse(run(['api', `repos/${repo}/git/matching-refs/tags/${tag}`]).out || '[]').filter((r) => r.ref === `refs/tags/${tag}`);
  if (refs.length) {
    const target = refs[0].object;
    if (target.type !== 'commit' || target.sha !== sha) throw new Error(`タグ ${tag} が GitHub で別の物を指している（${target.type} ${String(target.sha).slice(0, 8)}）`);
    return { skip: false, reason: `タグ ${tag} は GitHub にある` };
  }
  const created = ghTag(['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`]);
  if (!created.ok) throw new Error(`タグ ${tag} を作れなかった${created.err ? `\n${created.err}` : ''}`);
  return { skip: false, reason: `タグ ${tag} を GitHub に作った` };
}

const ghRunner = (args, token = '') => {
  const env = token ? { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } : process.env;
  const r = spawnSync('gh', args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) return { ok: false, out: '', err: String(r.error.message) };
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
};

/**
 * 公開に入っていない古い main の run を取り消す。公開 job が走り出した run・終わった run は触らない。
 * gh(args) は { ok, out, err }。取り消した run の id の配列を返す
 */
export function cancelOlderRuns({ repo, runId, gh }) {
  const listed = gh(['run', 'list', '--repo', repo, '--workflow', 'evaluation-release.yml', '--event', 'push', '--branch', 'main', '--limit', '30', '--json', 'databaseId,status']);
  if (!listed.ok) return [];
  const cancelled = [];
  for (const run of JSON.parse(listed.out || '[]')) {
    if (!(run.databaseId < Number(runId)) || !['queued', 'in_progress', 'waiting', 'pending'].includes(run.status)) continue;
    const view = gh(['run', 'view', String(run.databaseId), '--repo', repo, '--json', 'jobs']);
    if (!view.ok) continue;
    const publish = (JSON.parse(view.out || '{}').jobs ?? []).find((j) => j.name === 'publish');
    if (publish && !['queued', 'waiting', 'pending'].includes(publish.status)) continue; // 公開が始まっている
    if (gh(['run', 'cancel', String(run.databaseId), '--repo', repo]).ok) cancelled.push(run.databaseId);
  }
  return cancelled;
}

// ---------------------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const o = { command };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`知らない引数: ${a}`);
    const v = rest[++i];
    if (v === undefined) throw new UsageError(`${a} に値が無い`);
    o[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return o;
}

function writeOutputs(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}

export async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\nusage: node scripts/release-version.mjs plan|stamp|publish-guard|cancel-older …`);
    return 2;
  }
  try {
    if (o.command === 'plan') {
      const plan = planBeta({ root: o.root, sha: o.sha, before: o.before ?? null });
      console.log(`release-version: ${plan.release ? `${plan.version} を出す（前のタグ ${plan.since || 'なし'}）` : `出さない: ${plan.reason}`}`);
      writeOutputs({ release: plan.release ? 'true' : 'false', tag: plan.tag ?? '', version: plan.version ?? '', since: plan.since ?? '' });
      return 0;
    }
    if (o.command === 'stamp') {
      // --since が無いときは環境変数 RELEASE_SINCE（Windows PowerShell 5.1 は空の引数を落とすので、workflow は環境変数で渡す）
      const r = stampBeta({ root: o.root, tag: o.tag, sha: o.sha, since: o.since ?? process.env.RELEASE_SINCE ?? '' });
      console.log(`release-version: ${r.version} を作業ツリーに書いた（commit しない）。見出し「${r.notes.title}」`);
      return 0;
    }
    if (o.command === 'publish-guard') {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo ?? '')) throw new UsageError('--repo owner/repo が要る');
      if (!SHA_RE.test(o.sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する');
      const tagToken = process.env.RELEASE_TAG_TOKEN ?? '';
      const ghTag = tagToken
        ? (args) => ghRunner(args, tagToken)
        : () => ({ ok: false, out: '', err: 'RELEASE_TAG_TOKEN（App のトークン）が無い。タグは App だけが作れる（Environment release の PLY_AUTO_RELEASE_APP_*）' });
      const r = publishGuard({ tag: o.tag, sha: o.sha, repo: o.repo, gh: ghRunner, ghTag });
      console.log(`release-version: ${r.skip ? '公開しない: ' : ''}${r.reason}`);
      writeOutputs({ skip: r.skip ? 'true' : 'false' });
      return 0;
    }
    if (o.command === 'cancel-older') {
      const ids = cancelOlderRuns({ repo: o.repo, runId: o.runId, gh: ghRunner });
      console.log(`release-version: 古い run を ${ids.length} 件取り消した${ids.length ? `（${ids.join(', ')}）` : ''}`);
      return 0;
    }
    throw new UsageError(`知らないサブコマンド: ${o.command}`);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`${e.message}\nusage: node scripts/release-version.mjs plan|stamp|publish-guard|cancel-older …`); return 2; }
    console.error(`release-version: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
