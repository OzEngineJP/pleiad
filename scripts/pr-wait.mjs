// PR が merge queue を通って main に入るか、queue から外されるかを待つ。
// gh pr checks --watch では、queue の仮の merge commit で落ちた検査や、PR が queue から外れたことが分からない。
//
//   node scripts/pr-wait.mjs <番号> [--retry-invalid] [--repo owner/repo] [--timeout-minutes 180] [--interval-seconds 30] [--json]
// --retry-invalid のときだけ、監視中の invalid_merge_commit を 1 回だけ列の末尾へ戻す。
//
// 終了コード: 0 = merged、2 = merged 以外（removed / closed / timeout / API の失敗）、1 = 引数の誤り。
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_TIMEOUT_MINUTES = 180; // merge queue の status check timeout（180 分）に合わせる上限
export const DEFAULT_INTERVAL_SECONDS = 30; // GitHub の queue の状態は push 通知が無いので、負荷の少ない間隔で読み直す

export const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      name
      target { oid }
    }
    pullRequest(number: $number) {
      id
      baseRefName
      isDraft
      mergeable
      number
      state
      merged
      url
      headRefOid
      mergeCommit { oid }
      autoMergeRequest { enabledAt }
      mergeQueueEntry {
        state
        position
        enqueuedAt
        estimatedTimeToMerge
        headCommit { oid }
        baseCommit { oid }
      }
      timelineItems(last: 1, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes {
          __typename
          ... on RemovedFromMergeQueueEvent {
            id
            createdAt
            reason
            actor { login }
          }
        }
      }
    }
  }
}`;

const FLAGS = new Set(['repo', 'timeout-minutes', 'interval-seconds', 'json']);

export function parseArgs(argv) {
  const out = { json: false, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' || arg === '--retry-invalid') {
      if (out[arg.slice(2)]) throw new Error(`Duplicate argument: ${arg}`);
      out[arg.slice(2)] = true;
      continue;
    }
    if (!arg?.startsWith('--')) {
      out.positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!FLAGS.has(name) || name === 'json') throw new Error(`Unknown argument: ${arg}`);
    if (Object.hasOwn(out, name)) throw new Error(`Duplicate argument: --${name}`);
    const value = argv[++i];
    if (value == null || value.startsWith('--')) throw new Error(`Missing value for --${name}`);
    out[name] = value;
  }
  return out;
}

export function parsePositiveNumber(name, text, fallback) {
  const raw = text ?? String(fallback);
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`--${name} must be a non-negative decimal number`);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be greater than 0`);
  return value;
}

export function batchNumbers(branch) {
  const match = /^batch\/(\d+(?:-\d+){1,9})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(branch);
  return match ? match[1].split('-').map(Number) : [];
}

async function openBatches(repo) {
  const { stdout } = await execFileAsync('gh', [
    'api', '--paginate', 'repos/' + repo + '/pulls?state=open&base=main&per_page=100',
    '--jq', '.[] | select(.head.repo.id == .base.repo.id and (.head.ref | startswith("batch/"))) | [.number,.head.ref] | @tsv',
  ], { encoding: 'utf8', windowsHide: true });
  return stdout.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [number, branch] = line.split('\t');
    return { number: Number(number), branch };
  });
}

export function latestRemoval(pr) {
  const nodes = pr?.timelineItems?.nodes ?? [];
  return nodes.filter(node => node?.__typename === 'RemovedFromMergeQueueEvent').at(-1) ?? null;
}

/** GraphQL の PR 1 回分から、待ち続けるか・終わったかを決める。API は呼ばない。 */
export function classifyPr(pr) {
  if (!pr) return { done: true, result: 'missing', message: 'pull request not found' };
  const removal = latestRemoval(pr);
  if (pr.merged || pr.state === 'MERGED') {
    return { done: true, result: 'merged', mergeCommit: pr.mergeCommit?.oid ?? null, removal };
  }
  if (pr.state === 'CLOSED') return { done: true, result: 'closed', removal };
  if (pr.mergeQueueEntry) return { done: false, status: pr.mergeQueueEntry.state, entry: pr.mergeQueueEntry, removal };
  if (removal?.reason === 'merged') return { done: false, status: 'merging', removal, entry: pr.mergeQueueEntry };
  if (pr.autoMergeRequest) return { done: false, status: 'auto-merge-waiting', removal };
  if (removal) return { done: true, result: 'removed', removal };
  return { done: false, status: 'not-queued', removal };
}

export async function readPr({ repo, number, gh = 'gh' }) {
  const [owner, name] = repo.split('/');
  const { stdout } = await execFileAsync(gh, [
    'api', 'graphql',
    '-f', `query=${QUERY}`,
    '-F', `owner=${owner}`,
    '-F', `name=${name}`,
    '-F', `number=${number}`,
  ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true });
  const body = JSON.parse(stdout);
  if (body.errors?.length) throw new Error(body.errors.map(err => err.message).join('; '));
  return body.data?.repository ?? {};
}

// GitHub 側でも先端を照合する。自動マージの再予約や列の先頭への割り込みはしない。
async function enqueuePr(id, head) {
  const mutation = `mutation($id: ID!, $head: GitObjectID!) {
    enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head}) {
      mergeQueueEntry { id }
    }
  }`;
  const { stdout } = await execFileAsync('gh', [
    'api', 'graphql', '-f', `query=${mutation}`, '-f', `id=${id}`, '-f', `head=${head}`,
  ], { encoding: 'utf8', windowsHide: true });
  const response = JSON.parse(stdout);
  if (response.errors?.length || !response.data?.enqueuePullRequest?.mergeQueueEntry?.id) {
    throw new Error('Could not confirm requeue');
  }
}

export async function resolveRepo({ gh = 'gh', cwd = process.cwd() } = {}) {
  const { stdout } = await execFileAsync(gh, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { cwd, encoding: 'utf8', windowsHide: true });
  const repo = stdout.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`Cannot resolve owner/repo: ${repo}`);
  return repo;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function statusLine({ number, repo, status, pr, entry, removal, elapsedSeconds }) {
  const bits = [`pr-wait: #${number} ${status}`, `repo=${repo}`];
  if (entry?.position != null) bits.push(`position=${entry.position}`);
  if (entry?.estimatedTimeToMerge != null) bits.push(`eta=${entry.estimatedTimeToMerge}s`);
  if (removal?.reason) bits.push(`removal=${removal.reason}`);
  if (pr?.autoMergeRequest && !entry) bits.push('auto-merge=on');
  bits.push(`elapsed=${elapsedSeconds}s`);
  return bits.join(' ');
}

const MAX_READ_RETRIES = 5;

export async function retryRead(read, intervalMs, pause = sleep) {
  for (let failures = 0; ; failures++) {
    try {
      return await read();
    } catch (error) {
      if (failures >= MAX_READ_RETRIES) throw error;
      await pause(intervalMs);
    }
  }
}

/** read() が repository（defaultBranchRef と pullRequest）を返す待ち本体。時計と sleep は試験で差し替える。 */
export async function waitForPr({ read, validate, batches, retryInvalid, repo, number, timeoutMs, intervalMs, now = Date.now, sleep: sleepImpl = sleep, onStatus = () => {} }) {
  if (typeof read !== 'function') throw new TypeError('read is required');
  const start = now();
  const deadline = start + timeoutMs;
  let lastKey = '';
  let queued;
  let pendingRemoval;
  let retried = false;
  let waitingForBatch = false;
  for (;;) {
    const repoState = await retryRead(read, intervalMs, sleepImpl);
    const pr = repoState?.pullRequest;
    validate?.(pr);
    let state = classifyPr(pr);
    if (batches && state.result === 'removed' && state.removal.reason === 'manual') {
      const batch = (await retryRead(batches, intervalMs, sleepImpl)).find(b => batchNumbers(b.branch).includes(pr.number));
      if (batch) {
        waitingForBatch = true;
        state = { done: false, status: 'batch #' + batch.number, removal: state.removal };
      } else if (waitingForBatch && now() + intervalMs <= deadline) {
        // まとめが閉じた直後は元の PR に取り込みがまだ反映されていないことがある。
        waitingForBatch = false;
        await sleepImpl(intervalMs);
        continue;
      }
    } else waitingForBatch = false;
    if (state.entry && !queued) queued = pr;
    // 以前の除外履歴、別の変更、手動解除には触れない。GitHub の必須検査は再登録後も同じ。
    const candidate = retryInvalid && !retried && queued && state.result === 'removed'
      && state.removal.reason === 'invalid_merge_commit' && state.removal.id
      && state.removal.id !== latestRemoval(queued)?.id
      && pr.id && pr.id === queued.id && pr.headRefOid && pr.headRefOid === queued.headRefOid
      && queued.baseRefName === 'main' && pr.baseRefName === 'main'
      && pr.state === 'OPEN' && pr.isDraft === false && now() + intervalMs <= deadline;
    // 除外直後は競合の計算中のことがある。次の確認でも同じ除外が続き、競合がないときだけ戻す。
    if (candidate && !pendingRemoval) {
      pendingRemoval = state.removal.id;
      await sleepImpl(intervalMs);
      continue;
    }
    if (candidate && pendingRemoval === state.removal.id && pr.mergeable === 'MERGEABLE') {
      await retryInvalid(pr.id, pr.headRefOid);
      retried = true;
      onStatus({ status: 'requeued', pr, removal: state.removal, elapsedSeconds: Math.floor((now() - start) / 1000) });
      await sleepImpl(intervalMs);
      continue;
    }
    const elapsedSeconds = Math.max(0, Math.floor((now() - start) / 1000));
    const result = {
      ...state,
      ...(retried ? { retried } : {}),
      pr: pr ? {
        number: pr.number,
        url: pr.url,
        state: pr.state,
        head: pr.headRefOid,
        mergeCommit: pr.mergeCommit?.oid ?? null,
      } : null,
      main: repoState?.defaultBranchRef ? { name: repoState.defaultBranchRef.name, head: repoState.defaultBranchRef.target?.oid ?? null } : null,
      elapsedSeconds,
    };
    const key = `${state.done}:${state.result ?? ''}:${state.status ?? ''}:${state.entry?.position ?? ''}:${state.removal?.id ?? ''}`;
    if (key !== lastKey) {
      lastKey = key;
      onStatus(result);
    }
    if (state.done) return result;
    if (now() + intervalMs > deadline) return { ...result, done: true, result: 'timeout' };
    await sleepImpl(intervalMs);
  }
}

function printFinal(result, json) {
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  if (result.result === 'merged') console.log(`pr-wait: merged into ${result.main?.name ?? 'main'} (merge commit ${result.mergeCommit ?? result.pr?.mergeCommit ?? 'unknown'})`);
  else if (result.result === 'removed') console.log(`pr-wait: removed from the merge queue: ${result.removal?.reason || 'reason unknown'}`);
  else if (result.result === 'closed') console.log('pr-wait: pull request was closed without merging');
  else if (result.result === 'timeout') console.log('pr-wait: timed out before the pull request merged or left the queue');
  else console.log(`pr-wait: ${result.result}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.positional.length !== 1 || !/^\d+$/.test(args.positional[0])) throw new Error('Usage: node scripts/pr-wait.mjs <番号> [--retry-invalid] [--repo owner/repo] [--timeout-minutes 180] [--interval-seconds 30] [--json]');
  const number = Number(args.positional[0]);
  const repo = args.repo ?? await resolveRepo();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('Pass --repo owner/repo');
  const timeoutMs = parsePositiveNumber('timeout-minutes', args['timeout-minutes'], DEFAULT_TIMEOUT_MINUTES) * 60_000;
  const intervalMs = parsePositiveNumber('interval-seconds', args['interval-seconds'], DEFAULT_INTERVAL_SECONDS) * 1000;
  const result = await waitForPr({
    read: () => readPr({ repo, number }),
    batches: () => openBatches(repo),
    retryInvalid: args['retry-invalid'] ? enqueuePr : undefined,
    repo, number, timeoutMs, intervalMs,
    onStatus: state => {
      if (!args.json) console.log(statusLine({ number, repo, ...state }));
    },
  });
  printFinal(result, args.json);
  if (result.result !== 'merged') process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(`pr-wait: ${err.message}`);
    process.exitCode = /^(Usage|Unknown argument|Duplicate argument|Missing value|--)/.test(err.message) ? 1 : 2;
  });
}
