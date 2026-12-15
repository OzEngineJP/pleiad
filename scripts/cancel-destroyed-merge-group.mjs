// merge queue が組み直されて消えた仮ブランチの、不要になった test.yml の run だけを止める。
// workflow_run(requested) で新しい test run を受け、同じ PR の古い run のうち、
// 「新しい ref が現存して新しい head_sha と一致」「古い ref は無い」「main に入っていない」「先に作られた最初の attempt が動いている」ものだけを止める。
// 判別できないもの・再実行・merged 済み・別 PR・別 workflow は止めない。
//
// GitHub Actions から次の環境変数で呼ぶ（値はログに出さない）:
//   GH_TOKEN（actions: write）・GITHUB_REPOSITORY・WORKFLOW_RUN_JSON
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_FILE = 'test.yml';
export const WORKFLOW_PATH = '.github/workflows/test.yml';
export const ACTIVE_RUN_STATUSES = Object.freeze(['requested', 'queued', 'in_progress', 'waiting', 'pending']);

const SHA = /^[0-9a-f]{40}$/;
const QUEUE_BRANCH = /^gh-readonly-queue\/main\/pr-(\d+)-[0-9a-f]{40}$/;
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REQUEST_TIMEOUT_MS = 10_000;

export function oneLine(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ');
}

export function parseQueueBranch(branch) {
  const match = QUEUE_BRANCH.exec(branch ?? '');
  return match ? { branch, pr: Number(match[1]) } : null;
}

function sameRepo(run, repo) {
  return run?.repository?.full_name === repo && run?.head_repository?.full_name === repo;
}

function validTime(run) {
  return Number.isFinite(Date.parse(run?.created_at ?? ''));
}

/** workflow_run(requested) で届いた新しい run。ここが現役かを後で ref で確かめる。 */
export function newRunTarget(run, repo) {
  const queue = parseQueueBranch(run?.head_branch);
  if (!run || !Number.isSafeInteger(run.id) || run.id <= 0) return { ok: false, reason: 'new-run-id' };
  if (!queue) return { ok: false, reason: 'new-run-branch' };
  if (!SHA.test(run.head_sha ?? '')) return { ok: false, reason: 'new-run-sha' };
  if (!validTime(run)) return { ok: false, reason: 'new-run-created-at' };
  if (run.event !== 'merge_group' || run.path !== WORKFLOW_PATH || !sameRepo(run, repo)) return { ok: false, reason: 'new-run-identity' };
  if (run.run_attempt !== 1) return { ok: false, reason: 'new-run-rerun' };
  if (!ACTIVE_RUN_STATUSES.includes(run.status) || run.conclusion != null) return { ok: false, reason: 'new-run-state' };
  return { ok: true, id: run.id, branch: queue.branch, pr: queue.pr, headSha: run.head_sha, createdAt: run.created_at, raw: run };
}

/**
 * 新しい run より先に作られた、同じ PR の active な最初の attempt だけを候補にする。
 * related は「同じ PR の branch だったが安全条件で残した」ことを示す。
 */
export function oldRunDecision(run, target, { workflowId, repo }) {
  const queue = parseQueueBranch(run?.head_branch);
  if (!queue || queue.pr !== target.pr) return { cancel: false, related: false, why: 'other-pr' };
  if (run.head_branch === target.branch) return { cancel: false, related: true, why: 'same-branch' };
  if (run.id === target.id) return { cancel: false, related: true, why: 'same-run' };
  if (!Number.isSafeInteger(run.id) || run.id >= target.id || !validTime(run) || Date.parse(run.created_at) >= Date.parse(target.createdAt)) {
    return { cancel: false, related: true, why: 'not-earlier' };
  }
  if (run.event !== 'merge_group' || run.path !== WORKFLOW_PATH || run.workflow_id !== workflowId || !sameRepo(run, repo)) return { cancel: false, related: true, why: 'identity' };
  if (run.run_attempt !== 1) return { cancel: false, related: true, why: 'rerun' };
  if (!ACTIVE_RUN_STATUSES.includes(run.status)) return { cancel: false, related: true, why: `status:${oneLine(run.status)}` };
  if (run.conclusion != null) return { cancel: false, related: true, why: `conclusion:${oneLine(run.conclusion)}` };
  return { cancel: true, related: true, why: 'obsolete-merge-group' };
}

/** compare(main...head_sha) の状態。merged だけでなく、読めないときも止める対象にしない。 */
export function mergeState(compare) {
  if (compare?.status === 'identical' || compare?.status === 'behind') return 'merged';
  if (compare?.status === 'ahead' || compare?.status === 'diverged') return 'unmerged';
  return 'unknown';
}

// 読み直しの間に、別の run・再実行・別 commit と取り違えていないかを確かめる。
export function sameRunIdentity(a, b) {
  return a?.id === b?.id && a?.run_attempt === b?.run_attempt
    && a?.workflow_id === b?.workflow_id && a?.path === b?.path && a?.event === b?.event
    && a?.head_branch === b?.head_branch && a?.head_sha === b?.head_sha
    && a?.repository?.full_name === b?.repository?.full_name
    && a?.head_repository?.full_name === b?.head_repository?.full_name;
}

/**
 * 新しい merge_group run を現役と確かめてから、同じ PR の古い active run を止める。
 * GET の失敗・読めない状態では例外か skip で POST に進まない（API 失敗は安全側）。
 */
export async function cancelDestroyedMergeGroup({ get, post, repo, triggerRun, log = () => {} }) {
  const skipped = [];
  const cancelled = [];
  const skip = (why) => { skipped.push(why); log(`skip: ${why}`); };
  if (!REPO_NAME.test(repo ?? '')) {
    skip('repository-name');
    return { outcome: 'skipped', cancelled, skipped };
  }
  const target = newRunTarget(triggerRun, repo);
  if (!target.ok) {
    skip(target.reason);
    return { outcome: 'skipped', cancelled, skipped };
  }

  const workflow = await get(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}`);
  if (!workflow || !Number.isSafeInteger(workflow.id) || workflow.path !== WORKFLOW_PATH || workflow.state !== 'active') {
    skip('workflow-unavailable');
    return { outcome: 'skipped', cancelled, skipped };
  }

  const newRunPath = `/repos/${repo}/actions/runs/${target.id}`;
  const latestNew = await get(newRunPath);
  const latestTarget = newRunTarget(latestNew, repo);
  if (!latestTarget.ok || latestTarget.id !== target.id || latestTarget.branch !== target.branch || latestTarget.headSha !== target.headSha || latestNew.workflow_id !== workflow.id) {
    skip('new-run-changed');
    return { outcome: 'skipped', cancelled, skipped };
  }

  const newRefPath = `/repos/${repo}/git/ref/heads/${target.branch}`;
  const readNewRefCurrent = async () => (await get(newRefPath))?.object?.sha === target.headSha;
  if (!(await readNewRefCurrent())) {
    skip('new-ref-not-current');
    return { outcome: 'skipped', cancelled, skipped };
  }

  // 状態の遷移で総数と明細がずれたら一度だけ読み直す。不完全な一覧では一件も止めない。
  const runs = [];
  for (const status of ACTIVE_RUN_STATUSES) {
    const pageSize = 100;
    const query = new URLSearchParams({ event: 'merge_group', status, per_page: String(pageSize) });
    const readList = async () => {
      const list = await get(`/repos/${repo}/actions/workflows/${workflow.id}/runs?${query}`);
      if (!Array.isArray(list?.workflow_runs) || !Number.isSafeInteger(list.total_count) || list.total_count < 0) {
        throw new Error(`Unreadable ${status} runs`);
      }
      return list;
    };
    let list = await readList();
    if (list.total_count <= pageSize && list.total_count !== list.workflow_runs.length) list = await readList();
    if (list.total_count > pageSize || list.total_count !== list.workflow_runs.length) {
      skip(`incomplete ${status} runs: total=${list.total_count} received=${list.workflow_runs.length}`);
      return { outcome: 'skipped', cancelled, skipped };
    }
    runs.push(...list.workflow_runs);
  }
  const unique = [...new Map(runs.map((run) => [run?.id, run])).values()];
  const expected = { workflowId: workflow.id, repo };
  const candidates = [];
  for (const run of unique) {
    const decision = oldRunDecision(run, target, expected);
    if (decision.cancel) candidates.push(run);
    else if (decision.related) skip(`run ${run?.id ?? '?'}: ${decision.why}`);
  }

  for (const candidate of candidates) {
    const oldRef = await get(`/repos/${repo}/git/ref/heads/${candidate.head_branch}`);
    if (oldRef !== null) {
      skip(`run ${candidate.id}: old-ref-exists`);
      continue;
    }
    const compare = await get(`/repos/${repo}/compare/main...${candidate.head_sha}`);
    const merged = mergeState(compare);
    if (merged !== 'unmerged') {
      skip(`run ${candidate.id}: main-${merged}`);
      continue;
    }
    const runPath = `/repos/${repo}/actions/runs/${candidate.id}`;
    const before = await get(runPath);
    if (!sameRunIdentity(candidate, before) || !oldRunDecision(before, target, expected).cancel) {
      skip(`run ${candidate.id}: changed-before-cancel`);
      continue;
    }
    // cancel の直前にも、新しい ref が現役であることと、古い ref が再作成されていないことを確かめる。
    if (!(await readNewRefCurrent())) {
      skip(`run ${candidate.id}: new-ref-not-current`);
      continue;
    }
    if ((await get(`/repos/${repo}/git/ref/heads/${candidate.head_branch}`)) !== null) {
      skip(`run ${candidate.id}: old-ref-recreated`);
      continue;
    }
    const accepted = await post(`/repos/${repo}/actions/runs/${candidate.id}/cancel`);
    if (accepted?.accepted) {
      cancelled.push(candidate.id);
      log(`cancelled obsolete test run ${candidate.id}`);
    } else {
      skip(`run ${candidate.id}: cancel-not-accepted${accepted?.status ? `:${accepted.status}` : ''}`);
    }
  }
  return { outcome: cancelled.length ? 'cancelled' : 'noop', cancelled, skipped };
}

/** GitHub API の GET/POST。404 の GET は null。POST /cancel の 404・409・422 は「止められなかった」だけで、例外にはしない。 */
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
          'User-Agent': 'pleiad-merge-queue-cleanup',
        },
      });
      const body = await res.text();
      if (method === 'GET' && res.status === 404) return null;
      if (method === 'POST' && [404, 409, 422].includes(res.status)) return { accepted: false, status: res.status };
      if (!res.ok) throw new Error(`${where} returned ${res.status}`);
      if (method === 'POST') return { accepted: res.status === 202, status: res.status };
      return JSON.parse(body);
    };
    try {
      return await Promise.race([invoke(), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
  return { get: (apiPath) => call('GET', apiPath), post: (apiPath) => call('POST', apiPath) };
}

function say(text) {
  console.log(`merge-queue-cleanup: ${oneLine(text)}`);
}

function commandText(text) {
  return oneLine(text).replace(/%/g, '%25');
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!REPO_NAME.test(repo ?? '')) throw new Error('GITHUB_REPOSITORY is required (owner/repo)');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required (actions: write)');
  let triggerRun;
  try {
    triggerRun = JSON.parse(process.env.WORKFLOW_RUN_JSON ?? '');
  } catch {
    throw new Error('WORKFLOW_RUN_JSON is required');
  }
  const api = githubActionsApi({ token, apiUrl: process.env.GITHUB_API_URL || undefined });
  const result = await cancelDestroyedMergeGroup({ ...api, repo, triggerRun, log: say });
  for (const item of result.skipped) say(`not cancelled: ${item}`);
  say(`outcome=${result.outcome} cancelled=${result.cancelled.join(',') || '-'} skipped=${result.skipped.length}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`::error::${commandText(err.message)}`); process.exitCode = 1; });
}
