// Evaluation release で GitHub の hosted runner を取得できなかった job だけを自動でやり直す確かめ
// （.github/workflows/evaluation-release-retry.yml、scripts/retry-runner-capacity.mjs）。
// GitHub は呼ばず、偽の API で annotations・混在した本物の失敗・上限・再確認を確かめる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  MAX_RUN_ATTEMPTS,
  RUNNER_ACQUISITION_MESSAGE,
  WORKFLOW_PATH,
  githubActionsApi,
  isRunnerCapacityJob,
  loadDispatchedRun,
  retryRunnerCapacityFailures,
  shouldRearmGate,
  summaryMarkdown,
} from '../../scripts/retry-runner-capacity.mjs';

export const name = 'retry-runner-capacity';
export const title = 'Evaluation release の実行機不足だけを annotation で見分けて失敗した job をやり直す';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = 'OzEngineJP/pleiad';
const RUN_ID = 49561871980;
const SHA = 'a'.repeat(40);

const run = (over = {}) => ({
  id: RUN_ID,
  path: WORKFLOW_PATH,
  event: 'workflow_dispatch',
  head_branch: 'main',
  head_sha: SHA,
  workflow_id: 123456,
  run_attempt: 1,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-15T14:21:52Z',
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  ...over,
});

const job = (over = {}) => ({
  id: 152604102471,
  name: 'mac (arm64)',
  status: 'completed',
  conclusion: 'cancelled',
  runner_name: '',
  steps: [],
  ...over,
});

const annotation = (message, level = 'failure') => ({ annotation_level: level, message });
const capacityAnnotation = () => annotation(RUNNER_ACQUISITION_MESSAGE);

function fakeApi({ currentRun = run(), beforePostRun = null, jobs = [], annotations = new Map(), postResult = { accepted: true, status: 201 } } = {}) {
  const calls = [];
  const posts = [];
  let runReads = 0;
  const get = async (apiPath) => {
    calls.push(['GET', apiPath]);
    if (apiPath.includes(`/actions/runs/${RUN_ID}/attempts/`)) {
      const page = Number(new URLSearchParams(apiPath.split('?')[1]).get('page') ?? '1');
      return page === 1 ? { total_count: jobs.length, jobs } : { total_count: jobs.length, jobs: [] };
    }
    const checkRun = apiPath.match(/\/check-runs\/(\d+)\/annotations/);
    if (checkRun) return annotations.get(Number(checkRun[1])) ?? [];
    if (apiPath.endsWith(`/actions/runs/${RUN_ID}`)) {
      runReads++;
      return runReads === 1 ? currentRun : (beforePostRun ?? currentRun);
    }
    throw new Error(`unexpected GET ${apiPath}`);
  };
  const post = async (apiPath) => {
    posts.push(apiPath);
    return postResult;
  };
  return { get, post, calls, posts };
}

const invoke = (api, triggerRun = run()) => retryRunnerCapacityFailures({
  get: api.get,
  post: api.post,
  repo: REPO,
  triggerRun,
  log: () => {},
});

export default async function (t) {
  // ---- job の判定
  {
    t.ok('hosted runner を取得できなかった failure annotation・runner なし・step 0 件の cancelled job だけを実行機不足と見なす',
      isRunnerCapacityJob(job(), [capacityAnnotation()]) === true
      && isRunnerCapacityJob(job(), [annotation('Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.', 'notice')]) === false
      && isRunnerCapacityJob(job({ runner_name: 'GitHub Actions 1' }), [capacityAnnotation()]) === false
      && isRunnerCapacityJob(job({ steps: [{ name: 'x' }] }), [capacityAnnotation()]) === false
      && isRunnerCapacityJob(job({ conclusion: 'failure' }), [capacityAnnotation()]) === false);
    t.ok('同じ job に手動の中止・ほかの failure が併記されたら実行機不足と見なさない（notice は見ない）',
      isRunnerCapacityJob(job(), [capacityAnnotation(), annotation('The run was canceled by @x.')]) === false
      && isRunnerCapacityJob(job(), [capacityAnnotation(), annotation('Process completed with exit code 1.')]) === false
      && isRunnerCapacityJob(job(), [capacityAnnotation(), annotation('notice only', 'notice')]) === true
      && isRunnerCapacityJob(job(), []) === false);
  }

  // ---- 同じ job に実行機不足と別の failure が併記: やり直さない
  for (const [label, extra, why] of [
    ['手動の中止', annotation('The run was canceled by @x.'), 'cancelled-by-user'],
    ['ほかの failure', annotation('Process completed with exit code 1.'), 'cancelled-without-runner-acquisition-annotation'],
  ]) {
    const arm = job();
    const api = fakeApi({ jobs: [arm], annotations: new Map([[arm.id, [capacityAnnotation(), extra]]]) });
    const result = await invoke(api);
    t.ok(`実行機不足に ${label} が併記された job はやり直さない`,
      result.outcome === 'skipped' && result.reason === 'no-runner-capacity-failure'
      && result.genuineJobs.length === 1 && result.genuineJobs[0].why === why && api.posts.length === 0,
      JSON.stringify({ result, posts: api.posts }));
  }

  // ---- 対象は Evaluation release だけ。ほかの workflow は対象外
  {
    const arm = job({ name: 'windows' });
    const releaseRun = run();
    const api = fakeApi({ currentRun: releaseRun, jobs: [arm], annotations: new Map([[arm.id, [capacityAnnotation()]]]) });
    const result = await invoke(api, releaseRun);
    t.ok('Evaluation release の実行機不足だけの失敗はやり直す', result.outcome === 'rerun' && api.posts.length === 1, JSON.stringify(result));
    const other = await invoke(fakeApi(), run({ path: '.github/workflows/test.yml' }));
    t.ok('ほかの workflow の run はやり直さない', other.outcome === 'skipped' && other.reason === 'workflow-path', JSON.stringify(other));
  }

  // 正式版の実機だけが割り当てられず、両 CPU のビルドは成功している。
  {
    const arm = job({ name: 'arm64 / smoke' });
    const api = fakeApi({
      jobs: [
        job({ id: 1, name: 'plan', conclusion: 'success', runner_name: 'GitHub Actions 1', steps: [{ name: 'x' }] }),
        job({ id: 2, name: 'source', conclusion: 'success', runner_name: 'GitHub Actions 2', steps: [{ name: 'x' }] }),
        job({ id: 3, name: 'windows', conclusion: 'success', runner_name: 'GitHub Actions 3', steps: [{ name: 'x' }] }),
        job({ id: 4, name: 'mac (x64)', conclusion: 'success', runner_name: 'GitHub Actions 4', steps: [{ name: 'x' }] }),
        job({ id: 11, name: 'mac (arm64)', conclusion: 'success' }),
        arm,
        job({ id: 5, name: 'integration', conclusion: 'skipped', runner_name: null }),
        job({ id: 6, name: 'publish', conclusion: 'skipped', runner_name: null }),
        job({ id: 7, name: 'plus-app-release', conclusion: 'skipped', runner_name: null }),
        job({ id: 8, name: 'site-rebuild', conclusion: 'skipped', runner_name: null }),
        job({ id: 9, name: 'rearm', conclusion: 'skipped', runner_name: null }),
        job({ id: 10, name: 'retry', conclusion: 'success', runner_name: 'GitHub Actions 10', steps: [{ name: 'Ask evaluation-release-retry to inspect this run' }] }),
      ],
      annotations: new Map([[arm.id, [
        capacityAnnotation(),
        annotation('Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.', 'notice'),
      ]]]),
    });
    const result = await invoke(api);
    t.ok('実行機不足だけの run は rerun-failed-jobs を呼ぶ（notice 併記・windows/mac x64/retry 成功・他 skipped の実形でも拾う）',
      result.outcome === 'rerun'
      && result.capacityJobs.length === 1
      && api.posts.length === 1
      && api.posts[0] === `/repos/${REPO}/actions/runs/${RUN_ID}/rerun-failed-jobs`,
      JSON.stringify({ result, posts: api.posts }));
    const summary = summaryMarkdown(result);
    t.ok('まとめに、なぜどの job をやり直したかを残す',
      summary.includes('arm64 / smoke') && summary.includes('hosted runner') && summary.includes('やり直し'),
      summary);
  }

  // ---- bot 自動先行版をやり直さずに終えるときだけ gate を起こし直す
  {
    const botRun = run({ actor: { login: 'github-actions[bot]' } });
    const humanRun = run({ actor: { login: 'tekalu1' } });
    t.ok('bot の自動先行版がやり直し無しで完了したときだけ shouldRearmGate が true（やり直し開始・人の実行・未完了は false）',
      shouldRearmGate({ triggerRun: botRun, result: { outcome: 'skipped' } }) === true
      && shouldRearmGate({ triggerRun: botRun, result: { outcome: 'rerun' } }) === false
      && shouldRearmGate({ triggerRun: humanRun, result: { outcome: 'skipped' } }) === false
      && shouldRearmGate({ triggerRun: { ...botRun, status: 'in_progress' }, result: { outcome: 'skipped' } }) === false
      && shouldRearmGate({ triggerRun: { ...botRun, head_branch: 'other' }, result: { outcome: 'skipped' } }) === false
      && shouldRearmGate({ triggerRun: null, result: { outcome: 'skipped' } }) === false);
  }

  // ---- run conclusion が cancelled でも、job annotations が実行機不足だけなら対象にする
  {
    const arm = job();
    const cancelledRun = run({ conclusion: 'cancelled' });
    const api = fakeApi({ currentRun: cancelledRun, jobs: [arm], annotations: new Map([[arm.id, [capacityAnnotation()]]]) });
    const result = await invoke(api, cancelledRun);
    t.ok('run 全体の conclusion ではなく job の annotation で見分ける', result.outcome === 'rerun', JSON.stringify(result));
  }

  // ---- 本物の失敗が混ざる: やり直さない
  {
    const arm = job();
    const testFailure = job({
      id: 2,
      name: 'integration / test (ubuntu-latest, 22.16, 1/1)',
      conclusion: 'failure',
      runner_name: 'GitHub Actions 2',
      steps: [{ name: 'npm test' }],
    });
    const api = fakeApi({
      jobs: [arm, testFailure],
      annotations: new Map([[arm.id, [capacityAnnotation()]], [testFailure.id, [annotation('Process completed with exit code 1.')]]]),
    });
    const result = await invoke(api);
    t.ok('試験などの本物の失敗が 1 件でも混ざれば自動ではやり直さない',
      result.outcome === 'skipped'
      && result.reason === 'genuine-failure'
      && result.genuineJobs.some((j) => j.id === testFailure.id)
      && api.posts.length === 0,
      JSON.stringify({ result, posts: api.posts }));
  }

  // ---- mac matrix の兄弟が fail-fast で止められただけなら、一緒にやり直してよい
  {
    const arm = job();
    const x64 = job({
      id: 4,
      name: 'mac (x64)',
      runner_name: 'GitHub Actions 4',
      steps: [{ name: 'Build' }],
    });
    const api = fakeApi({
      jobs: [arm, x64],
      annotations: new Map([
        [arm.id, [capacityAnnotation()]],
        [x64.id, [annotation('The operation was canceled.')]],
      ]),
    });
    const result = await invoke(api);
    t.ok('mac matrix の兄弟が fail-fast で cancel されただけなら collateral cancellation として扱う',
      result.outcome === 'rerun' && result.collateralJobs.length === 1 && result.collateralJobs[0].id === x64.id,
      JSON.stringify(result));
  }

  // ---- mac 以外の cancel・人の cancel は本物の失敗と同じく残す
  {
    const arm = job();
    const windows = job({ id: 5, name: 'windows', runner_name: 'GitHub Actions 5', steps: [{ name: 'Build' }] });
    const api = fakeApi({
      jobs: [arm, windows],
      annotations: new Map([[arm.id, [capacityAnnotation()]], [windows.id, [annotation('The operation was canceled.')]]]),
    });
    const result = await invoke(api);
    t.ok('mac matrix 以外の説明できない cancel が混ざればやり直さない', result.outcome === 'skipped' && result.reason === 'genuine-failure' && api.posts.length === 0, JSON.stringify(result));
  }
  {
    const arm = job();
    const x64 = job({ id: 6, name: 'mac (x64)', runner_name: 'GitHub Actions 6', steps: [{ name: 'Build' }] });
    const api = fakeApi({
      jobs: [arm, x64],
      annotations: new Map([
        [arm.id, [capacityAnnotation()]],
        [x64.id, [annotation('The run was canceled by @tekalu1.'), annotation('The operation was canceled.')]],
      ]),
    });
    const result = await invoke(api);
    t.ok('人が止めた形跡のある cancel は collateral にしない', result.outcome === 'skipped' && result.reason === 'genuine-failure' && api.posts.length === 0, JSON.stringify(result));
  }

  // ---- 上限・成功・途中変更
  {
    const atLimit = run({ run_attempt: MAX_RUN_ATTEMPTS });
    const api = fakeApi({ currentRun: atLimit });
    const result = await invoke(api, atLimit);
    t.ok('run_attempt が上限に達したら止める', result.outcome === 'skipped' && result.reason === 'attempt-limit' && api.posts.length === 0, JSON.stringify(result));
  }
  {
    const success = run({ conclusion: 'success' });
    const api = fakeApi({ currentRun: success });
    const result = await invoke(api, success);
    t.ok('成功した run では API を読みに行かず何もしない',
      result.outcome === 'skipped'
      && result.reason === 'conclusion:success'
      && api.posts.length === 0
      && !api.calls.some(([, p]) => p.includes('/actions/runs/')),
      JSON.stringify({ result, calls: api.calls }));
  }
  {
    const arm = job();
    const rerunStarted = run({ run_attempt: 2, status: 'in_progress', conclusion: null });
    const api = fakeApi({ beforePostRun: rerunStarted, jobs: [arm], annotations: new Map([[arm.id, [capacityAnnotation()]]]) });
    const result = await invoke(api);
    t.ok('POST の直前に別のやり直しが始まっていれば二重に走らせない', result.outcome === 'skipped' && result.reason === 'run-changed-before-rerun' && api.posts.length === 0, JSON.stringify(result));
  }

  // ---- workflow_dispatch で渡された run の読み込み（bot の dispatch の run は workflow_run を起こさない）
  {
    const sleeps = [];
    const sleep = async (ms) => { sleeps.push(ms); };
    const reads = [];
    const make = (sequence) => async (apiPath) => {
      reads.push(apiPath);
      return sequence[Math.min(reads.length - 1, sequence.length - 1)];
    };
    const running = run({ status: 'in_progress', conclusion: null });
    const done = run();
    const loaded = await loadDispatchedRun({ get: make([running, running, done]), repo: REPO, runId: String(RUN_ID), runAttempt: '1', sleep, intervalMs: 10, timeoutMs: 1000 });
    t.ok('run が終わるまで待ってから、終わった run を返す',
      loaded.run === done && sleeps.length === 2 && reads.every((p) => p === `/repos/${REPO}/actions/runs/${RUN_ID}`),
      JSON.stringify({ sleeps, reads }));
    reads.length = 0;
    const moved = await loadDispatchedRun({ get: make([run({ run_attempt: 2 })]), repo: REPO, runId: String(RUN_ID), runAttempt: '1', sleep, intervalMs: 10, timeoutMs: 1000 });
    t.ok('dispatch した attempt から進んでいれば判定しない', moved.run === null && moved.reason === 'run-attempt-changed', JSON.stringify(moved));
    reads.length = 0;
    const stuck = await loadDispatchedRun({ get: make([running]), repo: REPO, runId: String(RUN_ID), runAttempt: '1', sleep, intervalMs: 10, timeoutMs: 30 });
    t.ok('終わらない run は待ち切って諦める（無限に待たない）', stuck.run === null && stuck.reason === 'run-not-completed', JSON.stringify(stuck));
    reads.length = 0;
    const bad = await loadDispatchedRun({ get: make([done]), repo: REPO, runId: '12; rm -rf', runAttempt: '1', sleep });
    const missing = await loadDispatchedRun({ get: async () => null, repo: REPO, runId: String(RUN_ID), runAttempt: '1', sleep });
    t.ok('run_id・run_attempt が数字でなければ API を読まず、run が無ければ判定しない',
      bad.reason === 'dispatch-input' && reads.length === 0 && missing.reason === 'run-not-found', JSON.stringify({ bad, missing }));
    // 読んだ run は、そのまま既存の判定（実行機不足だけをやり直す・上限）に渡せる
    const arm = job();
    const api = fakeApi({ jobs: [arm], annotations: new Map([[arm.id, [capacityAnnotation()]]]) });
    const target = (await loadDispatchedRun({ get: async () => done, repo: REPO, runId: String(RUN_ID), runAttempt: '1', sleep })).run;
    const result = await invoke(api, target);
    t.ok('dispatch で読んだ run でも、実行機不足だけなら失敗した job をやり直す', result.outcome === 'rerun' && api.posts.length === 1, JSON.stringify(result));
  }

  // ---- workflow の形: completed・既定ブランチ・最小権限
  {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'evaluation-release-retry.yml'), 'utf8');
    const wf = parse(text);
    t.ok('Evaluation release の completed を受ける（branch で絞らずタグの run も対象）。bot の dispatch の run 向けに workflow_dispatch（run_id・run_attempt）も受ける',
      Object.keys(wf.on).sort().join(',') === 'workflow_dispatch,workflow_run'
      && wf.on.workflow_dispatch.inputs?.run_id?.required === true
      && wf.on.workflow_dispatch.inputs?.run_attempt?.required === true
      && JSON.stringify(wf.on.workflow_run.workflows) === JSON.stringify(['Evaluation release'])
      && JSON.stringify(wf.on.workflow_run.types) === JSON.stringify(['completed'])
      && wf.on.workflow_run.branches === undefined,
      JSON.stringify(wf.on));
    const jobId = 'retry-runner-capacity';
    t.ok('workflow 全体は read だけ、job だけ actions: write と checks: read を持つ',
      wf.permissions?.contents === 'read' && wf.permissions?.actions === undefined
      && wf.jobs[jobId].permissions?.actions === 'write'
      && wf.jobs[jobId].permissions?.checks === 'read'
      && wf.jobs[jobId].permissions?.contents === 'read'
      && Object.keys(wf.jobs[jobId].permissions ?? {}).sort().join(',') === 'actions,checks,contents',
      JSON.stringify({ top: wf.permissions, job: wf.jobs[jobId].permissions }));
    t.ok('同じ Evaluation release run の判定は重ねず、古い方も止めない',
      wf.concurrency?.group === 'evaluation-release-retry-${{ github.event.workflow_run.id || inputs.run_id }}' && wf.concurrency?.['cancel-in-progress'] === false,
      JSON.stringify(wf.concurrency));
    const uses = wf.jobs[jobId].steps.filter((s) => s.uses).map((s) => s.uses);
    t.ok('使う action は commit の SHA で固定', uses.length > 0 && uses.every((u) => /@[0-9a-f]{40}$/.test(u)), JSON.stringify(uses));
    const checkout = wf.jobs[jobId].steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    t.ok('既定ブランチの信頼したコードだけを読み、資格情報を残さない',
      checkout?.with?.ref === '${{ github.event.repository.default_branch }}' && checkout?.with?.['persist-credentials'] === false,
      JSON.stringify(checkout));
    const step = wf.jobs[jobId].steps.find((s) => s.run === 'node scripts/retry-runner-capacity.mjs');
    const rearmStep = wf.jobs[jobId].steps.find((s) => typeof s.run === 'string' && s.run.includes('evaluation-release-gate.yml'));
    t.ok('起こした run の payload（または dispatch の run_id・run_attempt）と github.token だけを渡す',
      step?.id === 'retry'
      && step?.env?.WORKFLOW_RUN_JSON === "${{ github.event_name == 'workflow_run' && toJSON(github.event.workflow_run) || '' }}"
      && step?.env?.RETRY_RUN_ID === '${{ inputs.run_id }}'
      && step?.env?.RETRY_RUN_ATTEMPT === '${{ inputs.run_attempt }}'
      && step?.env?.GH_TOKEN === '${{ github.token }}' && !('secrets' in (wf.jobs[jobId] ?? {})),
      JSON.stringify(step?.env));
    t.ok('bot の自動先行版をやり直さずに終えるときは、PLEIAD_AUTO_BETA が off でなければ Evaluation release gate を起こし直す',
      rearmStep?.if === "steps.retry.outputs.rearm_gate == 'true' && vars.PLEIAD_AUTO_BETA != 'off'"
      && rearmStep?.env?.GH_TOKEN === '${{ github.token }}'
      && rearmStep?.run === 'gh workflow run evaluation-release-gate.yml --repo "$GITHUB_REPOSITORY" --ref main',
      JSON.stringify(rearmStep));
    t.ok('workflow_dispatch でも job が走る（workflow_run の conclusion の条件は workflow_run のときだけ）',
      String(wf.jobs[jobId].if).includes("github.event_name == 'workflow_dispatch'")
      && String(wf.jobs[jobId].if).includes("github.event.workflow_run.conclusion == 'failure'")
      && String(wf.jobs[jobId].if).includes("github.event.workflow_run.conclusion == 'cancelled'"),
      String(wf.jobs[jobId].if));
    // github-actions[bot] の dispatch で始まった run は workflow_run を起こさない。Evaluation release の最後の job が、代わりに retry を dispatch で起こす。
    // mac の片方の取り消しが一覧に現れなくても、公開が見送られれば検査する。
    for (const file of ['evaluation-release.yml']) {
      const source = parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8'));
      const retry = source.jobs?.retry;
      const others = Object.keys(source.jobs).filter((id) => !['retry', 'rearm', 'arm64', 'preview-smoke'].includes(id));
      const step = retry?.steps?.find((s) => typeof s.run === 'string' && s.run.includes('evaluation-release-retry.yml'));
      t.ok(`${file}: 最後の retry job が、全本編 job を待ち、cancelled の job だけのときも always() で起動して retry を run_id・run_attempt 付きで dispatch する`,
        retry
        && others.every((id) => retry.needs.includes(id))
        && retry.needs.length === others.length
        && String(retry.if).includes('always()')
        && !String(retry.if).includes('!cancelled()')
        && String(retry.if).includes("github.event_name == 'workflow_dispatch'")
        && String(retry.if).includes("github.actor == 'github-actions[bot]'")
        && String(retry.if).includes("&& (needs.publish.result != 'success' || contains(needs.*.result, 'failure')")
        && String(retry.if).includes("contains(needs.*.result, 'cancelled')")
        && step?.run.includes('gh workflow run evaluation-release-retry.yml')
        && step.run.includes('--ref main')
        && step.run.includes('run_id=$GITHUB_RUN_ID')
        && step.run.includes('run_attempt=$GITHUB_RUN_ATTEMPT')
        && retry.permissions?.actions === 'write' && retry.permissions?.contents === 'read',
        JSON.stringify({ needs: retry?.needs, if: retry?.if, run: step?.run }));
    }
    // コメントは見ず、parse した job と step の if・environment・env の式だけを見る。
    const release = parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'evaluation-release.yml'), 'utf8'));
    const expressions = [];
    for (const [id, j] of Object.entries(release.jobs ?? {})) {
      for (const [key, value] of [['if', j.if], ['environment', j.environment], ['env', j.env]]) {
        if (value !== undefined) expressions.push([`${id}.${key}`, JSON.stringify(value)]);
      }
      for (const [index, s] of (j.steps ?? []).entries()) {
        for (const [key, value] of [['if', s.if], ['env', s.env]]) {
          if (value !== undefined) expressions.push([`${id}.steps[${index}].${key}`, JSON.stringify(value)]);
        }
      }
    }
    t.ok('配布 workflow の if・environment・env は triggering_actor に依存しない（やり直しでも権限は最初の actor）',
      expressions.length > 0 && expressions.every(([, text]) => !text.includes('triggering_actor')),
      JSON.stringify(expressions.filter(([, text]) => text.includes('triggering_actor')).map(([where]) => where)));
    t.ok('plan の if は github.actor で認可する（再実行しても最初に起こした人のまま）',
      typeof release.jobs.plan?.if === 'string' && release.jobs.plan.if.includes('github.actor'),
      String(release.jobs.plan?.if));
  }

  // ---- API の小さな部品
  {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push([url, init.method, init.headers.Authorization]);
      if (init.method === 'POST') return { ok: true, status: 201, text: async () => '' };
      if (url.includes('/missing')) return { ok: false, status: 404, text: async () => '{"message":"missing"}' };
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    };
    const api = githubActionsApi({ token: 'secret-token', apiUrl: 'https://api.invalid', fetchImpl, timeoutMs: 1000 });
    t.ok('GET の 404 は null、POST の 201 は accepted',
      (await api.get('/missing')) === null && (await api.post(`/repos/${REPO}/actions/runs/${RUN_ID}/rerun-failed-jobs`)).accepted === true);
    t.ok('Authorization にはトークンを付けるが、URL には入れない',
      seen.every(([, , authorization]) => authorization === 'Bearer secret-token') && seen.every(([url]) => !url.includes('secret-token')),
      JSON.stringify(seen.map(([url, method]) => [url, method])));
  }
}
