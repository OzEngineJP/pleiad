// Evaluation release の run が終わったとき、GitHub の hosted runner を取得できなかった job だけの失敗を自動でやり直す。
// workflow_run(completed) は既定ブランチの信頼したワークフローで受け、ここでは配布対象のコードを実行しない。
//
// GitHub Actions から次の環境変数で呼ぶ（値はログに出さない）:
//   GH_TOKEN（actions: write・checks: read）・GITHUB_REPOSITORY
//   と、判定する run を渡す WORKFLOW_RUN_JSON（workflow_run）か RETRY_RUN_ID・RETRY_RUN_ATTEMPT（workflow_dispatch）のどちらか
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_PATH = '.github/workflows/evaluation-release.yml';
export const MAX_RUN_ATTEMPTS = 3;
export const RUNNER_ACQUISITION_MESSAGE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
export const OPERATION_CANCELLED_MESSAGE = 'The operation was canceled.';

const SHA = /^[0-9a-f]{40}$/;
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REQUEST_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const USER_CANCELLED = /^The run was canceled by /;
const MAC_MATRIX_LEG = /^mac \((x64|arm64)\)$/;

export function oneLine(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ');
}

function sameRepo(run, repo) {
  return run?.repository?.full_name === repo && run?.head_repository?.full_name === repo;
}

/** workflow_run(completed) で届いた run。自動でやり直してよい対象かを、API を読む前に確かめる。 */
export function retryTarget(run, repo) {
  if (!run || !Number.isSafeInteger(run.id) || run.id <= 0) return { ok: false, reason: 'run-id' };
  if (run.path !== WORKFLOW_PATH) return { ok: false, reason: 'workflow-path' };
  if (run.event !== 'workflow_dispatch' && run.event !== 'push') return { ok: false, reason: `event:${oneLine(run.event)}` };
  if (!SHA.test(run.head_sha ?? '')) return { ok: false, reason: 'run-sha' };
  if (!Number.isSafeInteger(run.workflow_id) || run.workflow_id <= 0) return { ok: false, reason: 'workflow-id' };
  if (!sameRepo(run, repo)) return { ok: false, reason: 'repository' };
  if (run.status !== 'completed') return { ok: false, reason: `status:${oneLine(run.status)}` };
  if (run.conclusion !== 'failure' && run.conclusion !== 'cancelled') return { ok: false, reason: `conclusion:${oneLine(run.conclusion)}` };
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) return { ok: false, reason: 'run-attempt' };
  if (run.run_attempt >= MAX_RUN_ATTEMPTS) return { ok: false, reason: 'attempt-limit' };
  return { ok: true, id: run.id, attempt: run.run_attempt, raw: run };
}

/** 読み直しの間に、別の attempt・再実行・別 commit と取り違えていないかを確かめる。updated_at は毎回変わるので見ない。 */
export function sameRunIdentity(a, b) {
  for (const field of ['id', 'run_attempt', 'workflow_id', 'path', 'event', 'head_branch', 'head_sha', 'status', 'conclusion']) {
    if (a?.[field] !== b?.[field]) return false;
  }
  return a?.repository?.full_name === b?.repository?.full_name
    && a?.head_repository?.full_name === b?.head_repository?.full_name;
}

function failureMessages(annotations) {
  return (Array.isArray(annotations) ? annotations : [])
    .filter((item) => item?.annotation_level === 'failure')
    .map((item) => oneLine(item.message));
}

/**
 * GitHub が「hosted runner を確保できなかった」と付けた failure annotation だけを持つ job を実行機不足と見なす。
 * 同じ job に手動の中止（The run was canceled by @…）やほかの failure が併記されたときは、実行機不足と見なさない
 * （人の中止や本物の失敗を自動でやり直さないため）。notice など failure 以外の level は見ない。
 */
export function isRunnerCapacityJob(job, annotations) {
  const failures = failureMessages(annotations);
  return job?.conclusion === 'cancelled'
    && (job.runner_name ?? '') === ''
    && Array.isArray(job.steps)
    && job.steps.length === 0
    && failures.length > 0
    && failures.every((message) => message === RUNNER_ACQUISITION_MESSAGE);
}

function userCancelled(annotations) {
  return failureMessages(annotations).some((message) => USER_CANCELLED.test(message));
}

function benignCancellation(annotations) {
  const failures = failureMessages(annotations);
  if (userCancelled(annotations)) return false;
  return failures.length === 0 || failures.every((message) => message === OPERATION_CANCELLED_MESSAGE);
}

function macMatrixLeg(name) {
  return MAC_MATRIX_LEG.exec(name ?? '')?.[1] ?? null;
}

/**
 * mac の matrix は fail-fast なので、片方が実行機を待って落ちると、走っていたもう片方が cancel されることがある。
 * その兄弟だけは本物の失敗ではない。試験・署名・公証などの failure はここに入れない。
 */
export function isCollateralCancellation(job, annotations, capacityJobs) {
  const leg = macMatrixLeg(job?.name);
  return job?.conclusion === 'cancelled'
    && leg != null
    && benignCancellation(annotations)
    && capacityJobs.some((capacity) => macMatrixLeg(capacity.name) != null && capacity.name !== job.name);
}

function genuineReason(job, annotations) {
  if (userCancelled(annotations)) return 'cancelled-by-user';
  if (job?.conclusion !== 'cancelled') return `${oneLine(job?.conclusion)}-without-runner-acquisition-annotation`;
  return 'cancelled-without-runner-acquisition-annotation';
}

async function listAttemptJobs(get, repo, runId, attempt) {
  const jobs = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) });
    const list = await get(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?${query}`);
    if (!Array.isArray(list?.jobs) || !Number.isSafeInteger(list.total_count) || list.total_count < 0) {
      throw new Error(`Unreadable jobs for run ${runId} attempt ${attempt}`);
    }
    jobs.push(...list.jobs);
    if (jobs.length === list.total_count) return jobs;
    if (jobs.length > list.total_count) throw new Error(`Incomplete jobs for run ${runId} attempt ${attempt}`);
  }
  throw new Error(`Too many job pages for run ${runId} attempt ${attempt}`);
}

async function listAnnotations(get, repo, jobId) {
  const annotations = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) });
    const part = await get(`/repos/${repo}/check-runs/${jobId}/annotations?${query}`);
    if (!Array.isArray(part)) throw new Error(`Unreadable annotations for job ${jobId}`);
    annotations.push(...part);
    if (part.length < PAGE_SIZE) return annotations;
  }
  throw new Error(`Too many annotation pages for job ${jobId}`);
}

function jobSummary(job) {
  return { id: job.id, name: oneLine(job.name), conclusion: oneLine(job.conclusion) };
}

/**
 * 実行機不足の job だけのとき、失敗した job をやり直す。
 * rerun-failed-jobs は job を選べず「失敗した全部」をやり直すので、本物の失敗（試験・署名・公証など）が
 * 1 件でも混ざるときは自動ではやり直さない。 flaky な本物の失敗を人の確認なしに通し、公開へ進めないため。
 */
export async function retryRunnerCapacityFailures({ get, post, repo, triggerRun, log = () => {} }) {
  const result = {
    outcome: 'skipped',
    reason: '',
    runId: triggerRun?.id ?? null,
    attempt: triggerRun?.run_attempt ?? null,
    capacityJobs: [],
    collateralJobs: [],
    genuineJobs: [],
  };
  const finish = (outcome, reason) => {
    result.outcome = outcome;
    result.reason = reason;
    log(`${outcome}: ${reason}`);
    return result;
  };
  if (!REPO_NAME.test(repo ?? '')) return finish('skipped', 'repository-name');
  const target = retryTarget(triggerRun, repo);
  if (!target.ok) return finish('skipped', target.reason);

  const runPath = `/repos/${repo}/actions/runs/${target.id}`;
  const latest = await get(runPath);
  if (!sameRunIdentity(target.raw, latest)) return finish('skipped', 'run-changed');

  const jobs = await listAttemptJobs(get, repo, target.id, target.attempt);
  const inspected = [];
  for (const job of jobs) {
    if (job?.conclusion === 'success' || job?.conclusion === 'skipped') continue;
    if (!Number.isSafeInteger(job?.id) || job.id <= 0) throw new Error('Unreadable job id');
    const annotations = await listAnnotations(get, repo, job.id);
    inspected.push({
      job,
      annotations,
      kind: isRunnerCapacityJob(job, annotations) ? 'runner-capacity' : 'pending',
    });
  }

  const capacity = inspected.filter((entry) => entry.kind === 'runner-capacity');
  for (const entry of inspected) {
    if (entry.kind !== 'pending') continue;
    if (isCollateralCancellation(entry.job, entry.annotations, capacity.map((item) => item.job))) {
      entry.kind = 'collateral-cancellation';
    } else {
      entry.kind = 'genuine-failure';
      entry.why = genuineReason(entry.job, entry.annotations);
    }
  }
  result.capacityJobs = capacity.map((entry) => jobSummary(entry.job));
  result.collateralJobs = inspected.filter((entry) => entry.kind === 'collateral-cancellation').map((entry) => jobSummary(entry.job));
  result.genuineJobs = inspected.filter((entry) => entry.kind === 'genuine-failure').map((entry) => ({ ...jobSummary(entry.job), why: entry.why }));

  if (!result.capacityJobs.length) return finish('skipped', 'no-runner-capacity-failure');
  if (result.genuineJobs.length) return finish('skipped', 'genuine-failure');

  const beforePost = await get(runPath);
  if (!sameRunIdentity(target.raw, beforePost)) return finish('skipped', 'run-changed-before-rerun');
  const accepted = await post(`/repos/${repo}/actions/runs/${target.id}/rerun-failed-jobs`);
  if (accepted?.accepted !== true) return finish('skipped', `rerun-not-accepted${accepted?.status ? `:${accepted.status}` : ''}`);
  return finish('rerun', 'runner-capacity-only');
}

const RUN_COMPLETE_TIMEOUT_MS = 180_000;
const RUN_COMPLETE_INTERVAL_MS = 5_000;
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;

/**
 * workflow_dispatch で渡された run_id・run_attempt から、判定する run を読む。
 * GITHUB_TOKEN（github-actions[bot]）の dispatch で始まった run は workflow_run を起こさないので、
 * Evaluation release の最後の job が、この workflow を dispatch で起こす（そのときこの run はまだ走っている）。
 * run が completed になるまで待ち、dispatch した attempt のままのときだけ判定の対象にする。
 */
export async function loadDispatchedRun({ get, repo, runId, runAttempt, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = RUN_COMPLETE_TIMEOUT_MS, intervalMs = RUN_COMPLETE_INTERVAL_MS }) {
  if (!POSITIVE_INTEGER.test(String(runId ?? '')) || !POSITIVE_INTEGER.test(String(runAttempt ?? ''))) {
    return { run: null, reason: 'dispatch-input' };
  }
  const id = Number(runId);
  const attempt = Number(runAttempt);
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(attempt)) return { run: null, reason: 'dispatch-input' };
  let waited = 0;
  for (;;) {
    const latest = await get(`/repos/${repo}/actions/runs/${id}`);
    if (!latest) return { run: null, reason: 'run-not-found' };
    if (latest.run_attempt !== attempt) return { run: null, reason: 'run-attempt-changed' };
    if (latest.status === 'completed') return { run: latest, reason: '' };
    if (waited >= timeoutMs) return { run: null, reason: 'run-not-completed' };
    await sleep(intervalMs);
    waited += intervalMs;
  }
}

/** GitHub API の GET/POST。404 の GET は null。POST /rerun-failed-jobs は 201 だけを accepted とする。 */
export function githubActionsApi({ token, apiUrl = 'https://api.github.com', fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const call = async (method, apiPath) => {
    const where = `${method} ${apiPath.split('?')[0]}`;
    const abort = new AbortController();
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => { abort.abort(); reject(new Error(`${where} timed out after ${timeoutMs} ms`)); }, timeoutMs);
    });
    const invoke = async () => {
      const res = await fetchImpl(apiUrl + apiPath, {
        method,
        signal: abort.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'pleiad-runner-capacity-retry',
        },
      });
      const body = await res.text();
      if (method === 'GET' && res.status === 404) return null;
      if (!res.ok) throw new Error(`${where} returned ${res.status}`);
      if (method === 'POST') return { accepted: res.status === 201, status: res.status };
      return body ? JSON.parse(body) : null;
    };
    try {
      return await Promise.race([invoke(), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
  return { get: (apiPath) => call('GET', apiPath), post: (apiPath) => call('POST', apiPath) };
}

function markdownText(text) {
  return oneLine(text).replaceAll('\\', '\\\\').replaceAll('|', '\\|');
}

export function summaryMarkdown(result) {
  const lines = [
    '## Evaluation release の実行機不足のやり直し',
    '',
    `- Run: ${result.runId ?? '-'} / attempt ${result.attempt ?? '-'}（上限 ${MAX_RUN_ATTEMPTS}）`,
  ];
  if (result.outcome === 'rerun') {
    lines.push('- 結果: 失敗した job のやり直しを開始した');
    lines.push('- 理由: GitHub の hosted runner を取得できなかった job だけで、本物の試験・署名・公証の失敗は無かった');
  } else {
    lines.push('- 結果: 自動ではやり直さなかった');
    lines.push(`- 理由: ${markdownText(result.reason || 'unknown')}`);
  }
  if (result.capacityJobs?.length) {
    lines.push('', 'hosted runner を取得できなかった job:');
    for (const job of result.capacityJobs) lines.push(`- ${markdownText(job.name)}（job ${job.id}）`);
  }
  if (result.collateralJobs?.length) {
    lines.push('', 'mac matrix の fail-fast で止まり、失敗した job のやり直しに含まれる job:');
    for (const job of result.collateralJobs) lines.push(`- ${markdownText(job.name)}（job ${job.id}）`);
  }
  if (result.genuineJobs?.length) {
    lines.push('', '本物の失敗・人の中止の可能性があるため自動でやり直さなかった job:');
    for (const job of result.genuineJobs) lines.push(`- ${markdownText(job.name)}（job ${job.id}、${markdownText(job.why)}）`);
  }
  return lines.join('\n') + '\n';
}

function say(text) {
  console.log(`evaluation-release-retry: ${oneLine(text)}`);
}

function commandText(text) {
  return oneLine(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * bot の自動先行版（GITHUB_TOKEN の dispatch）がやり直し無しで完了したときに、Evaluation release gate を起こし直すか。
 * 走っている間に入った新しい緑の版を見送ったままにしないため。やり直しを始めたときは次の attempt の終了で起こすので false。
 */
export function shouldRearmGate({ triggerRun, result }) {
  return result?.outcome !== 'rerun'
    && triggerRun?.path === WORKFLOW_PATH
    && triggerRun?.event === 'workflow_dispatch'
    && triggerRun?.head_branch === 'main'
    && triggerRun?.actor?.login === 'github-actions[bot]'
    && triggerRun?.status === 'completed';
}

async function appendSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) await fs.appendFile(file, markdown, 'utf8');
}

async function appendOutput(values) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const text = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  await fs.appendFile(file, text, 'utf8');
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!REPO_NAME.test(repo ?? '')) throw new Error('GITHUB_REPOSITORY is required (owner/repo)');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required (actions: write, checks: read)');
  const api = githubActionsApi({ token, apiUrl: process.env.GITHUB_API_URL || undefined });
  let triggerRun;
  if (process.env.WORKFLOW_RUN_JSON) {
    try {
      triggerRun = JSON.parse(process.env.WORKFLOW_RUN_JSON);
    } catch {
      throw new Error('WORKFLOW_RUN_JSON is not valid JSON');
    }
  } else {
    // workflow_dispatch（Evaluation release の最後の job が起こす）
    const loaded = await loadDispatchedRun({ get: api.get, repo, runId: process.env.RETRY_RUN_ID, runAttempt: process.env.RETRY_RUN_ATTEMPT });
    if (!loaded.run) {
      const result = { outcome: 'skipped', reason: loaded.reason, runId: Number(process.env.RETRY_RUN_ID) || null, attempt: Number(process.env.RETRY_RUN_ATTEMPT) || null, capacityJobs: [], collateralJobs: [], genuineJobs: [] };
      say(`skipped: ${result.reason}`);
      await appendSummary(summaryMarkdown(result));
      await appendOutput({ rearm_gate: 'false' });
      return;
    }
    triggerRun = loaded.run;
  }
  try {
    const result = await retryRunnerCapacityFailures({ ...api, repo, triggerRun, log: say });
    say(`outcome=${result.outcome} reason=${result.reason} capacity=${result.capacityJobs.map((job) => job.name).join(',') || '-'}`);
    await appendSummary(summaryMarkdown(result));
    await appendOutput({ rearm_gate: shouldRearmGate({ triggerRun, result }) ? 'true' : 'false' });
  } catch (err) {
    const message = oneLine(err.message);
    await appendSummary(`## Evaluation release の実行機不足のやり直し\n\n- 結果: 判定またはやり直しの要求に失敗した\n- 理由: ${markdownText(message)}\n`);
    console.error(`::error::${commandText(message)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`::error::${commandText(err.message)}`); process.exitCode = 1; });
}
