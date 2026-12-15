import { releaseCommitParent } from '../../scripts/release-files.mjs';
// タグのリリースが main の CI の結果を使う判定（scripts/release-ci-gate.mjs、docs/release-ci-reuse.md）。
// GitHub は呼ばない。run・jobs は API の形の fixture（2026-10-04 の run 37186441550 の形）で与え、CLI は手元の HTTP サーバーへ向ける。
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate, readState, waitForCi, waitForCommitCi, resolveTagCommit, gateTarget, githubRequest, parseArgs, parseDuration, oneLine, REQUIRED_JOBS, SKIPPED_ON_PUSH, WORKFLOW_PATH, MERGE_QUEUE_BRANCH_PREFIX } from '../../scripts/release-ci-gate.mjs';

export const name = 'release-ci-gate';
export const title = 'リリースは同じ commit の main の CI の完全な成功だけを使い、赤なら公開しない・揃わなければ全部回す';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = 'tekalu1/pleiad';
const SHA = '057e676f72f977c5019e827629d38f64fa58aaf1';
const OTHER = 'd0dbf70fae3bd6434b517a748421b7f8f91f72fb';
const WORKFLOW = { id: 364722610, name: 'test', path: WORKFLOW_PATH, state: 'active' };

function run(over = {}) {
  return { id: 37186441550, name: 'test', path: WORKFLOW_PATH, workflow_id: WORKFLOW.id, head_sha: SHA, head_branch: `${MERGE_QUEUE_BRANCH_PREFIX}pr-123-${SHA}`, event: 'merge_group',
    status: 'completed', conclusion: 'success', run_attempt: 2, html_url: 'https://github.com/tekalu1/pleiad/actions/runs/37186441550',
    repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...over };
}
const queueRun = (over = {}) => run({ id: 37186441551, event: 'merge_group', head_branch: `${MERGE_QUEUE_BRANCH_PREFIX}pr-123-${SHA}`, ...over });
// test.yml が merge_group で回すジョブの形（shard に分けた test と safe-storage。実物は test.yml）。ci-gate が必須とするのは test-summary だけで、ほかは「必須でないジョブ」として見る
const PUSH_JOBS = ['decision-ledger', 'test (ubuntu-latest, 22.16, 1/2)', 'test (windows-latest, 22.16, 1/6)', 'safe-storage (linux-no-keyring)', 'ui'];
function jobs(r = run(), over = {}) {
  const names = [...REQUIRED_JOBS, ...PUSH_JOBS, ...SKIPPED_ON_PUSH];
  return names.map((name, i) => ({ id: 111391832999 + i, run_id: r.id, run_attempt: r.run_attempt, head_sha: r.head_sha, name, status: 'completed',
    conclusion: SKIPPED_ON_PUSH.includes(name) ? 'skipped' : 'success', ...(over[name] ?? {}) }));
}
const state = (runs, jobsByRun = Object.fromEntries(runs.map(r => [r.id, jobs(r)]))) => ({ repo: REPO, sha: SHA, workflow: WORKFLOW, runs, jobsByRun });

// CLI のログ（::error:: の行を含む）をそのまま詳細に出すと、test.yml の中で本物の注記になる。詳細は JSON.stringify で 1 行にする
export default async function (t) {
  // ===== 1 回分の判定（evaluate）=====
  {
    const ok = evaluate(state([run()]));
    t.ok('揃った成功（最新の attempt で必須の test-summary と、ほかのジョブが success）は reuse', ok.verdict === 'reuse' && ok.run.id === 37186441550, JSON.stringify(ok));

    const wrongSha = evaluate(state([run({ head_sha: OTHER })]));
    t.ok('別の commit の成功は使わない（no-run で fallback）', wrongSha.verdict === 'fallback' && wrongSha.reason === 'no-run' && wrongSha.notes.some(n => n.includes('(sha)')), JSON.stringify(wrongSha));

    const wrongWorkflowId = evaluate(state([run({ workflow_id: 1 })]));
    t.ok('別の workflow（id 違い）の成功は使わない', wrongWorkflowId.verdict === 'fallback' && wrongWorkflowId.notes.some(n => n.includes('(workflow-id)')), JSON.stringify(wrongWorkflowId));
    const wrongPath = evaluate(state([run({ path: '.github/workflows/desktop.yml' })]));
    t.ok('別の workflow（path 違い）の成功は使わない', wrongPath.verdict === 'fallback' && wrongPath.notes.some(n => n.includes('(path)')));
    const renamed = evaluate({ ...state([run()]), workflow: { ...WORKFLOW, path: '.github/workflows/ci.yml' } });
    t.ok('test.yml の名前が変わった workflow は使わない', renamed.verdict === 'fallback' && renamed.reason.startsWith('workflow-path'));
    t.ok('止めた workflow（disabled）は使わない', evaluate({ ...state([run()]), workflow: { ...WORKFLOW, state: 'disabled_manually' } }).verdict === 'fallback');
    t.ok('test.yml が見つからなければ fallback', evaluate({ ...state([]), workflow: null }).reason === 'workflow-missing');
    t.ok('PR・手動の起動は使わない（merge_group だけ）', evaluate(state([run({ event: 'pull_request' })])).verdict === 'fallback' && evaluate(state([run({ event: 'workflow_dispatch' })])).verdict === 'fallback');
    t.ok('main 以外の枝は使わない', evaluate(state([run({ head_branch: 'feat/x' })])).verdict === 'fallback');
    t.ok('main の push の成功は使わない', evaluate(state([run({ event: 'push', head_branch: 'main' })])).reason === 'no-run');
    const queueAccepted = evaluate(state([queueRun()]));
    t.ok('merge queue: gh-readonly-queue/main/… の merge_group の成功は reuse', queueAccepted.verdict === 'reuse' && queueAccepted.run.event === 'merge_group', JSON.stringify(queueAccepted));
    t.ok('merge queue: 別の base の仮ブランチ・main ではない merge_group・push に見せた仮ブランチは使わない',
      evaluate(state([queueRun({ head_branch: 'gh-readonly-queue/develop/pr-123-x' })])).verdict === 'fallback'
      && evaluate(state([queueRun({ head_branch: 'main' })])).verdict === 'fallback'
      && evaluate(state([run({ event: 'push', head_branch: `${MERGE_QUEUE_BRANCH_PREFIX}pr-123-x` })])).verdict === 'fallback');
    const queueRed = evaluate(state([run(), queueRun({ conclusion: 'failure' })]));
    t.ok('merge queue: 同じ commit に別の成功と queue の赤があれば公開しない', queueRed.verdict === 'fail', JSON.stringify(queueRed));
    // α（統合ブランチの commit）: 同じ commit の、同じタグ（alpha-v…）の push の run だけを、β と同じ規則で使う
    const TAG = 'alpha-v1.2.5-alpha.1';
    const alphaState = runs => ({ ...state(runs), branch: TAG });
    const alphaOk = evaluate(alphaState([run({ event: 'push', head_branch: TAG })]));
    t.ok('α: 同じタグの push の run が、揃った成功なら reuse', alphaOk.verdict === 'reuse', JSON.stringify(alphaOk));
    const alphaMain = evaluate(alphaState([run({ event: 'push', head_branch: 'main' })]));
    t.ok('α: main の run は使わない（head_branch がタグと違う）', alphaMain.verdict === 'fallback' && alphaMain.reason === 'no-run' && alphaMain.notes.some(n => n.includes('(branch)')), JSON.stringify(alphaMain));
    const alphaOtherTag = evaluate(alphaState([run({ event: 'push', head_branch: 'alpha-v1.2.5-alpha.2' })]));
    t.ok('α: 別のタグの run は、同じ commit でも使わない', alphaOtherTag.verdict === 'fallback' && alphaOtherTag.notes.some(n => n.includes('(branch)')), JSON.stringify(alphaOtherTag));
    t.ok('α: 統合ブランチ・PR・手動・fork の run は使わない', ['integ/x', 'feat/x'].every(b => evaluate(alphaState([run({ event: 'push', head_branch: b })])).verdict === 'fallback')
      && evaluate(alphaState([run({ head_branch: TAG, event: 'pull_request' })])).verdict === 'fallback'
      && evaluate(alphaState([run({ head_branch: TAG, event: 'workflow_dispatch' })])).verdict === 'fallback'
      && evaluate(alphaState([run({ event: 'push', head_branch: TAG, head_repository: { full_name: 'someone/pleiad' } })])).verdict === 'fallback');
    t.ok('α: 別の commit・別の workflow・test-summary の欠けた run も使わない（β と同じ）', evaluate(alphaState([run({ event: 'push', head_branch: TAG, head_sha: OTHER })])).verdict === 'fallback'
      && evaluate(alphaState([run({ event: 'push', head_branch: TAG, workflow_id: 1 })])).verdict === 'fallback'
      && evaluate({ ...alphaState([run({ event: 'push', head_branch: TAG })]), jobsByRun: { 37186441550: jobs(run()).filter(j => j.name !== 'test-summary') } }).verdict === 'fallback');
    t.ok('α: タグの run が赤なら fail（β と同じ。公開しない）', evaluate(alphaState([run({ event: 'push', head_branch: TAG, conclusion: 'failure' })])).verdict === 'fail');
    t.ok('α: タグの run が無ければ fallback（no-run。release の中で全部のテストを回す）', evaluate(alphaState([])).reason === 'no-run');
    t.ok('別のリポジトリ（fork）の run は使わない', evaluate(state([run({ head_repository: { full_name: 'someone/pleiad' } })])).verdict === 'fallback');

    const missing = evaluate(state([]));
    t.ok('同じ commit の run が無ければ fallback（no-run）', missing.verdict === 'fallback' && missing.reason === 'no-run');

    const r = run();
    const partial = evaluate(state([r], { [r.id]: jobs(r).filter(j => j.name !== 'test-summary') }));
    t.ok('必須の test-summary が無い成功は使わない（job-missing。shard が全部 success でも使わない）', partial.verdict === 'fallback' && partial.reason === 'job-missing:test-summary', JSON.stringify(partial));
    const skipped = evaluate(state([r], { [r.id]: jobs(r, { 'test-summary': { conclusion: 'skipped' } }) }));
    t.ok('必須の test-summary が skipped の成功は使わない（落ちた・取り消された shard があると走らない）', skipped.verdict === 'fallback' && skipped.reason === 'job-skipped:test-summary');
    const neutral = evaluate(state([r], { [r.id]: jobs(r, { 'test-summary': { conclusion: 'neutral' } }) }));
    t.ok('必須のジョブが neutral でも使わない', neutral.verdict === 'fallback');
    const empty = evaluate(state([r], { [r.id]: [] }));
    t.ok('jobs が空なら、run が success でも使わない（workflow の総合 success だけでは使わない）', empty.verdict === 'fallback' && empty.reason.startsWith('job-missing'));
    const noJobs = evaluate(state([r], {}));
    t.ok('jobs を読めなかった完了済みの run は使わない', noJobs.verdict === 'fallback' && noJobs.reason === 'jobs-missing');
    const dup = evaluate(state([r], { [r.id]: [...jobs(r), { ...jobs(r)[0], id: 1 }] }));
    t.ok('同じ名前の必須のジョブが 2 つあれば使わない（曖昧）', dup.verdict === 'fallback' && dup.reason.startsWith('job-duplicated'));
    const runNotSuccess = evaluate(state([run({ conclusion: 'neutral' })]));
    t.ok('ジョブが全部 success でも run の結論が success でなければ使わない', runNotSuccess.verdict === 'fallback' && runNotSuccess.reason === 'run-neutral');

    // 最新の attempt
    const rerun = run({ run_attempt: 2 });
    const staleJobs = jobs({ ...rerun, run_attempt: 1 });
    t.ok('古い attempt の jobs が混ざっていれば使わない', evaluate(state([rerun], { [rerun.id]: staleJobs })).reason.startsWith('job-mismatch'));
    const otherShaJobs = jobs({ ...rerun, head_sha: OTHER });
    t.ok('別の commit の jobs は使わない', evaluate(state([rerun], { [rerun.id]: otherShaJobs })).reason.startsWith('job-mismatch'));
    const latestFailed = run({ run_attempt: 2, conclusion: 'failure' });
    const lf = evaluate(state([latestFailed], { [latestFailed.id]: jobs(latestFailed, { 'test (windows-latest, 22.16, 1/6)': { conclusion: 'failure' }, 'test-summary': { conclusion: 'skipped' } }) }));
    t.ok('最新の attempt が failure なら fail（attempt 1 が成功していても公開しない）', lf.verdict === 'fail' && lf.reason === 'run-failure', JSON.stringify(lf));

    // 赤
    const jobFailed = evaluate(state([run({ conclusion: null, status: 'in_progress' })], { [r.id]: jobs(run({ conclusion: null, status: 'in_progress' }), { 'test (ubuntu-latest, 22.16, 1/2)': { conclusion: 'failure' }, 'test (windows-latest, 22.16, 1/6)': { status: 'in_progress', conclusion: null } }) }));
    t.ok('走っている途中でも、終わった shard が failure なら待たずに fail', jobFailed.verdict === 'fail' && jobFailed.reason === 'job-failure:test (ubuntu-latest, 22.16, 1/2)', JSON.stringify(jobFailed));
    t.ok('timed_out は fail', evaluate(state([r], { [r.id]: jobs(r, { 'test (windows-latest, 22.16, 1/6)': { conclusion: 'timed_out' } }) })).verdict === 'fail');
    t.ok('action_required は fail', evaluate(state([run({ conclusion: 'action_required' })])).verdict === 'fail');
    t.ok('startup_failure は fail', evaluate(state([run({ conclusion: 'startup_failure', status: 'completed' })])).verdict === 'fail');
    t.ok('必須でないジョブの failure も fail（main が赤い）', evaluate(state([r], { [r.id]: jobs(r, { 'safe-storage-macos': { conclusion: 'failure' } }) })).verdict === 'fail');
    const two = evaluate(state([run(), run({ id: 2, conclusion: 'failure', html_url: 'x' })]));
    t.ok('同じ commit の run が 2 つあり、片方が赤なら成功があっても fail', two.verdict === 'fail', JSON.stringify(two));

    // 取り消し・未完了
    const cancelled = evaluate(state([run({ conclusion: 'cancelled' })], { [r.id]: jobs(r, { 'test (ubuntu-latest, 22.16, 1/2)': { conclusion: 'cancelled' } }) }));
    t.ok('cancelled（次の push に取り消された）は fallback', cancelled.verdict === 'fallback', JSON.stringify(cancelled));
    const queued = run({ status: 'queued', conclusion: null });
    t.ok('queued は pending', evaluate(state([queued], {})).verdict === 'pending');
    const progress = run({ status: 'in_progress', conclusion: null });
    t.ok('in_progress は pending（成功したジョブがあっても使わない）', evaluate(state([progress], { [progress.id]: jobs(progress, { 'test (windows-latest, 22.16, 1/6)': { status: 'in_progress', conclusion: null } }) })).verdict === 'pending');
    const done = run();
    const other = run({ id: 37186441599, status: 'in_progress', conclusion: null });
    const both = evaluate(state([done, other], { [done.id]: jobs(done), [other.id]: jobs(other, { 'test (windows-latest, 22.16, 1/6)': { status: 'in_progress', conclusion: null } }) }));
    t.ok('揃った成功と、別の id の走っている run が並べば、待つ', both.verdict === 'pending' && both.run.id === other.id, JSON.stringify(both.notes));

    // 必須でないジョブ: merge_group と push で飛ばすと決めたものの skipped と success だけを許す
    t.ok('merge_group と push で飛ばすジョブ（safe-storage-macos）の skipped は reuse を妨げない', evaluate(state([r])).verdict === 'reuse');
    const extra = (conclusion, name = 'test (windows-latest, 24)') => evaluate(state([r], { [r.id]: [...jobs(r), { ...jobs(r)[0], id: 9, name, conclusion }] }));
    t.ok('test.yml に足したジョブが success なら reuse を妨げない', extra('success').verdict === 'reuse');
    for (const conclusion of ['cancelled', 'skipped', 'neutral', null]) {
      const x = extra(conclusion);
      t.ok(`test.yml に足した必須でないジョブが ${conclusion} なら reuse にしない`, x.verdict === 'fallback' && x.reason === `job-${conclusion}:test (windows-latest, 24)`, x.reason);
    }
    t.ok('merge_group と push で飛ばすジョブでも cancelled なら reuse にしない', extra('cancelled', 'safe-storage-macos').verdict === 'fallback');
  }

  // ===== 期限つきの待ち（waitForCi）=====
  {
    const clock = () => { let now = 0; return { now: () => now, sleep: async ms => { now += ms; } }; };
    const seq = list => { let i = 0; return async () => { const x = list[Math.min(i++, list.length - 1)]; if (x instanceof Error) throw x; return x; }; };
    const pending = state([run({ status: 'in_progress', conclusion: null })], {});
    const failed = state([run({ conclusion: 'failure' })]);
    const same = async r => r;

    let c = clock();
    const done = await waitForCi({ read: seq([pending, pending, state([run()])]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('終わるまで待ち、揃った成功になれば reuse', done.verdict === 'reuse' && c.now() === 60_000, `${done.verdict} ${c.now()}`);
    c = clock();
    const red = await waitForCi({ read: seq([pending, failed]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('待つ間に赤くなれば fail', red.verdict === 'fail');
    c = clock();
    const late = await waitForCi({ read: seq([pending]), confirm: same, deadlineMs: 120_000, intervalMs: 30_000, ...c });
    t.ok('期限までに終わらなければ fallback（pending-deadline）。reuse にはしない', late.verdict === 'fallback' && late.reason.startsWith('pending-deadline') && c.now() <= 120_000, `${late.reason} ${c.now()}`);
    c = clock();
    const appears = await waitForCi({ read: seq([state([]), state([]), state([run()])]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, missingGraceMs: 300_000, ...c });
    t.ok('始めの猶予の間は run が無いのも待ち、現れた成功を使う（α のタグを送ったとき）', appears.verdict === 'reuse' && c.now() === 60_000, `${appears.verdict} ${c.now()}`);
    c = clock();
    const never = await waitForCi({ read: seq([state([])]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, missingGraceMs: 300_000, ...c });
    t.ok('猶予を過ぎても run が無ければ fallback（no-run）', never.verdict === 'fallback' && never.reason === 'no-run' && c.now() >= 300_000 && c.now() < 600_000, `${never.reason} ${c.now()}`);
    c = clock();
    const errors = await waitForCi({ read: seq([new Error('GET x returned 502')]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('API の失敗が続けば fallback（api-error）。テストを省く方へは倒さない', errors.verdict === 'fallback' && errors.reason === 'api-error');
    c = clock();
    const blip = await waitForCi({ read: seq([new Error('GET x returned 502'), state([run()])]), confirm: same, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('一時の API の失敗の後に読めれば、その結果を使う', blip.verdict === 'reuse');
    c = clock();
    const errLate = await waitForCi({ read: seq([new Error('GET x returned 502')]), confirm: same, deadlineMs: 0, intervalMs: 30_000, ...c });
    t.ok('期限の時点で API が失敗していても fallback（api-error）', errLate.verdict === 'fallback' && errLate.reason === 'api-error', errLate.reason);

    // jobs を読んだ後に再実行が始まる（TOCTOU）: reuse の直前に run を読み直し、attempt が変わっていれば待ちに戻る
    const rerunning = r => ({ ...r, run_attempt: r.run_attempt + 1, status: 'in_progress', conclusion: null });
    c = clock();
    const confirms = [];
    const raced = await waitForCi({ read: seq([state([run()]), state([run({ run_attempt: 3, conclusion: 'failure' })])]), confirm: async r => { confirms.push(r.run_attempt); return rerunning(r); }, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('TOCTOU: 読み直した run の attempt が進んでいれば reuse にせず、新しい attempt が赤なら fail', raced.verdict === 'fail' && confirms.join() === '2' && c.now() === 30_000, `${raced.verdict} ${raced.reason} ${c.now()}`);
    c = clock();
    const racedOk = await waitForCi({ read: seq([state([run()]), state([run({ run_attempt: 3 })])]), confirm: async r => (r.run_attempt === 2 ? rerunning(r) : r), deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('TOCTOU: 新しい attempt が揃った成功になれば、その attempt で reuse', racedOk.verdict === 'reuse' && racedOk.run.run_attempt === 3, `${racedOk.verdict} ${racedOk.run?.run_attempt}`);
    c = clock();
    const racedLate = await waitForCi({ read: seq([state([run()])]), confirm: async r => rerunning(r), deadlineMs: 60_000, intervalMs: 30_000, ...c });
    t.ok('TOCTOU: 期限まで変わり続ければ fallback（pending-deadline:run-changed）', racedLate.verdict === 'fallback' && racedLate.reason.startsWith('pending-deadline:run-changed') && racedLate.notes.some(n => n.includes('changed after the jobs were read')), racedLate.reason);
    c = clock();
    const gone = await waitForCi({ read: seq([state([run()])]), confirm: async () => null, deadlineMs: 0, intervalMs: 30_000, ...c });
    t.ok('TOCTOU: 読み直しで run が見つからなければ reuse にしない', gone.verdict === 'fallback' && gone.reason.includes('run-changed'), gone.reason);
    for (const conclusion of ['failure', 'timed_out', 'action_required', 'startup_failure']) {
      c = clock();
      const confirmedRed = await waitForCi({ read: seq([state([run()])]), confirm: async r => ({ ...r, run_attempt: 3, conclusion }), deadlineMs: 0, intervalMs: 30_000, ...c });
      t.ok(`TOCTOU: 再照合で ${conclusion} を確認したら期限切れでも公開を止める`, confirmedRed.verdict === 'fail' && confirmedRed.run.run_attempt === 3 && c.now() === 0, confirmedRed.reason);
    }
    for (const latest of [{ workflow_id: 1 }, { path: '.github/workflows/other.yml' }, { event: 'workflow_dispatch' }, { head_branch: 'other' }, { repository: { full_name: 'other/repo' } }]) {
      c = clock();
      const wrongIdentity = await waitForCi({ read: seq([state([run()])]), confirm: async r => ({ ...r, ...latest }), deadlineMs: 0, intervalMs: 30_000, ...c });
      t.ok('TOCTOU: 再照合の workflow・イベント・ブランチ・リポジトリも一致が必要', wrongIdentity.verdict === 'fallback', JSON.stringify(latest));
    }
    for (const [label, latest] of [['結論が success でない', { conclusion: 'failure' }], ['別の commit', { head_sha: OTHER }], ['完了していない', { status: 'in_progress' }]]) {
      c = clock();
      const x = await waitForCi({ read: seq([state([run()])]), confirm: async r => ({ ...r, ...latest }), deadlineMs: 0, intervalMs: 30_000, ...c });
      t.ok(`TOCTOU: 読み直した run が${label}なら reuse にしない`, x.verdict !== 'reuse', x.reason);
    }
    c = clock();
    const confirmFails = await waitForCi({ read: seq([state([run()])]), confirm: async () => { throw new Error('GET x timed out after 20000 ms'); }, deadlineMs: 600_000, intervalMs: 30_000, ...c });
    t.ok('TOCTOU: 読み直しの API が失敗し続ければ fallback（api-error）', confirmFails.verdict === 'fallback' && confirmFails.reason === 'api-error');

    // 直接呼ぶときも時間の値を検める（NaN・Infinity・負、間隔 0 の空回り）。期限 0 は許す
    const base = { read: seq([state([run()])]), confirm: same, deadlineMs: 1000, intervalMs: 1000 };
    const bad = [{ deadlineMs: NaN }, { deadlineMs: Infinity }, { deadlineMs: -1 }, { intervalMs: 0 }, { intervalMs: NaN }, { intervalMs: Infinity }, { intervalMs: -5 },
      { missingGraceMs: -1 }, { missingGraceMs: Infinity }, { deadlineMs: '1000' }, { maxErrors: 0 }, { confirm: undefined }];
    let rejected = 0;
    for (const over of bad) { try { await waitForCi({ ...base, ...over }); } catch { rejected += 1; } }
    t.ok('waitForCi: NaN・Infinity・負・文字列の時間、間隔 0、maxErrors 0、confirm 無しは例外', rejected === bad.length, `${rejected} / ${bad.length}`);
    t.ok('waitForCi: 期限 0 は許す', (await waitForCi({ ...base, deadlineMs: 0 })).verdict === 'reuse');
  }

  // ===== CLI の引数 =====
  {
    t.ok('parseArgs: 知っている引数を読む', JSON.stringify(parseArgs(['--tag', 'v1.0.0', '--wait-minutes', '3'])) === JSON.stringify({ tag: 'v1.0.0', 'wait-minutes': '3' }));
    const throws = fn => { try { fn(); return false; } catch { return true; } };
    t.ok('parseArgs: 知らない引数（綴りの間違い）は拒む', throws(() => parseArgs(['--wait-minute', '3'])) && throws(() => parseArgs(['tag', 'v1.0.0'])));
    t.ok('parseArgs: 同じ引数の 2 回目は拒む', throws(() => parseArgs(['--wait-minutes', '3', '--wait-minutes', '4'])));
    t.ok('parseArgs: 値の無い引数は拒む', throws(() => parseArgs(['--tag'])) && throws(() => parseArgs(['--tag', '--repo', 'a/b'])));
    t.ok('parseArgs: __proto__ などの名前も拒む', throws(() => parseArgs(['--__proto__', 'x'])) && throws(() => parseArgs(['--constructor', 'x'])));
    t.ok('parseDuration: 10 進の 0 以上の数・既定値', parseDuration('w', '0', 40) === 0 && parseDuration('w', '1.5', 40) === 1.5 && parseDuration('w', undefined, 40) === 40);
    const badText = ['NaN', 'Infinity', '-1', '', ' 1', '1e3', '0x10', '1.', 'abc'];
    t.ok('parseDuration: NaN・Infinity・負・空・指数・16 進は拒む', badText.every(x => throws(() => parseDuration('w', x, 40))), badText.filter(x => !throws(() => parseDuration('w', x, 40))).join(','));
    t.ok('parseDuration: 間隔などの正の値に 0 は拒む', throws(() => parseDuration('i', '0', 30, { positive: true })) && throws(() => parseDuration('i', '0.0', 30, { positive: true })));
  }

  // ===== API の読み方（readState）=====
  {
    const calls = [];
    const r = run();
    const responses = {
      [`/repos/${REPO}/actions/workflows/test.yml`]: WORKFLOW,
      [`/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=merge_group&per_page=100`]: { total_count: 2, workflow_runs: [r, run({ id: 5, head_sha: OTHER })] },
      [`/repos/${REPO}/actions/runs/${r.id}/attempts/2/jobs?per_page=100`]: { total_count: jobs(r).length, jobs: jobs(r) },
    };
    const request = async p => { calls.push(p); return p in responses ? responses[p] : null; };
    const s = await readState({ request, repo: REPO, sha: SHA });
    t.ok('workflow を名前で引き、その id・commit・merge_group で run を絞る', calls[1] === `/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=merge_group&per_page=100`, calls.join(' '));
    t.ok('jobs は run の最新の attempt の番号で読む', calls.includes(`/repos/${REPO}/actions/runs/${r.id}/attempts/2/jobs?per_page=100`));
    t.ok('別の commit の run の jobs は読まない', !calls.some(p => p.includes('/runs/5/')));
    t.ok('読んだ状態の判定は reuse', evaluate(s).verdict === 'reuse');
    const queued = queueRun();
    const queueResponses = {
      [`/repos/${REPO}/actions/workflows/test.yml`]: WORKFLOW,
      [`/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=merge_group&per_page=100`]: { total_count: 1, workflow_runs: [queued] },
      [`/repos/${REPO}/actions/runs/${queued.id}/attempts/${queued.run_attempt}/jobs?per_page=100`]: { total_count: jobs(queued).length, jobs: jobs(queued) },
      [`/repos/${REPO}/actions/runs/${queued.id}`]: queued,
    };
    const result = await waitForCommitCi({
      request: async p => queueResponses[p] ?? null, repo: REPO, sha: SHA, deadlineMs: 0, intervalMs: 1,
    });
    t.ok('自動先行版の待ち判定は main の push が無くても同じ commit の merge_group の成功を使う', result.verdict === 'reuse' && result.run.id === queued.id, result.reason);
    // α は API の branch の絞り込みに頼らず（タグ名での絞り込みの動きに依存しない）、同じ commit の push の run を全部読んで、evaluate が head_branch を 1 件ずつ確かめる
    const alphaTag = 'alpha-v1.2.5-alpha.1';
    const alphaCalls = [];
    const alphaRun = run({ event: 'push', head_branch: alphaTag });
    const alphaResponses = {
      [`/repos/${REPO}/actions/workflows/test.yml`]: WORKFLOW,
      [`/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=push&per_page=100`]: { total_count: 2, workflow_runs: [alphaRun, run({ id: 6, event: 'push', head_branch: 'main' })] },
      [`/repos/${REPO}/actions/runs/${alphaRun.id}/attempts/2/jobs?per_page=100`]: { total_count: jobs(alphaRun).length, jobs: jobs(alphaRun) },
      [`/repos/${REPO}/actions/runs/6/attempts/2/jobs?per_page=100`]: { total_count: jobs(run({ id: 6 })).length, jobs: jobs(run({ id: 6 })) },
    };
    const alphaState = await readState({ request: async p => { alphaCalls.push(p); return p in alphaResponses ? alphaResponses[p] : null; }, repo: REPO, sha: SHA, ...gateTarget(alphaTag) });
    t.ok('α: workflow の run の一覧は commit・push で絞り、branch= を付けない', alphaCalls[1] === `/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=push&per_page=100`, alphaCalls.join(' '));
    const alphaResult = evaluate(alphaState);
    t.ok('α: 同じ commit に main の run もあっても、タグの run だけを選ぶ（main の run は branch で除く）', alphaResult.verdict === 'reuse' && alphaResult.run.id === alphaRun.id && alphaResult.notes.some(n => n.includes('run 6: ignored (branch)')), JSON.stringify(alphaResult));
    const nothing = await readState({ request: async () => null, repo: REPO, sha: SHA });
    t.ok('workflow が 404 なら workflow-missing', evaluate(nothing).reason === 'workflow-missing');
    // 失敗したジョブだけの再実行（run 37186441550 の形）: attempt 1 は Windows の shard が failure、attempt 2 は全部 run_attempt 2 で success
    const rerun = run({ run_attempt: 2 });
    const attempt1 = jobs({ ...rerun, run_attempt: 1 }, { 'test (windows-latest, 22.16, 1/6)': { conclusion: 'failure' }, 'test-summary': { conclusion: 'skipped' } });
    const rerunCalls = [];
    const rerunResponses = {
      [`/repos/${REPO}/actions/workflows/test.yml`]: WORKFLOW,
      [`/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=merge_group&per_page=100`]: { total_count: 1, workflow_runs: [rerun] },
      [`/repos/${REPO}/actions/runs/${rerun.id}/attempts/1/jobs?per_page=100`]: { total_count: attempt1.length, jobs: attempt1 },
      [`/repos/${REPO}/actions/runs/${rerun.id}/attempts/2/jobs?per_page=100`]: { total_count: jobs(rerun).length, jobs: jobs(rerun) },
    };
    const rerunState = await readState({ request: async p => { rerunCalls.push(p); return p in rerunResponses ? rerunResponses[p] : null; }, repo: REPO, sha: SHA });
    t.ok('再実行: attempt 1 の失敗は読まず、最新の attempt 2 の jobs だけで reuse', evaluate(rerunState).verdict === 'reuse' && !rerunCalls.some(p => p.includes('/attempts/1/')) && rerunCalls.some(p => p.includes('/attempts/2/')), rerunCalls.join(' '));
    const stillRed = { ...rerunResponses, [`/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs?head_sha=${SHA}&event=merge_group&per_page=100`]: { total_count: 1, workflow_runs: [run({ run_attempt: 1, conclusion: 'failure' })] } };
    const redState = await readState({ request: async p => (p in stillRed ? stillRed[p] : null), repo: REPO, sha: SHA });
    t.ok('再実行の前（最新が attempt 1 の失敗）なら fail', evaluate(redState).verdict === 'fail' && evaluate(redState).reason === 'run-failure');

    let threw = false;
    try { await readState({ request: async p => p.endsWith('test.yml') ? WORKFLOW : { total_count: 101, workflow_runs: [] }, repo: REPO, sha: SHA }); } catch { threw = true; }
    t.ok('1 ページに収まらない件数は例外（一部だけで判定しない）', threw);

    const seen = [];
    const fetchImpl = async (url, init) => { seen.push({ url, init }); return { status: 500, ok: false, json: async () => ({}) }; };
    let message = '';
    try { await githubRequest({ token: 'secret-value', fetchImpl })('/repos/a/b/actions/runs?head_sha=x'); } catch (err) { message = err.message; }
    t.ok('API の失敗の文にトークンと問い合わせの値を入れない', message === 'GET /repos/a/b/actions/runs returned 500', message);
    t.ok('トークンは Authorization の見出しでだけ渡す', seen[0].init.headers.Authorization === 'Bearer secret-value' && !seen[0].url.includes('secret-value'));

    const stuck = http.createServer((req, res) => {
      if (req.url.startsWith('/body')) { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"id":'); }
      // /headers は何も返さない
    });
    await new Promise(r => stuck.listen(0, '127.0.0.1', r));
    try {
      const request = githubRequest({ token: 'secret-value', apiUrl: `http://127.0.0.1:${stuck.address().port}`, timeoutMs: 200 });
      for (const kind of ['headers', 'body']) {
        const t0 = Date.now();
        let err = null;
        try { await request(`/${kind}?head_sha=x`); } catch (e) { err = e; }
        const ms = Date.now() - t0;
        t.ok(`githubRequest: ${kind === 'headers' ? '応答の見出しが来ない' : '本文が終わらない'}ときは timeoutMs で打ち切る`, err && /timed out after 200 ms/.test(err.message) && ms < 5000, `${err?.message} ${ms} ms`);
        t.ok(`githubRequest: 時間切れの文に問い合わせの値とトークンを入れない（${kind}）`, err && !err.message.includes('head_sha') && !err.message.includes('secret-value'));
      }
      let rejected = 0;
      for (const timeoutMs of [0, -1, NaN, Infinity]) { try { githubRequest({ token: 'x', timeoutMs }); } catch { rejected += 1; } }
      t.ok('githubRequest: 0・負・NaN・Infinity の timeoutMs は例外', rejected === 4, rejected);
    } finally {
      stuck.closeAllConnections();
      stuck.close();
    }
  }

  // ===== タグを commit に解く（注釈つきのタグは剥がす）=====
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-release-gate-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'a');
    const first = git('rev-parse', 'HEAD');
    git('tag', '-a', 'v1.2.3', '-m', 'release');
    await fs.writeFile(path.join(dir, 'package.json'), '{"version":"1.2.4-beta.1"}\n');
    await fs.writeFile(path.join(dir, 'package-lock.json'), '{"version":"1.2.4-beta.1","packages":{"":{"version":"1.2.4-beta.1"}}}\n');
    git('add', 'package.json', 'package-lock.json');
    git('commit', '-q', '-m', 'b');
    git('tag', 'v1.2.4-beta.1');
    const tagObject = git('rev-parse', 'refs/tags/v1.2.3');
    t.ok('注釈つきのタグは、タグのオブジェクトではなく指す commit', resolveTagCommit('v1.2.3', dir) === first && tagObject !== first, `${tagObject} → ${first}`);
    t.ok('軽量のタグもその commit', resolveTagCommit('v1.2.4-beta.1', dir) === git('rev-parse', 'HEAD'));
    let bad = 0;
    for (const tag of ['main', 'v1.2.3^{tree}', '--help', 'v9.9.9']) { try { resolveTagCommit(tag, dir); } catch { bad += 1; } }
    t.ok('リリースのタグの形でない・無いタグは例外', bad === 4, bad);
    // α（統合ブランチの commit。docs/desktop-releases.md）: タグは alpha-v<X.Y.Z-alpha.N> だけ。取り違えた形は例外
    git('tag', 'alpha-v1.2.5-alpha.1');
    git('tag', 'v1.2.5-alpha.1');
    git('tag', 'alpha-v1.2.5-beta.1');
    const alphaSha = git('rev-parse', 'HEAD');
    t.ok('α のタグ alpha-v<版> も commit に解く', resolveTagCommit('alpha-v1.2.5-alpha.1', dir) === alphaSha);
    let badAlpha = 0;
    for (const tag of ['v1.2.5-alpha.1', 'alpha-v1.2.5-beta.1']) { try { resolveTagCommit(tag, dir); } catch { badAlpha += 1; } }
    t.ok('α の版に v のタグ・β の版に alpha-v のタグは、リリースのタグの形でないので例外（git にタグが有っても）', badAlpha === 2, badAlpha);
    const alphaTarget = gateTarget('alpha-v1.2.5-alpha.1');
    t.ok('α のタグは、同じタグの push の run を読む（head_branch がタグの名前。API の branch では絞らない）', alphaTarget.branch === 'alpha-v1.2.5-alpha.1', JSON.stringify(alphaTarget));
    t.ok('β・安定版のタグは main 向けの merge_group を読む', ['v1.2.3', 'v1.2.4-beta.1'].every(tag => { const g = gateTarget(tag); return g.branch === 'main'; }), JSON.stringify([gateTarget('v1.2.3'), gateTarget('v1.2.4-beta.1')]));

    // 版の commit: 親が 1 つで、変えたのが版上げのファイルだけなら、ci-gate は親の CI を読む
    const releaseParent = git('rev-parse', 'HEAD');
    await fs.writeFile(path.join(dir, 'package.json'), '{"version":"1.2.4"}\n');
    await fs.writeFile(path.join(dir, 'package-lock.json'), '{"version":"1.2.4","packages":{"":{"version":"1.2.4"}}}\n');
    await fs.mkdir(path.join(dir, 'releases', 'unreleased'), { recursive: true });
    await fs.writeFile(path.join(dir, 'releases', '1.2.4.json'), '{"version":"1.2.4"}\n');
    await fs.writeFile(path.join(dir, 'releases', 'unreleased', 'piece.json'), '{}\n');
    await fs.mkdir(path.join(dir, 'web'), { recursive: true });
    await fs.writeFile(path.join(dir, 'web', 'release-info.json'), '{}\n');
    await fs.writeFile(path.join(dir, 'web', 'release-info-full.json'), '{}\n');
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, 'scripts/release-beta-base.json'), JSON.stringify({ base: '1.2.5', anchor: 'v1.2.4', number: 0 }));
    git('add', '.');
    git('commit', '-q', '-m', '1.2.4');
    const releaseSha = git('rev-parse', 'HEAD');
    git('tag', 'v1.2.4');
    const detected = releaseCommitParent(releaseSha, dir);
    t.ok('版の commit は、親が 1 つで package・releases/・release-info・次の先行版の起点だけなら親の commit を返す', detected?.parent === releaseParent && detected.files.includes('releases/unreleased/piece.json'), JSON.stringify(detected));
    await fs.writeFile(path.join(dir, 'src.txt'), 'product change\n');
    await fs.writeFile(path.join(dir, 'package.json'), '{"version":"1.2.4-beta.3"}');
    git('add', 'src.txt', 'package.json');
    git('commit', '-q', '-m', 'release plus product change');
    const mixedSha = git('rev-parse', 'HEAD');
    git('tag', 'v1.2.4-beta.3');
    t.ok('一覧の外のファイルが 1 つでも変わっていれば版の commit とみなさない', releaseCommitParent(mixedSha, dir) === null);
    for (const [file, extra] of [
      ['package.json', { scripts: { test: 'changed' } }],
      ['package.json', { version: '1.2.4-beta.5', scripts: { test: 'changed' }, dependencies: { lib: '2' } }],
      ['package-lock.json', { packages: { '': { version: '1.2.4-beta.4' }, 'node_modules/lib': { version: '2' } } }],
    ]) {
      await fs.writeFile(path.join(dir, file), JSON.stringify({ version: '1.2.4-beta.4', ...extra }));
      git('add', file);
      git('commit', '-q', '-m', 'change package metadata');
      t.ok(`${file}: 版番号に加えてスクリプトや依存を変えた場合には親の検査を使わない`, releaseCommitParent(git('rev-parse', 'HEAD'), dir) === null);
    }

    // ===== CLI（手元の HTTP サーバーを GitHub の API の代わりにする）=====
    const sha = first;
    const BASE = ['--tag', 'v1.2.3', '--repo', REPO, '--wait-minutes', '0', '--interval-seconds', '1', '--missing-grace-minutes', '0'];
    const cli = async (scenario, extra = [], { args = [...BASE, ...extra] } = {}) => {
      const hits = [];
      const server = http.createServer((req, res) => {
        hits.push({ url: req.url, auth: req.headers.authorization, method: req.method });
        const body = scenario(req.url.split('?')[0], sha);
        if (body == null) { res.writeHead(body === null ? 404 : 500); return res.end('{}'); }
        if (body.hang === 'headers') return;
        if (body.hang === 'body') { res.writeHead(200, { 'content-type': 'application/json' }); return res.write('{"id":'); }
        if (body.httpStatus) { res.writeHead(body.httpStatus); return res.end('{}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const out = path.join(dir, `out-${hits.length}-${Math.random().toString(36).slice(2)}.txt`);
      await fs.writeFile(out, '');
      try {
        const t0 = Date.now();
        const child = spawn(process.execPath, [path.join(ROOT, 'scripts/release-ci-gate.mjs'), ...args], {
          cwd: dir, env: { ...process.env, GITHUB_TOKEN: 'test-token-value', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: '' },
        });
        let log = '';
        child.stdout.on('data', d => { log += d; });
        child.stderr.on('data', d => { log += d; });
        const code = await new Promise(r => child.on('close', r));
        return { code, log, output: await fs.readFile(out, 'utf8'), hits, ms: Date.now() - t0 };
      } finally {
        server.closeAllConnections();
        server.close();
      }
    };
    // latest(run) は reuse の直前の読み直し（GET /actions/runs/<id>）が返す run。既定は一覧と同じ
    const api = (runs, jobsFor = r => jobs(r), latest = r => r) => (p, s) => {
      if (p === `/repos/${REPO}/actions/workflows/test.yml`) return WORKFLOW;
      if (p === `/repos/${REPO}/actions/workflows/${WORKFLOW.id}/runs`) { const list = runs(s); return { total_count: list.length, workflow_runs: list }; }
      const m = p.match(/\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/);
      if (m) { const r = runs(s).find(x => String(x.id) === m[1]); return r ? { total_count: jobsFor(r).length, jobs: jobsFor(r) } : null; }
      const one = p.match(/\/actions\/runs\/(\d+)$/);
      if (one) { const r = runs(s).find(x => String(x.id) === one[1]); return r ? latest(r) : null; }
      return null;
    };

    const ok = await cli(api(s => [run({ head_sha: s })]));
    t.ok('CLI: 揃った成功なら decision=reuse と commit を出し、終了コード 0', ok.code === 0 && ok.output.includes('decision=reuse\n') && ok.output.includes(`sha=${sha}\n`), JSON.stringify(ok.log + ok.output));
    t.ok('CLI: reuse の直前に run を読み直す', ok.hits.some(h => h.url === `/repos/${REPO}/actions/runs/37186441550`));
    t.ok('CLI: トークンは見出しで渡し、ログ・出力に出さない', ok.hits.every(h => h.auth === 'Bearer test-token-value' && h.method === 'GET') && !ok.log.includes('test-token-value') && !ok.output.includes('test-token-value'));
    // α: タグの commit（統合ブランチ）の、同じタグの push の run を使う。run の head_branch がタグの名前
    const ALPHA_TAG = 'alpha-v1.2.5-alpha.1';
    const alphaArgs = { args: ['--tag', ALPHA_TAG, ...BASE.slice(2)] };
    const alphaCli = await cli(api(() => [run({ event: 'push', head_sha: alphaSha, head_branch: ALPHA_TAG })]), [], alphaArgs);
    t.ok('CLI: α のタグは、同じタグの push の run が揃った成功なら decision=reuse と α の commit を出す（release-tests は走らない）', alphaCli.code === 0 && alphaCli.output.includes(`sha=${alphaSha}\n`) && alphaCli.output.includes('reason=success\n') && alphaCli.output.endsWith('decision=reuse\n'), JSON.stringify(alphaCli.log + alphaCli.output));
    t.ok('CLI: α は一覧を branch= で絞らず、reuse の直前に run を読み直す', alphaCli.hits.some(h => h.url.includes('/runs?') && h.url.includes(`head_sha=${alphaSha}`) && h.url.includes('event=push') && !h.url.includes('branch=')) && alphaCli.hits.some(h => h.url === `/repos/${REPO}/actions/runs/37186441550`), JSON.stringify(alphaCli.hits.map(h => h.url)));
    const alphaNoRun = await cli(api(() => [run({ event: 'push', head_sha: alphaSha, head_branch: 'main' })]), [], alphaArgs);
    t.ok('CLI: α は main の run しか無ければ decision=fallback（no-run。release の中で全部のテストを回す）', alphaNoRun.code === 0 && alphaNoRun.output.includes('reason=no-run\n') && alphaNoRun.output.endsWith('decision=fallback\n'), JSON.stringify(alphaNoRun.log + alphaNoRun.output));
    const alphaRed = await cli(api(() => [run({ event: 'push', head_sha: alphaSha, head_branch: ALPHA_TAG, conclusion: 'failure' })]), [], alphaArgs);
    t.ok('CLI: α のタグの CI が赤なら終了コード 1、decision を出さない（公開しない）', alphaRed.code === 1 && !alphaRed.output.includes('decision=') && /tag CI is red/.test(alphaRed.log), JSON.stringify(alphaRed.log + alphaRed.output));
    const alphaCancelled = await cli(api(() => [run({ event: 'push', head_sha: alphaSha, head_branch: ALPHA_TAG, conclusion: 'cancelled' })], r => jobs(r, { 'test (ubuntu-latest, 22.16, 1/2)': { conclusion: 'cancelled' } })), [], alphaArgs);
    t.ok('CLI: α のタグの CI が cancelled なら decision=fallback（release の中で全部のテストを回す）', alphaCancelled.code === 0 && alphaCancelled.output.endsWith('decision=fallback\n'), JSON.stringify(alphaCancelled.output));
    // 版の commit（v1.2.4）で変えたのが版上げのファイルだけなら、親の merge_group の成功を使う
    const stableArgs = { args: ['--tag', 'v1.2.4', ...BASE.slice(2)] };
    const stableQueue = await cli(api(() => [queueRun({ head_sha: releaseParent })]), [], stableArgs);
    t.ok('CLI: 版だけの commit では親の merge_group の成功で decision=reuse。sha はタグの commit', stableQueue.code === 0 && stableQueue.output.includes(`sha=${releaseSha}\n`) && stableQueue.output.endsWith('decision=reuse\n'), JSON.stringify(stableQueue.log + stableQueue.output));
    t.ok('CLI: 版だけの commit の問い合わせは親の commitへ向く（タグの commit の run は探さない）', stableQueue.hits.some(h => h.url.includes(`head_sha=${releaseParent}`) && h.url.includes('event=merge_group')) && !stableQueue.hits.some(h => h.url.includes(`head_sha=${releaseSha}`)), JSON.stringify(stableQueue.hits.map(h => h.url)));
    const mixedArgs = { args: ['--tag', 'v1.2.4-beta.3', ...BASE.slice(2, -2)] };
    const mixed = await cli(api(() => []), [], mixedArgs);
    t.ok('CLI: 版以外のファイルを含む commit では親を見ず、自分の run が無ければ猶予を待たず decision=fallback', mixed.code === 0 && mixed.output.includes(`sha=${mixedSha}\n`) && mixed.output.includes('reason=no-run\n') && mixed.output.endsWith('decision=fallback\n'), JSON.stringify(mixed.log + mixed.output));

    // --sha（evaluation-release の source のジョブが解いた commit）: タグがまだそこを指していれば今までどおり、動いていれば判定を出さずに止める
    const pinned = await cli(api(s => [run({ head_sha: s })]), ['--sha', sha]);
    t.ok('CLI: --sha がタグの commit と同じなら、今までどおり decision=reuse', pinned.code === 0 && pinned.output.includes('decision=reuse\n') && pinned.output.includes(`sha=${sha}\n`), JSON.stringify(pinned.log + pinned.output));
    for (const [label, given] of [['別の commit', OTHER], ['40 桁でない値', sha.slice(0, 12)]]) {
      const moved = await cli(api(s => [run({ head_sha: s })]), ['--sha', given]);
      t.ok(`CLI: --sha が${label}なら（タグが source の解いた commit から動いた）終了コード 2、decision を出さず GitHub を呼ばない`, moved.code === 2 && !moved.output.includes('decision=') && moved.hits.length === 0 && /no longer points at the commit resolved by the source job/.test(moved.log), `${moved.code} ${JSON.stringify(moved.log)}`);
    }

    const red = await cli(api(s => [run({ head_sha: s, conclusion: 'failure' })]));
    t.ok('CLI: main の CI が赤なら終了コード 1、decision を出さない（release のジョブが走らない）', red.code === 1 && !red.output.includes('decision=') && /main CI is red/.test(red.log), JSON.stringify(red.log + red.output));
    const latestRed = await cli(api(s => [run({ head_sha: s, run_attempt: 3, conclusion: 'failure' })], r => jobs(r, { 'test (windows-latest, 22.16, 1/6)': { conclusion: 'failure' } })));
    t.ok('CLI: 最新の attempt が赤なら終了コード 1', latestRed.code === 1 && latestRed.hits.some(h => h.url.includes('/attempts/3/jobs')));

    const cancelled = await cli(api(s => [run({ head_sha: s, conclusion: 'cancelled' })], r => jobs(r, { 'test (ubuntu-latest, 22.16, 1/2)': { conclusion: 'cancelled' } })));
    t.ok('CLI: cancelled なら decision=fallback（release の中で全部回す）', cancelled.code === 0 && cancelled.output.includes('decision=fallback\n'), JSON.stringify(cancelled.output));
    const none = await cli(api(() => []));
    t.ok('CLI: run が無ければ decision=fallback', none.code === 0 && none.output.includes('decision=fallback\n') && none.output.includes('reason=no-run'));
    const wrong = await cli(api(() => [run({ head_sha: OTHER })]));
    t.ok('CLI: 別の commit の成功しか無ければ decision=fallback', wrong.code === 0 && wrong.output.includes('decision=fallback\n'));
    const partial = await cli(api(s => [run({ head_sha: s })], r => jobs(r).filter(j => j.name !== 'test-summary')));
    t.ok('CLI: 必須の test-summary が無い成功なら decision=fallback', partial.code === 0 && partial.output.includes('decision=fallback\n'));
    const pending = await cli(api(s => [run({ head_sha: s, status: 'in_progress', conclusion: null })], () => []));
    t.ok('CLI: 期限までに終わらなければ decision=fallback（pending-deadline）', pending.code === 0 && pending.output.includes('decision=fallback\n') && pending.output.includes('reason=pending-deadline'), JSON.stringify(pending.output));
    const denied = await cli(() => ({ httpStatus: 403 }));
    t.ok('CLI: API が 403 を返し続ければ decision=fallback（api-error）。reuse にしない', denied.code === 0 && denied.output.includes('decision=fallback\n') && denied.output.includes('reason=api-error'), JSON.stringify(denied.output));
    const EVIL = 'x\r\ndecision=reuse\n::warning::injected\u2028::set-output name=decision::reuse';
    const evilJobs = conclusion => r => [...jobs(r), { ...jobs(r)[0], id: 9, name: EVIL, conclusion }];
    const injected = await cli(api(s => [run({ head_sha: s })], evilJobs('cancelled')));
    const outLines = injected.output.split('\n').filter(Boolean);
    t.ok('CLI: ジョブの名前に改行と decision=reuse が入っていても、GITHUB_OUTPUT の decision は最後の 1 行の fallback だけ', injected.code === 0 && outLines.filter(l => l.startsWith('decision=')).length === 1 && outLines.at(-1) === 'decision=fallback' && outLines.length === 3, JSON.stringify(outLines));
    t.ok('CLI: ログに行頭が :: の行（workflow command）を作らない', !injected.log.split(/\r?\n/).some(l => l.startsWith('::')), JSON.stringify(injected.log));
    const injectedRed = await cli(api(s => [run({ head_sha: s })], evilJobs('failure')));
    const redLines = injectedRed.log.split(/\r?\n/).filter(l => l.startsWith('::'));
    t.ok('CLI: 赤のときも、行頭が :: なのは自分の ::error:: の 1 行だけ', injectedRed.code === 1 && redLines.length === 1 && redLines[0].startsWith('::error::main CI is red') && !injectedRed.output.includes('decision='), JSON.stringify(redLines));
    t.ok('oneLine: CR・LF・U+2028 などの区切りを空白にする', oneLine('a\r\nb\u2028c\u0085d\te') === 'a b c d e');

    const raced = await cli(api(s => [run({ head_sha: s })], undefined, r => ({ ...r, run_attempt: 3, status: 'in_progress', conclusion: null })));
    t.ok('CLI: jobs を読んだ後に再実行が始まっていれば reuse にしない（期限 0 なので fallback）', raced.code === 0 && raced.output.includes('decision=fallback\n') && raced.output.includes('reason=pending-deadline:run-changed'), JSON.stringify(raced.output));
    for (const hang of ['headers', 'body']) {
      const stuck = await cli(() => ({ hang }), ['--request-timeout-seconds', '0.2']);
      t.ok(`CLI: API の${hang === 'headers' ? '応答' : '本文'}が止まっても、有限の時間で decision=fallback（api-error）`, stuck.code === 0 && stuck.output.includes('decision=fallback\n') && stuck.output.includes('reason=api-error') && stuck.ms < 15_000, `${JSON.stringify(stuck.output)} ${stuck.ms} ms`);
    }

    // 引数の誤りは終了コード 2（ジョブが落ちて公開しない）。GitHub は呼ばない
    const ARGS_REJECTED = [
      ['知らない引数', [...BASE, '--wait-minute', '3']],
      ['同じ引数の 2 回目', [...BASE, '--wait-minutes', '3']],
      ['NaN の期限', ['--tag', 'v1.2.3', '--repo', REPO, '--wait-minutes', 'NaN']],
      ['Infinity の期限', ['--tag', 'v1.2.3', '--repo', REPO, '--wait-minutes', 'Infinity']],
      ['負の猶予', ['--tag', 'v1.2.3', '--repo', REPO, '--missing-grace-minutes', '-1']],
      ['間隔 0', ['--tag', 'v1.2.3', '--repo', REPO, '--interval-seconds', '0']],
      ['時間切れ 0', ['--tag', 'v1.2.3', '--repo', REPO, '--request-timeout-seconds', '0']],
    ];
    for (const [label, args] of ARGS_REJECTED) {
      const x = await cli(api(s => [run({ head_sha: s })]), [], { args });
      t.ok(`CLI: ${label}は終了コード 2、decision を出さず GitHub を呼ばない`, x.code === 2 && !x.output.includes('decision=') && x.hits.length === 0, `${x.code} ${JSON.stringify(x.log)}`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  // ===== test.yml・evaluation-release.yml との突き合わせ =====
  {
    const testYml = parse(await fs.readFile(path.join(ROOT, WORKFLOW_PATH), 'utf8'));
    const FULL_IF = "github.event_name != 'schedule' && github.event_name != 'pull_request'";
    const PR_ONLY_IF = "github.event_name == 'pull_request'";
    // browser は merge_group・統合ブランチと α タグの push・手動で走り、PR でも Chromium の入れ方を変えたときだけ走る（decision-ledger が決める）
    const BROWSER_IF = `(${FULL_IF}) || needs.decision-ledger.outputs.chromium-install-changed == 'true'`;
    const ORDERED_FULL_IF = "${{ !cancelled() && github.event_name != 'schedule' && github.event_name != 'pull_request' && needs.decision-ledger.result == 'success' }}";
    const ui = testYml.jobs.ui;
    t.ok('ui は定期実行以外で Web の検査とブラウザー操作を同じ実行機で行う',
      ui?.if === "github.event_name != 'schedule'" && ui.needs === 'decision-ledger'
      && ui.steps.some(step => step.run === 'npm run test:web')
      && ui.steps.some(step => step.run?.includes('node tests/run-browser.mjs --list pr'))
      && ui.steps.some(step => step.run?.includes('node tests/browser/session-open.mjs')));
    const installer = testYml.jobs['windows-installers'];
    t.ok('Windows では更新と旧版への復元の両方が成功する必要がある',
      installer?.['runs-on'] === 'windows-latest' && ['forward', 'revert'].every(dir =>
        installer.steps.some(step => step.run === `node scripts/zero-downtime/${dir}/run.mjs --work temporary/${dir}`
          && !step.if && !step['continue-on-error'])));
    t.ok('Windows の更新と旧版への復元は画面検査の後に始め、画面検査が失敗しても結果を集計に残す',
      JSON.stringify(installer?.needs) === JSON.stringify(['decision-ledger', 'ui']) && installer.if === ORDERED_FULL_IF, JSON.stringify([installer?.needs, installer?.if]));
    const SUMMARY_IF = "${{ !cancelled() && github.event_name != 'schedule' }}";
    const onFullRun = job => job.if == null || job.if === "github.event_name != 'schedule'" || job.if === FULL_IF || job.if === BROWSER_IF || job.if === SUMMARY_IF || job.if === ORDERED_FULL_IF;
    const scheduledOrManual = cron => `github.event_name == 'workflow_dispatch' || (github.event_name == 'schedule' && github.event.schedule == '${cron}')`;
    // 毎晩の画面計測は、直前版の決定・3 つの shard の測定・判定の 3 つのジョブが同じ cron で走る。スレッドの画面試験（ui-thread-deck）も同じ cron
    const schedules = new Map([['safe-storage-macos', '17 21 * * 0'], ['ui-perf-reference', '47 21 * * *'], ['ui-perf-measure', '47 21 * * *'], ['ui-perf', '47 21 * * *'], ['ui-thread-deck', '47 21 * * *']]);
    const unknown = Object.entries(testYml.jobs).filter(([id, job]) => {
      const cron = schedules.get(id);
      if (!cron) return !onFullRun(job) && job.if !== PR_ONLY_IF;
      const expected = id === 'ui-thread-deck' ? `${PR_ONLY_IF} || ${scheduledOrManual(cron)}` : scheduledOrManual(cron);
      return job.if !== expected;
    }).map(([id]) => id);
    t.ok('test.yml の各ジョブの if は、merge_group と push で走るかを判定できる形', unknown.length === 0, unknown.join(', '));
    const ledger = testYml.jobs['decision-ledger'];
    t.ok('文書と履歴の検査は全イベントで他のジョブを待たずに走る', ledger?.if == null && ledger?.needs == null &&
      ledger?.steps.some(step => step.run?.includes('lint:decisions -- --range')));
    const testJobs = Object.entries(testYml.jobs).filter(([id]) => id !== 'decision-ledger' && id !== 'test-summary');
    t.ok('全ての試験ジョブは文書と履歴の検査が通ってから走る', testJobs.length > 0 &&
      testJobs.every(([, job]) => job.needs === 'decision-ledger' || job.needs?.includes('decision-ledger')),
    JSON.stringify(testJobs.map(([id, job]) => [id, job.needs])));
    const triggers = testYml.on.schedule.map(entry => entry.cron).sort();
    t.ok('週次の鍵束検査と毎晩の画面計測は別々に起動する', JSON.stringify(triggers) === JSON.stringify([...new Set(schedules.values())].sort()), triggers.join(' | '));
    // 毎晩の画面計測（compare:web）は、block を 3 つの shard に分けて測り、そろってから 1 本と同じ判定をする。直前版は 1 回だけ決めて全部に渡す。
    // 直前版を探す ui-perf-reference は、判定のジョブの名前（ui-perf）が通った定期実行を探す
    {
      const reference = testYml.jobs['ui-perf-reference'];
      const measure = testYml.jobs['ui-perf-measure'];
      const judge = testYml.jobs['ui-perf'];
      const perfRun = job => job?.steps?.find(s => /node scripts\/compare-react-perf\.mjs/.test(s.run ?? ''));
      const shardRun = perfRun(measure);
      const judgeRun = perfRun(judge);
      const download = judge?.steps?.find(s => String(s.uses ?? '').startsWith('actions/download-artifact'));
      const upload = measure?.steps?.find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'));
      const lookup = reference?.steps?.find(s => s.id === 'perf-reference')?.run ?? '';
      t.ok('毎晩の画面計測は 3 つの shard（1/3・2/3・3/3）で測り、名前に matrix の式を入れない（push で飛ばしたときの名前を SKIPPED_ON_PUSH と照らせる）',
        JSON.stringify(measure?.strategy?.matrix?.shard) === JSON.stringify(['1/3', '2/3', '3/3']) && measure.name === 'ui-perf-measure'
        && shardRun?.run === 'node scripts/compare-react-perf.mjs "$PERF_REFERENCE" --shard ${{ matrix.shard }}' && shardRun.env?.PERF_REFERENCE === '${{ needs.ui-perf-reference.outputs.sha }}'
        && upload?.if === 'always()' && upload.with?.name === 'react-ui-shard-${{ strategy.job-index }}', JSON.stringify([measure?.strategy, measure?.name, shardRun, upload]));
      t.ok('毎晩の画面計測の判定は、3 つの shard と同じ直前版で、集めた測定だけを読んで判定する',
        JSON.stringify(judge?.needs) === JSON.stringify(['decision-ledger', 'ui-perf-reference', 'ui-perf-measure']) && JSON.stringify(measure?.needs) === JSON.stringify(['decision-ledger', 'ui-perf-reference'])
        && judgeRun?.run === 'node scripts/compare-react-perf.mjs "$PERF_REFERENCE" --judge' && judgeRun.env?.PERF_REFERENCE === '${{ needs.ui-perf-reference.outputs.sha }}'
        && download?.with?.pattern === 'react-ui-shard-*' && download.with['merge-multiple'] === true && download.with.path === 'temporary/react-perf/comparison'
        && judge.steps.indexOf(download) < judge.steps.indexOf(judgeRun), JSON.stringify([judge?.needs, judgeRun, download]));
      // 長い返事の重さ（perf:stream-reply）は分ける前と同じく ui-perf の中で、判定が落ちても走る。ui-perf の成功は両方が通ったこと
      const stream = judge?.steps?.find(s => s.run === 'npm run perf:stream-reply');
      const setup = judge?.steps?.filter(s => s.run === 'npm ci' || s.uses === './.github/actions/install-chromium') ?? [];
      t.ok('長い返事の重さの検査は判定のジョブの中で、判定の後に always() で走る（画面を組むので npm ci と Chromium を入れる）',
        stream?.if === 'always()' && judge.steps.indexOf(judgeRun) < judge.steps.indexOf(stream) && setup.length === 2
        && setup.every(s => judge.steps.indexOf(s) < judge.steps.indexOf(stream)), JSON.stringify([stream, setup]));
      t.ok('直前版は、判定のジョブ（ui-perf）が通った定期実行から 1 回だけ決める', reference?.outputs?.sha === '${{ steps.perf-reference.outputs.sha }}'
        && lookup.includes('select(.name == "ui-perf" and .conclusion == "success")') && (judge?.name ?? 'ui-perf') === 'ui-perf'
        && JSON.stringify(reference.permissions) === JSON.stringify({ actions: 'read' }), lookup);
    }
    // ci-gate が必須とするのは test-summary 1 つ。test-summary は PR の速い検査と full CI の両方を needs に持ち、
    // scripts/ci-summary.mjs がイベントごとの success / skipped を確かめる。shard や matrix を変えても ci-gate は変えずに済む。
    const summary = testYml.jobs['test-summary'];
    const fullJobs = Object.keys(testYml.jobs).filter(id => id !== 'test-summary' && onFullRun(testYml.jobs[id]));
    const SUMMARY_NEEDS = [...fullJobs, 'test-pr'];
    t.ok('merge_group の画面の検査は取り込み前の main との差を調べる',
      ui.steps.some(step => step.env?.PLEIAD_TEST_UI_LINT_BASE?.includes('github.event.merge_group.base_sha')));
    const checkoutIndex = summary.steps.findIndex(step => step.uses?.startsWith('actions/checkout@'));
    const runIndex = summary.steps.findIndex(step => step.run === 'node scripts/ci-summary.mjs');
    t.ok('test-summary は集計スクリプトの実行前に checkout する', checkoutIndex >= 0 && checkoutIndex < runIndex);
    t.ok('REQUIRED_JOBS は test.yml の test-summary 1 つ', JSON.stringify(REQUIRED_JOBS) === JSON.stringify(['test-summary']) && summary && onFullRun(summary) && (summary.name ?? 'test-summary') === 'test-summary');
    t.ok('test-summary は PR の速い検査と full CI の全部を待ち、cancelled 以外では起きて ci-summary.mjs が結果を判定する',
      JSON.stringify([...(summary?.needs ?? [])].sort()) === JSON.stringify([...SUMMARY_NEEDS].sort()) && summary.if === SUMMARY_IF
      && summary.steps?.some(step => step.run === 'node scripts/ci-summary.mjs' && step.env?.NEEDS_JSON === '${{ toJSON(needs) }}'), JSON.stringify([summary?.needs, summary?.if, summary?.steps]));
    // npm test の shard は (os, node) ごとに 1..N が欠けず・重ならず揃う（全 suite がちょうど 1 つの shard に入ることは runner-contract が確かめる。ここは matrix の書き間違いを防ぐ）
    const groups = new Map();
    for (const m of testYml.jobs.test.strategy.matrix.include) groups.set(`${m.os} / node ${m.node}`, [...(groups.get(`${m.os} / node ${m.node}`) ?? []), m]);
    const broken = [...groups].filter(([, ms]) => ms.some(m => m.shards !== ms.length) || JSON.stringify(ms.map(m => m.shard).sort((a, b) => a - b)) !== JSON.stringify(ms.map((_, i) => i + 1))).map(([k]) => k);
    t.ok('test の shard は (os, node) ごとに 1..shards が揃い、重ならない', groups.size > 0 && broken.length === 0, broken.join(', ') || [...groups.keys()].join(' | '));
    t.ok('test.yml は統合ブランチの push、main 向け merge_group で走る',
      JSON.stringify(testYml.on.push.branches) === JSON.stringify(['integ/*']) && testYml.on.merge_group?.types?.[0] === 'checks_requested' && JSON.stringify(testYml.on.merge_group.branches) === JSON.stringify(['main']), JSON.stringify([testYml.on.push.branches, testYml.on.merge_group]));
    const prTest = testYml.jobs['test-pr'];
    const prSteps = prTest?.steps.map(s => s.run).filter(Boolean) ?? [];
    // --also desktop-main: main.cjs を偽の部品で動かす suite を shard にかかわらず足す（外すと、偽の部品のずれが main に入るまで落ちない。PR #1065 → #1067）
    t.ok('PR の test-pr は PR だけで走る ubuntu の 1/6 shard 1 本で、名前を固定する。main.cjs の偽の部品の suite は shard にかかわらず足す', prTest?.if === PR_ONLY_IF && prTest?.name === 'test-pr' && prTest?.['runs-on'] === 'ubuntu-latest' && !prTest?.strategy
      && prSteps.some(r => /^node tests\/run\.mjs --jobs 2 --retry-failed 1 --shard 1\/6 --also desktop-main --timings /.test(r)), JSON.stringify([prTest?.if, prTest?.name, prTest?.['runs-on'], prTest?.strategy, prSteps]));
    t.ok('PR では全部の test shard・safe-storage・Windows の移行検査を走らせない（merge_group・push と手動だけ）',
      testYml.jobs.test?.if === FULL_IF && ['safe-storage', 'windows-installers'].every(id => testYml.jobs[id]?.if === ORDERED_FULL_IF),
      JSON.stringify(['test', 'safe-storage', 'windows-installers'].map(id => [id, testYml.jobs[id]?.if])));
    t.ok('test.yml は α のタグ（alpha-v…）の push でも走る。v のタグ（β・正式版）では走らない', JSON.stringify(testYml.on.push.tags) === JSON.stringify(['alpha-v[0-9]*']), JSON.stringify(testYml.on.push));
    const mainGuard = ledger?.steps.find(step => /release-main-guard\.mjs/.test(step.run ?? ''));
    t.ok('main に α の版を入れない検査は、main 向けの PR・main 向け merge_group（α のタグの push では回さない）', mainGuard?.if === "github.base_ref == 'main' || github.event.merge_group.base_ref == 'refs/heads/main'", String(mainGuard?.if));
    // 落ちた suite だけを 1 回流し直した run も、ジョブが success で終わる（注釈は結論を変えない）ので、evaluate はそのまま reuse と読む。流し直しの設定が外れていないことをここで固める
    const testSteps = testYml.jobs.test.steps.map(s => s.run).filter(Boolean);
    t.ok('test.yml の npm test の脚は、落ちた suite だけを 1 回流し直す（--retry-failed 1）', testSteps.some(r => /^node tests\/run\.mjs.*--retry-failed 1/.test(r)), testSteps.join(' | '));
    t.ok('test.yml の npm test の脚は、自分の shard だけを走らせる（--shard matrix.shard/matrix.shards）', testSteps.some(r => /^node tests\/run\.mjs .*--shard \$\{\{ matrix\.shard \}\}\/\$\{\{ matrix\.shards \}\}/.test(r)), testSteps.join(' | '));
    const linux = testYml.jobs.test.steps.find(step => step.if === "runner.os == 'Linux'")?.run ?? '';
    t.ok('Linux は各版で全試験を2組に分け、Node.js 24 の後半だけ日本時間で流す',
      groups.has('ubuntu-latest / node 22.16') && groups.has('ubuntu-latest / node 24')
      && linux.includes('parallel_shards ${{ matrix.shard }} ${{ matrix.shards }} 2')
      && linux.includes('--retry-failed 1 --shard "$1/$2"')
      && linux.includes(`'\${{ matrix.node }}' == 24 && "$1" == 2 ]]; then export TZ=Asia/Tokyo`));
    const storage = testYml.jobs['safe-storage'];
    const browser = testYml.jobs.browser;
    const testRunners = testYml.jobs.test.strategy.matrix.include.length;
    const browserRunners = browser.strategy.matrix.shard.length;
    const storageRunners = storage.strategy.matrix.include.length;
    t.ok('統合試験の各組はほかの組が失敗しても最後まで走る',
      [testYml.jobs.test, browser, storage].every(job => job.strategy['fail-fast'] === false));
    const peakRunners = testRunners + Math.max(browserRunners, storageRunners) + 1;
    t.ok('統合試験の同時実行機は最大 9 台（test 5 台に、browser と ui の枠を後続へ順に渡す）',
      peakRunners === 9 && testRunners === 5 && browserRunners === 3 && storageRunners === 2 && !ui.strategy && !installer.strategy,
      JSON.stringify({ testRunners, browserRunners, storageRunners, peakRunners }));
    t.ok('暗号化の検査は browser の 3 台が全部終わってから 2 台で始め、browser が失敗しても結果を集計に残す',
      JSON.stringify(storage.needs) === JSON.stringify(['decision-ledger', 'browser']) && storage.if === ORDERED_FULL_IF, JSON.stringify([storage.needs, storage.if]));
    const withoutKeyring = storage.steps.findIndex(s => s.name === 'Smoke (no keyring)');
    const withKeyring = storage.steps.findIndex(s => s.name === 'Smoke (gnome-keyring)');
    t.ok('Linux は鍵束なしを先に確認し、同じ実行機で鍵束ありも確認する',
      withoutKeyring >= 0 && withoutKeyring < withKeyring
      && [withoutKeyring, withKeyring].every(i => storage.steps[i].if === "runner.os == 'Linux'")
      && storage.steps[withoutKeyring].env?.SMOKE_EXPECT_ENCRYPTED === '0'
      && storage.env?.SMOKE_EXPECT_ENCRYPTED === '${{ matrix.expect }}'
      && storage.strategy.matrix.include.some(m => m.os === 'ubuntu-latest' && m.expect === '1'));
    const conc = testYml.concurrency;
    const SUPERSEDABLE = "github.event_name == 'pull_request' || github.event_name == 'merge_group' || (github.event_name == 'push' && startsWith(github.ref, 'refs/heads/integ/'))";
    t.ok('test.yml: 作り直しで取り消すのは PR・統合ブランチ（integ/*）の push・同じ merge queue の仮ブランチ（α のタグは取り消さない）', String(conc['cancel-in-progress']) === `\${{ ${SUPERSEDABLE} }}`, String(conc['cancel-in-progress']));
    t.ok('test.yml: PR は PR ごと・統合ブランチと merge queue の仮ブランチはブランチごと・α のタグと手動はイベントと commit ごと・定期実行は cron ごと', conc.group === `test-\${{ github.event_name }}-\${{ github.event.schedule || ((${SUPERSEDABLE}) && github.ref) || github.sha }}`, String(conc.group));
    const skipped = Object.entries(testYml.jobs).filter(([, job]) => !onFullRun(job)).map(([id, job]) => job.name ?? id);
    t.ok('SKIPPED_ON_PUSH は test.yml が merge_group と push で飛ばすジョブと一致', JSON.stringify(skipped.sort()) === JSON.stringify([...SKIPPED_ON_PUSH].sort()), skipped.join(' | '));

    const rel = parse(await fs.readFile(path.join(ROOT, '.github/workflows/evaluation-release.yml'), 'utf8'));
    const gate = rel.jobs['ci-gate'];
    const windows = rel.jobs.windows;
    const publishJob = rel.jobs.publish;
    t.ok('照合のジョブは actions: read と contents: read だけ', JSON.stringify(gate.permissions) === JSON.stringify({ actions: 'read', contents: 'read' }), JSON.stringify(gate.permissions));
    t.ok('照合のジョブのトークンは github.token（秘密を渡さない）', JSON.stringify(gate.steps).includes('${{ github.token }}') && !JSON.stringify(gate).includes('secrets.'));
    // 出せる人の確かめは plan だけがする（タグ・手動は持ち主と PLY_RELEASE_ACTORS。main の push は main に入った commit なので人を問わない）。ほかのジョブは source（= plan が出すと決めたとき）が動いたときだけ動く
    const ACTOR_IF = "(github.actor == github.repository_owner || contains(fromJSON(vars.PLY_RELEASE_ACTORS || '[]'), github.actor)) && (github.event_name == 'push' || github.ref == 'refs/heads/main')";
    const PLAN_IF = `(github.event_name == 'push' && github.ref == 'refs/heads/main') || (${ACTOR_IF})`;
    // ビルドの windows と mac（CPU ごと。PLY_MAC_RELEASE が on のときだけ）は照合を待たずに並んで走る（署名・公証を CI の結果と重ねる）。
    // 公開してよいかは publish が全部を待って決める: 照合が success、reuse でなければ release-tests と速さの比べの判定（release-ui-perf）が success、windows が success、mac・mac-smoke が success か skipped。
    // mac・mac-smoke は skipped でも publish が走れる形に包むので、ほかが通ったことは publish が自分で確かめる
    const mac = rel.jobs.mac;
    const macSmoke = rel.jobs['mac-smoke'];
    const releaseTests = rel.jobs['release-tests'];
    const uiPerf = rel.jobs['release-ui-perf'];
    const sourceJob = rel.jobs.source;
    const planJob = rel.jobs.plan;
    const PUBLISH_IF = `\${{ !cancelled() && needs.source.result == 'success' && needs.ci-gate.result == 'success' && (needs.ci-gate.outputs.decision == 'reuse' || (needs.release-tests.result == 'success' && needs.release-ui-perf.result == 'success')) && needs.windows.result == 'success' && (needs.mac.result == 'success' || needs.mac.result == 'skipped') && (needs.mac-smoke.result == 'success' || needs.mac-smoke.result == 'skipped') }}`;
    // 速さの比べの判定は、試験の束が落ちても走る（!cancelled()）。照合が通り reuse でないときだけ
    const UI_PERF_IF = `\${{ !cancelled() && needs.ci-gate.result == 'success' && needs.ci-gate.outputs.decision != 'reuse' }}`;
    // サイトの組み直し（site/README.md）は秘密を使うので、書く権限を持つ publish から分け、publish が通ったときだけ走る
    const siteRebuild = rel.jobs['site-rebuild'];
    const SITE_REBUILD_IF = `\${{ !cancelled() && needs.publish.result == 'success' && needs.publish.outputs.published != 'false' }}`;
    // Plus への通知（docs/desktop-releases.md）もサイトの組み直しと同じ形: publish の後、秘密 1 つ、権限なし。
    // ただし α（alpha-v のタグ）では起こさない（Plus のアプリは β・安定版だけを配る。docs/desktop-releases.md）
    const plusRelease = rel.jobs['plus-app-release'];
    const PLUS_RELEASE_IF = `\${{ !cancelled() && needs.publish.result == 'success' && needs.publish.outputs.published != 'false' && !startsWith(needs.source.outputs.tag, 'alpha-') }}`;
    t.ok('ジョブは出すかの判定（plan）・タグの解決・照合・テスト・速さの比べの判定・ビルド・macOS の検査・公開・サイトの組み直し・Plus への通知だけ（足したら下の権限・秘密・動かせる人の判定に入れる）', JSON.stringify(Object.keys(rel.jobs).sort()) === JSON.stringify(['ci-gate', 'mac', 'mac-smoke', 'plan', 'plus-app-release', 'publish', 'release-tests', 'release-ui-perf', 'site-rebuild', 'source', 'windows']), JSON.stringify(Object.keys(rel.jobs)));
    t.ok('動かせるのは、main の push か、持ち主と PLY_RELEASE_ACTORS の人の、タグの push・main からの手動実行だけ（確かめは plan の 1 か所。ほかは plan が出すと決めた source の後だけ）', planJob?.if === PLAN_IF && sourceJob?.if === "needs.plan.outputs.release == 'true'" && gate.if == null && windows.if == null && publishJob.if === PUBLISH_IF && mac.if === "vars.PLY_MAC_RELEASE == 'on'" && macSmoke.if === "vars.PLY_MAC_RELEASE == 'on'" && releaseTests.if === "needs.ci-gate.outputs.decision != 'reuse'" && uiPerf?.if === UI_PERF_IF && siteRebuild?.if === SITE_REBUILD_IF && plusRelease?.if === PLUS_RELEASE_IF, JSON.stringify([gate.if, windows.if, publishJob.if, mac.if, macSmoke.if, releaseTests.if, uiPerf?.if, siteRebuild?.if, plusRelease?.if]));
    t.ok('Plus への通知は publish（と source のタグ）だけを待ち、権限を何も持たず、checkout せず、使う秘密は PLUS_ACTIONS_TOKEN だけ（publish と同じ release の環境）', JSON.stringify(plusRelease?.needs) === JSON.stringify(['publish', 'source']) && JSON.stringify(plusRelease.permissions) === '{}' && !plusRelease.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout'))
      && JSON.stringify(JSON.stringify(plusRelease).match(/secrets\.\w+/g)) === JSON.stringify(['secrets.PLUS_ACTIONS_TOKEN']) && plusRelease.environment === publishJob.environment, JSON.stringify(plusRelease));
    t.ok('Plus への通知は起こせなくても公開を失敗にしない（警告だけ）', /::warning::PLUS_ACTIONS_TOKEN/.test(plusRelease?.steps?.[0]?.run ?? '') && !/exit 1/.test(plusRelease?.steps?.[0]?.run ?? ''));
    t.ok('タグの解決（source）は plan だけを待ち、照合・ビルド（windows・mac）・macOS の検査は source だけを待って並んで走る（照合を待たない）。全部のテストは照合の後で、reuse 以外のすべてで回る（空・想定外の値でも省かない）', planJob?.needs == null && sourceJob?.needs === 'plan' && [gate, windows, mac, macSmoke].every(job => job.needs === 'source') && JSON.stringify(releaseTests.needs) === JSON.stringify(['source', 'ci-gate']), JSON.stringify([sourceJob?.needs, gate.needs, windows.needs, mac.needs, macSmoke.needs, releaseTests.needs]));
    t.ok('速さの比べの判定は、release-tests の全部の束（3 つの測定の shard を含む）が終わるのを待つ', JSON.stringify(uiPerf?.needs) === JSON.stringify(['source', 'ci-gate', 'release-tests']), JSON.stringify(uiPerf?.needs));
    t.ok('publish は全部を待つ（タグの解決・照合・テスト・速さの比べの判定・windows・mac・macOS の検査）', JSON.stringify(publishJob.needs) === JSON.stringify(['source', 'ci-gate', 'release-tests', 'release-ui-perf', 'windows', 'mac', 'mac-smoke']), JSON.stringify(publishJob.needs));
    t.ok('mac と mac-smoke は CPU ごとのジョブで、片方が落ちたらもう片方も止める', [mac, macSmoke].every(job => JSON.stringify(job.strategy?.matrix?.arch) === JSON.stringify(['x64', 'arm64']) && job.strategy['fail-fast'] === true && job['runs-on'] === mac['runs-on']) && mac.env.PLY_MAC_ARCH === '${{ matrix.arch }}');
    t.ok('書く権限は publish だけ（ほかのジョブは contents: read）', JSON.stringify(publishJob.permissions) === JSON.stringify({ contents: 'write' }) && [sourceJob, windows, mac, macSmoke, releaseTests, uiPerf].every(job => JSON.stringify(job.permissions) === JSON.stringify({ contents: 'read' })));
    t.ok('秘密を使うのはビルド（windows・mac）だけ。タグの解決・macOS の検査・全部のテスト・速さの比べの判定は秘密を使わない（release の環境も持たない）', [sourceJob, macSmoke, releaseTests, uiPerf].every(job => !JSON.stringify(job).includes('secrets.') && job.environment == null) && windows.environment === 'release' && mac.environment === 'release');
    t.ok('publish が使う秘密は、タグを作る App の鍵（PLY_AUTO_RELEASE_APP_PRIVATE_KEY）だけ', [...JSON.stringify(publishJob).matchAll(/secrets\.[A-Z0-9_]+/g)].map(m => m[0]).every(n => n === 'secrets.PLY_AUTO_RELEASE_APP_PRIVATE_KEY'));
    t.ok('サイトの組み直しは publish だけを待ち、権限を何も持たず、checkout しない', siteRebuild?.needs === 'publish' && JSON.stringify(siteRebuild.permissions) === '{}' && !siteRebuild.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout')), JSON.stringify(siteRebuild));
    t.ok('サイトの組み直しが使う秘密は CF_SITE_DEPLOY_HOOK だけ（publish と同じ release の環境）', JSON.stringify(JSON.stringify(siteRebuild).match(/secrets\.\w+/g)) === JSON.stringify(['secrets.CF_SITE_DEPLOY_HOOK']) && siteRebuild.environment === publishJob.environment, JSON.stringify(siteRebuild?.environment));
    const pubSteps = publishJob.steps;
    const merge = pubSteps.findIndex(s => /release-mac-merge\.mjs/.test(s.run ?? ''));
    const pub = pubSteps.findIndex(s => /publish-evaluation\.ps1 -Tag/.test(s.run ?? ''));
    t.ok('publish は macOS の CPU ごとの配布物をまとめてから、windows の配布物と一緒に公開する', merge >= 0 && merge < pub && /mac-x64/.test(pubSteps[merge].run) && /mac-arm64/.test(pubSteps[merge].run)
      && /windows-release/.test(pubSteps[pub].env.PLY_WINDOWS_ASSETS) && !/-BuildOnly/.test(pubSteps[pub].run));
    t.ok('publish の Windows の署名の別は、windows のジョブと同じ変数から決める', pubSteps[pub].env.PLY_WINDOWS_SIGNING === "${{ vars.PLY_WINDOWS_SIGNING == 'none' && 'none' || '' }}");
    const steps = windows.steps;
    const smoke = steps.findIndex(s => /Release environment smoke/.test(s.name ?? ''));
    const builds = steps.map((s, i) => /publish-evaluation\.ps1 -Tag \$env:RELEASE_TAG -BuildOnly/.test(s.run ?? '') ? i : -1).filter(i => i >= 0);
    t.ok('windows のジョブは署名あり・無署名のどちらでも、公開せずにビルドだけをする', builds.length === 2 && !steps.some(s => /publish-evaluation\.ps1/.test(s.run ?? '') && !/-BuildOnly/.test(s.run)));
    t.ok('windows のジョブは全部のテストを回さず、release の環境の短い検査だけを毎回ビルドの前に回す', !steps.some(s => /tests\/run\.mjs --jobs 2 --retry-failed 1/.test(s.run ?? '')) && smoke >= 0 && steps[smoke].if == null && /require\('koffi'\)/.test(steps[smoke].run) && builds.every(i => smoke < i));
    const fullTest = releaseTests.steps.find(s => s.run === 'node tests/run.mjs --jobs 2 --retry-failed 1 --shard ${{ matrix.shard }}');
    t.ok('release-tests は全部のテストを（test.yml と同じく落ちた suite だけ 1 回流し直して）自分の shard だけ回す', fullTest != null && fullTest.if === "matrix.part == 'tests'", JSON.stringify(fullTest));
    // 逃げ道（ci-gate が reuse にならないとき）。1 本のジョブだと全部の試験 約 36 分 + compare:web 約 31 分 + 前後で約 70 分かかった（0.49.1-alpha.2）。
    // 3 つの束（試験の shard 2 つ + 画面の検査と compare:web）にしても、compare:web の束が約 34 分で全体を決めていた（α の run 48282019582）。
    // compare:web は block で 3 つの shard に分けて測り（scripts/compare-react-perf.mjs --shard）、release-ui-perf がそろえて 1 本と同じ判定をする（--judge）。
    // 全 suite がちょうど 1 つの shard に入ることは runner-contract が、6 つの block がちょうど 1 つの shard に入ることは react-perf-results が確かめる
    const parts = releaseTests.strategy?.matrix?.include ?? [];
    const testShards = parts.filter(m => m.part === 'tests').map(m => m.shard).sort();
    const compareShards = parts.filter(m => m.part === 'compare').map(m => m.shard).sort();
    t.ok('release-tests は 6 つの束（試験の shard 1/2・2/2、画面の検査 ui、速さの比べの shard 1/3・2/3・3/3）に分かれ、1 つ落ちても残りを流す', releaseTests.strategy?.['fail-fast'] === false && parts.length === 6 && JSON.stringify(testShards) === JSON.stringify(['1/2', '2/2'])
      && parts.filter(m => m.part === 'ui').length === 1 && JSON.stringify(compareShards) === JSON.stringify(['1/3', '2/3', '3/3']), JSON.stringify(releaseTests.strategy));
    t.ok('release-tests の束は名前に束の名前が入る（どの束が落ちたか分かる）', releaseTests.name === 'release-tests (${{ matrix.label }})' && parts.every(m => typeof m.label === 'string' && m.label !== '') && new Set(parts.map(m => m.label)).size === parts.length, String(releaseTests.name));
    const browserSteps = releaseTests.steps.filter(s => /playwright-core\/cli\.js install|npm run test:web|react-stage1-drafts|compare-react-perf\.mjs/.test(s.run ?? '') || s.uses?.startsWith('actions/upload-artifact'));
    const stepIf = s => String(s.if ?? '');
    t.ok('画面の検査（test:web・下書き）は ui の束だけ、速さの比べの測定と保存は compare の束だけ、Chromium の準備はその 2 つだけで回し、試験の束では回さない', browserSteps.length === 5
      && browserSteps.every(s => !stepIf(s).includes("'tests'") && (stepIf(s).includes("matrix.part == 'ui'") || stepIf(s).includes("matrix.part == 'compare'")))
      && browserSteps.filter(s => /npm run test:web|react-stage1-drafts/.test(s.run ?? '')).every(s => s.if === "matrix.part == 'ui'")
      && browserSteps.filter(s => /compare-react-perf\.mjs/.test(s.run ?? '') || s.uses).every(s => stepIf(s).includes("matrix.part == 'compare'") && !stepIf(s).includes("'ui'")), JSON.stringify(browserSteps.map(s => [s.run ?? s.uses, s.if])));
    const measureShard = releaseTests.steps.find(s => /compare-react-perf\.mjs/.test(s.run ?? ''));
    const shardUpload = releaseTests.steps.find(s => s.uses?.startsWith('actions/upload-artifact'));
    t.ok('compare の束は自分の shard を測って保存するだけ（判定しない）。落ちても測れた分を上げる', measureShard?.run === 'node scripts/compare-react-perf.mjs --shard ${{ matrix.shard }}' && measureShard.if === "matrix.part == 'compare'"
      && shardUpload?.if === "always() && matrix.part == 'compare'" && shardUpload.with?.name === 'release-react-ui-shard-${{ strategy.job-index }}' && shardUpload.with.path === 'temporary/react-perf/comparison/*.json', JSON.stringify([measureShard, shardUpload]));
    t.ok('release-tests の 1 つの束の上限は 75 分（1 本のときのまま。遅い runner で切れて公開が止まるのを避ける）', releaseTests['timeout-minutes'] === 75, String(releaseTests['timeout-minutes']));
    // 判定は release-ui-perf。3 つの shard の測定を 1 つの保存先に集めてから、1 本で測ったときと同じ判定をする
    const collect = uiPerf?.steps?.find(s => String(s.uses ?? '').startsWith('actions/download-artifact'));
    const checkShards = uiPerf?.steps?.find(s => s.run === 'node scripts/compare-react-perf.mjs --check-shards');
    const compareWeb = uiPerf?.steps?.find(s => s.run === 'node scripts/compare-react-perf.mjs --judge');
    const compareWarn = uiPerf?.steps?.find(s => /::warning/.test(s.run ?? '') && /compare:web/.test(s.run ?? ''));
    const judgeUpload = uiPerf?.steps?.find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'));
    t.ok('速さの比べの判定は、3 つの shard の測定を集めてから判定し、結果を release-react-ui-measurements に残す', collect?.with?.pattern === 'release-react-ui-shard-*' && collect.with['merge-multiple'] === true && collect.with.path === 'temporary/react-perf/comparison'
      && uiPerf.steps.indexOf(collect) < uiPerf.steps.indexOf(checkShards) && uiPerf.steps.indexOf(checkShards) < uiPerf.steps.indexOf(compareWeb)
      && judgeUpload?.if === 'always()' && judgeUpload.with?.name === 'release-react-ui-measurements', JSON.stringify([collect, checkShards, judgeUpload]));
    t.ok('shard の測定が欠けたときは α でも判定のジョブを落とす', checkShards != null && checkShards['continue-on-error'] == null, JSON.stringify(checkShards));
    t.ok('compare:web が基準を越えても、止めるのは α 以外だけ（α は警告に残して公開を続ける）', compareWeb != null && compareWeb.id != null
      && compareWeb['continue-on-error'] === "${{ startsWith(env.RELEASE_TAG, 'alpha-') }}" && measureShard?.['continue-on-error'] === "${{ startsWith(env.RELEASE_TAG, 'alpha-') }}" && collect?.['continue-on-error'] === true
      && compareWarn != null && compareWarn.if === `always() && steps.${compareWeb.id}.outcome == 'failure' && startsWith(env.RELEASE_TAG, 'alpha-')`, JSON.stringify([compareWeb, measureShard, collect, compareWarn]));
    const macSmokeRuns = macSmoke.steps.map(s => s.run ?? '').join('\n');
    const macBuildRuns = mac.steps.map(s => s.run ?? '').join('\n');
    // x64 のビルドと起動試験は Intel の runner（macos-15-intel）へ戻し、Rosetta 2・CPU 指定の Node・Swift ヘルパーの先行作成とキャッシュは使わない
    const MAC_RUNS_ON = "${{ matrix.arch == 'x64' && 'macos-15-intel' || 'macos-15' }}";
    t.ok('mac と mac-smoke は x64 を Intel（macos-15-intel）、arm64 を Apple Silicon（macos-15）で動かし、Rosetta 2 と CPU 指定の Node を使わない',
      [mac, macSmoke].every(job => job['runs-on'] === MAC_RUNS_ON
        && !job.steps.some(s => s.name === 'Ensure Rosetta 2')
        && !job.steps.some(s => String(s.uses ?? '').startsWith('actions/setup-node') && s.with?.architecture != null)));
    t.ok('mac のビルドは Swift ヘルパーを beforePack で作り、先行作成・キャッシュ・再利用の印を置かない',
      !mac.steps.some(s => ['Xcode version', 'Cache Swift helper', 'Check Swift helper reuse support', 'Build Swift helper'].includes(s.name))
      && !/PLY_COMPUTER_HELPER_PREBUILT/.test(JSON.stringify(mac)));
    const packagedSmoke = mac.steps.find(s => s.name === 'Packaged UI startup smoke');
    t.ok('Packaged UI startup smoke は 5 分で、タグ側の scripts/release-ui-smoke.mjs をそのまま使う',
      packagedSmoke?.['timeout-minutes'] === 5 && packagedSmoke.run === 'node scripts/release-ui-smoke.mjs', JSON.stringify(packagedSmoke));
    t.ok('publish の準備は、履歴だけ全部（blob は checkout する commit の分だけ）取り、npm ci をせず yaml だけを入れる（setup-node の npm キャッシュも使わない）',
      publishJob.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.filter === 'blob:none')
      && !publishJob.steps.some(s => /npm ci/.test(s.run ?? '') || s.with?.cache === 'npm')
      && publishJob.steps.some(s => /npm install --prefix \$deps[^\n]*--ignore-scripts[^\n]*"yaml@\$version"/.test(s.run ?? '')));
    t.ok('macOS の環境の検査（Release environment smoke・Keychain の検査）は mac-smoke に置き、mac のビルドには置かない',/require\('node-pty'\)/.test(macSmokeRuns) && /npm run test:safe-storage/.test(macSmokeRuns) && !/node-pty|test:safe-storage|tests\/run\.mjs/.test(macBuildRuns));
    // web/ の部品は npm run build:web が作る web/generated/（git に入れない）を読むので、web/ を読む suite を回す前に作る（0.47.0-beta.8 の mac-smoke はこれが無く web-account-models が落ちた）
    const buildsWebBeforeTests = job => {
      const at = re => job.steps.findIndex(s => re.test(s.run ?? ''));
      const build = at(/^npm run build:web$/);
      return build >= 0 && build < at(/node tests\/run\.mjs/);
    };
    t.ok('tests/run.mjs で suite を選んで回す mac-smoke と、全部を回す release-tests は、先に npm run build:web をする', buildsWebBeforeTests(macSmoke) && buildsWebBeforeTests(releaseTests));
    const signing = mac.steps.find(s => s.name === 'Build, sign and notarize');
    const notarizationKey = mac.steps.find(s => s.name === 'Prepare notarization key');
    const verifyMac = mac.steps.find(s => s.name === 'Verify macOS signature and notarization');
    t.ok('通常試験を再利用しても macOS のネイティブ依存、署名、公証の検証を省かない',
      macSmoke.steps.filter(s => /node-pty|test:safe-storage/.test(s.run ?? '')).every(s => s.if == null && !s['continue-on-error'])
      && verifyMac != null && verifyMac.if == null && !verifyMac['continue-on-error']
      && /codesign --verify/.test(verifyMac.run) && /stapler validate/.test(verifyMac.run));
    t.ok('macOS の公開ビルドに署名証明書と App Store Connect の公証資格情報を渡す',
      signing?.env?.CSC_LINK === '${{ secrets.MAC_CSC_LINK }}'
      && signing.env.CSC_KEY_PASSWORD === '${{ secrets.MAC_CSC_KEY_PASSWORD }}'
      && signing.env.APPLE_API_KEY_ID === '${{ secrets.APPLE_API_KEY_ID }}'
      && signing.env.APPLE_API_ISSUER === '${{ secrets.APPLE_API_ISSUER }}'
      && notarizationKey?.env?.APPLE_API_KEY_P8 === '${{ secrets.APPLE_API_KEY }}'
      && /APPLE_API_KEY=\$key.*GITHUB_ENV/.test(notarizationKey.run)
      && mac.steps.indexOf(notarizationKey) < mac.steps.indexOf(signing));
    // タグを commit に解くのは source のジョブの 1 回だけ（途中でタグが動いても、別の commit を組んだり公開したりしない）。
    // ほかのジョブはその commit（needs.source.outputs.sha）で checkout し、checkout とタグの両方がまだその commit かを確かめる。push でも手動実行でも同じ
    const validateRun = job => job.steps.find(s => s.name === 'Validate release source')?.run ?? '';
    const resolveRun = sourceJob?.steps?.find(s => s.id === 'resolve')?.run ?? '';
    t.ok('source のジョブはタグを 1 回だけ commit に解いて outputs.sha に出し、タグの push のときは github.sha とも照らす', sourceJob?.outputs?.sha === '${{ steps.resolve.outputs.sha }}' && /rev-parse --verify --quiet "refs\/tags\/\$RELEASE_TAG\^\{commit\}"/.test(resolveRun) && /GITHUB_EVENT_NAME.*push.*GITHUB_SHA\^\{commit\}/.test(resolveRun) && /sha=\$sha.*GITHUB_OUTPUT/.test(resolveRun) && /Expected release tag/.test(resolveRun), resolveRun);
    const pinnedJobs = [gate, releaseTests, uiPerf, windows, mac, macSmoke, publishJob];
    t.ok('ほかのジョブはどれも source の commit を SOURCE_SHA で受け取る', pinnedJobs.every(job => job.env?.SOURCE_SHA === '${{ needs.source.outputs.sha }}'), JSON.stringify(pinnedJobs.map(job => job.env?.SOURCE_SHA)));
    t.ok('github.sha でタグを照らすのは source だけ（ほかのジョブは SOURCE_SHA に揃える。plan は push された commit を版の計算に渡すだけ）', Object.entries(rel.jobs).every(([id, job]) => id === 'source' || id === 'plan' || !/GITHUB_SHA|github\.sha/.test(JSON.stringify(job))));
    t.ok('ci-gate は --sha "$SOURCE_SHA" を渡す（タグが動いていたら照合しない）', /release-ci-gate\.mjs --tag "\$RELEASE_TAG" --sha "\$SOURCE_SHA"/.test(gate.steps.find(s => s.id === 'gate')?.run ?? ''));
    t.ok('ビルド・検査・テスト・速さの比べの判定・公開の「Validate release source」は、checkout とタグの両方が source の commit と同じかを確かめる', [releaseTests, uiPerf, windows, mac, macSmoke, publishJob].every(job => {
      const text = validateRun(job);
      const powershell = text.includes('(git rev-parse HEAD) -cne $env:SOURCE_SHA') && text.includes('(git rev-parse "refs/tags/$($env:RELEASE_TAG)^{commit}") -cne $env:SOURCE_SHA');
      const bash = text.includes('[ "$(git rev-parse HEAD)" = "$SOURCE_SHA" ]') && text.includes('[ "$(git rev-parse "refs/tags/$RELEASE_TAG^{commit}")" = "$SOURCE_SHA" ]');
      return powershell || bash;
    }));
    t.ok('ビルド・macOS の検査は照合（CI_SHA）を待たない', [windows, mac, macSmoke].every(job => !/CI_SHA/.test(JSON.stringify(job))));
    t.ok('全部のテスト・速さの比べの判定・公開のジョブは、照合した commit と checkout が同じかを確かめる', [releaseTests, uiPerf, publishJob].every(job => /CI_SHA/.test(validateRun(job)) && /needs\.ci-gate\.outputs\.sha/.test(job.env.CI_SHA)));
    t.ok('公開のジョブは、照合した commit が source の commit と同じかも確かめる', /\$env:CI_SHA -cne \$env:SOURCE_SHA/.test(validateRun(publishJob)));
    // 配布物に付けた「組んだ commit」の印（source-commit.txt）を、publish が source の commit と照らしてから公開する
    const recordStep = job => job.steps.findIndex(s => s.name === 'Record build commit');
    const uploadStep = job => job.steps.findIndex(s => String(s.uses ?? '').startsWith('actions/upload-artifact'));
    t.ok('windows と mac は、配布物を上げる直前に組んだ commit の印（source-commit.txt）を書く', [windows, mac].every(job => recordStep(job) >= 0 && recordStep(job) < uploadStep(job) && /git rev-parse HEAD/.test(job.steps[recordStep(job)].run) && /source-commit\.txt/.test(job.steps[recordStep(job)].run))
      && /release-assets\/source-commit\.txt/.test(windows.steps[recordStep(windows)].run) && /dist-desktop\/source-commit\.txt/.test(mac.steps[uploadStep(mac)].with.path));
    const verifyBuilt = pubSteps.findIndex(s => s.name === 'Verify build commits');
    const downloads = pubSteps.map((s, i) => String(s.uses ?? '').startsWith('actions/download-artifact') ? i : -1).filter(i => i >= 0);
    t.ok('publish は配布物を落とした後・まとめる前に、windows と（mac を作ったときは）mac の両 CPU の印が source の commit と同じかを確かめ、違えば止める', verifyBuilt >= 0 && downloads.length === 2 && downloads.every(i => i < verifyBuilt) && verifyBuilt < merge && verifyBuilt < pub && pubSteps[verifyBuilt].if == null
      && /windows-release\/source-commit\.txt/.test(pubSteps[verifyBuilt].run) && /mac-x64/.test(pubSteps[verifyBuilt].run) && /mac-arm64/.test(pubSteps[verifyBuilt].run) && /-cne \$env:SOURCE_SHA/.test(pubSteps[verifyBuilt].run) && /throw/.test(pubSteps[verifyBuilt].run)
      && pubSteps[verifyBuilt].env?.MAC_RESULT === '${{ needs.mac.result }}');
    // α は source のジョブで、GitHub の守りとデータの形式の番号を確かめる（scripts/release-alpha-guard.mjs。読むだけの権限・秘密なし）
    const alphaGuard = sourceJob?.steps?.find(s => /release-alpha-guard\.mjs/.test(s.run ?? ''));
    t.ok('source のジョブは α のタグのときだけ release-alpha-guard.mjs を、source の commit と origin/main で回す', alphaGuard?.if === "startsWith(env.RELEASE_TAG, 'alpha-')" && /--tag "\$RELEASE_TAG" --sha "\$SOURCE_SHA" --repo "\$GITHUB_REPOSITORY" --base origin\/main/.test(alphaGuard.run) && alphaGuard.env?.GITHUB_TOKEN === '${{ github.token }}' && alphaGuard.env?.SOURCE_SHA === '${{ steps.resolve.outputs.sha }}', JSON.stringify(alphaGuard));
    // α（docs/desktop-releases.md）: v のタグは今までどおり main にある commit だけ。alpha-v のタグは main からの手動実行だけで、
    // origin の integ/* にある commit、かつ α を知るソース（desktop/release-channel.cjs がタグと package.json の版を照らす）だけ
    const sourceJobs = [releaseTests, uiPerf, windows, mac, macSmoke, publishJob];
    t.ok('どの「Validate release source」も、v のタグは main にあるか（merge-base --is-ancestor HEAD origin/main）を確かめる', sourceJobs.every(job => /'\^v\\d\+.*\(-beta\\\.\\d\+\)\?\$'|\^v\[0-9\]\+.*\(-beta\\\.\[0-9\]\+\)\?\$/.test(validateRun(job)) && /merge-base --is-ancestor HEAD origin\/main/.test(validateRun(job))), JSON.stringify(sourceJobs.map(validateRun)));
    t.ok('どの「Validate release source」も、alpha-v のタグは手動実行（workflow_dispatch）・origin の integ/* にある commit・release-channel.cjs の照合を求め、ほかの形は止める', sourceJobs.every(job => {
      const text = validateRun(job);
      return /\^alpha-v(\\d|\[0-9\])\+.*-alpha\\\.(\\d|\[0-9\])\+\$/.test(text) && /workflow_dispatch/.test(text) && /branch -r --contains HEAD/.test(text) && /origin\/integ\//.test(text) && /node desktop\/release-channel\.cjs/.test(text) && /Expected release tag/.test(text);
    }), JSON.stringify(sourceJobs.map(validateRun)));
    t.ok('全部の履歴を取り（integ/* のブランチも見えるように fetch-depth: 0）、source が解いた commit を checkout する', sourceJobs.every(job => job.steps.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.ref === '${{ needs.source.outputs.sha }}')));
    t.ok('source のジョブはワークフローの commit を全部の履歴とタグごと取る（タグと origin/main を読む）', sourceJob?.steps?.some(s => String(s.uses ?? '').startsWith('actions/checkout') && s.with?.['fetch-depth'] === 0 && s.with?.ref == null));
    t.ok('タグの push の起動は正式版の v のタグだけ（先行版のタグは App のトークンで作るので、除かないと 2 本目が走る。alpha-v でも起きない）', JSON.stringify(rel.on.push.tags) === JSON.stringify(['v[0-9]*', '!v[0-9]*-beta.*']), JSON.stringify(rel.on.push));
    t.ok('main の push でも起動する（出すかどうかは plan が決める）', JSON.stringify(rel.on.push.branches) === JSON.stringify(['main']), JSON.stringify(rel.on.push));
    // main の push の run は commit ごとの群にして、待っているタグ・手動の run を置き換えない。タグ・手動は今までどおり 1 本ずつ
    t.ok('連続 push でも進行中の先行版を取り消さず、main だけ同じ群で最新の 1 本を待たせる',
      rel.concurrency?.group === "${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && 'desktop-release-main' || 'desktop-release' }}" &&
      rel.concurrency['cancel-in-progress'] === false, JSON.stringify(rel.concurrency));
    t.ok('plan は読み取り権限だけで、履歴とタグを全部取り、main の push のときだけ版を決める', JSON.stringify(planJob.permissions) === JSON.stringify({ contents: 'read' }) && planJob.steps.some(st => String(st.uses ?? '').startsWith('actions/checkout') && st.with?.['fetch-depth'] === 0 && st.with?.['persist-credentials'] === false) && planJob.steps.some(st => /release-version\.mjs plan --sha "\$GITHUB_SHA".*--repo "\$GITHUB_REPOSITORY"/.test(st.run ?? '')), JSON.stringify(planJob.permissions));
    t.ok('plan から進行中の実行を取り消さない', !planJob.steps.some(st => /cancel-older|gh run cancel/.test(st.run ?? '')));
    const stampSteps = Object.entries(rel.jobs).filter(([, job]) => (job.steps ?? []).some(st => /release-version\.mjs stamp/.test(st.run ?? ''))).map(([id]) => id).sort();
    t.ok('版を書く（stamp）のは、タグを使う全部のジョブ（試験・速さの判定・mac-smoke・mac・windows・publish）の、「Validate release source」より前。ci-gate は版を書かずタグだけ置く', JSON.stringify(stampSteps) === JSON.stringify(['mac', 'mac-smoke', 'publish', 'release-tests', 'release-ui-perf', 'windows'])
      && stampSteps.every(id => { const names = rel.jobs[id].steps.map(st => st.name); return names.indexOf('Stamp beta version') >= 0 && names.indexOf('Stamp beta version') < names.indexOf('Validate release source') && rel.jobs[id].steps[names.indexOf('Stamp beta version')].if === "env.RELEASE_MODE == 'auto'"; })
      && gate.steps.some(st => st.name === 'Place local release tag' && st.if === "env.RELEASE_MODE == 'auto'" && /git tag "\$RELEASE_TAG" "\$SOURCE_SHA"/.test(st.run)), JSON.stringify(stampSteps));
    t.ok('どのジョブの RELEASE_TAG も plan が決めた値（source の outputs）で、inputs.tag・github.ref_name を直接読むのは plan だけ', Object.entries(rel.jobs).every(([id, job]) => id === 'plan' || !/inputs\.tag|github\.ref_name/.test(JSON.stringify(job))) && Object.entries(rel.jobs).filter(([id]) => !['plan', 'source', 'plus-app-release', 'site-rebuild'].includes(id)).every(([, job]) => job.env?.RELEASE_TAG === '${{ needs.source.outputs.tag }}'));
    const guardIdx = publishJob.steps.findIndex(st => st.id === 'guard');
    const publishIdx = publishJob.steps.findIndex(st => st.name === 'Verify and publish');
    t.ok('publish は、先行版（auto）だけ公開の直前に publish-guard を回し、公開済みの先行版が同じか新しければ公開しない（後続の通知も出さない）', guardIdx >= 0 && guardIdx < publishIdx && publishJob.steps[guardIdx].if === "env.RELEASE_MODE == 'auto'" && /release-version\.mjs publish-guard --tag "\$RELEASE_TAG" --sha "\$SOURCE_SHA" --repo "\$GITHUB_REPOSITORY"/.test(publishJob.steps[guardIdx].run) && publishJob.steps[publishIdx].if === "steps.guard.outputs.skip != 'true'" && /published/.test(JSON.stringify(publishJob.outputs)), JSON.stringify([publishJob.steps[guardIdx], publishJob.outputs]));
    t.ok('先行版の公開は 1 本ずつ（待ちは最新の 1 本）。取り消しで公開の途中を切らない', /desktop-publish-beta/.test(String(publishJob.concurrency?.group)) && publishJob.concurrency['cancel-in-progress'] === false, JSON.stringify(publishJob.concurrency));
    // タグの作成は守り（ruleset release tags）が App と管理者にしか許さない。App のトークンは publish のタグ作成だけに渡す
    const appStep = publishJob.steps.find(st => st.id === 'app-token');
    const appUsers = Object.entries(rel.jobs).flatMap(([id, job]) => (job.steps ?? []).filter(st => /PLY_AUTO_RELEASE_APP|app-token|RELEASE_TAG_TOKEN/.test(JSON.stringify(st))).map(st => `${id}/${st.name ?? st.id}`)).sort();
    t.ok('先行版のタグは publish の App のトークンだけで作る（auto のときだけ・contents: write だけ・SHA 固定）。トークンを受けるのは publish-guard の 1 step だけで、Release の作成・draft の掃除は GITHUB_TOKEN',
      appStep?.if === "env.RELEASE_MODE == 'auto'" && /^actions\/create-github-app-token@[0-9a-f]{40}( |$)/.test(String(appStep.uses))
      && appStep.with?.['client-id'] === '${{ vars.PLY_AUTO_RELEASE_APP_CLIENT_ID }}' && appStep.with?.['private-key'] === '${{ secrets.PLY_AUTO_RELEASE_APP_PRIVATE_KEY }}' && appStep.with?.['permission-contents'] === 'write'
      && Object.keys(appStep.with).sort().join() === 'client-id,permission-contents,private-key'
      && publishJob.environment === 'release' && publishJob.steps.findIndex(st => st.id === 'app-token') < guardIdx
      && publishJob.steps[guardIdx].env?.RELEASE_TAG_TOKEN === '${{ steps.app-token.outputs.token }}' && publishJob.steps[guardIdx].env?.GITHUB_TOKEN === '${{ github.token }}'
      && JSON.stringify(appUsers) === JSON.stringify([`publish/${appStep.name}`, `publish/${publishJob.steps[guardIdx].name}`].sort()),
      JSON.stringify([appStep, appUsers, publishJob.environment]));
    t.ok('自動先行版の別の workflow・script は無い（main の push の run が 1 本で出す）', !(await fs.access(path.join(ROOT, '.github/workflows/auto-beta-release.yml')).then(() => true, () => false)) && !(await fs.access(path.join(ROOT, 'scripts/release-auto-beta.mjs')).then(() => true, () => false)));
    // 見える変更が無い先行版の原稿は前の版と同じ「内部の改善」になる。auto は --require-new-notes で止めない（手動の正式版・α は止める）
    const notesRuns = Object.entries(rel.jobs).flatMap(([id, job]) => (job.steps ?? []).filter(st => /release-info\.mjs/.test(st.run ?? '')).map(st => [id, st.run]));
    t.ok('原稿の検査（--require-new-notes）は、auto のときは掛けない（見えない断片だけの先行版を止めない）。手動のときは掛ける',
      notesRuns.length >= 2 && notesRuns.every(([, run]) => /RELEASE_MODE -eq 'auto'/.test(run) && /else\s*\{\s*node scripts\/release-info\.mjs --require-new-notes/.test(run) && /if \(\$env:RELEASE_MODE -eq 'auto'\) \{ node scripts\/release-info\.mjs \}/.test(run)), JSON.stringify(notesRuns));
    const macArtifacts = mac.steps.find(s => String(s.uses ?? '').startsWith('actions/upload-artifact'))?.with?.path ?? '';
    t.ok('mac の配布物は、版の種類のフィード（latest-mac.yml か alpha-mac.yml）を *-mac.yml で拾う', /dist-desktop\/\*-mac\.yml/.test(macArtifacts) && !/latest-mac\.yml/.test(macArtifacts) && /compgen -G 'dist-desktop\/\*-mac\.yml'/.test(verifyMac.run), macArtifacts);
    const winNode = testYml.jobs.test.strategy.matrix.include.find(m => m.os === 'windows-latest').node;
    const nodeOf = job => job.steps.find(s => String(s.uses).startsWith('actions/setup-node'))?.with?.['node-version'];
    t.ok('release の Node は test.yml の Windows の脚と同じ版', [windows, releaseTests].every(job => String(nodeOf(job)) === String(winNode)), `${nodeOf(windows)} / ${nodeOf(releaseTests)} / ${winNode}`);
  }
}
