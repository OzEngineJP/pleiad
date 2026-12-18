// merge queue（merge_group）の試験の最初で、試している merge commit が PR の最新の head かを確かめる。
// 仮ブランチ名（gh-readonly-queue/main/pr-<番号>-<baseSha>）と baseSha..headSha の first-parent マージ列から
// グループ内の全 PR の試している head（2 番目の親）を取り、git ls-remote origin refs/pull/<番号>/head と比べる。
// 必要な権限は contents: read だけ（pull-requests: read は不要。test.yml の呼び出し元の権限に収める）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REQUEST_TIMEOUT_MS = 10_000;

const SHA_RE = /^[0-9a-f]{40}$/i;
const QUEUE_REF_RE = /^gh-readonly-queue\/main\/pr-(\d+)-([0-9a-f]{40})$/;
const MERGE_PR_SUBJECT_RE = /^Merge pull request #(\d+)\b/;
const PULL_HEAD_REF_RE = /^([0-9a-f]{40})\trefs\/pull\/(\d+)\/head$/i;

export function oneLine(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ');
}

function commandText(text) {
  return oneLine(text).replace(/%/g, '%25');
}

export function parseQueueRef(ref) {
  const text = String(ref ?? '').replace(/^refs\/heads\//, '');
  const match = QUEUE_REF_RE.exec(text);
  if (!match) return null;
  const pr = Number(match[1]);
  return Number.isSafeInteger(pr) && pr > 0 ? { pr, baseSha: match[2] } : null;
}

export function parseMergePrFromSubject(subject) {
  const match = MERGE_PR_SUBJECT_RE.exec(String(subject ?? '').trim());
  if (!match) return null;
  const pr = Number(match[1]);
  return Number.isSafeInteger(pr) && pr > 0 ? pr : null;
}

export function parseLsRemotePullHeads(output) {
  const heads = new Map();
  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = PULL_HEAD_REF_RE.exec(line);
    if (!match) continue;
    const pr = Number(match[2]);
    if (Number.isSafeInteger(pr) && pr > 0) {
      heads.set(pr, match[1].toLowerCase());
    }
  }
  return heads;
}

export function buildGitAuthEnv({ remoteUrl = '', token = '', baseEnv = process.env } = {}) {
  const env = { ...baseEnv, GIT_TERMINAL_PROMPT: '0' };
  const secret = String(token ?? '').trim();
  if (!secret || !remoteUrl) return env;
  let origin;
  try {
    const parsed = new URL(String(remoteUrl).trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return env;
    origin = `${parsed.protocol}//${parsed.host}/`;
  } catch {
    return env;
  }
  const existing = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  const index = Number.isInteger(existing) && existing >= 0 ? existing : 0;
  env.GIT_CONFIG_COUNT = String(index + 1);
  env[`GIT_CONFIG_KEY_${index}`] = `http.${origin}.extraheader`;
  env[`GIT_CONFIG_VALUE_${index}`] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${secret}`).toString('base64')}`;
  return env;
}

export function gitRun(args, { cwd = process.cwd(), timeout = REQUEST_TIMEOUT_MS, env = process.env } = {}) {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error) throw result.error;
  return result;
}

export function gitOutput(args, options = {}) {
  const result = gitRun(args, options);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${oneLine(result.stderr || result.stdout)}`);
  return String(result.stdout ?? '').trim();
}

function parseLogCommits(output) {
  const commits = [];
  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    if (!rawLine) continue;
    const [sha, parentText = '', subject = ''] = rawLine.split('\x1f');
    const parents = parentText.split(/\s+/).filter(Boolean);
    commits.push({ sha: sha.trim(), parents, subject: subject.trim() });
  }
  return commits;
}

export function gitQueueCommits({ baseSha, headSha, cwd = process.cwd(), timeout = REQUEST_TIMEOUT_MS } = {}) {
  const opts = { cwd, timeout };
  const head = gitOutput(['rev-parse', 'HEAD'], opts);
  const singleHead = () => parseLogCommits(gitOutput(['log', '-n', '1', '--format=%H%x1f%P%x1f%s', 'HEAD'], opts));
  if (!SHA_RE.test(String(headSha ?? '')) || head.toLowerCase() !== String(headSha).toLowerCase()) {
    return singleHead();
  }
  if (!SHA_RE.test(String(baseSha ?? ''))) {
    return singleHead();
  }
  const ancestor = gitRun(['merge-base', '--is-ancestor', String(baseSha), 'HEAD'], opts);
  if (ancestor.status !== 0) {
    return singleHead();
  }
  const log = gitOutput(['log', '--first-parent', '--format=%H%x1f%P%x1f%s', `${baseSha}..HEAD`], opts);
  return parseLogCommits(log);
}

export function gitPullRequestHeads(prs, { cwd = process.cwd(), timeout = REQUEST_TIMEOUT_MS, remote = 'origin', token = '', remoteUrl } = {}) {
  const uniquePrs = [...new Set(prs)].filter((pr) => Number.isSafeInteger(pr) && pr > 0);
  if (uniquePrs.length === 0) return new Map();
  let resolvedUrl = remoteUrl;
  if (resolvedUrl === undefined) {
    try {
      resolvedUrl = gitOutput(['remote', 'get-url', remote], { cwd, timeout });
    } catch {
      resolvedUrl = '';
    }
  }
  const env = buildGitAuthEnv({ remoteUrl: resolvedUrl, token });
  const refs = uniquePrs.map((pr) => `refs/pull/${pr}/head`);
  const output = gitOutput(['ls-remote', '--', remote, ...refs], { cwd, timeout, env });
  return parseLsRemotePullHeads(output);
}

const failed = (reason, extra = {}) => ({
  outcome: 'failed',
  reason,
  pr: null,
  testedHead: null,
  currentHead: null,
  entries: [],
  staleEntries: [],
  ...extra,
});

export function evaluateQueueCommits({ ref, headSha, baseSha, commits }) {
  const target = parseQueueRef(ref);
  if (!target) return failed('not-main-queue-ref');
  const base = String(baseSha ?? '').toLowerCase();
  const head = String(headSha ?? '').toLowerCase();
  if (!SHA_RE.test(base)) return failed('base-sha-invalid', { pr: target.pr });
  if (!SHA_RE.test(head)) return failed('head-sha-invalid', { pr: target.pr });
  if (target.baseSha !== base) return failed('ref-base-mismatch', { pr: target.pr });
  if (!Array.isArray(commits) || commits.length === 0) return failed('queue-commits-empty', { pr: target.pr });
  if (String(commits[0]?.sha ?? '').toLowerCase() !== head) return failed('head-commit-mismatch', { pr: target.pr });

  const entries = [];
  const seenPrs = new Set();
  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i];
    const sha = String(commit?.sha ?? '').toLowerCase();
    if (!SHA_RE.test(sha)) return failed('merge-commit-shape', { pr: target.pr });
    const parents = Array.isArray(commit?.parents) ? commit.parents.map((p) => String(p ?? '').toLowerCase()) : [];
    if (parents.length !== 2 || parents.some((p) => !SHA_RE.test(p))) {
      return failed('merge-commit-shape', { pr: target.pr });
    }
    const isOldest = i === commits.length - 1;
    const expectedFirstParent = isOldest ? base : String(commits[i + 1]?.sha ?? '').toLowerCase();
    if (parents[0] !== expectedFirstParent) {
      return failed(isOldest ? 'base-parent-mismatch' : 'parent-chain-mismatch', { pr: target.pr });
    }
    const pr = i === 0 ? target.pr : parseMergePrFromSubject(commit.subject);
    if (!pr) return failed('group-pr-unreadable', { pr: target.pr });
    if (seenPrs.has(pr)) return failed('duplicate-pr-in-group', { pr: target.pr });
    seenPrs.add(pr);
    entries.push({ pr, testedHead: parents[1], mergeSha: sha });
  }

  return {
    outcome: 'shape-ok',
    reason: '',
    pr: target.pr,
    testedHead: entries[0].testedHead,
    currentHead: null,
    entries,
    staleEntries: [],
  };
}

export async function checkMergeGroupHead({
  ref,
  headSha,
  baseSha,
  readCommits = gitQueueCommits,
  readPrHeads = gitPullRequestHeads,
  token = '',
}) {
  let commits;
  try {
    commits = await readCommits({ baseSha, headSha });
  } catch (error) {
    return failed(`merge-commit-unreadable: ${oneLine(error?.message ?? error)}`);
  }
  const shape = evaluateQueueCommits({ ref, headSha, baseSha, commits });
  if (shape.outcome === 'failed') return shape;

  let headMap;
  try {
    const rawHeads = await readPrHeads(shape.entries.map((entry) => entry.pr), { token });
    headMap = rawHeads instanceof Map
      ? new Map([...rawHeads.entries()].map(([pr, sha]) => [Number(pr), String(sha ?? '').toLowerCase()]))
      : new Map(Object.entries(rawHeads ?? {}).map(([pr, sha]) => [Number(pr), String(sha ?? '').toLowerCase()]));
  } catch (error) {
    return failed(`pr-head-unreadable: ${oneLine(error?.message ?? error)}`, {
      pr: shape.pr,
      testedHead: shape.testedHead,
      entries: shape.entries,
    });
  }

  const checkedEntries = [];
  const staleEntries = [];
  for (const entry of shape.entries) {
    const currentHead = headMap.get(entry.pr) ?? '';
    if (!SHA_RE.test(currentHead)) {
      return failed('pr-head-missing', {
        pr: entry.pr,
        testedHead: entry.testedHead,
        entries: shape.entries,
      });
    }
    const checked = { ...entry, currentHead };
    checkedEntries.push(checked);
    if (currentHead !== entry.testedHead) staleEntries.push(checked);
  }

  if (staleEntries.length === 0) {
    return {
      outcome: 'current',
      reason: '',
      pr: shape.pr,
      testedHead: checkedEntries[0].testedHead,
      currentHead: checkedEntries[0].currentHead,
      entries: checkedEntries,
      staleEntries: [],
    };
  }

  return {
    outcome: 'stale',
    reason: 'pr-head-changed',
    pr: staleEntries[0].pr,
    testedHead: staleEntries[0].testedHead,
    currentHead: staleEntries[0].currentHead,
    entries: checkedEntries,
    staleEntries,
  };
}

export function resultMessage(result) {
  if (result.outcome === 'current') {
    if (result.entries?.length > 1) {
      const prs = result.entries.map((entry) => `#${entry.pr}`).join('・');
      return `merge queue の PR ${prs} はすべて今の head を試しています`;
    }
    return `merge queue の PR #${result.pr} は今の head ${result.currentHead} を試しています`;
  }
  if (result.outcome === 'stale') {
    const stale = result.staleEntries?.length ? result.staleEntries : [{ pr: result.pr, testedHead: result.testedHead, currentHead: result.currentHead }];
    if (stale.length === 1) {
      const [item] = stale;
      return `キューに入った後に PR #${item.pr} へ push があった。古い head ${item.testedHead} を試している（今の head は ${item.currentHead}）。重い試験を走らせずに落とします`;
    }
    const prs = stale.map((item) => `#${item.pr}`).join('・');
    const detail = stale.map((item) => `#${item.pr}: ${item.testedHead} -> ${item.currentHead}`).join(' / ');
    return `キューに入った後に PR ${prs} へ push があった。古い head を試している（${detail}）。重い試験を走らせずに落とします`;
  }
  return `merge queue の commit と PR の head を確かめられなかったため、重い試験を走らせずに落とします: ${result.reason}`;
}

async function writeSummary(file, result, message) {
  if (!file) return;
  const lines = ['## merge queue head check', ''];
  if (result.outcome === 'stale') {
    const stale = result.staleEntries?.length ? result.staleEntries : [{ pr: result.pr, testedHead: result.testedHead, currentHead: result.currentHead }];
    for (const item of stale) {
      lines.push(`- PR: #${item.pr}`, `  - 試していた head: \`${item.testedHead}\``, `  - 今の head: \`${item.currentHead}\``);
    }
    lines.push(`- ${message}`);
  } else {
    lines.push(`- ${message}`);
  }
  try {
    fs.appendFileSync(file, `${lines.join('\n')}\n`);
  } catch (error) {
    console.warn(`merge-group-head: could not write the step summary: ${oneLine(error?.message ?? error)}`);
  }
}

export async function main(env = process.env, deps = {}) {
  const result = await checkMergeGroupHead({
    ref: env.MERGE_GROUP_REF,
    headSha: env.MERGE_GROUP_HEAD_SHA,
    baseSha: env.MERGE_GROUP_BASE_SHA,
    token: env.GH_TOKEN ?? '',
    readCommits: deps.readCommits ?? gitQueueCommits,
    readPrHeads: deps.readPrHeads ?? gitPullRequestHeads,
  });
  const message = resultMessage(result);
  await writeSummary(env.GITHUB_STEP_SUMMARY, result, message);
  if (result.outcome === 'current') {
    console.log(`merge-group-head: ${message}`);
    return 0;
  }
  console.error(`::error::${commandText(message)}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(`::error::${commandText(error?.message ?? error)}`);
    process.exitCode = 2;
  });
}
