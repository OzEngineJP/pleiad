// main に入った後の全統合試験の「始める判定・緑の版の選び方・赤の原因の候補」の確かめ（scripts/main-integration.mjs）。
// GitHub は呼ばない。API は偽物、git は一時のリポジトリで確かめる。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_INTERVAL_MINUTES,
  WORKFLOW_PATH,
  decideStart,
  isDuplicate,
  isVerifiedRun,
  lastTestedSha,
  latestVerified,
  main,
  parseCommits,
  parseInterval,
  renderSuspects,
  runSha,
  suspectsFor,
  verifySha,
  failedSuitesFromLog,
  hasNotice,
  noticeMarker,
  notifyCandidates,
  renderNotice,
} from '../../scripts/main-integration.mjs';

export const name = 'main-integration';
export const title = 'main の全統合試験を始める判定・緑の版の選び方・赤の原因の候補';

const REPO = 'OzEngineJP/pleiad';
const sha = (c) => c.repeat(40);
const T0 = Date.parse('2026-12-16T03:00:00Z');
const minutes = (n) => n * 60_000;
const iso = (ms) => new Date(ms).toISOString();

let nextId = 1000;
const run = (over = {}) => {
  const id = over.id ?? nextId++;
  return {
    id,
    path: WORKFLOW_PATH,
    event: 'workflow_dispatch',
    head_branch: 'main',
    display_title: `Main integration ${sha('a')}`,
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    created_at: iso(T0),
    run_started_at: iso(T0),
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...over,
    id,
  };
};
const titled = (c, over = {}) => run({ display_title: `Main integration ${sha(c)}`, ...over });
const verifiedJob = (r, over = {}) => ({ id: r.id * 10, run_id: r.id, run_attempt: r.run_attempt, name: 'verified', status: 'completed', conclusion: 'success', ...over });

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

export default async function (t) {
  // ---- run の名前・間隔
  t.ok('run の名前から試験した commit を読む（別の名前・短い sha は読まない）',
    runSha(titled('b')) === sha('b') && runSha(run({ display_title: 'Main integration abc' })) === null && runSha(run({ display_title: 'Evaluation release' })) === null);
  t.ok('間隔は未設定で 30 分、0 は間隔なし、数字以外は既定に戻して警告する',
    parseInterval(undefined).minutes === DEFAULT_INTERVAL_MINUTES && DEFAULT_INTERVAL_MINUTES === 30
    && parseInterval('').minutes === 30 && parseInterval('0').minutes === 0 && parseInterval(' 45 ').minutes === 45
    && parseInterval('abc').minutes === 30 && !!parseInterval('abc').warning && parseInterval('-5').minutes === 30 && parseInterval('99999').minutes === 30);

  // ---- 始める判定
  const decide = (runs, over = {}) => decideStart({ repo: REPO, head: sha('b'), runs, now: T0 + minutes(60), intervalMinutes: 30, ...over });
  t.ok('走った run が無ければ、先端をすぐ始める', decide([]).start === true);
  t.ok('走っている run・待っている run があれば始めない（走っている間に入った変更は次の 1 本にまとまる）',
    decide([titled('a', { status: 'in_progress', conclusion: null })]).start === false
    && decide([titled('a', { status: 'queued', conclusion: null })]).start === false);
  t.ok('先端がもう試験済み（緑でも赤でも）なら始めない。取り消しだけは数えない',
    decide([titled('b')]).start === false && decide([titled('b', { conclusion: 'failure' })]).start === false
    && decide([titled('b', { conclusion: 'cancelled' })]).start === true);
  t.ok('前の開始から間隔が経っていなければ始めず、経っていれば始める',
    decide([titled('a', { run_started_at: iso(T0 + minutes(45)) })]).start === false
    && decide([titled('a', { run_started_at: iso(T0 + minutes(30)) })]).start === true
    && decide([titled('a', { run_started_at: iso(T0 + minutes(30) + 1000) })]).start === false);
  // 前の run が終わった直後（16:27Z に終わり、16:28Z に gate が呼ばれた）。先端が前の版より新しければ、間隔を待たずに始める
  const justDone = titled('a', { run_started_at: iso(T0 + minutes(40)) });
  const afterDone = { now: T0 + minutes(60) + minutes(1) };
  t.ok('前の run が終わっていて、先端がそれより新しい（headAhead）なら、間隔の途中でもすぐ始める',
    decide([justDone], afterDone).start === false
    && decide([justDone], { ...afterDone, headAhead: true }).start === true
    && decide([justDone], { ...afterDone, headAhead: false }).start === false
    && decide([justDone], { ...afterDone, headAhead: null }).start === false);
  t.ok('間隔を待たずに始めるのは、走っている run が無いときだけ。走っている run があれば、先端が新しくても始めない',
    decide([justDone, titled('c', { status: 'in_progress', conclusion: null })], { ...afterDone, headAhead: true }).start === false
    && decide([justDone, titled('c', { status: 'queued', conclusion: null })], { ...afterDone, headAhead: true }).start === false);
  t.ok('先端が試験済みなら、新しくても始めない。終わるところの run（afterRunId）が前の run でも、すぐ始める',
    decide([titled('b')], { headAhead: true }).start === false
    && decide([titled('a', { id: 777, status: 'in_progress', conclusion: null, run_started_at: iso(T0 + minutes(55)) })], { afterRunId: 777, headAhead: true }).start === true
    && decide([titled('a', { id: 777, status: 'in_progress', conclusion: null, run_started_at: iso(T0 + minutes(55)) })], { afterRunId: 777 }).start === false);
  t.ok('直前に試験した版は、開始が最も新しい終わった run の版（取り消し・別の workflow・走っている run は数えない。afterRunId は数える）',
    lastTestedSha({ repo: REPO, runs: [titled('a', { run_started_at: iso(T0) }), titled('c', { run_started_at: iso(T0 + minutes(20)) }), titled('d', { run_started_at: iso(T0 + minutes(30)), conclusion: 'cancelled' }),
      titled('e', { run_started_at: iso(T0 + minutes(40)), path: '.github/workflows/other.yml' }), titled('f', { run_started_at: iso(T0 + minutes(50)), status: 'in_progress', conclusion: null })] }) === sha('c')
    && lastTestedSha({ repo: REPO, runs: [titled('a'), titled('f', { id: 777, run_started_at: iso(T0 + minutes(50)), status: 'in_progress', conclusion: null })], afterRunId: 777 }) === sha('f')
    && lastTestedSha({ repo: REPO, runs: [] }) === null);
  t.ok('間隔 0 は、前の開始の直後でも始める', decide([titled('a', { run_started_at: iso(T0 + minutes(59)) })], { intervalMinutes: 0 }).start === true);
  // Main integration の最後の job（rearm）から gate を起こした場合。起こした run はまだ in_progress に見える
  const finishing = titled('a', { id: 777, status: 'in_progress', conclusion: null, run_started_at: iso(T0 + minutes(45)) });
  t.ok('終わるところの run（afterRunId）は、まだ in_progress でも「走っている」に数えない。別の走っている run は数える',
    decide([finishing]).start === false && decide([finishing], { afterRunId: 777, intervalMinutes: 0 }).start === true
    && decide([finishing, titled('c', { status: 'queued', conclusion: null })], { afterRunId: 777, intervalMinutes: 0 }).start === false
    && decide([finishing], { afterRunId: 778, intervalMinutes: 0 }).start === false);
  t.ok('終わるところの run が試した版は「試験済み」に、開始の時刻は間隔に、そのまま使う',
    decide([titled('b', { id: 777, status: 'in_progress', conclusion: null })], { afterRunId: 777, intervalMinutes: 0 }).start === false
    && decide([finishing], { afterRunId: 777 }).start === false
    && decide([finishing], { afterRunId: 777, now: T0 + minutes(45) + minutes(30) }).start === true);
  t.ok('終わるところの run が取り消されていれば、数えない（試験済みにも間隔にも）',
    decide([titled('b', { id: 777, status: 'in_progress', conclusion: 'cancelled', run_started_at: iso(T0 + minutes(55)) })], { afterRunId: 777 }).start === true);
  t.ok('取り消された run は間隔に数えない', decide([titled('a', { conclusion: 'cancelled', run_started_at: iso(T0 + minutes(55)) })]).start === true);
  t.ok('別の workflow・別の branch・別のリポジトリ・別の event の run は数えない',
    decide([
      titled('b', { path: '.github/workflows/other.yml' }),
      titled('b', { head_branch: 'feature' }),
      titled('b', { event: 'push' }),
      titled('b', { head_repository: { full_name: 'x/fork' } }),
      titled('a', { status: 'in_progress', conclusion: null, path: '.github/workflows/other.yml' }),
    ]).start === true);
  let thrown = false;
  try { decide([], { head: 'main' }); } catch { thrown = true; }
  t.ok('先端が 40 桁の commit でなければ止まる', thrown);

  // ---- 二重の dispatch
  const dup = (runs, over = {}) => isDuplicate({ repo: REPO, sha: sha('b'), runId: 2000, runs, now: T0 + minutes(1), ...over });
  t.ok('同じ版を直前に別の run が起こしていれば二重。後から来た方（id が大きい）だけが止まる',
    dup([titled('b', { id: 1999, created_at: iso(T0 + 30_000) })]) === true
    && dup([titled('b', { id: 2001, created_at: iso(T0 + 30_000) })]) === false
    && dup([titled('b', { id: 1999, created_at: iso(T0 - minutes(10)) })]) === false
    && dup([titled('c', { id: 1999, created_at: iso(T0 + 30_000) })]) === false
    && dup([titled('b', { id: 1999, created_at: iso(T0 + 30_000), conclusion: 'cancelled' })]) === false);

  // ---- 緑の印
  const green = titled('b', { id: 3000 });
  t.ok('緑の印は、成功した run と、最新の attempt の verified の成功が両方そろったとき',
    isVerifiedRun({ repo: REPO, run: green, jobs: [verifiedJob(green)] }) === true
    && isVerifiedRun({ repo: REPO, run: green, jobs: [verifiedJob(green, { conclusion: 'skipped' })] }) === false
    && isVerifiedRun({ repo: REPO, run: green, jobs: [] }) === false
    && isVerifiedRun({ repo: REPO, run: green, jobs: [verifiedJob(green, { name: 'integration' })] }) === false
    && isVerifiedRun({ repo: REPO, run: green, jobs: [verifiedJob(green, { run_attempt: 2 })] }) === false
    && isVerifiedRun({ repo: REPO, run: green, jobs: [verifiedJob(green, { run_id: 1 })] }) === false
    && isVerifiedRun({ repo: REPO, run: { ...green, conclusion: 'failure' }, jobs: [verifiedJob(green)] }) === false
    && isVerifiedRun({ repo: REPO, run: { ...green, display_title: 'Main integration x' }, jobs: [verifiedJob(green)] }) === false
    && isVerifiedRun({ repo: REPO, run: { ...green, head_branch: 'feature' }, jobs: [verifiedJob(green)] }) === false
    && isVerifiedRun({ repo: REPO, run: { ...green, event: 'push' }, jobs: [verifiedJob(green)] }) === false
    && isVerifiedRun({ repo: REPO, run: { ...green, path: '.github/workflows/other.yml' }, jobs: [verifiedJob(green)] }) === false
    && isVerifiedRun({ repo: REPO, run: green, jobs: null }) === false);

  // ---- merge commit・squash の読み方と赤の要約
  const raw = [
    ['1'.repeat(40), 'Merge pull request #1352 from OzEngineJP/pleiad/pleiad-bb9a', 'Plus のコメントの一覧を直す\n\n本文'],
    ['2'.repeat(40), '試験を直す (#1357)', ''],
    ['3'.repeat(40), '直接 push した変更', ''],
  ].map(([s, subject, body]) => `${s}\x1f${subject}\x1f${body}\x1e`).join('\n');
  const commits = parseCommits(raw);
  t.ok('merge commit は PR の番号と本文の 1 行目（PR の題）、squash は題の末尾の番号、どちらでもなければ番号なし',
    commits.length === 3 && commits[0].pr === 1352 && commits[0].title === 'Plus のコメントの一覧を直す'
    && commits[1].pr === 1357 && commits[1].title === '試験を直す' && commits[2].pr === null && commits[2].title === '直接 push した変更',
  JSON.stringify(commits));
  const md = renderSuspects({ sha: sha('b'), lastGreen: sha('a'), commits, failedJobs: ['test (linux)'], runUrl: 'https://example.com/run/1' });
  t.ok('赤の要約に、前に緑だった版・落ちた job・PR の番号と題を書く',
    md.includes('#1352 Plus のコメントの一覧を直す') && md.includes('#1357 試験を直す') && md.includes('PR の番号なし') && md.includes('`test (linux)`')
    && md.includes(sha('a').slice(0, 8)) && md.includes('https://example.com/run/1'), md);
  t.ok('緑の版が見つからないときも、その旨と直近の変更を書く', renderSuspects({ sha: sha('b'), lastGreen: null, commits, failedJobs: [] }).includes('前に緑だった版が見つからない'));

  // ---- 候補の PR への知らせ（落ちた suite の名前・二重に書かない）
  const failLog = [
    '2026-12-16T03:00:00.0000000Z   OK  通った判定',
    '2026-12-16T03:00:01.0000000Z   失敗  2 / 30 判定（2 / 5 本）',
    '2026-12-16T03:00:01.0000000Z   [design-tokens] トークンの生成物が最新でない',
    '2026-12-16T03:00:01.0000000Z   [design-tokens] 2 つ目の判定（同じ suite は 1 回だけ）',
    '2026-12-16T03:00:01.0000000Z   [mobile-icons] アイコンが古い',
    '',
  ].join('\n');
  t.ok('job のログから、落ちた suite の名前を重複なしで拾う。全て通過のログ・空は何も拾わない',
    failedSuitesFromLog(failLog).join() === 'design-tokens,mobile-icons'
    && failedSuitesFromLog('  全て通過  30 / 30 判定 / 5 本\n  [x] 題').length === 0 && failedSuitesFromLog('').length === 0 && failedSuitesFromLog(null).length === 0,
  JSON.stringify(failedSuitesFromLog(failLog)));
  const noticeArgs = { runId: 4242, lastGreen: sha('a') };
  const notice = renderNotice({ sha: sha('b'), ...noticeArgs, runUrl: 'https://example.com/run/4242', suites: ['design-tokens', 'mobile-icons'], failedJobs: ['test (linux)'], candidates: 3 });
  t.ok('知らせに、印・落ちた suite・run の URL・原因なら直す旨を書く。suite が取れないときは落ちた job を書く',
    notice.startsWith(noticeMarker(noticeArgs)) && notice.includes('`design-tokens`') && notice.includes('`mobile-icons`') && notice.includes('https://example.com/run/4242')
    && notice.includes('revert') && !notice.includes('test (linux)')
    && renderNotice({ sha: sha('b'), ...noticeArgs, failedJobs: ['test (linux)'], candidates: 1 }).includes('`test (linux)`'), notice);
  t.ok('同じ run・同じ「前に緑だった版」の知らせがあれば書かない。別の赤（別の run・別の緑の版）なら書く',
    hasNotice([{ body: 'hi' }, { body: noticeMarker(noticeArgs) }], noticeArgs) === true
    && hasNotice([{ body: noticeMarker({ runId: 1, lastGreen: sha('a') }) }], noticeArgs) === true
    && hasNotice([{ body: noticeMarker({ runId: 4242, lastGreen: sha('c') }) }], noticeArgs) === true
    && hasNotice([{ body: noticeMarker({ runId: 1, lastGreen: sha('c') }) }], noticeArgs) === false
    && hasNotice([{ body: '<!-- pleiad-main-red run=abc since=zz -->' }, {}, { body: null }], noticeArgs) === false && hasNotice(null, noticeArgs) === false);

  const notifyEnv = (over = {}) => {
    const posted = []; const existing = new Map(); const logs = [];
    const api = async (p) => {
      const m = /issues\/(\d+)\/comments/.exec(p);
      if (!m) throw new Error(`unexpected ${p}`);
      if (over.listFails?.includes(Number(m[1]))) throw new Error('list boom');
      return existing.get(Number(m[1])) ?? [];
    };
    const text = async (p) => { if (over.textFails) throw new Error('log boom'); if (!/jobs\/(\d+)\/logs/.test(p)) throw new Error(`unexpected ${p}`); return failLog; };
    const post = async (p, body) => { const n = Number(/issues\/(\d+)\/comments/.exec(p)[1]); if (over.postFails?.includes(n)) throw new Error('post boom'); posted.push({ n, body }); };
    return { posted, existing, logs, api, text, post, log: (s) => logs.push(s) };
  };
  const notifyBase = { repo: REPO, sha: sha('b'), runId: 4242, lastGreen: sha('a'), runUrl: 'https://example.com/run/4242', failedJobs: ['test (linux)'], failedJobIds: [11, 12],
    commits: [{ sha: sha('1'), pr: 7, title: 'a' }, { sha: sha('2'), pr: null, title: '直接 push' }, { sha: sha('3'), pr: 5, title: 'b' }, { sha: sha('4'), pr: 7, title: 'a の続き' }] };
  const n1 = notifyEnv();
  const r1 = await notifyCandidates({ ...notifyBase, ...n1 });
  t.ok('候補の各 PR（番号があるものだけ・同じ番号は 1 回）に、落ちた suite の名前と run の URL を 1 回ずつ書く',
    r1.posted.join() === '7,5' && n1.posted.length === 2 && n1.posted.every((p) => p.body.includes('`design-tokens`') && p.body.includes('`mobile-icons`') && p.body.includes('https://example.com/run/4242')), JSON.stringify(r1));
  const n2 = notifyEnv();
  n2.existing.set(7, [{ body: noticeMarker({ runId: 4242, lastGreen: sha('a') }) }]);
  n2.existing.set(5, [{ body: noticeMarker({ runId: 4000, lastGreen: sha('a') }) }]);
  const r2 = await notifyCandidates({ ...notifyBase, ...n2 });
  t.ok('同じ run・同じ赤の間の知らせが既にある PR には書かない（2 回目の run でも二重にしない）', r2.skipped.join() === '7,5' && n2.posted.length === 0, JSON.stringify(r2));
  const n3 = notifyEnv();
  const r3 = await notifyCandidates({ ...notifyBase, ...n3, lastGreen: null });
  t.ok('前に緑だった版が分からないときは、候補が広すぎるので書かない', r3.posted.length === 0 && n3.posted.length === 0);
  const n4 = notifyEnv({ postFails: [7] });
  const r4 = await notifyCandidates({ ...notifyBase, ...n4 });
  t.ok('1 件の PR に書けなくても、warning にして残りの PR に書く（全体は止めない）',
    r4.failed.join() === '7' && r4.posted.join() === '5' && n4.logs.some((l) => l.startsWith('::warning::#7')), JSON.stringify(r4));
  const n5 = notifyEnv({ textFails: true });
  const r5 = await notifyCandidates({ ...notifyBase, ...n5 });
  t.ok('ログが読めなくても、落ちた job の名前で知らせる', r5.posted.length === 2 && n5.posted[0].body.includes('`test (linux)`') && !n5.posted[0].body.includes('落ちた suite:'), JSON.stringify(n5.posted[0]?.body));
  const many = Array.from({ length: 30 }, (_, i) => ({ sha: sha('5'), pr: 100 + i, title: `p${i}` }));
  const n6 = notifyEnv();
  const r6 = await notifyCandidates({ ...notifyBase, ...n6, commits: many });
  t.ok('候補が多いときは、新しい方から 20 件までにだけ書く', r6.posted.length === 20 && r6.posted[0] === 100 && n6.logs.some((l) => l.includes('30 件')), JSON.stringify(r6.posted));

  // ---- 一時のリポジトリで: 最新の緑の版・赤の原因の候補（merge commit は GitHub と同じ形）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'main-integration-'));
  try {
    git(dir, 'init', '-q', '-b', 'main');
    const commit = (message) => { fs.writeFileSync(path.join(dir, 'f.txt'), `${message}\n${Math.random()}`); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };
    const mergePr = (n, title) => {
      git(dir, 'checkout', '-q', '-b', `pr${n}`);
      commit(`pr${n} の変更`);
      git(dir, 'checkout', '-q', 'main');
      git(dir, 'merge', '-q', '--no-ff', `pr${n}`, '-m', `Merge pull request #${n} from OzEngineJP/pr${n}`, '-m', title);
      return git(dir, 'rev-parse', 'HEAD');
    };
    commit('初期');
    const m1 = mergePr(1, '最初の変更');
    const m2 = mergePr(2, '2 番目の変更');
    const m3 = mergePr(3, '3 番目の変更');
    const m4 = mergePr(4, '4 番目の変更');
    git(dir, 'update-ref', 'refs/remotes/origin/main', m4);

    const runs = [
      titled('0', { id: 5001, display_title: `Main integration ${m1}` }),
      titled('0', { id: 5002, display_title: `Main integration ${m2}` }),
      titled('0', { id: 5003, display_title: `Main integration ${m3}`, conclusion: 'failure' }),
      titled('0', { id: 5004, display_title: `Main integration ${m4}`, conclusion: 'failure' }),
    ];
    const verifiedByRun = new Map([[5001, true], [5002, true]]);
    const calls = [];
    // 本物の ghApi は同期（Promise を返さない）。偽物も、同期の版と非同期の版の両方で確かめる
    const apiSync = (p) => {
      calls.push(p);
      if (p.includes('/runs?')) {
        const q = new URLSearchParams(p.split('?')[1]);
        const wanted = q.get('status');
        return { workflow_runs: runs.filter((r) => !wanted || r.conclusion === wanted).sort((a, b) => b.id - a.id) };
      }
      const m = /actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(p);
      if (m) { const r = runs.find((x) => x.id === Number(m[1])); return { jobs: verifiedByRun.get(r.id) ? [verifiedJob(r)] : [] }; }
      const j = /actions\/runs\/(\d+)\/jobs/.exec(p);
      if (j) return { jobs: [{ id: 901, name: 'test (linux)', conclusion: 'failure' }, { id: 902, name: 'ui', conclusion: 'success' }] };
      const c = /issues\/(\d+)\/comments/.exec(p);
      if (c) return [];
      throw new Error(`unexpected ${p}`);
    };
    const api = async (p) => apiSync(p);
    t.ok('緑の最新の版は、緑の印がある版のうち main で最も新しいもの（赤の run は選ばない）', (await latestVerified({ api, repo: REPO, root: dir })) === m2);
    t.ok('緑の印が無ければ空', (await (async () => { verifiedByRun.clear(); return latestVerified({ api, repo: REPO, root: dir }); })()) === null);
    verifiedByRun.set(5001, true); verifiedByRun.set(5002, true);
    t.ok('指定した版の全統合試験が緑かを確かめる（緑の版は通り、赤・未試験は通らない）',
      (await verifySha({ api, repo: REPO, sha: m2 })).ok === true && (await verifySha({ api, repo: REPO, sha: m3 })).ok === false && (await verifySha({ api, repo: REPO, sha: sha('9') })).ok === false);
    const found = await suspectsFor({ api, repo: REPO, root: dir, sha: m4, runId: 5004 });
    t.ok('赤の原因の候補は、前に緑だった版（m2）の後に入った PR（#3・#4）だけ。落ちた job も付ける',
      found.lastGreen === m2 && found.commits.map((c) => c.pr).join() === '4,3' && found.commits[0].title === '4 番目の変更' && found.failedJobs.join() === 'test (linux)',
    JSON.stringify(found));
    const foundSync = await suspectsFor({ api: apiSync, repo: REPO, root: dir, sha: m4, runId: 5004 });
    t.ok('api が同期（本物の ghApi と同じ。Promise を返さない）でも、原因の候補と落ちた job が同じに取れる',
      foundSync.lastGreen === m2 && foundSync.commits.map((c) => c.pr).join() === '4,3' && foundSync.failedJobs.join() === 'test (linux)', JSON.stringify(foundSync));
    t.ok('api が同期でも、緑の最新の版・指定した版の確認が取れる',
      (await latestVerified({ api: apiSync, repo: REPO, root: dir })) === m2 && (await verifySha({ api: apiSync, repo: REPO, sha: m2 })).ok === true);
    const failingJobsApi = (p) => { if (/runs\/\d+\/jobs/.test(p) && !/attempts/.test(p)) throw new Error('boom'); return apiSync(p); };
    const failingJobsAsync = async (p) => failingJobsApi(p);
    const survived = await suspectsFor({ api: failingJobsApi, repo: REPO, root: dir, sha: m4, runId: 5004 });
    const survivedAsync = await suspectsFor({ api: failingJobsAsync, repo: REPO, root: dir, sha: m4, runId: 5004 });
    t.ok('落ちた job の一覧が取れなくても（同期の例外でも非同期の失敗でも）、原因の候補は出す',
      survived.failedJobs.length === 0 && survived.commits.length === 2 && survivedAsync.failedJobs.length === 0 && survivedAsync.commits.length === 2);
    const reportOut = path.join(dir, 'report.md');
    const savedSummary = process.env.GITHUB_STEP_SUMMARY;
    process.env.GITHUB_STEP_SUMMARY = reportOut;
    const logSave = console.log; console.log = () => {};
    let reportCode;
    try { reportCode = await main(['report', '--repo', REPO, '--sha', m4, '--run-id', '5004'], { api: apiSync, root: dir }); } finally {
      console.log = logSave;
      if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY; else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    }
    t.ok('report（赤の要約）は同期の api でも 0 で終わり、PR の番号と題を要約に書く',
      reportCode === 0 && fs.readFileSync(reportOut, 'utf8').includes('#4 4 番目の変更'));
    // --notify true: 候補の PR（#4・#3）に 1 回ずつ書く。付けなければ書かない
    const posts = []; const readLogs = [];
    const deps = { api: apiSync, root: dir, text: async (p) => { readLogs.push(p); return failLog; }, post: async (p, body) => { posts.push({ p, body }); } };
    process.env.GITHUB_STEP_SUMMARY = reportOut;
    console.log = () => {};
    let notifyCode; let plainCode;
    try {
      plainCode = await main(['report', '--repo', REPO, '--sha', m4, '--run-id', '5004'], deps);
      const afterPlain = posts.length;
      notifyCode = await main(['report', '--repo', REPO, '--sha', m4, '--run-id', '5004', '--notify', 'true'], deps);
      posts.afterPlain = afterPlain;
    } finally {
      console.log = logSave;
      if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY; else process.env.GITHUB_STEP_SUMMARY = savedSummary;
    }
    t.ok('report は --notify true のときだけ、候補の PR に落ちた suite の名前を書く（ログは落ちた job のものを読む）',
      plainCode === 0 && notifyCode === 0 && posts.afterPlain === 0 && posts.map((x) => x.p.split('/')[4]).join() === '4,3'
      && readLogs.join() === `repos/${REPO}/actions/jobs/901/logs` && posts.every((x) => x.body.includes('`design-tokens`')), JSON.stringify([posts.afterPlain, posts.map((x) => x.p), readLogs]));
    verifiedByRun.clear();
    const none =await suspectsFor({ api, repo: REPO, root: dir, sha: m4, runId: 0 });
    t.ok('緑の版が無いときは、直近の変更を並べる', none.lastGreen === null && none.commits.length >= 4, JSON.stringify(none.commits.map((c) => c.pr)));

    // CLI（GITHUB_OUTPUT・GITHUB_STEP_SUMMARY への書き出し）
    const out = path.join(dir, 'out.txt');
    const summary = path.join(dir, 'summary.md');
    const saved = { out: process.env.GITHUB_OUTPUT, sum: process.env.GITHUB_STEP_SUMMARY, interval: process.env.INTERVAL_MINUTES };
    process.env.GITHUB_OUTPUT = out; process.env.GITHUB_STEP_SUMMARY = summary; process.env.INTERVAL_MINUTES = '0';
    const cliRuns = [];
    const cliApi = async (p) => {
      if (p === `repos/${REPO}/branches/main`) return { commit: { sha: sha('c') } };
      return { workflow_runs: cliRuns };
    };
    const log = console.log; const err = console.error; console.log = () => {}; console.error = () => {};
    let code; let badCode; let outAfter; let outWithout; let badAfter;
    const savedAfter = process.env.AFTER_RUN_ID;
    try {
      code = await main(['decide', '--repo', REPO], { api: cliApi, root: dir, now: T0 });
      badCode = await main(['verify', '--repo', REPO, '--sha', 'nope'], { api: cliApi, root: dir });
      const outFirst = fs.readFileSync(out, 'utf8');
      // gate を rearm から起こした場合: 終わるところの run 777 は in_progress だが、AFTER_RUN_ID で除く
      cliRuns.push(titled('a', { id: 777, status: 'in_progress', conclusion: null, run_started_at: iso(T0 - minutes(5)) }));
      fs.writeFileSync(out, '');
      delete process.env.AFTER_RUN_ID;
      await main(['decide', '--repo', REPO], { api: cliApi, root: dir, now: T0 });
      outWithout = fs.readFileSync(out, 'utf8');
      fs.writeFileSync(out, '');
      process.env.AFTER_RUN_ID = '777';
      await main(['decide', '--repo', REPO], { api: cliApi, root: dir, now: T0 });
      outAfter = fs.readFileSync(out, 'utf8');
      process.env.AFTER_RUN_ID = 'abc';
      badAfter = await main(['decide', '--repo', REPO], { api: cliApi, root: dir, now: T0 });
      saved.first = outFirst;
    } finally {
      console.log = log; console.error = err;
      for (const [k, v] of [['GITHUB_OUTPUT', saved.out], ['GITHUB_STEP_SUMMARY', saved.sum], ['INTERVAL_MINUTES', saved.interval], ['AFTER_RUN_ID', savedAfter]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    t.ok('decide は start と sha を GITHUB_OUTPUT に書く。sha が正しくなければ usage で止まる',
      code === 0 && saved.first === `start=true\nsha=${sha('c')}\n` && badCode === 2, saved.first);
    t.ok('decide は、環境変数 AFTER_RUN_ID の run を走っているに数えない（無ければ数える）。数字でなければ usage で止まる',
      outWithout === `start=false\nsha=${sha('c')}\n` && outAfter === `start=true\nsha=${sha('c')}\n` && badAfter === 2, JSON.stringify([outWithout, outAfter, badAfter]));

    // 前の run が終わった直後の decide: 間隔（30 分）の途中でも、先端が前の版より新しければ始める。compare が取れなければ間隔を待つ
    const decideCli = async (compare, runsNow) => {
      const saved2 = { out: process.env.GITHUB_OUTPUT, sum: process.env.GITHUB_STEP_SUMMARY, interval: process.env.INTERVAL_MINUTES, after: process.env.AFTER_RUN_ID };
      process.env.GITHUB_OUTPUT = out; process.env.GITHUB_STEP_SUMMARY = summary; delete process.env.INTERVAL_MINUTES; delete process.env.AFTER_RUN_ID;
      fs.writeFileSync(out, '');
      const compared = [];
      const api2 = async (p) => {
        if (p === `repos/${REPO}/branches/main`) return { commit: { sha: sha('c') } };
        if (p.includes('/compare/')) { compared.push(p); return compare(p); }
        return { workflow_runs: runsNow };
      };
      const l = console.log; console.log = () => {};
      try { await main(['decide', '--repo', REPO], { api: api2, root: dir, now: T0 + minutes(1) }); } finally {
        console.log = l;
        for (const [k, v] of [['GITHUB_OUTPUT', saved2.out], ['GITHUB_STEP_SUMMARY', saved2.sum], ['INTERVAL_MINUTES', saved2.interval], ['AFTER_RUN_ID', saved2.after]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      }
      return { out: fs.readFileSync(out, 'utf8'), compared };
    };
    const finished = [titled('a', { run_started_at: iso(T0 - minutes(10)) })];
    const ahead = await decideCli(() => ({ status: 'ahead' }), finished);
    const behind = await decideCli(() => ({ status: 'behind' }), finished);
    const broken = await decideCli(() => { throw new Error('compare boom'); }, finished);
    const running = await decideCli(() => ({ status: 'ahead' }), [...finished, titled('b', { status: 'in_progress', conclusion: null, run_started_at: iso(T0 - minutes(5)) })]);
    t.ok('decide は、前の run が終わっていて先端が新しい（compare が ahead）ときは、間隔の途中でも start=true。新しくない・比べられない・走っている run があるときは始めない',
      ahead.out === `start=true\nsha=${sha('c')}\n` && ahead.compared.join() === `repos/${REPO}/compare/${sha('a')}...${sha('c')}`
      && behind.out === `start=false\nsha=${sha('c')}\n` && broken.out === `start=false\nsha=${sha('c')}\n` && running.out === `start=false\nsha=${sha('c')}\n`,
    JSON.stringify([ahead, behind.out, broken.out, running.out]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
