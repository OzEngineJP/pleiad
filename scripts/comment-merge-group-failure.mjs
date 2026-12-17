// マージキュー（main 向けの merge_group）で test.yml の全統合試験が落ちたとき、その PR に落ちた job・suite・run の URL を 1 回コメントする。
// キューから外れた PR は checks に merge_group の run が出ず、PR を作った人や子が外れたことに気づけないため。
// 同じ run・同じ attempt では二度書かない。前の PR が外れて後ろの PR の run が同じ壊れで落ちる・取り消されることがあるので、
// コメントする前に PR がもうキューに居ない（GraphQL の mergeQueueEntry が null）ことと、まだマージされていないことを確かめる。
// キューに居る間は数秒おきに最大 60 秒ほど確かめ直し、居るままなら書かない（後ろの PR の巻き添えで外した PR に書かない）。
// 権限は pull-requests: write（コメントと PR の読み書き）と actions: read（run・job・ログの読み取り）。トークンは GH_TOKEN。値はログに出さない。
// workflow_run で動く別の workflow から、完了した test.yml の run を調べる。GitHub は GITHUB_ で始まる既定の環境変数を step の env で上書きできないので、
// 調べる対象の run は TARGET_RUN_ID・TARGET_RUN_ATTEMPT・MERGE_GROUP_REF で受け取る。
//
//   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo TARGET_RUN_ID=123 TARGET_RUN_ATTEMPT=1 \
//   MERGE_GROUP_REF=gh-readonly-queue/main/pr-954-<40hex> \
//   node scripts/comment-merge-group-failure.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOTICE_MARKER = 'pleiad-merge-group-failure';
export const MAX_FAILED_JOBS = 12;
export const MAX_LOG_JOBS = 6;
export const MAX_SUITES = 20;
export const MAX_COMMENT_PAGES = 5;
export const QUEUE_POLL_MS = 5_000;
export const MAX_QUEUE_WAIT_MS = 60_000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const QUEUE_REF_RE = /^gh-readonly-queue\/main\/pr-(\d+)-([0-9a-f]{40})$/;
const QUEUE_STATE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      merged
      state
      mergeQueueEntry { state }
    }
  }
}`;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** merge queue の仮ブランチ名から PR の番号を読む。main 向けの仮ブランチでなければ null */
export function parsePrFromRef(ref) {
  const text = String(ref ?? '').replace(/^refs\/heads\//, '');
  const m = QUEUE_REF_RE.exec(text);
  if (!m) return null;
  const pr = Number(m[1]);
  return Number.isSafeInteger(pr) && pr > 0 ? { pr, baseSha: m[2] } : null;
}

/** job のログから、落ちた suite の名前。tests/lib/harness.mjs の summarize が書く「  失敗  … 判定（… 本）」の後の `  [名前] 題` の行を拾う */
export function failedSuitesFromLog(text) {
  const names = [];
  let inFailure = false;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    // eslint-disable-next-line no-control-regex
    const line = raw.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /, '').replace(/\x1b\[[0-9;]*m/g, '');
    if (/^\s*失敗\s+\d+ \/ \d+ 判定（\d+ \/ \d+ 本）/.test(line)) { inFailure = true; continue; }
    if (/^\s*全て通過\s/.test(line)) { inFailure = false; continue; }
    if (!inFailure) continue;
    const m = /^ {2}\[([\w.:-]+)\] /.exec(line);
    if (m && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/** コメントの印。同じ run・同じ attempt では 1 回だけ書く */
export function noticeMarker({ runId, attempt }) {
  return `<!-- ${NOTICE_MARKER} run=${runId} attempt=${attempt} -->`;
}

/** 既存のコメントに、同じ run・同じ attempt の知らせがあるか */
export function hasNotice(comments, { runId, attempt }) {
  const re = new RegExp(`<!-- ${NOTICE_MARKER} run=(\\d+) attempt=(\\d+) -->`, 'g');
  for (const comment of comments ?? []) {
    for (const m of String(comment?.body ?? '').matchAll(re)) if (m[1] === String(runId) && m[2] === String(attempt)) return true;
  }
  return false;
}

/** PR に書くコメント */
export function renderComment({ runId, attempt, runUrl = '', failedJobs = [], suites = [] }) {
  const lines = [noticeMarker({ runId, attempt }), '## マージキューの全統合試験が落ちた（この PR はキューから外れた）', ''];
  if (failedJobs.length) {
    lines.push(`- 落ちた job: ${failedJobs.slice(0, MAX_FAILED_JOBS).map((name) => `\`${name}\``).join('、')}${failedJobs.length > MAX_FAILED_JOBS ? ` ほか ${failedJobs.length - MAX_FAILED_JOBS} 件` : ''}`);
  }
  if (suites.length) {
    lines.push(`- 落ちた suite: ${suites.slice(0, MAX_SUITES).map((name) => `\`${name}\``).join('、')}${suites.length > MAX_SUITES ? ` ほか ${suites.length - MAX_SUITES} 件` : ''}`);
  }
  if (runUrl) lines.push(`- run: ${runUrl}`);
  lines.push('', 'この PR は main にマージされず、マージキューから外れました。落ちた job を直してから、もう一度キューに入れてください。', '',
    '<sub>scripts/comment-merge-group-failure.mjs が自動で書きました。同じ run・同じ attempt では、この PR にもう書きません。</sub>');
  return `${lines.join('\n')}\n`;
}

/** PR がまだキューに居るか・マージ済みかを GraphQL で読む。PR が無ければ missing */
export async function pullRequestQueueState({ graphql, repo, pr }) {
  const [owner, name] = String(repo).split('/');
  const data = await graphql(QUEUE_STATE_QUERY, { owner, name, number: pr });
  const node = data?.repository?.pullRequest;
  if (!node) return { missing: true, merged: false, inQueue: false };
  return { missing: false, merged: node.merged === true || node.state === 'MERGED', inQueue: node.mergeQueueEntry != null };
}

/**
 * PR がキューから外れて（mergeQueueEntry が null）マージされていない状態になるまで待つ。
 * 外れる処理が少し遅れることがあるので、キューに居る間は pollMs おきに最大 maxWaitMs まで確かめ直す。居るままなら ok:false。
 */
export async function waitUntilOutOfQueue({ graphql, repo, pr, sleep = defaultSleep, pollMs = QUEUE_POLL_MS, maxWaitMs = MAX_QUEUE_WAIT_MS, log = console.log }) {
  let waited = 0;
  let logged = false;
  for (;;) {
    const state = await pullRequestQueueState({ graphql, repo, pr });
    if (state.missing) return { ok: false, reason: 'pr-not-found' };
    if (state.merged) return { ok: false, reason: 'already-merged' };
    if (!state.inQueue) return { ok: true, reason: '' };
    if (waited >= maxWaitMs) return { ok: false, reason: 'still-in-queue' };
    if (!logged) { log(`merge-group-failure-comment: PR #${pr} はまだキューに居る。外れるのを最大 ${Math.round(maxWaitMs / 1000)} 秒待つ`); logged = true; }
    await sleep(pollMs);
    waited += pollMs;
  }
}

/**
 * merge_group の run が失敗したとき、その PR に 1 回だけコメントする。
 * api(path) は JSON、text(path) はログの本文、post(path, body) は書き込み、graphql(query, variables) は data を返す。
 * api は同期（ghApi）でも非同期でもよい。
 */
export async function notifyMergeGroupFailure({ api, text, post, graphql, repo, ref, runId, attempt, runUrl = '', log = console.log, sleep = defaultSleep, pollMs = QUEUE_POLL_MS, maxWaitMs = MAX_QUEUE_WAIT_MS }) {
  const result = { outcome: 'skipped', reason: '', pr: null, failedJobs: [], suites: [] };
  const finish = (outcome, reason, extra = {}) => {
    Object.assign(result, { outcome, reason }, extra);
    log(`merge-group-failure-comment: ${outcome}${reason ? `: ${reason}` : ''}`);
    return result;
  };
  if (!REPO_RE.test(repo ?? '')) return finish('skipped', 'repository-name');
  if (!/^[1-9][0-9]{0,15}$/.test(String(runId ?? '')) || !/^[1-9][0-9]{0,15}$/.test(String(attempt ?? ''))) return finish('skipped', 'run-identity');
  const target = parsePrFromRef(ref);
  if (!target) return finish('skipped', 'not-queue-ref');
  result.pr = target.pr;

  // run そのものを確かめる。後ろの PR の巻き添えで取り消された run や、別の枝の run には書かない
  let run;
  try { run = await api(`repos/${repo}/actions/runs/${runId}`); } catch (e) { return finish('skipped', `run-unreadable: ${e.message}`); }
  if (!run || run.event !== 'merge_group') return finish('skipped', 'not-merge-group-run');
  if (String(run.head_branch ?? '') !== String(ref ?? '').replace(/^refs\/heads\//, '')) return finish('skipped', 'head-branch-mismatch');
  if (String(run.run_attempt) !== String(attempt)) return finish('skipped', 'run-attempt-changed');
  if (run.conclusion === 'cancelled') return finish('skipped', 'cancelled');
  if (run.conclusion !== 'failure') return finish('skipped', 'run-not-failed');

  // test-summary が失敗したかと落ちた job は、完了した run の同じ attempt の jobs API から決める（needs は別の workflow からは読めない）。
  // jobs が読めないときは test-summary の失敗を確かめられないので、コメントしない。
  let failedJobs = [];
  try {
    const page = await api(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
    if (!Array.isArray(page?.jobs)) throw new Error('jobs の応答が不正');
    const jobs = page.jobs;
    const summary = jobs.find((job) => job?.name === 'test-summary');
    if (!summary) return finish('skipped', 'test-summary-missing');
    if (summary.conclusion !== 'failure') return finish('skipped', 'test-summary-not-failed');
    const failed = jobs.filter((job) => job?.conclusion === 'failure' && job?.name);
    failedJobs = failed.map((job) => ({ id: job.id, name: job.name }));
  } catch (e) {
    return finish('skipped', `jobs-unreadable: ${e.message}`);
  }
  result.failedJobs = failedJobs.map((job) => job.name);

  const suites = [];
  for (const job of failedJobs.filter((j) => Number.isSafeInteger(j.id)).slice(0, MAX_LOG_JOBS)) {
    try {
      for (const name of failedSuitesFromLog(await text(`repos/${repo}/actions/jobs/${job.id}/logs`))) if (!suites.includes(name)) suites.push(name);
    } catch (e) {
      log(`::warning::job ${job.id} のログを読めなかった: ${e.message}`);
    }
  }
  result.suites = suites.filter((name) => /^[\w.:-]+$/.test(name)).slice(0, MAX_SUITES);

  const comments = [];
  try {
    for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
      const got = (await api(`repos/${repo}/issues/${target.pr}/comments?per_page=100&page=${page}`)) ?? [];
      comments.push(...got);
      if (got.length < 100) break;
    }
  } catch (e) {
    return finish('skipped', `comments-unreadable: ${e.message}`);
  }
  if (hasNotice(comments, { runId, attempt })) return finish('skipped', 'already-commented');

  // コメントする前に、その PR がもうキューに居ないことと、まだマージされていないことを確かめる（前の PR の壊れで落ちた後ろの PR に書かない）
  let out;
  try {
    out = await waitUntilOutOfQueue({ graphql, repo, pr: target.pr, sleep, pollMs, maxWaitMs, log });
  } catch (e) {
    return finish('skipped', `queue-unreadable: ${e.message}`);
  }
  if (!out.ok) return finish('skipped', out.reason);

  const body = renderComment({ runId, attempt, runUrl, failedJobs: result.failedJobs, suites: result.suites });
  try {
    await post(`repos/${repo}/issues/${target.pr}/comments`, body);
  } catch (e) {
    return finish('skipped', `post-failed: ${e.message}`);
  }
  return finish('commented', '');
}

// ---------------------------------------------------------------------------------------------------------------------

export function ghApi(pathAndQuery) {
  const r = spawnSync('gh', ['api', pathAndQuery], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api ${pathAndQuery.split('?')[0]} が失敗した${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`);
  return JSON.parse(r.stdout || 'null');
}

/** ログを取るときの gh api の引数。job のログには端末の制御文字が入るので --allow-escape-sequences を付ける（無いと gh が拒否する） */
export function ghTextArgs(pathAndQuery) {
  return ['api', '--allow-escape-sequences', pathAndQuery];
}

export function ghText(pathAndQuery) {
  const r = spawnSync('gh', ghTextArgs(pathAndQuery), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api ${pathAndQuery.split('?')[0]} が失敗した${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`);
  return String(r.stdout ?? '');
}

export function ghPost(pathAndQuery, body) {
  const r = spawnSync('gh', ['api', '--method', 'POST', pathAndQuery, '-f', `body=${body}`], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api POST ${pathAndQuery.split('?')[0]} が失敗した${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`);
}

/** GraphQL の問い合わせ（gh api graphql）。data を返す。errors があれば例外 */
export function ghGraphql(query, variables = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api graphql が失敗した${r.stderr ? `: ${String(r.stderr).trim()}` : ''}`);
  const json = JSON.parse(r.stdout || 'null');
  if (Array.isArray(json?.errors) && json.errors.length) throw new Error(`gh api graphql がエラーを返した: ${json.errors.map((e) => e?.message ?? 'unknown').join('; ')}`);
  return json?.data ?? null;
}

export async function main(env = process.env, deps = {}) {
  const api = deps.api ?? ghApi;
  const text = deps.text ?? ghText;
  const post = deps.post ?? ghPost;
  const graphql = deps.graphql ?? ghGraphql;
  const repo = env.GITHUB_REPOSITORY ?? '';
  const runId = env.TARGET_RUN_ID ?? '';
  const attempt = env.TARGET_RUN_ATTEMPT ?? '';
  const server = env.GITHUB_SERVER_URL || 'https://github.com';
  const runUrl = `${server}/${repo}/actions/runs/${runId}`;
  const result = await notifyMergeGroupFailure({ api, text, post, graphql, repo, ref: env.MERGE_GROUP_REF ?? '', runId, attempt, runUrl, log: deps.log ?? console.log, sleep: deps.sleep });
  if (env.GITHUB_STEP_SUMMARY) {
    const line = result.outcome === 'commented'
      ? `- PR #${result.pr} にコメントした（落ちた job: ${result.failedJobs.join('、') || '-'}${result.suites.length ? ` / suite: ${result.suites.join('、')}` : ''}）`
      : `- コメントしなかった: ${result.reason}`;
    try { const fs = await import('node:fs'); fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`); } catch { /* 要約に書けなくても続ける */ }
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
