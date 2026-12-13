// タグのリリースが、同じ commit の CI（test.yml の完了した run）の成功をそのまま使えるかを決める。
// β・安定版は main に入る直前の merge_group の run（移行前の commit では main の push の run）、α（統合ブランチの commit）は同じタグ（alpha-v…）の push で起きた run を見る（gateTarget。docs/release-ci-reuse.md）。
//
//   node scripts/release-ci-gate.mjs --tag v0.7.4 [--sha <40 桁>] --repo OzEngineJP/pleiad [--wait-minutes 40] [--interval-seconds 30] [--missing-grace-minutes 5] [--request-timeout-seconds 20]
//   --sha: evaluation-release の source のジョブが解いた commit。タグがもう別の commit を指していたら、判定を出さずに止める（終了コード 2）
//
// 結果（GITHUB_OUTPUT の decision）:
//   reuse    … 同じ commit の test.yml（push。β・安定版は main、α は同じタグ）の最新の attempt で、必須のジョブがすべて success。release の npm test を省ける
//   fallback … 使える成功が無い（run が無い・cancelled・skipped・一部だけ・期限までに終わらない・API の失敗）。release の中で npm test を全部回す
//   失敗の終了コード … 同じ commit の CI が赤い（failure・timed_out・action_required・startup_failure）。公開しない
// 読むのは GitHub の API だけ（GET）。トークンは GITHUB_TOKEN（actions: read）。値はログに出さない。理由と規則は docs/release-ci-reuse.md
// α の run の head_branch はタグの名前（タグの push の run）。run が無い（その commit の test.yml がタグの push で回らない版）ときは、待った後に fallback
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import releaseChannel from '../desktop/release-channel.cjs';
import { releaseCommitParent } from './release-files.mjs';

export const WORKFLOW_PATH = '.github/workflows/test.yml';
export const BRANCH = 'main';
// test.yml が main の push で必ず回すジョブ。shard に分けた npm test と safe-storage の全部が success のときだけ走る test-summary 1 つにまとめてある
// （shard の数や matrix を変えても、ここは変えずに済む。tests/unit/release-ci-gate.mjs が、test-summary の needs が push で回るほかのジョブ全部であることを突き合わせる）
export const REQUIRED_JOBS = Object.freeze(['test-summary']);
// merge_group では、main の仮ブランチ gh-readonly-queue/main/… で全部の試験が回る。run の head_branch にだけ現れる。
export const MERGE_QUEUE_BRANCH_PREFIX = `gh-readonly-queue/${BRANCH}/`;
// test.yml にあって、merge_group・integ/*・α のタグの実行では if で飛ばすジョブ（定期・手動だけと、PR だけの test-pr）。skipped でよいのはこれだけ。
// 名前は GitHub の API に出るジョブの名前（name か id）。matrix のジョブは、飛ばすと name の式を展開しないまま残るので、式を入れない名前にしてある（ui-perf-measure）
export const SKIPPED_ON_PUSH = Object.freeze(['safe-storage-macos', 'ui-perf', 'ui-perf-measure', 'ui-perf-reference', 'ui-thread-deck', 'test-pr']);
// main が赤いとみなす結論。これがあれば、ほかの run が成功していても公開しない
const RED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure']);

/**
 * 1 回分の状態（workflow・run・最新の attempt の jobs）から判定する。API は呼ばない。
 * @returns {{ verdict: 'reuse'|'fail'|'pending'|'fallback', reason: string, run?: object, notes: string[] }}
 */
export function evaluate({ repo, sha, workflow, runs, jobsByRun, branch = BRANCH, requiredJobs = REQUIRED_JOBS, skippedOnPush = SKIPPED_ON_PUSH }) {
  const notes = [];
  if (!workflow) return { verdict: 'fallback', reason: 'workflow-missing', notes };
  if (workflow.path !== WORKFLOW_PATH) return { verdict: 'fallback', reason: `workflow-path:${workflow.path}`, notes };
  if (workflow.state !== 'active') return { verdict: 'fallback', reason: `workflow-state:${workflow.state}`, notes };
  // API の絞り込みに頼らず、自分でも同じ commit・同じ workflow・同じ対象の run・同じリポジトリかを確かめる。
  // main 向けは merge_group（仮ブランチ gh-readonly-queue/main/…）か、merge queue 導入前の main への push。α は今までどおり同じタグへの push。
  const candidates = [];
  for (const run of runs ?? []) {
    const acceptedRef = run.event === 'push'
      ? run.head_branch === branch
      : run.event === 'merge_group' && branch === BRANCH && typeof run.head_branch === 'string' && run.head_branch.startsWith(MERGE_QUEUE_BRANCH_PREFIX);
    const acceptedEvent = run.event === 'push' || (run.event === 'merge_group' && branch === BRANCH);
    const why = run.head_sha !== sha ? 'sha' : run.workflow_id !== workflow.id ? 'workflow-id' : run.path !== WORKFLOW_PATH ? 'path'
      : !acceptedEvent ? 'event' : !acceptedRef ? 'branch'
      : run.repository?.full_name !== repo || run.head_repository?.full_name !== repo ? 'repository' : null;
    if (why) notes.push(`run ${run.id}: ignored (${why})`);
    else candidates.push(run);
  }
  if (!candidates.length) return { verdict: 'fallback', reason: 'no-run', notes };

  const results = candidates.map(run => ({ run, ...evaluateRun(run, jobsByRun?.[run.id], sha, requiredJobs, skippedOnPush) }));
  for (const r of results) notes.push(`run ${r.run.id} attempt ${r.run.run_attempt}: ${r.verdict} (${r.reason})`);
  // 赤が 1 つでもあれば止める。次に、終わっていないものがあれば待つ。どれでもなく揃った成功があれば使う
  for (const verdict of ['fail', 'pending', 'reuse']) {
    const hit = results.find(r => r.verdict === verdict);
    if (hit) return { verdict, reason: hit.reason, run: hit.run, notes };
  }
  return { verdict: 'fallback', reason: results.map(r => r.reason).join(','), notes };
}

function evaluateRun(run, jobs, sha, requiredJobs, skippedOnPush) {
  if (RED.has(run.conclusion)) return { verdict: 'fail', reason: `run-${run.conclusion}` };
  // 最新の attempt の jobs だけを見る（再実行で成功した attempt 2 があれば、attempt 1 の失敗は見ない）
  if (!Array.isArray(jobs)) return run.status === 'completed' ? { verdict: 'fallback', reason: 'jobs-missing' } : { verdict: 'pending', reason: `run-${run.status}` };
  const own = [];
  for (const job of jobs) {
    if (job.run_id !== run.id || job.run_attempt !== run.run_attempt || job.head_sha !== sha) return { verdict: 'fallback', reason: `job-mismatch:${job.name}` };
    own.push(job);
  }
  const red = own.find(job => RED.has(job.conclusion));
  if (red) return { verdict: 'fail', reason: `job-${red.conclusion}:${red.name}` };
  if (run.status !== 'completed' || own.some(job => job.status !== 'completed')) return { verdict: 'pending', reason: `run-${run.status}` };
  for (const name of requiredJobs) {
    const same = own.filter(job => job.name === name);
    if (same.length !== 1) return { verdict: 'fallback', reason: `${same.length ? 'job-duplicated' : 'job-missing'}:${name}` };
    if (same[0].conclusion !== 'success') return { verdict: 'fallback', reason: `job-${same[0].conclusion}:${name}` };
  }
  // 必須でないジョブも、success か push で飛ばすと決めたものの skipped でなければ使わない（test.yml に足したジョブが cancelled・neutral でも reuse にしない）
  const loose = own.find(job => !requiredJobs.includes(job.name) && job.conclusion !== 'success' && !(job.conclusion === 'skipped' && skippedOnPush.includes(job.name)));
  if (loose) return { verdict: 'fallback', reason: `job-${loose.conclusion}:${loose.name}` };
  // 必須のジョブが全部 success でも、run の結論が success でなければ使わない（逆に run の success だけでも使わない）
  if (run.conclusion !== 'success') return { verdict: 'fallback', reason: `run-${run.conclusion}` };
  return { verdict: 'reuse', reason: 'success' };
}

/**
 * 判定に使う run の head_branch と、API でも branch を絞るか。
 * β・安定版は main への push の run（API でも branch=main で絞る）。α は統合ブランチの commit で、main の CI の run を持たない。
 * test.yml の on.push.tags が、α のタグ（alpha-v…）の push でも CI を回す。その run の head_branch はタグの名前なので、それと一致する run だけを使う
 * （α は API の branch の絞り込みに頼らない。タグの名前での絞り込みの動きに依存せず、evaluate が 1 件ずつ head_branch を確かめる）
 */
export function gateTarget(tag) {
  const alpha = releaseChannel.releaseKind(releaseChannel.versionOfTag(tag)) === 'alpha';
  return alpha ? { branch: tag, filterBranch: false } : { branch: BRANCH, filterBranch: true };
}

/** GitHub の API から 1 回分の状態を読む。request(path) は JSON を返す（404 は null）。 */
export async function readState({ request, repo, sha, branch = BRANCH, filterBranch = true }) {
  const workflow = await request(`/repos/${repo}/actions/workflows/${WORKFLOW_PATH.split('/').pop()}`);
  if (!workflow) return { repo, sha, branch, workflow: null, runs: [], jobsByRun: {} };
  // main 向けは merge_group と移行前の push の両方を読む。merge_group の head_branch は仮ブランチなので branch= では絞らず、evaluate が確かめる。
  const events = branch === BRANCH ? ['push', 'merge_group'] : ['push'];
  const runs = [];
  for (const event of events) {
    const query = new URLSearchParams({ head_sha: sha, event, ...(event === 'push' && filterBranch ? { branch } : {}), per_page: '100' });
    const list = await request(`/repos/${repo}/actions/workflows/${workflow.id}/runs?${query}`);
    const pageRuns = list?.workflow_runs ?? [];
    if ((list?.total_count ?? 0) > pageRuns.length) throw new Error('Too many runs for one commit');
    runs.push(...pageRuns);
  }
  const jobsByRun = {};
  for (const run of runs) {
    if (run.head_sha !== sha || run.workflow_id !== workflow.id) continue;
    const page = await request(`/repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    if (!page) continue;
    if (page.total_count > page.jobs.length) throw new Error(`Too many jobs in run ${run.id}`);
    jobsByRun[run.id] = page.jobs;
  }
  return { repo, sha, branch, workflow, runs, jobsByRun };
}

// reuse と判定した run を読み直した結果が、判定に使った attempt のままの成功か
function sameRun(run, latest) {
  return latest?.id === run.id && latest.head_sha === run.head_sha && latest.workflow_id === run.workflow_id
    && latest.path === run.path && latest.event === run.event && latest.head_branch === run.head_branch
    && latest.repository?.full_name === run.repository?.full_name
    && latest.head_repository?.full_name === run.head_repository?.full_name;
}

function unchanged(run, latest) {
  return sameRun(run, latest) && latest.run_attempt === run.run_attempt
    && latest.status === 'completed' && latest.conclusion === 'success';
}

function duration(name, value, { positive = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0)) throw new RangeError(`${name} must be a finite ${positive ? 'positive' : 'non-negative'} number`);
  return value;
}

/**
 * 終わるまで期限つきで読み直す。期限までに終わらなければ fallback（release の中で全部回す）。
 * API の失敗が続いたときも fallback（テストを省く方には倒さない）。
 * タグと main を同時に push すると、release が test.yml の run より先に始まることがある。始めの missingGraceMs の間は、run が無いのも待つ。
 * reuse と判定したら、その run を confirm(run) で読み直す。jobs を読んだ後に再実行が始まって attempt が変わっていれば、待ちに戻って新しい attempt を見る
 */
export async function waitForCi({ read, confirm, deadlineMs, intervalMs, missingGraceMs = 0, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {}, maxErrors = 3 }) {
  if (typeof read !== 'function' || typeof confirm !== 'function') throw new TypeError('read and confirm are required');
  duration('deadlineMs', deadlineMs);
  duration('intervalMs', intervalMs, { positive: true });
  duration('missingGraceMs', missingGraceMs);
  if (!Number.isInteger(maxErrors) || maxErrors < 1) throw new RangeError('maxErrors must be a positive integer');
  const start = now();
  const until = start + deadlineMs;
  let errors = 0;
  for (;;) {
    let result;
    try {
      result = evaluate(await read());
      if (result.verdict === 'reuse') {
        const latest = await confirm(result.run);
        if (!unchanged(result.run, latest)) {
          result.notes.push(`run ${result.run.id}: changed after the jobs were read (attempt ${result.run.run_attempt} → ${latest?.run_attempt ?? '?'}, ${latest?.status ?? 'missing'}/${latest?.conclusion ?? '-'})`);
          result = sameRun(result.run, latest) && RED.has(latest.conclusion)
            ? { ...result, run: latest, verdict: 'fail', reason: `confirmed-run-${latest.conclusion}` }
            : { ...result, verdict: 'pending', reason: `run-changed:${result.run.id}` };
        }
      }
      errors = 0;
    } catch (err) {
      errors += 1;
      log(`GitHub API error (${errors}/${maxErrors}): ${err.message}`);
      if (errors >= maxErrors) return { verdict: 'fallback', reason: 'api-error', notes: [err.message] };
      result = null;
    }
    if (result?.verdict === 'fallback' && result.reason === 'no-run' && now() - start < missingGraceMs) result = { ...result, verdict: 'pending' };
    if (result && result.verdict !== 'pending') return result;
    if (result) log(`CI not finished: ${result.reason}`);
    if (now() + intervalMs > until) return result ? { ...result, verdict: 'fallback', reason: `pending-deadline:${result.reason}` } : { verdict: 'fallback', reason: 'api-error', notes: [] };
    await sleep(intervalMs);
  }
}

/** ある commit の CI を ci-gate と同じ規則で待つ。release のタグ照合と自動先行版の両方から使う（判定を 2 か所に分けない） */
export async function waitForCommitCi({ request, repo, sha, branch = BRANCH, filterBranch = true, deadlineMs, intervalMs, missingGraceMs = 0, log = () => {} }) {
  return waitForCi({
    read: () => readState({ request, repo, sha, branch, filterBranch }),
    confirm: run => request(`/repos/${repo}/actions/runs/${run.id}`),
    deadlineMs, intervalMs, missingGraceMs, log,
  });
}

/** タグが指す commit（注釈つきのタグは剥がした先の commit）。 */
export function resolveTagCommit(tag, cwd = process.cwd()) {
  if (!releaseChannel.versionOfTag(tag)) throw new Error('Expected release tag (vX.Y.Z, vX.Y.Z-beta.N or alpha-vX.Y.Z-alpha.N)');
  const sha = execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd, encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Tag does not resolve to a commit');
  return sha;
}

/**
 * GET を 1 回。応答の見出しから本文を読み終えるまでを timeoutMs で打ち切る（接続や本文が止まっても、待ちの期限の判定へ戻れるように）。
 * 404 は null。失敗の文には、問い合わせの値とトークンを入れない
 */
export function githubRequest({ token, apiUrl = 'https://api.github.com', fetchImpl = fetch, timeoutMs = 20_000 }) {
  duration('timeoutMs', timeoutMs, { positive: true });
  return async path => {
    const where = `GET ${path.split('?')[0]}`;
    const abort = new AbortController();
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new Error(`${where} timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    const get = async () => {
      const res = await fetchImpl(apiUrl + path, { signal: abort.signal, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'pleiad-release-ci-gate' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${where} returned ${res.status}`);
      return JSON.parse(await res.text());
    };
    try {
      return await Promise.race([get(), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
}

// 受け付ける引数。知らない名前・2 回目・値の無いものは拒む（綴りを間違えた設定を黙って既定値で走らせない）
// --sha は source のジョブが解いた commit。タグがそこから動いていたら照合しない
const FLAGS = new Set(['tag', 'sha', 'repo', 'wait-minutes', 'interval-seconds', 'missing-grace-minutes', 'request-timeout-seconds']);

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.startsWith('--') ? argv[i].slice(2) : null;
    if (!name || !FLAGS.has(name)) throw new Error(`Unknown argument: ${argv[i]}`);
    if (Object.hasOwn(out, name)) throw new Error(`Duplicate argument: --${name}`);
    if (argv[i + 1] == null || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${name}`);
    out[name] = argv[i + 1];
  }
  return out;
}

// 時間の引数。10 進の 0 以上の数だけ（NaN・Infinity・負・空・指数表記は拒む）
export function parseDuration(name, text, fallback, { positive = false } = {}) {
  const raw = text ?? String(fallback);
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`--${name} must be a non-negative decimal number`);
  const value = Number(raw);
  if (!Number.isFinite(value) || (positive && value === 0)) throw new Error(`--${name} must be ${positive ? 'greater than 0' : 'finite'}`);
  return value;
}

// API から来た文字（ジョブの名前・path・結論）を 1 行にする。GITHUB_OUTPUT に行を足したり、ログの行頭で workflow command（::）になったりしないように
export function oneLine(text) {
  return String(text).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ');
}

// ログは固定の接頭辞を付けて 1 行で出す（行頭が :: にならない）
function say(text) {
  console.log(`ci-gate: ${oneLine(text)}`);
}

// ::error:: の本文。改行を除き、% を GitHub の約束どおりに逃がす
function commandText(text) {
  return oneLine(text).replace(/%/g, '%25');
}

function summary(result, sha) {
  const lines = [`### CI result for ${sha}`, '', `decision: **${result.decision}** (${oneLine(result.reason)})`];
  if (result.run) lines.push('', `run: ${oneLine(result.run.html_url)} (attempt ${oneLine(result.run.run_attempt)})`);
  if (result.notes?.length) lines.push('', ...result.notes.map(n => `- ${oneLine(n)}`));
  return lines.join('\n') + '\n';
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const deadlineMs = parseDuration('wait-minutes', opt['wait-minutes'], 40) * 60_000;
  const intervalMs = parseDuration('interval-seconds', opt['interval-seconds'], 30, { positive: true }) * 1000;
  const missingGraceMs = parseDuration('missing-grace-minutes', opt['missing-grace-minutes'], 5) * 60_000;
  const timeoutMs = parseDuration('request-timeout-seconds', opt['request-timeout-seconds'], 20, { positive: true }) * 1000;
  const repo = opt.repo ?? process.env.GITHUB_REPOSITORY;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '')) throw new Error('Pass --repo owner/repo');
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is required (actions: read)');
  const sha = resolveTagCommit(opt.tag ?? '');
  if (opt.sha !== undefined && (!/^[0-9a-f]{40}$/.test(opt.sha) || opt.sha !== sha)) throw new Error('Release tag no longer points at the commit resolved by the source job');
  const request = githubRequest({ token, apiUrl: process.env.GITHUB_API_URL || undefined, timeoutMs });
  // α は統合ブランチ（integ/*）の commit で、main の CI の run が無い。同じタグの push の run（test.yml の on.push.tags）を β と同じ規則で読む（docs/desktop-releases.md「α 版」）
  const target = gateTarget(opt.tag);
  // β・安定版では、release-bump.mjs が直接 main へ push した版の commit 自身には test.yml の run が無い。
  // 変えたのが版上げのファイルだけなら、製品コードは親の commit と同じなので、親の merge_group / 移行前の main push の結果で判定する。
  const releaseOnly = target.branch === BRANCH ? releaseCommitParent(sha) : null;
  const ciSha = releaseOnly?.parent ?? sha;
  if (releaseOnly) say(`release-only commit; reading CI of parent ${ciSha} for ${sha}`);
  else say(`reading push runs of ${target.branch} for ${ciSha}`);
  const result = await waitForCommitCi({
    request, repo, sha: ciSha, ...target,
    deadlineMs, intervalMs, missingGraceMs,
    log: say,
  });
  const decision = result.verdict === 'reuse' ? 'reuse' : result.verdict === 'fail' ? 'fail' : 'fallback';
  const report = { ...result, decision };
  for (const note of result.notes ?? []) say(note);
  say(`decision=${decision} reason=${result.reason}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(report, ciSha));
  if (decision === 'fail') {
    console.error(`::error::${target.branch === BRANCH ? 'main' : 'tag'} CI is red for ${ciSha} (${commandText(result.reason)}). Fix the branch or re-run the failed jobs; the release is not published.`);
    process.exitCode = 1;
    return;
  }
  // decision は最後の行に書く（同じ名前が 2 度あれば後ろが使われるため。reason も 1 行にしてある）。
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\nreason=${oneLine(result.reason)}\ndecision=${decision}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(`::error::${commandText(err.message)}`); process.exitCode = 2; });
}
