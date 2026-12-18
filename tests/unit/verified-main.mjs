// merge queue で全統合試験が緑になった main の版の選び方・確認と、自動の先行版を起こすかの確かめ（scripts/verified-main.mjs）。
// GitHub は呼ばない。API は偽物で、同期（本物の ghApi と同じ）と非同期の両方を確かめる。
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_INTERVAL_MINUTES,
  MAX_WAIT_MINUTES,
  QUEUE_BRANCH_RE,
  RELEASE_WORKFLOW_PATH,
  TEST_WORKFLOW_PATH,
  WAIT_BUFFER_MS,
  decideRelease,
  decideWithWait,
  isQueueRun,
  isVerifiedRun,
  lastAutoRelease,
  latestVerified,
  main,
  parseInterval,
  releasedShaOf,
  verifySha,
} from '../../scripts/verified-main.mjs';

export const name = 'verified-main';
export const title = 'merge queue の全統合試験が緑の main の版と、自動の先行版を起こすかの判定';

const REPO = 'OzEngineJP/pleiad';
const sha = (c) => c.repeat(40);
const T0 = Date.parse('2026-12-16T03:00:00Z');
const minutes = (n) => n * 60_000;
const iso = (ms) => new Date(ms).toISOString();

let nextId = 1000;
const queueBranch = (pr = 100, base = sha('1')) => `gh-readonly-queue/main/pr-${pr}-${base}`;
const qRun = (over = {}) => {
  const id = over.id ?? nextId++;
  return {
    id,
    path: TEST_WORKFLOW_PATH,
    event: 'merge_group',
    head_branch: queueBranch(),
    head_sha: sha('a'),
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    created_at: iso(T0),
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...over,
    id,
  };
};
const job = (r, name, over = {}) => ({ id: nextId++, run_id: r.id, run_attempt: r.run_attempt, name, status: 'completed', conclusion: 'success', ...over });
const fullJobs = (r) => [
  job(r, 'decision-ledger'),
  job(r, 'ui'),
  job(r, 'test (ubuntu-latest, 22.16, 1/1)'),
  job(r, 'test (ubuntu-latest, 24, 1/1)'),
  job(r, 'test (windows-latest, 22.16, 1/3)'),
  job(r, 'test (windows-latest, 22.16, 2/3)'),
  job(r, 'test (windows-latest, 22.16, 3/3)'),
  job(r, 'browser (1)'),
  job(r, 'browser (2)'),
  job(r, 'browser (3)'),
  job(r, 'safe-storage (windows-dpapi)'),
  job(r, 'safe-storage (linux)'),
  job(r, 'windows-installers'),
  job(r, 'test-pr', { conclusion: 'skipped' }),
  job(r, 'ui-thread-deck', { conclusion: 'skipped' }),
  job(r, 'test-summary'),
];
// マージ前の速い検査だけだった頃の merge_group の run（重い job は matrix が展開されず skipped）
const quickJobs = (r) => [
  job(r, 'decision-ledger'),
  job(r, 'ui'),
  job(r, 'test-pr', { conclusion: 'skipped' }),
  job(r, 'test (${{ matrix.os }}, ${{ matrix.node }}, ${{ matrix.shard }}/${{ matrix.shards }})', { conclusion: 'skipped' }),
  job(r, 'browser', { conclusion: 'skipped' }),
  job(r, 'safe-storage (${{ matrix.name }})', { conclusion: 'skipped' }),
  job(r, 'windows-installers', { conclusion: 'skipped' }),
  job(r, 'test-summary'),
];
// released は dispatch の入力の sha（実際に出した版）。run-name が display_title に載せる。head_sha は dispatch した時の main の先端で、released とは違うことがある
const releaseRun = ({ released = sha('b'), ...over } = {}) => ({
  id: over.id ?? nextId++,
  path: RELEASE_WORKFLOW_PATH,
  event: 'workflow_dispatch',
  head_branch: 'main',
  head_sha: sha('f'),
  display_title: released ? `Evaluation release ${released}` : 'Evaluation release',
  actor: { login: 'github-actions[bot]' },
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  created_at: iso(T0),
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  ...over,
});

function fakeApi({ mainSha = sha('d'), queueRuns = [], releaseRuns = [], jobs = new Map(), compare = {} } = {}) {
  const calls = [];
  const get = (apiPath) => {
    calls.push(apiPath);
    if (apiPath === `repos/${REPO}/branches/main`) return { commit: { sha: mainSha } };
    if (apiPath.startsWith(`repos/${REPO}/actions/workflows/test.yml/runs?`)) {
      const q = new URLSearchParams(apiPath.split('?')[1]);
      let runs = queueRuns;
      if (q.get('event')) runs = runs.filter((r) => r.event === q.get('event'));
      if (q.get('head_sha')) runs = runs.filter((r) => r.head_sha === q.get('head_sha'));
      if (q.get('status')) runs = runs.filter((r) => r.status === q.get('status') || r.conclusion === q.get('status'));
      return { workflow_runs: [...runs].sort((a, b) => b.id - a.id) };
    }
    if (apiPath.startsWith(`repos/${REPO}/actions/workflows/evaluation-release.yml/runs?`)) {
      const q = new URLSearchParams(apiPath.split('?')[1]);
      let runs = releaseRuns;
      if (q.get('event')) runs = runs.filter((r) => r.event === q.get('event'));
      if (q.get('branch')) runs = runs.filter((r) => r.head_branch === q.get('branch'));
      return { workflow_runs: [...runs].sort((a, b) => b.id - a.id) };
    }
    const m = /^repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?/.exec(apiPath);
    if (m) return { jobs: jobs.get(Number(m[1])) ?? [] };
    const c = /^repos\/[^/]+\/[^/]+\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(apiPath);
    if (c) {
      const value = typeof compare === 'function' ? compare(c[1], c[2]) : compare[`${c[1]}...${c[2]}`];
      if (value instanceof Error) throw value;
      return { status: value ?? 'diverged' };
    }
    throw new Error(`unexpected GET ${apiPath}`);
  };
  return { get, calls };
}

export default async function (t) {
  // ---- run の判定
  {
    const r = qRun();
    t.ok('main 向け merge queue の test.yml の merge_group の run だけを候補にする',
      isQueueRun(r, REPO) === true
      && QUEUE_BRANCH_RE.test(queueBranch(954)) && !QUEUE_BRANCH_RE.test(`gh-readonly-queue/develop/pr-954-${sha('1')}`)
      && isQueueRun({ ...r, event: 'push' }, REPO) === false
      && isQueueRun({ ...r, path: '.github/workflows/other.yml' }, REPO) === false
      && isQueueRun({ ...r, head_branch: queueBranch(954, sha('1')).replace('main', 'develop') }, REPO) === false
      && isQueueRun({ ...r, head_branch: 'main' }, REPO) === false
      && isQueueRun({ ...r, head_sha: 'abc' }, REPO) === false
      && isQueueRun({ ...r, head_repository: { full_name: 'x/fork' } }, REPO) === false);
    t.ok('緑の印は、成功した merge_group の run と、全統合試験の組と test-summary の全部の成功がそろったとき',
      isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r) }) === true
      && isVerifiedRun({ repo: REPO, run: r, jobs: quickJobs(r) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).filter((j) => !j.name.startsWith('browser')) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).map((j) => (j.name === 'safe-storage (linux)' ? { ...j, conclusion: 'failure' } : j)) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).map((j) => (j.name === 'windows-installers' ? { ...j, conclusion: 'skipped' } : j)) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).map((j) => (j.name === 'test (windows-latest, 22.16, 2/3)' ? { ...j, conclusion: 'cancelled' } : j)) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).map((j) => (j.name === 'test-summary' ? { ...j, conclusion: 'failure' } : j)) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: fullJobs(r).map((j) => ({ ...j, run_attempt: 2 })) }) === false
      && isVerifiedRun({ repo: REPO, run: r, jobs: null }) === false
      && isVerifiedRun({ repo: REPO, run: { ...r, conclusion: 'failure' }, jobs: fullJobs(r) }) === false
      && isVerifiedRun({ repo: REPO, run: { ...r, status: 'in_progress' }, jobs: fullJobs(r) }) === false
      && isVerifiedRun({ repo: REPO, run: { ...r, event: 'push' }, jobs: fullJobs(r) }) === false);
    t.ok('間隔は未設定で 30 分、0 は間隔なし、数字以外は既定に戻して警告する',
      parseInterval(undefined).minutes === DEFAULT_INTERVAL_MINUTES && DEFAULT_INTERVAL_MINUTES === 30
      && parseInterval('').minutes === 30 && parseInterval('0').minutes === 0 && parseInterval(' 45 ').minutes === 45
      && parseInterval('abc').minutes === 30 && !!parseInterval('abc').warning && parseInterval('-5').minutes === 30 && parseInterval('99999').minutes === 30);
  }

  // ---- 最新の緑の版と、指定した版の確認
  {
    const dQuick = qRun({ id: 2001, head_sha: sha('d'), created_at: iso(T0 + minutes(40)) });
    const cDiverged = qRun({ id: 2002, head_sha: sha('c'), created_at: iso(T0 + minutes(30)) });
    const bFull = qRun({ id: 2003, head_sha: sha('b'), created_at: iso(T0 + minutes(20)) });
    const aFull = qRun({ id: 2004, head_sha: sha('a'), created_at: iso(T0 + minutes(10)) });
    const aFailed = qRun({ id: 2005, head_sha: sha('e'), conclusion: 'failure', created_at: iso(T0 + minutes(50)) });
    const jobs = new Map([[dQuick.id, quickJobs(dQuick)], [cDiverged.id, fullJobs(cDiverged)], [bFull.id, fullJobs(bFull)], [aFull.id, fullJobs(aFull)], [aFailed.id, fullJobs(aFailed)]]);
    const compare = {
      [`${sha('d')}...${sha('d')}`]: 'identical',
      [`${sha('c')}...${sha('d')}`]: 'diverged',
      [`${sha('b')}...${sha('d')}`]: 'ahead',
      [`${sha('a')}...${sha('d')}`]: 'ahead',
    };
    const api = fakeApi({ mainSha: sha('d'), queueRuns: [aFull, bFull, cDiverged, dQuick, aFailed], jobs, compare });
    t.ok('緑の最新の版は、main の祖先の run のうち全統合試験がそろって成功した最も新しいもの（速い検査だけ・main に無い・赤の run は選ばない）',
      (await latestVerified({ api: api.get, repo: REPO })) === sha('b'));
    const sync = fakeApi({ mainSha: sha('d'), queueRuns: [aFull, bFull, cDiverged, dQuick, aFailed], jobs, compare });
    t.ok('api が同期（本物の ghApi と同じ。Promise を返さない）でも同じに取れる', (await latestVerified({ api: sync.get, repo: REPO })) === sha('b'));
    t.ok('緑の印が無ければ null',
      (await latestVerified({ api: fakeApi({ queueRuns: [dQuick], jobs }).get, repo: REPO })) === null
      && (await latestVerified({ api: fakeApi({ queueRuns: [] }).get, repo: REPO })) === null);
    const brokenCompare = fakeApi({ mainSha: sha('d'), queueRuns: [bFull], jobs, compare: () => new Error('compare boom') });
    t.ok('main の祖先かを比べられない版は選ばない', (await latestVerified({ api: brokenCompare.get, repo: REPO })) === null);
    t.ok('main の先端の commit を読めなければ止まる',
      await (async () => { try { await latestVerified({ api: () => ({}), repo: REPO }); return false; } catch (e) { return /先端/.test(e.message); } })());
    t.ok('指定した版の全統合試験が緑かを確かめる（全統合試験がそろった緑の版だけ通り、速い検査だけ・赤・未試験は通らない）',
      (await verifySha({ api: api.get, repo: REPO, sha: sha('b') })).ok === true
      && (await verifySha({ api: api.get, repo: REPO, sha: sha('d') })).ok === false
      && (await verifySha({ api: api.get, repo: REPO, sha: sha('e') })).ok === false
      && (await verifySha({ api: api.get, repo: REPO, sha: sha('9') })).ok === false);
    const syncVerify = await verifySha({ api: sync.get, repo: REPO, sha: sha('b') });
    t.ok('指定した版の確認も同期の api で取れる', syncVerify.ok === true && syncVerify.run.id === bFull.id);
  }

  // ---- 一覧に落ちた run・走っている run が混ざっても、成功した run を拾う（status の絞り込みは query に付けない）
  {
    const failedOnMain = qRun({ id: 2101, head_sha: sha('1'), conclusion: 'failure', created_at: iso(T0 + minutes(60)) });
    const runningOnMain = qRun({ id: 2102, head_sha: sha('2'), status: 'in_progress', conclusion: null, created_at: iso(T0 + minutes(55)) });
    const okRun = qRun({ id: 2103, head_sha: sha('3'), created_at: iso(T0 + minutes(50)) });
    const jobs = new Map([
      [failedOnMain.id, fullJobs(failedOnMain)],
      [runningOnMain.id, fullJobs(runningOnMain).map((j) => ({ ...j, status: 'in_progress', conclusion: null }))],
      [okRun.id, fullJobs(okRun)],
    ]);
    const compare = { [`${sha('1')}...${sha('3')}`]: 'ahead', [`${sha('2')}...${sha('3')}`]: 'ahead' };
    const api = fakeApi({ mainSha: sha('3'), queueRuns: [failedOnMain, runningOnMain, okRun], jobs, compare });
    t.ok('走っている・落ちた run が新しい順に混ざっていても、成功した run を拾う',
      (await latestVerified({ api: api.get, repo: REPO })) === sha('3'));
    t.ok('MAX_JOB_LOOKUPS は成功した run だけで数え、落ちた・走っている run の jobs は引かない',
      (await latestVerified({ api: api.get, repo: REPO, lookups: 1 })) === sha('3')
      && !api.calls.some((c) => c.includes(`/actions/runs/${failedOnMain.id}/`) || c.includes(`/actions/runs/${runningOnMain.id}/`)));

    // 同じ版に、落ちた run（新しい）と成功した run（古い）があるとき、落ちた run の head_sha を seen に入れて成功した run を飛ばさない
    const dupFailed = qRun({ id: 2111, head_sha: sha('4'), conclusion: 'failure', created_at: iso(T0 + minutes(60)) });
    const dupOk = qRun({ id: 2112, head_sha: sha('4'), created_at: iso(T0 + minutes(50)) });
    const dupJobs = new Map([[dupFailed.id, fullJobs(dupFailed)], [dupOk.id, fullJobs(dupOk)]]);
    const dupApi = fakeApi({ mainSha: sha('4'), queueRuns: [dupFailed, dupOk], jobs: dupJobs });
    t.ok('同じ版の落ちた run が先にあっても、あとにある成功した run を拾う',
      (await latestVerified({ api: dupApi.get, repo: REPO })) === sha('4'));
    t.ok('指定した版の確認も、同じ版に落ちた run・走っている run が混ざっていても成功した run を通す',
      (await verifySha({ api: dupApi.get, repo: REPO, sha: sha('4') })).ok === true
      && (await verifySha({ api: fakeApi({ mainSha: sha('3'), queueRuns: [failedOnMain, runningOnMain], jobs }).get, repo: REPO, sha: sha('1') })).ok === false
      && (await verifySha({ api: fakeApi({ mainSha: sha('3'), queueRuns: [failedOnMain, runningOnMain], jobs }).get, repo: REPO, sha: sha('2') })).ok === false);

    const qApi = fakeApi({ mainSha: sha('3'), queueRuns: [failedOnMain, runningOnMain, okRun], jobs, compare });
    await latestVerified({ api: qApi.get, repo: REPO });
    await verifySha({ api: qApi.get, repo: REPO, sha: sha('3') });
    const runListCalls = qApi.calls.filter((c) => c.startsWith(`repos/${REPO}/actions/workflows/test.yml/runs?`));
    t.ok('run の一覧の query に status の絞り込みを付けない（event と head_sha だけで取り、成功は run を見て自分で確かめる）',
      runListCalls.length >= 2 && runListCalls.every((c) => !new URLSearchParams(c.split('?')[1]).has('status'))
      && runListCalls.some((c) => new URLSearchParams(c.split('?')[1]).get('event') === 'merge_group'));
  }

  // ---- 自動の先行版の判定
  {
    const bFull = qRun({ id: 3001, head_sha: sha('b'), created_at: iso(T0) });
    const jobs = new Map([[bFull.id, fullJobs(bFull)]]);
    const compare = {
      [`${sha('b')}...${sha('d')}`]: 'ahead',
      [`${sha('b')}...${sha('b')}`]: 'identical',
      [`${sha('b')}...${sha('c')}`]: 'ahead',
    };
    const decide = async ({ releaseRuns = [], now = T0 + minutes(60), intervalMinutes = 30 } = {}) => decideRelease({
      api: fakeApi({ mainSha: sha('d'), queueRuns: [bFull], releaseRuns, jobs, compare }).get, repo: REPO, now, intervalMinutes,
    });
    const missed = releaseRun({ conclusion: 'failure' });
    const inspect = async (publish, retry, afterRunId) => {
      const attempts = new Map(jobs);
      attempts.set(missed.id, [job(missed, 'mac (x64)'), job(missed, 'mac (arm64)', { conclusion: 'cancelled' }),
        job(missed, 'publish', { conclusion: publish }), job(missed, 'retry', { conclusion: retry })]);
      const api = fakeApi({ queueRuns: [bFull], releaseRuns: [missed], jobs: attempts, compare });
      return decideRelease({ api: api.get, repo: REPO, now: T0, afterRunId });
    };
    const recovery = await inspect('skipped', 'skipped', missed.id);
    t.ok('同じ版の公開と再試行がともに見送られたら、元の試行を検査し、新規には始めない',
      !recovery.start && recovery.retryAttempt === 1 && recovery.waitMs === 0, JSON.stringify(recovery));
    for (const result of [await inspect('success', 'skipped', missed.id), await inspect('skipped', 'success', missed.id),
      await inspect('skipped', 'skipped', null)]) {
      t.ok('公開済み・検査済み・after_run 無しなら再検査も新規起動もしない', !result.start && !result.retryAttempt);
    }
    const first = await decide();
    t.ok('緑の版があり、まだ自動の先行版が無ければ起こす（緑の版の sha を返す）', first.start === true && first.sha === sha('b'));
    const none = await decideRelease({ api: fakeApi({ mainSha: sha('d'), queueRuns: [], jobs }).get, repo: REPO, now: T0 });
    t.ok('緑の版が無ければ起こさない', none.start === false && none.sha === '');
    t.ok('同じ版で既に自動の先行版を起こしていれば起こさない（同じ版で繰り返さない）',
      (await decide({ releaseRuns: [releaseRun({ released: sha('b'), created_at: iso(T0 - minutes(120)) })] })).start === false);
    t.ok('最後の自動の先行版より後に main に入った版でも、その run が既に起こした版なら起こさない',
      (await decide({ releaseRuns: [releaseRun({ released: sha('c'), created_at: iso(T0 - minutes(120)) })] })).start === false);
    t.ok('前の自動の先行版から間隔が経っていなければ起こさず、経っていれば起こす',
      (await decide({ releaseRuns: [releaseRun({ released: sha('a'), created_at: iso(T0 + minutes(20)) })], now: T0 + minutes(40) })).start === false
      && (await decide({ releaseRuns: [releaseRun({ released: sha('a'), created_at: iso(T0 + minutes(20)) })], now: T0 + minutes(50) })).start === true
      && (await decide({ releaseRuns: [releaseRun({ released: sha('a'), created_at: iso(T0 + minutes(20)) })], now: T0 + minutes(40), intervalMinutes: 0 })).start === true);
    t.ok('自動の先行版が走っていれば起こさない',
      (await decide({ releaseRuns: [releaseRun({ released: sha('a'), status: 'in_progress', conclusion: null, created_at: iso(T0 - minutes(120)) })] })).start === false
      && (await decide({ releaseRuns: [releaseRun({ released: sha('a'), status: 'queued', conclusion: null, created_at: iso(T0 - minutes(120)) })] })).start === false);
    t.ok('人の手動実行・別の branch・別の workflow は自動の先行版に数えない',
      (await decide({ releaseRuns: [
        releaseRun({ released: sha('a'), actor: { login: 'someone' }, created_at: iso(T0 + minutes(50)) }),
        releaseRun({ released: sha('a'), head_branch: 'feature', created_at: iso(T0 + minutes(50)) }),
        releaseRun({ released: sha('a'), path: '.github/workflows/other.yml', created_at: iso(T0 + minutes(50)) }),
        releaseRun({ released: sha('a'), event: 'push', created_at: iso(T0 + minutes(50)) }),
      ] })).start === true);
    const api = fakeApi({ mainSha: sha('d'), queueRuns: [bFull], releaseRuns: [releaseRun({ id: 3100, released: sha('a') })], jobs, compare });
    const last = await lastAutoRelease({ api: api.get, repo: REPO });
    t.ok('最後の自動の先行版は、bot の main の workflow_dispatch の最新の run', last?.id === 3100);

    // ---- 前の自動の先行版が実際に出した版（dispatch の入力の sha）で比べる。run の head_sha は dispatch した時の main の先端で、出した版とは違うことがある
    {
      // 2026-12-18 の取り残し: ゲートが d92c を出すと決めて待つ間に 0dd8 が main に入り、dispatch した時の先端（head_sha）は 0dd8 になった
      const old = sha('b');
      const tip = sha('e');
      const eRun = qRun({ id: 3601, head_sha: tip, created_at: iso(T0 + minutes(30)) });
      const oldRun = qRun({ id: 3600, head_sha: old, created_at: iso(T0) });
      const raceJobs = new Map([[eRun.id, fullJobs(eRun)], [oldRun.id, fullJobs(oldRun)]]);
      const raceCompare = { [`${old}...${tip}`]: 'ahead', [`${tip}...${tip}`]: 'identical' };
      const race = async (run, { now = T0 + minutes(90), releaseRunsOver = [] } = {}) => decideRelease({
        api: fakeApi({ mainSha: tip, queueRuns: [eRun, oldRun], releaseRuns: [run, ...releaseRunsOver], jobs: raceJobs, compare: raceCompare }).get,
        repo: REPO,
        now,
        intervalMinutes: 30,
      });
      const staleTip = releaseRun({ id: 3610, released: old, head_sha: tip, created_at: iso(T0 + minutes(20)) });
      const afterInterval = await race(staleTip);
      const beforeInterval = await race(staleTip, { now: T0 + minutes(40) });
      const running = await race({ ...staleTip, status: 'in_progress', conclusion: null }, { now: T0 + minutes(90) });
      t.ok('前の自動の先行版の head_sha が新しい先端でも、出した版（display_title の sha）が古ければ「既に起こしている」と判定せず、間隔が明ければ起こす',
        afterInterval.start === true && afterInterval.sha === tip, JSON.stringify(afterInterval));
      t.ok('出した版が古いとき、間隔が未経過なら残り時間を返して待ち、走っていれば走っているで止める（同じ版・後の版の「既に」にしない）',
        beforeInterval.start === false && beforeInterval.waitMs === minutes(10) && !beforeInterval.reason.includes('既に')
        && running.start === false && running.reason.includes('走っている'),
        JSON.stringify({ beforeInterval, running }));
      const same = await race(releaseRun({ id: 3611, released: tip, head_sha: old, created_at: iso(T0 + minutes(20)) }));
      t.ok('出した版が緑の最新と同じなら、head_sha が古くても「既に起こしている」と判定して起こさない', same.start === false && same.reason.includes('既に'), JSON.stringify(same));
      // 切り替わりの最初の 1 回: display_title に版が無い前の run は、出した版が分からないので同じ版・後の版の判定をせず、走っている・間隔の判定だけにする
      const legacy = releaseRun({ id: 3612, released: '', head_sha: tip, created_at: iso(T0 + minutes(20)) });
      const legacyAfter = await race(legacy);
      const legacyBefore = await race(legacy, { now: T0 + minutes(40) });
      t.ok('display_title に版が無い前の run は、出した版が分からないので走っている・間隔の判定だけにする（落ちずに、間隔が明ければ起こす）',
        legacyAfter.start === true && legacyAfter.sha === tip && legacyBefore.start === false && legacyBefore.waitMs === minutes(10),
        JSON.stringify({ legacyAfter, legacyBefore }));
      t.ok('出した版は display_title「Evaluation release <40 桁の sha>」から読む（タグ・main・別の形・大文字・余計な文字は読まない）',
        releasedShaOf({ display_title: `Evaluation release ${old}` }) === old
        && releasedShaOf({ display_title: 'Evaluation release v1.2.3' }) === null
        && releasedShaOf({ display_title: 'Evaluation release main' }) === null
        && releasedShaOf({ display_title: `Evaluation release ${old} x` }) === null
        && releasedShaOf({ display_title: `evaluation release ${old}` }) === null
        && releasedShaOf({ display_title: `Evaluation release ${old.toUpperCase()}` }) === null
        && releasedShaOf({}) === null && releasedShaOf(null) === null);
    }

    // ---- afterRunId（終わるところの先行版の rearm）と、間隔待ち後の再判定（decideWithWait）
    const activeRun = releaseRun({ id: 3200, released: sha('a'), status: 'in_progress', conclusion: null, run_attempt: 1, created_at: iso(T0) });
    const afterApi = fakeApi({ mainSha: sha('d'), queueRuns: [bFull], releaseRuns: [activeRun], jobs, compare });
    const blocked = await decideRelease({ api: afterApi.get, repo: REPO, now: T0 + minutes(40), intervalMinutes: 30 });
    const finishingAfterInterval = await decideRelease({ api: afterApi.get, repo: REPO, now: T0 + minutes(40), intervalMinutes: 30, afterRunId: 3200 });
    const finishingWrongId = await decideRelease({ api: afterApi.get, repo: REPO, now: T0 + minutes(40), intervalMinutes: 30, afterRunId: 9999 });
    const finishingBeforeInterval = await decideRelease({ api: afterApi.get, repo: REPO, now: T0 + minutes(12), intervalMinutes: 30, afterRunId: 3200 });
    const finishingMovedAttempt = await decideRelease({ api: afterApi.get, repo: REPO, now: T0 + minutes(40), intervalMinutes: 30, afterRunId: 3200, afterRunAttempt: 2 });
    t.ok('afterRunId の run は走っているに数えず、間隔が明けていれば即座に始め、未経過なら残り待ち時間と finishingAttempt を返す（別 id や再実行された attempt は走っている扱い）',
      blocked.start === false && blocked.waitMs === 0
      && finishingAfterInterval.start === true && finishingAfterInterval.sha === sha('b')
      && finishingWrongId.start === false && finishingWrongId.waitMs === 0
      && finishingBeforeInterval.start === false && finishingBeforeInterval.waitMs === minutes(18) && finishingBeforeInterval.finishingAttempt === 1
      && finishingMovedAttempt.start === false && finishingMovedAttempt.waitMs === 0,
      JSON.stringify({ blocked, finishingAfterInterval, finishingWrongId, finishingBeforeInterval, finishingMovedAttempt }));

    // 間隔未経過 → 残り時間 + WAIT_BUFFER_MS を待って再判定し、待ちの間に入った最新の緑の版を拾う
    {
      let nowMs = T0 + minutes(26);
      const sleeps = [];
      const bRun = qRun({ id: 3301, head_sha: sha('b'), created_at: iso(T0 + minutes(20)) });
      const eRun = qRun({ id: 3302, head_sha: sha('e'), created_at: iso(T0 + minutes(28)) });
      const state = { mainSha: sha('b'), queueRuns: [bRun] };
      const dynamicJobs = new Map([[bRun.id, fullJobs(bRun)], [eRun.id, fullJobs(eRun)]]);
      const dynamicCompare = {
        [`${sha('a')}...${sha('b')}`]: 'ahead',
        [`${sha('a')}...${sha('e')}`]: 'ahead',
        [`${sha('b')}...${sha('e')}`]: 'ahead',
      };
      const prevRelease = releaseRun({ id: 3300, released: sha('a'), created_at: iso(T0) });
      const dynApi = (apiPath) => fakeApi({
        mainSha: state.mainSha,
        queueRuns: state.queueRuns,
        releaseRuns: [prevRelease],
        jobs: dynamicJobs,
        compare: dynamicCompare,
      }).get(apiPath);
      const res = await decideWithWait({
        api: dynApi,
        repo: REPO,
        intervalMinutes: 30,
        clock: () => nowMs,
        sleep: async (ms) => {
          sleeps.push(ms);
          nowMs += ms;
          // 待ちの間に新しい緑の PR（sha('e')）が main に入る
          state.mainSha = sha('e');
          state.queueRuns = [eRun, bRun];
        },
      });
      t.ok('間隔未経過なら残りとバッファだけ待って再判定し、待ちの間に入った新しい緑の版を拾う',
        res.start === true && res.sha === sha('e')
        && sleeps.length === 1 && sleeps[0] === minutes(4) + WAIT_BUFFER_MS
        && res.waitedMs === minutes(4) + WAIT_BUFFER_MS,
        JSON.stringify({ res, sleeps }));
    }

    // 12 分で終わった先行版の rearm → 残り 18 分を待って開始。ただし待ちの間に同じ run が再実行（run_attempt 増加）されていたら止まる
    {
      let nowMs = T0 + minutes(12);
      const sleeps = [];
      let currentAttempt = 1;
      const dynApi = (apiPath) => fakeApi({
        mainSha: sha('d'),
        queueRuns: [bFull],
        releaseRuns: [releaseRun({ id: 3400, released: sha('a'), status: 'in_progress', conclusion: null, run_attempt: currentAttempt, created_at: iso(T0) })],
        jobs,
        compare,
      }).get(apiPath);
      const okRes = await decideWithWait({
        api: dynApi,
        repo: REPO,
        intervalMinutes: 30,
        afterRunId: 3400,
        clock: () => nowMs,
        sleep: async (ms) => { sleeps.push(ms); nowMs += ms; },
      });
      nowMs = T0 + minutes(12);
      const reranRes = await decideWithWait({
        api: dynApi,
        repo: REPO,
        intervalMinutes: 30,
        afterRunId: 3400,
        clock: () => nowMs,
        sleep: async (ms) => { nowMs += ms; currentAttempt = 2; },
      });
      t.ok('12 分で終わった先行版の rearm は残り 18 分を待って始め、待ちの間に同じ run が再実行されていたら始めない',
        okRes.start === true && okRes.sha === sha('b') && sleeps.length === 1 && sleeps[0] === minutes(18) + WAIT_BUFFER_MS
        && reranRes.start === false && reranRes.reason.includes('走っている'),
        JSON.stringify({ okRes, reranRes, sleeps }));
    }

    // 走っている先行版があるとき、または残りの待ちが MAX_WAIT_MINUTES を超えるときは待たずに終わる
    {
      const sleeps = [];
      const activeRes = await decideWithWait({
        api: afterApi.get,
        repo: REPO,
        intervalMinutes: 30,
        clock: () => T0 + minutes(10),
        sleep: async (ms) => { sleeps.push(ms); },
      });
      const tooLongRes = await decideWithWait({
        api: fakeApi({ mainSha: sha('d'), queueRuns: [bFull], releaseRuns: [releaseRun({ id: 3500, released: sha('a'), created_at: iso(T0) })], jobs, compare }).get,
        repo: REPO,
        intervalMinutes: 120,
        clock: () => T0 + minutes(10),
        sleep: async (ms) => { sleeps.push(ms); },
      });
      t.ok('走っている先行版があるとき・残りが MAX_WAIT_MINUTES を超えるときは sleep せずに終える',
        MAX_WAIT_MINUTES === 35
        && activeRes.start === false && activeRes.waitedMs === 0
        && tooLongRes.start === false && tooLongRes.waitedMs === 0
        && sleeps.length === 0,
        JSON.stringify({ activeRes, tooLongRes, sleeps }));
    }
  }

  // ---- evaluation-release.yml の run-name が、判定の読む display_title の形（Evaluation release <入力の sha>）になる
  {
    const wf = fs.readFileSync(new URL('../../.github/workflows/evaluation-release.yml', import.meta.url), 'utf8');
    const runName = /^run-name: (.+)$/m.exec(wf)?.[1] ?? '';
    // tag（手動・タグの push）が先、無ければ sha、無ければ ref 名。GitHub の式は || で最初の空でない値になる
    const render = ({ tag = '', sha: input = '', ref = 'main' }) => runName.replace(/\$\{\{ (.+?) \}\}/, (_, expr) => expr.split(' || ').map((x) => ({ 'inputs.tag': tag, 'inputs.sha': input, 'github.ref_name': ref })[x.trim()] ?? '').find(Boolean) ?? '');
    t.ok('run-name が display_title に dispatch の入力の sha を載せ、手動（sha なし・タグ付き）とタグの push は別の形になる',
      runName.startsWith('Evaluation release ')
      && releasedShaOf({ display_title: render({ sha: sha('c') }) }) === sha('c')
      && releasedShaOf({ display_title: render({}) }) === null
      && render({ tag: 'v1.2.3' }) === 'Evaluation release v1.2.3'
      && render({ ref: 'v1.2.3' }) === 'Evaluation release v1.2.3',
      runName);
  }

  // ---- CLI（GITHUB_OUTPUT・GITHUB_STEP_SUMMARY への書き出し）
  {
    const bFull = qRun({ id: 4001, head_sha: sha('b'), created_at: iso(T0) });
    const jobs = new Map([[bFull.id, fullJobs(bFull)]]);
    const compare = { [`${sha('b')}...${sha('d')}`]: 'ahead' };
    const api = fakeApi({ mainSha: sha('d'), queueRuns: [bFull], releaseRuns: [], jobs, compare }).get;
    const dir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || '.', 'verified-main-'));
    const out = path.join(dir, 'out.txt');
    const summary = path.join(dir, 'summary.md');
    const saved = { out: process.env.GITHUB_OUTPUT, sum: process.env.GITHUB_STEP_SUMMARY, interval: process.env.INTERVAL_MINUTES, after: process.env.AFTER_RUN_ID };
    process.env.GITHUB_OUTPUT = out; process.env.GITHUB_STEP_SUMMARY = summary; process.env.INTERVAL_MINUTES = '0'; delete process.env.AFTER_RUN_ID;
    const log = console.log; const err = console.error; console.log = () => {}; console.error = () => {};
    let code; let badRepo; let badSha; let badAfter; let outText; let summaryText;
    try {
      code = await main(['decide', '--repo', REPO], { api, now: T0 + minutes(1) });
      badRepo = await main(['decide', '--repo', 'nope'], { api });
      badSha = await main(['verify', '--repo', REPO, '--sha', 'nope'], { api });
      process.env.AFTER_RUN_ID = 'abc';
      badAfter = await main(['decide', '--repo', REPO], { api });
      delete process.env.AFTER_RUN_ID;
      outText = fs.readFileSync(out, 'utf8');
      summaryText = fs.readFileSync(summary, 'utf8');
    } finally {
      console.log = log; console.error = err;
      for (const [k, v] of [['GITHUB_OUTPUT', saved.out], ['GITHUB_STEP_SUMMARY', saved.sum], ['INTERVAL_MINUTES', saved.interval], ['AFTER_RUN_ID', saved.after]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fs.rmSync(dir, { recursive: true, force: true });
    }
    t.ok('decide は start と sha を GITHUB_OUTPUT に書き、要約にも残す', code === 0 && outText === `start=true\nsha=${sha('b')}\n` && summaryText.includes(sha('b').slice(0, 8)), JSON.stringify([outText, summaryText]));
    t.ok('repo・sha・AFTER_RUN_ID の形が正しくなければ usage で止まる', badRepo === 2 && badSha === 2 && badAfter === 2);
  }
}
