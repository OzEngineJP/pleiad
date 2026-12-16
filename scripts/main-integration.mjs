// main に入った後の全統合試験（.github/workflows/main-integration.yml）の、始め方・緑の版の選び方・赤の報告。
// 使うのは main-integration-gate.yml（始めるかの判定）・main-integration.yml（重複の確認と赤の報告）・evaluation-release.yml（β に使う緑の版の選択と確認）。
// 読むのは GitHub の API と git の履歴だけ。トークンは GH_TOKEN（actions: read。dispatch は workflow の step が行う）。値はログに出さない。
// api(path) は同期（ghApi）でも非同期（試験の偽物）でもよい（await で受ける。.then / .catch を直接つながない）。
//
//   node scripts/main-integration.mjs decide --repo owner/repo            始めるかを決める（main の先端・走っている run・直前の始めた時刻・間隔）。GITHUB_OUTPUT に start / sha
//                                                                          環境変数 AFTER_RUN_ID があれば、その run は終わるところなので「走っている」に数えない
//   node scripts/main-integration.mjs prepare --repo owner/repo --sha <40hex> --run-id <id>
//                                                                          同じ版の run を直前に別の run が起こしていたら proceed=false（二重の dispatch を止める）
//   node scripts/main-integration.mjs report --repo owner/repo --sha <40hex> --run-id <id>
//                                                                          赤の原因の候補（前に緑だった版の後に入った PR）を job summary に書く
//   node scripts/main-integration.mjs latest-verified --repo owner/repo   全統合試験が緑の、main の最新の版を標準出力へ（無ければ空）
//   node scripts/main-integration.mjs verify --repo owner/repo --sha <40hex>   その版の全統合試験が緑か（緑なら 0、違えば 1）
//
// 緑の印は「Main integration の run が成功し、最新の attempt の job verified が成功した」こと。verified は全統合試験（test.yml）の集計が
// 成功し、検証済みの commit が試験した commit と一致したときだけ走る。run の名前（display_title）が試験した commit を持つ。
// 間隔の変数は PLEIAD_MAIN_INTEGRATION_INTERVAL_MINUTES（既定 30。0 で間隔なし）。docs/release-ci-reuse.md。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_FILE = 'main-integration.yml';
export const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
export const TITLE_PREFIX = 'Main integration ';
export const VERIFIED_JOB = 'verified';
export const DEFAULT_INTERVAL_MINUTES = 30;
export const DUPLICATE_WINDOW_SECONDS = 120;
export const MAX_SUSPECTS = 40;
const BRANCH = 'main';
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const MAX_VERIFIED_CANDIDATES = 8;
const MAX_JOB_LOOKUPS = 20;

export class UsageError extends Error {}

/** run の名前から、試験した commit。名前が違えば null */
export function runSha(run) {
  const title = String(run?.display_title ?? '');
  if (!title.startsWith(TITLE_PREFIX)) return null;
  const sha = title.slice(TITLE_PREFIX.length).trim();
  return SHA_RE.test(sha) ? sha : null;
}

/** この workflow の、このリポジトリの main の手動起動の run か（API の絞り込みに頼らず自分でも確かめる） */
export function isOwnRun(run, repo) {
  return run?.path === WORKFLOW_PATH && run.event === 'workflow_dispatch' && run.head_branch === BRANCH
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo;
}

/** 間隔（分）。変数が空なら既定。数字以外・長すぎる値は既定に戻して warning を返す */
export function parseInterval(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { minutes: DEFAULT_INTERVAL_MINUTES };
  if (/^\d{1,4}$/.test(text) && Number(text) <= 1440) return { minutes: Number(text) };
  return { minutes: DEFAULT_INTERVAL_MINUTES, warning: `PLEIAD_MAIN_INTEGRATION_INTERVAL_MINUTES が 0〜1440 の整数でない。既定の ${DEFAULT_INTERVAL_MINUTES} 分を使う` };
}

const startedAt = (run) => Date.parse(run.run_started_at ?? run.created_at ?? '') || 0;

/**
 * main の先端の全統合試験を今始めるか。runs はこの workflow の main の run（新しい順でなくてよい）。
 * 始めない: 走っている・待っている run がある（走っている間に入った変更は次の 1 本にまとまる）/ 先端はもう試験した（緑でも赤でも。取り消しは別）/
 * 直前の始めた時刻から間隔が経っていない。何も sleep せず、次の push か cron が、また判定する
 * afterRunId: 終わる直前の Main integration が、最後の job（rearm）から gate を起こしたときの、その run の id。
 * その run はまだ in_progress に見えるが、もう終わったものとして「走っている」に数えない（試した版と開始の時刻は、試験済み・間隔の判定にそのまま使う）
 */
export function decideStart({ repo, head, runs, now = Date.now(), intervalMinutes = DEFAULT_INTERVAL_MINUTES, afterRunId = null }) {
  if (!SHA_RE.test(head ?? '')) throw new UsageError('main の先端が 40 桁の commit でない');
  const own = (runs ?? []).filter((run) => isOwnRun(run, repo));
  const finishing = (run) => afterRunId != null && run.id === afterRunId;
  const active = own.find((run) => ACTIVE.has(run.status) && !finishing(run));
  if (active) return { start: false, reason: `run ${active.id} が走っている（${active.status}）。入った変更は次の 1 本にまとまる` };
  const counted = own.filter((run) => (run.status === 'completed' || finishing(run)) && run.conclusion !== 'cancelled');
  const tested = counted.find((run) => runSha(run) === head);
  if (tested) return { start: false, reason: `先端 ${head.slice(0, 8)} は run ${tested.id} で試験済み（${tested.conclusion}）` };
  const last = Math.max(0, ...counted.map(startedAt));
  const next = last + intervalMinutes * 60_000;
  if (intervalMinutes > 0 && last && now < next) {
    return { start: false, reason: `前の開始（${new Date(last).toISOString()}）から ${intervalMinutes} 分が経っていない。${new Date(next).toISOString()} 以降に始める` };
  }
  return { start: true, reason: intervalMinutes > 0 ? `先端 ${head.slice(0, 8)} は未試験で、間隔（${intervalMinutes} 分）も空いている` : `先端 ${head.slice(0, 8)} は未試験（間隔なし）` };
}

/** 同じ版を数分以内に別の run が起こしていたら、これは二重（push の判定と cron の判定が重なった）。人が後でやり直す再実行は止めない */
export function isDuplicate({ repo, sha, runId, runs, now = Date.now() }) {
  return (runs ?? []).some((run) => isOwnRun(run, repo) && run.id !== runId && run.id < runId && runSha(run) === sha
    && run.conclusion !== 'cancelled' && now - Date.parse(run.created_at ?? '') <= DUPLICATE_WINDOW_SECONDS * 1000);
}

/** run が「全統合試験が緑」の印か。jobs は最新の attempt のもの */
export function isVerifiedRun({ repo, run, jobs }) {
  if (!isOwnRun(run, repo) || run.status !== 'completed' || run.conclusion !== 'success' || !runSha(run)) return false;
  if (!Array.isArray(jobs)) return false;
  const own = jobs.filter((job) => job.run_id === run.id && job.run_attempt === run.run_attempt && job.name === VERIFIED_JOB);
  return own.length === 1 && own[0].status === 'completed' && own[0].conclusion === 'success';
}

// ---------------------------------------------------------------------------------------------------------------------
// 原因の候補

/** `git log --first-parent --format=%H%x1f%s%x1f%b%x1e` の出力から、{ sha, pr, title } の並び（新しい順） */
export function parseCommits(raw) {
  const out = [];
  for (const record of String(raw ?? '').split('\x1e')) {
    const [sha, subject = '', body = ''] = record.replace(/^\s+/, '').split('\x1f');
    if (!SHA_RE.test(sha ?? '')) continue;
    const merge = /^Merge pull request #(\d+) from \S+/.exec(subject);
    const squash = /^(.*) \(#(\d+)\)$/.exec(subject);
    if (merge) out.push({ sha, pr: Number(merge[1]), title: body.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? subject });
    else if (squash) out.push({ sha, pr: Number(squash[2]), title: squash[1] });
    else out.push({ sha, pr: null, title: subject });
  }
  return out;
}

/** 赤の run の要約（markdown）。lastGreen は前に緑だった版（無ければ null）、commits は lastGreen の後から試験した版まで */
export function renderSuspects({ sha, lastGreen, commits, failedJobs = [], runUrl = '' }) {
  const lines = [`## 全統合試験が赤（${sha.slice(0, 8)}）`, ''];
  if (runUrl) lines.push(`- run: ${runUrl}`);
  if (failedJobs.length) lines.push(`- 落ちた job: ${failedJobs.slice(0, 12).map((name) => `\`${name}\``).join('、')}${failedJobs.length > 12 ? ` ほか ${failedJobs.length - 12} 件` : ''}`);
  lines.push(lastGreen
    ? `- 前に緑だった版: \`${lastGreen.slice(0, 8)}\`。その後に main に入った変更が原因の候補`
    : '- 前に緑だった版が見つからない。直近に main に入った変更を並べる', '');
  if (!commits.length) lines.push('候補の変更はない（同じ版の再試験の可能性。一時的な失敗かを確かめる）');
  for (const commit of commits.slice(0, MAX_SUSPECTS)) {
    lines.push(commit.pr ? `- #${commit.pr} ${commit.title}（${commit.sha.slice(0, 8)}）` : `- ${commit.title}（${commit.sha.slice(0, 8)}。PR の番号なし）`);
  }
  if (commits.length > MAX_SUSPECTS) lines.push(`- ほか ${commits.length - MAX_SUSPECTS} 件`);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// 読み取り（api(path) は JSON を返す。試験では差し替える）

async function listRuns(api, repo, query) {
  const page = await api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?${query}`);
  return page?.workflow_runs ?? [];
}

async function jobsOf(api, repo, run) {
  const page = await api(`repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  return page?.jobs ?? null;
}

/** 緑の run の版を新しい run から順に、最大 limit 個（重複なし） */
export async function verifiedShas({ api, repo, limit = MAX_VERIFIED_CANDIDATES, lookups = MAX_JOB_LOOKUPS }) {
  const runs = (await listRuns(api, repo, `event=workflow_dispatch&branch=${BRANCH}&status=success&per_page=50`)).filter((run) => isOwnRun(run, repo) && runSha(run));
  const found = [];
  for (const run of runs.slice(0, lookups)) {
    const sha = runSha(run);
    if (found.includes(sha)) continue;
    if (isVerifiedRun({ repo, run, jobs: await jobsOf(api, repo, run) })) found.push(sha);
    if (found.length >= limit) break;
  }
  return found;
}

function git(root, args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} が失敗した（exit ${r.status}）${r.stderr ? `\n${String(r.stderr).trim()}` : ''}`);
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), raw: String(r.stdout ?? '') };
}

const commitCount = (root, sha) => Number(git(root, ['rev-list', '--first-parent', '--count', sha]).out);

/** shas のうち、base の祖先（base 自身を含む）で、first-parent の長さが最大のもの（最新の版）。無ければ null */
export function newestAncestor(root, base, shas) {
  const usable = shas.filter((sha) => git(root, ['merge-base', '--is-ancestor', sha, base], { allowFail: true }).ok);
  usable.sort((a, b) => commitCount(root, b) - commitCount(root, a));
  return usable[0] ?? null;
}

/** 全統合試験が緑の、main の最新の版（origin/main の祖先）。無ければ null */
export async function latestVerified({ api, repo, root }) {
  return newestAncestor(root, 'origin/main', await verifiedShas({ api, repo }));
}

/** sha の全統合試験が緑か */
export async function verifySha({ api, repo, sha }) {
  const runs = (await listRuns(api, repo, `event=workflow_dispatch&branch=${BRANCH}&status=success&per_page=100`))
    .filter((run) => isOwnRun(run, repo) && runSha(run) === sha);
  for (const run of runs) if (isVerifiedRun({ repo, run, jobs: await jobsOf(api, repo, run) })) return { ok: true, run };
  return { ok: false, reason: runs.length ? `${sha.slice(0, 8)} の run は成功したが verified の job が成功していない` : `${sha.slice(0, 8)} の全統合試験の成功した run が無い` };
}

/** 赤の原因の候補を作る */
export async function suspectsFor({ api, repo, root, sha, runId }) {
  const earlier = (await verifiedShas({ api, repo })).filter((candidate) => candidate !== sha);
  const lastGreen = newestAncestor(root, sha, earlier);
  const range = lastGreen ? `${lastGreen}..${sha}` : `-n ${MAX_SUSPECTS} ${sha}`;
  const log = git(root, ['log', '--first-parent', '--format=%H%x1f%s%x1f%b%x1e', ...range.split(' ')]).raw;
  let failedJobs = [];
  if (runId) {
    // api は同期（ghApi）でも非同期でもよい。落ちた job の一覧が取れなくても、原因の候補は出す
    let page = null;
    try { page = await api(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`); } catch { page = null; }
    failedJobs = (page?.jobs ?? []).filter((job) => job.conclusion === 'failure').map((job) => job.name);
  }
  return { lastGreen, commits: parseCommits(log), failedJobs };
}

// ---------------------------------------------------------------------------------------------------------------------

export function ghApi(pathAndQuery) {
  const r = spawnSync('gh', ['api', pathAndQuery], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api ${pathAndQuery.split('?')[0]} が失敗した${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`);
  return JSON.parse(r.stdout || 'null');
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const o = { command };
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i]?.startsWith('--') || rest[i + 1] === undefined) throw new UsageError(`引数が正しくない: ${rest[i] ?? ''}`);
    o[rest[i].slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = rest[i + 1];
  }
  return o;
}

const appendFile = (file, text) => { if (file) fs.appendFileSync(file, text); };
const writeOutputs = (values) => appendFile(process.env.GITHUB_OUTPUT, `${Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
const writeSummary = (text) => appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);

export async function main(argv, { api = ghApi, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), now = Date.now() } = {}) {
  try {
    const o = parseArgs(argv);
    if (!REPO_RE.test(o.repo ?? '')) throw new UsageError('--repo owner/repo が要る');
    const needSha = () => { if (!SHA_RE.test(o.sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する'); };
    if (o.command === 'decide') {
      const interval = parseInterval(process.env.INTERVAL_MINUTES);
      if (interval.warning) console.log(`::warning::${interval.warning}`);
      const afterRaw = String(process.env.AFTER_RUN_ID ?? '').trim();
      if (afterRaw && !/^\d{1,15}$/.test(afterRaw)) throw new UsageError('AFTER_RUN_ID が run の id（数字）でない');
      const head = (await api(`repos/${o.repo}/branches/${BRANCH}`))?.commit?.sha;
      const runs = await listRuns(api, o.repo, `event=workflow_dispatch&branch=${BRANCH}&per_page=50`);
      const decision = decideStart({ repo: o.repo, head, runs, now, intervalMinutes: interval.minutes, afterRunId: afterRaw ? Number(afterRaw) : null });
      console.log(`main-integration: ${decision.start ? '始める' : '始めない'}: ${decision.reason}`);
      writeSummary(`- ${decision.start ? '全統合試験を始める' : '始めない'}: ${decision.reason}`);
      writeOutputs({ start: decision.start ? 'true' : 'false', sha: head });
      return 0;
    }
    if (o.command === 'prepare') {
      needSha();
      const runs = await listRuns(api, o.repo, `event=workflow_dispatch&branch=${BRANCH}&per_page=50`);
      const duplicate = isDuplicate({ repo: o.repo, sha: o.sha, runId: Number(o.runId), runs, now });
      console.log(`main-integration: ${duplicate ? '直前に同じ版の run がある。この run は試験しない' : '試験する'}`);
      if (duplicate) writeSummary('同じ版の全統合試験を直前に別の run が始めている。この run は何もしない（二重の dispatch）');
      writeOutputs({ proceed: duplicate ? 'false' : 'true' });
      return 0;
    }
    if (o.command === 'report') {
      needSha();
      const found = await suspectsFor({ api, repo: o.repo, root, sha: o.sha, runId: Number(o.runId) || 0 });
      const text = renderSuspects({ sha: o.sha, ...found, runUrl: process.env.RUN_URL ?? '' });
      console.log(text);
      writeSummary(text);
      return 0;
    }
    if (o.command === 'latest-verified') {
      const sha = await latestVerified({ api, repo: o.repo, root });
      console.error(sha ? `main-integration: 緑の最新の版は ${sha}` : 'main-integration: 全統合試験が緑の版が見つからない');
      console.log(sha ?? '');
      return 0;
    }
    if (o.command === 'verify') {
      needSha();
      const r = await verifySha({ api, repo: o.repo, sha: o.sha });
      if (!r.ok) { console.error(`main-integration: ${r.reason}`); return 1; }
      console.log(`main-integration: ${o.sha.slice(0, 8)} は run ${r.run.id} で全統合試験が緑`);
      return 0;
    }
    throw new UsageError(`知らないサブコマンド: ${o.command}`);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`${e.message}\nusage: node scripts/main-integration.mjs decide|prepare|report|latest-verified|verify --repo owner/repo …`); return 2; }
    console.error(`main-integration: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
