// merge queue で全統合試験が緑になった main の版の選び方・確認と、自動の先行版（β）を起こすかの判定。
// 使うのは evaluation-release.yml（β に使う緑の版の選択と確認）と evaluation-release-gate.yml（自動の先行版を起こすかの判定）。
// 読むのは GitHub の API だけ（git の履歴は要らない）。トークンは GH_TOKEN（actions: read。dispatch は workflow の step が行う）。値はログに出さない。
// api(path) は同期（ghApi）でも非同期（試験の偽物）でもよい（await で受ける。.then / .catch を直接つながない）。
//
//   node scripts/verified-main.mjs latest-verified --repo owner/repo   全統合試験が緑の、main の最新の版を標準出力へ（無ければ空）
//   node scripts/verified-main.mjs verify --repo owner/repo --sha <40hex>   その版の全統合試験が緑か（緑なら 0、違えば 1）
//   node scripts/verified-main.mjs decide --repo owner/repo            自動の先行版を今起こすかを決める。GITHUB_OUTPUT に start / sha
//                                                                      環境変数 INTERVAL_MINUTES（既定 30。0 で間隔なし）
//                                                                      環境変数 AFTER_RUN_ID があれば、その run は終わるところなので「走っている」に数えない
//                                                                      間隔だけ未経過で残りが MAX_WAIT_MINUTES 以内なら、明けるまで待って再判定する
//
// 緑の印は「test.yml が merge_group（main 向けのマージキュー）で流した run が成功し、最新の attempt の job が
// 全統合試験の組（decision-ledger・ui・complete な test matrix・browser・safe-storage・windows-installers）と test-summary まで全部成功した」こと。
// test matrix は現在の形と直前の形のどちらか全部がそろうことだけを認める（一部だけや未知の形は緑にしない）。
// merge_group の head_sha はマージ方法 MERGE で main に入るマージコミットそのもの。queue がこの run を通してから main に入れる。
// マージ前の速い検査だけだった頃の merge_group の run は重い job が skipped なので、ここでは緑の印にしない。
// 間隔の変数は PLEIAD_BETA_INTERVAL_MINUTES（既定 30。0 で間隔なし）。docs/release-ci-reuse.md。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEST_WORKFLOW_FILE = 'test.yml';
export const TEST_WORKFLOW_PATH = `.github/workflows/${TEST_WORKFLOW_FILE}`;
export const RELEASE_WORKFLOW_FILE = 'evaluation-release.yml';
export const RELEASE_WORKFLOW_PATH = `.github/workflows/${RELEASE_WORKFLOW_FILE}`;
export const DEFAULT_INTERVAL_MINUTES = 30;
/** 既定の間隔（30 分）を丸ごと待てる上限。長いカスタム間隔で実行機を長時間握り続けない */
export const MAX_WAIT_MINUTES = 35;
/** タイマーのわずかな早起きで間隔未経過と再判定しないための余裕（ミリ秒） */
export const WAIT_BUFFER_MS = 1_000;
export const QUEUE_BRANCH_RE = /^gh-readonly-queue\/main\/pr-\d+-[0-9a-f]{40}$/;
export const REQUIRED_JOBS = [
  { label: 'decision-ledger', test: (name) => name === 'decision-ledger' },
  { label: 'ui', test: (name) => name === 'ui' },
  { label: 'test-summary', test: (name) => name === 'test-summary' },
  { label: 'test', test: (name) => name.startsWith('test (') },
  { label: 'browser', test: (name) => name.startsWith('browser (') },
  { label: 'safe-storage', test: (name) => name.startsWith('safe-storage (') },
  { label: 'windows-installers', test: (name) => name === 'windows-installers' },
];
/**
 * merge_group の test matrix の形。先頭が今の形。matrix を変えるときは、切り替わりの前の版も
 * 「試験済み」と判定できるよう、前の形を残す（緩めず、形ごとに shard の名前を全部そろえる）。
 */
export const TEST_JOB_MATRIXES = [
  {
    label: 'linux-node24-2x2-windows-node22.16-3x3',
    names: [
      'test (ubuntu-latest, 24, 1/2)',
      'test (ubuntu-latest, 24, 2/2)',
      'test (windows-latest, 22.16, 1/3)',
      'test (windows-latest, 22.16, 2/3)',
      'test (windows-latest, 22.16, 3/3)',
    ],
  },
  {
    label: 'linux-node22.16+node24-windows-node22.16-3x3',
    names: [
      'test (ubuntu-latest, 22.16, 1/1)',
      'test (ubuntu-latest, 24, 1/1)',
      'test (windows-latest, 22.16, 1/3)',
      'test (windows-latest, 22.16, 2/3)',
      'test (windows-latest, 22.16, 3/3)',
    ],
  },
];
const sorted = (names) => [...names].sort();
const sameNames = (a, b) => a.length === b.length && sorted(a).join('\n') === sorted(b).join('\n');
/** jobs の test matrix が、現在または切り替わり前の complete な形ならその定義。一部だけ・知らない形なら null */
export function testJobMatrixOf(names) {
  const testNames = names.filter((name) => name.startsWith('test ('));
  return TEST_JOB_MATRIXES.find((matrix) => sameNames(testNames, matrix.names)) ?? null;
}
const BRANCH = 'main';
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const POSITIVE_INT_RE = /^[1-9]\d{0,15}$/;
const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const MAX_JOB_LOOKUPS = 20;
const BOT_LOGIN = 'github-actions[bot]';
/** evaluation-release.yml の run-name（Evaluation release <dispatch の入力の sha>）。出した版はここから読む */
const RELEASE_TITLE_RE = /^Evaluation release ([0-9a-f]{40})$/;

export class UsageError extends Error {}

/** このリポジトリの main 向けマージキューの test.yml の run か（API の絞り込みに頼らず自分でも確かめる） */
export function isQueueRun(run, repo) {
  return run?.path === TEST_WORKFLOW_PATH && run.event === 'merge_group' && QUEUE_BRANCH_RE.test(run.head_branch ?? '')
    && SHA_RE.test(run.head_sha ?? '') && run.repository?.full_name === repo && run.head_repository?.full_name === repo;
}

/** run が「merge queue で全統合試験が緑」の印か。jobs は最新の attempt のもの */
export function isVerifiedRun({ repo, run, jobs }) {
  if (!isQueueRun(run, repo) || run.status !== 'completed' || run.conclusion !== 'success') return false;
  if (!Array.isArray(jobs)) return false;
  const own = jobs.filter((job) => job.run_id === run.id && job.run_attempt === run.run_attempt);
  if (!own.length) return false;
  if (!testJobMatrixOf(own.map((job) => String(job.name ?? '')))) return false;
  return REQUIRED_JOBS.every(({ test }) => {
    const matches = own.filter((job) => test(String(job.name ?? '')));
    return matches.length > 0 && matches.every((job) => job.status === 'completed' && job.conclusion === 'success');
  });
}

/** 間隔（分）。変数が空なら既定。数字以外・長すぎる値は既定に戻して warning を返す */
export function parseInterval(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { minutes: DEFAULT_INTERVAL_MINUTES };
  if (/^\d{1,4}$/.test(text) && Number(text) <= 1440) return { minutes: Number(text) };
  return { minutes: DEFAULT_INTERVAL_MINUTES, warning: `PLEIAD_BETA_INTERVAL_MINUTES が 0〜1440 の整数でない。既定の ${DEFAULT_INTERVAL_MINUTES} 分を使う` };
}

// ---------------------------------------------------------------------------------------------------------------------
// 読み取り（api(path) は JSON を返す。試験では差し替える）

async function listRuns(api, repo, workflowFile, query) {
  const page = await api(`repos/${repo}/actions/workflows/${workflowFile}/runs?${query}`);
  return page?.workflow_runs ?? [];
}

async function jobsOf(api, repo, run) {
  const page = await api(`repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  return page?.jobs ?? null;
}

const newestFirst = (runs) => [...runs].sort((a, b) => (Date.parse(b.created_at ?? '') || 0) - (Date.parse(a.created_at ?? '') || 0) || (b.id ?? 0) - (a.id ?? 0));

/** sha が mainSha の祖先か（同じ版を含む）。GitHub の compare が ahead（mainSha が sha より進んでいる）か identical なら祖先 */
export async function isAncestorOf({ api, repo, sha, mainSha }) {
  if (sha === mainSha) return true;
  const compare = await api(`repos/${repo}/compare/${sha}...${mainSha}`);
  return compare?.status === 'ahead' || compare?.status === 'identical';
}

/** 全統合試験が緑の、main の最新の版。無ければ null */
export async function latestVerified({ api, repo, lookups = MAX_JOB_LOOKUPS }) {
  const mainSha = (await api(`repos/${repo}/branches/${BRANCH}`))?.commit?.sha;
  if (!SHA_RE.test(mainSha ?? '')) throw new Error('main の先端の commit を読めなかった');
  // runs 一覧の status での絞り込みは終わったばかりの run を遅れて反映するので付けない（event だけで取り、成功は run を見て自分で確かめる）
  const runs = newestFirst((await listRuns(api, repo, TEST_WORKFLOW_FILE, 'event=merge_group&per_page=50')).filter((run) => isQueueRun(run, repo)));
  const seen = new Set();
  let checked = 0;
  for (const run of runs) {
    // 走っている・落ちた run は先へ進む（jobs を引く回数に数えず、seen にも入れない。同じ sha の成功した run を飛ばさない）
    if (run.status !== 'completed' || run.conclusion !== 'success') continue;
    if (seen.has(run.head_sha)) continue;
    seen.add(run.head_sha);
    let onMain = false;
    try { onMain = await isAncestorOf({ api, repo, sha: run.head_sha, mainSha }); } catch { onMain = false; }
    if (!onMain) continue;
    if (checked >= lookups) break;
    checked += 1;
    if (isVerifiedRun({ repo, run, jobs: await jobsOf(api, repo, run) })) return run.head_sha;
  }
  return null;
}

/** sha の全統合試験が緑か */
export async function verifySha({ api, repo, sha }) {
  // runs 一覧の status での絞り込みは終わったばかりの run を遅れて反映するので付けない（event と head_sha だけで取り、成功は run を見て自分で確かめる）
  const runs = (await listRuns(api, repo, TEST_WORKFLOW_FILE, `event=merge_group&head_sha=${sha}&per_page=100`))
    .filter((run) => isQueueRun(run, repo) && run.head_sha === sha);
  const green = runs.filter((run) => run.status === 'completed' && run.conclusion === 'success');
  for (const run of green) if (isVerifiedRun({ repo, run, jobs: await jobsOf(api, repo, run) })) return { ok: true, run };
  return {
    ok: false,
    reason: green.length
      ? `${sha.slice(0, 8)} の merge_group の run は成功したが全統合試験の job がそろって成功していない`
      : runs.length
        ? `${sha.slice(0, 8)} の merge_group の run が成功していない`
        : `${sha.slice(0, 8)} の merge queue の全統合試験（merge_group）の成功した run が無い`,
  };
}

/** 自動で起こした先行版（GITHUB_TOKEN の dispatch）の、最新の run。無ければ null */
export async function lastAutoRelease({ api, repo }) {
  const runs = (await listRuns(api, repo, RELEASE_WORKFLOW_FILE, `event=workflow_dispatch&branch=${BRANCH}&per_page=50`))
    .filter((run) => run?.path === RELEASE_WORKFLOW_PATH && run.event === 'workflow_dispatch' && run.head_branch === BRANCH
      && run.actor?.login === BOT_LOGIN && run.repository?.full_name === repo && run.head_repository?.full_name === repo);
  return newestFirst(runs)[0] ?? null;
}

/**
 * 先行版の run が公開対象にした版（dispatch の入力の sha）。run の head_sha は dispatch した時の main の先端で、出した版とは違うことがある
 * （ゲートが版を決めてから dispatch するまでに main が進む）ので、run-name が display_title に載せた sha から読む。読めなければ null。
 */
export function releasedShaOf(run) {
  return RELEASE_TITLE_RE.exec(String(run?.display_title ?? ''))?.[1] ?? null;
}

/**
 * 自動の先行版を今起こすか。
 * 緑の版が無ければ起こさない。同じ版（またはその後に main へ入った版）で既に自動の先行版を起こしていれば起こさない（同じ版で繰り返さない）。
 * 「起こした版」は前の run が公開対象にした版（releasedShaOf）。読めない run（run-name を付ける前のもの）は、同じ版・後の版の判定をせず、走っている・間隔の判定だけにする。
 * 自動の先行版が走っていれば起こさない（afterRunId の run は終わるところなので除く。終わるときにゲートを起こし直す）。
 * 前の自動の先行版から間隔が経っていなければ waitMs に残り時間を返す（decideWithWait が上限内なら待って再判定する）。
 */
export async function decideRelease({ api, repo, now = Date.now(), intervalMinutes = DEFAULT_INTERVAL_MINUTES, afterRunId = null, afterRunAttempt = null }) {
  const latest = await latestVerified({ api, repo });
  if (!latest) return { start: false, sha: '', waitMs: 0, reason: 'merge queue の全統合試験が緑の main の版が無い' };
  const last = await lastAutoRelease({ api, repo });
  if (last) {
    const created = Date.parse(last.created_at ?? '') || 0;
    const finishing = afterRunId != null && last.id === afterRunId
      && (afterRunAttempt == null || last.run_attempt === afterRunAttempt);
    const released = releasedShaOf(last);
    if (released === latest) return { start: false, sha: latest, waitMs: 0, reason: `${latest.slice(0, 8)} は run ${last.id} で既に自動の先行版を起こしている` };
    if (released) {
      let afterLatest = false;
      try { afterLatest = await isAncestorOf({ api, repo, sha: latest, mainSha: released }); } catch { afterLatest = false; }
      if (afterLatest) return { start: false, sha: latest, waitMs: 0, reason: `run ${last.id} は ${latest.slice(0, 8)} が main に入った後の版（${released.slice(0, 8)}）を起こしている` };
    }
    if (ACTIVE.has(last.status) && !finishing) return { start: false, sha: latest, waitMs: 0, reason: `自動の先行版の run ${last.id} が走っている（${last.status}）` };
    const next = created + intervalMinutes * 60_000;
    if (intervalMinutes > 0 && created && now < next) {
      return {
        start: false,
        sha: latest,
        waitMs: next - now,
        nextAt: next,
        finishingAttempt: finishing ? (last.run_attempt ?? null) : null,
        reason: `前の自動の先行版（${new Date(created).toISOString()}）から ${intervalMinutes} 分が経っていない。${new Date(next).toISOString()} 以降に始める`,
      };
    }
  }
  return { start: true, sha: latest, waitMs: 0, reason: `main の ${latest.slice(0, 8)} は merge queue の全統合試験が緑${last ? `で、前の自動の先行版から間隔も空いている` : ''}` };
}

/**
 * 間隔だけが未経過で残りが maxWaitMs 以内なら、明けるまで 1 回だけ待ってから再判定する。
 * 再判定で最新の緑の版を取り直すので、待ちの間に入った PR もまとめて拾える。
 * 走っている先行版があるときは待たない（その run の終了時の rearm がゲートを起こし直す）。
 */
export async function decideWithWait({
  api,
  repo,
  intervalMinutes = DEFAULT_INTERVAL_MINUTES,
  afterRunId = null,
  maxWaitMs = MAX_WAIT_MINUTES * 60_000,
  waitBufferMs = WAIT_BUFFER_MS,
  clock = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
}) {
  const first = await decideRelease({ api, repo, now: clock(), intervalMinutes, afterRunId });
  if (first.start || !(first.waitMs > 0)) return { ...first, waitedMs: 0 };
  if (first.waitMs > maxWaitMs) {
    log(`残りの待ち（${Math.ceil(first.waitMs / 60_000)} 分）が上限（${Math.floor(maxWaitMs / 60_000)} 分）を超えるため、この実行では待たない`);
    return { ...first, waitedMs: 0 };
  }
  const delay = first.waitMs + waitBufferMs;
  log(`間隔が明ける ${new Date(first.nextAt).toISOString()} まで ${Math.ceil(delay / 1000)} 秒待ってから再判定する`);
  await sleep(delay);
  const second = await decideRelease({
    api,
    repo,
    now: clock(),
    intervalMinutes,
    afterRunId: first.finishingAttempt != null ? afterRunId : null,
    afterRunAttempt: first.finishingAttempt ?? null,
  });
  return { ...second, waitedMs: delay };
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

export async function main(argv, { api = ghApi, now, clock, sleep, maxWaitMs } = {}) {
  try {
    const o = parseArgs(argv);
    if (!REPO_RE.test(o.repo ?? '')) throw new UsageError('--repo owner/repo が要る');
    const needSha = () => { if (!SHA_RE.test(o.sha ?? '')) throw new UsageError('--sha に 40 桁の commit を指定する'); };
    if (o.command === 'latest-verified') {
      const sha = await latestVerified({ api, repo: o.repo });
      console.error(sha ? `verified-main: 緑の最新の版は ${sha}` : 'verified-main: merge queue の全統合試験が緑の版が見つからない');
      console.log(sha ?? '');
      return 0;
    }
    if (o.command === 'verify') {
      needSha();
      const r = await verifySha({ api, repo: o.repo, sha: o.sha });
      if (!r.ok) { console.error(`verified-main: ${r.reason}`); return 1; }
      console.log(`verified-main: ${o.sha.slice(0, 8)} は run ${r.run.id} で全統合試験が緑`);
      return 0;
    }
    if (o.command === 'decide') {
      const interval = parseInterval(process.env.INTERVAL_MINUTES);
      if (interval.warning) console.log(`::warning::${interval.warning}`);
      const afterRaw = String(process.env.AFTER_RUN_ID ?? '').trim();
      if (afterRaw && !POSITIVE_INT_RE.test(afterRaw)) throw new UsageError('AFTER_RUN_ID が run の id（正の整数）でない');
      const afterRunId = afterRaw ? Number(afterRaw) : null;
      const getNow = clock ?? (now !== undefined ? () => now : () => Date.now());
      const decision = await decideWithWait({
        api,
        repo: o.repo,
        intervalMinutes: interval.minutes,
        afterRunId,
        ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
        ...(sleep ? { sleep } : {}),
        clock: getNow,
        log: (msg) => console.log(`verified-main: ${msg}`),
      });
      console.log(`verified-main: ${decision.start ? '始める' : '始めない'}: ${decision.reason}`);
      if (decision.waitedMs > 0) writeSummary(`- 間隔が明けるまで ${Math.ceil(decision.waitedMs / 1000)} 秒待ってから再判定した`);
      writeSummary(`- ${decision.start ? '自動の先行版を始める' : '始めない'}: ${decision.reason}`);
      writeOutputs({ start: decision.start ? 'true' : 'false', sha: decision.sha });
      return 0;
    }
    throw new UsageError(`知らないサブコマンド: ${o.command}`);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`${e.message}\nusage: node scripts/verified-main.mjs latest-verified|verify|decide --repo owner/repo …`); return 2; }
    console.error(`verified-main: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
