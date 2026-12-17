// merge queue で全統合試験が落ちたときの PR へのコメントの確かめ（scripts/comment-merge-group-failure.mjs、test.yml の merge-group-failure-comment）。
// GitHub は呼ばない。API は偽物で、同じ run・同じ attempt で 1 回だけ書くこと、取り消された run や別の枝には書かないこと、
// コメントの前に PR がもうキューに居ない（mergeQueueEntry が null）こととマージされていないことを確かめること（キューに居る・外れた・マージ済み）を確かめる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_FAILED_JOBS,
  MAX_QUEUE_WAIT_MS,
  QUEUE_POLL_MS,
  failedSuitesFromLog,
  ghTextArgs,
  hasNotice,
  main,
  noticeMarker,
  notifyMergeGroupFailure,
  parsePrFromRef,
  renderComment,
  waitUntilOutOfQueue,
} from '../../scripts/comment-merge-group-failure.mjs';

export const name = 'merge-group-failure-comment';
export const title = 'merge queue で落ちた PR に落ちた job・suite・run の URL を 1 回だけコメントする';

const REPO = 'OzEngineJP/pleiad';
const REF = `gh-readonly-queue/main/pr-954-${'a'.repeat(40)}`;
const RUN_ID = '49561871980';
const ATTEMPT = '1';
const RUN_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const failLog = [
  '2026-12-16T03:00:00.0000000Z   OK  通った判定',
  '2026-12-16T03:00:01.0000000Z   失敗  2 / 30 判定（2 / 5 本）',
  '2026-12-16T03:00:01.0000000Z   [design-tokens] トークンの生成物が最新でない',
  '2026-12-16T03:00:01.0000000Z   [design-tokens] 2 つ目の判定（同じ suite は 1 回だけ）',
  '2026-12-16T03:00:01.0000000Z   [mobile-icons] アイコンが古い',
  '',
].join('\n');

const defaultRun = (over = {}) => ({
  id: Number(RUN_ID),
  event: 'merge_group',
  head_branch: REF,
  run_attempt: Number(ATTEMPT),
  status: 'in_progress',
  conclusion: null,
  ...over,
});
const defaultJobs = [
  { id: 11, name: 'test (windows-latest, 22.16, 2/3)', conclusion: 'failure' },
  { id: 12, name: 'browser (2)', conclusion: 'failure' },
  { id: 13, name: 'ui', conclusion: 'success' },
  { id: 14, name: 'test-summary', conclusion: 'failure' },
];

const OUT_OF_QUEUE = { merged: false, state: 'OPEN', mergeQueueEntry: null };
const IN_QUEUE = { merged: false, state: 'OPEN', mergeQueueEntry: { state: 'QUEUED' } };
const MERGED = { merged: true, state: 'MERGED', mergeQueueEntry: null };

function fakeApi({ run = defaultRun(), jobs = defaultJobs, logs = new Map([[11, failLog], [12, '']]), comments = [], queue = [OUT_OF_QUEUE], fail = {} } = {}) {
  const calls = [];
  const posts = [];
  const graphqlCalls = [];
  const sleeps = [];
  const api = (apiPath) => {
    calls.push(apiPath);
    if (apiPath === `repos/${REPO}/actions/runs/${RUN_ID}`) {
      if (fail.run) throw new Error('run boom');
      return run;
    }
    if (apiPath.startsWith(`repos/${REPO}/actions/runs/${RUN_ID}/attempts/`) && apiPath.includes('/jobs?per_page=100')) {
      if (fail.jobs) throw new Error('jobs boom');
      return { jobs };
    }
    const c = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments\?per_page=100&page=(\d+)$/.exec(apiPath);
    if (c) {
      if (fail.comments) throw new Error('comments boom');
      const page = Number(c[2]);
      return page === 1 ? comments : [];
    }
    throw new Error(`unexpected GET ${apiPath}`);
  };
  const text = async (apiPath) => {
    calls.push(apiPath);
    const m = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(apiPath);
    if (!m) throw new Error(`unexpected log ${apiPath}`);
    if (fail.logs) throw new Error('logs boom');
    if (!logs.has(Number(m[1]))) throw new Error('no log');
    return logs.get(Number(m[1]));
  };
  const post = async (apiPath, body) => {
    if (fail.post) throw new Error('post boom');
    posts.push({ apiPath, body });
  };
  // queue の最後の要素は、その後ずっと同じ状態として返す
  const graphql = async (query, variables) => {
    graphqlCalls.push({ query, variables });
    if (fail.graphql) throw new Error('graphql boom');
    const state = queue[Math.min(graphqlCalls.length - 1, queue.length - 1)];
    if (state === null) return { repository: { pullRequest: null } };
    return { repository: { pullRequest: { merged: state.merged, state: state.state, mergeQueueEntry: state.mergeQueueEntry } } };
  };
  return { api, text, post, graphql, calls, posts, graphqlCalls: graphqlCalls, sleeps };
}

const invoke = (fake, over = {}) => notifyMergeGroupFailure({
  api: fake.api, text: fake.text, post: fake.post, graphql: fake.graphql, repo: REPO, ref: REF, runId: RUN_ID, attempt: ATTEMPT, runUrl: RUN_URL,
  needs: { 'test-summary': { result: 'failure' } }, log: () => {}, sleep: async (ms) => { fake.sleeps.push(ms); }, ...over,
});

export default async function (t) {
  // ---- 部品
  t.ok('仮ブランチ名から PR の番号を読む（main 向けの仮ブランチでなければ null）',
    parsePrFromRef(REF)?.pr === 954 && parsePrFromRef(`refs/heads/${REF}`)?.pr === 954
    && parsePrFromRef(`gh-readonly-queue/develop/pr-954-${'a'.repeat(40)}`) === null
    && parsePrFromRef('gh-readonly-queue/main/pr-0-' + 'a'.repeat(40)) === null
    && parsePrFromRef('main') === null && parsePrFromRef(null) === null);
  t.ok('job のログから落ちた suite の名前を重複なしで拾う。全て通過・空は何も拾わない',
    failedSuitesFromLog(failLog).join() === 'design-tokens,mobile-icons'
    && failedSuitesFromLog('  全て通過  30 / 30 判定 / 5 本\n  [x] 題').length === 0 && failedSuitesFromLog('').length === 0);
  // 実際の job のログ（job 154204152754）と同じ形の数行。制御文字（ANSI）や罫線が混ざっても suite 名が取れる
  const realShapeLog = [
    '2026-12-17T09:54:31.7796955Z \x1b[31m##[error]\x1b[0m 端末の制御文字を含む行',
    '2026-12-17T09:54:31.7797517Z ────────────────────────────────────────────────',
    '2026-12-17T09:54:31.7797987Z   失敗  0 / 27 判定（1 / 1 本）',
    '2026-12-17T09:54:31.7798154Z ',
    '2026-12-17T09:54:31.7798389Z   [browser-pages] 画面のページ・表示・更新・検索が通る',
    '2026-12-17T09:54:31.7799025Z     例外  page.evaluate: Error: invalid-url',
    '2026-12-17T09:54:31.7799490Z               at Object.display (http://localhost:45141/web/browser-unify.mjs:522:25)',
    '',
  ].join('\n');
  t.ok('実際の job のログと同じ形の行（0 / 27 判定・[suite] の行）から suite 名を取れる',
    failedSuitesFromLog(realShapeLog).join() === 'browser-pages', JSON.stringify(failedSuitesFromLog(realShapeLog)));
  {
    // ghText は制御文字を含むログを読めるよう --allow-escape-sequences を付ける
    t.ok('ghText は gh api に --allow-escape-sequences を付ける（端末の制御文字を含むログを読むため）',
      ghTextArgs('repos/OzEngineJP/pleiad/actions/jobs/154204152754/logs').join(' ') === 'api --allow-escape-sequences repos/OzEngineJP/pleiad/actions/jobs/154204152754/logs',
      JSON.stringify(ghTextArgs('repos/OzEngineJP/pleiad/actions/jobs/154204152754/logs')));
  }
  const marker = noticeMarker({ runId: RUN_ID, attempt: ATTEMPT });
  t.ok('印は同じ run・同じ attempt のときだけ一致する',
    hasNotice([{ body: 'hi' }, { body: marker }], { runId: RUN_ID, attempt: ATTEMPT }) === true
    && hasNotice([{ body: noticeMarker({ runId: RUN_ID, attempt: 2 }) }], { runId: RUN_ID, attempt: ATTEMPT }) === false
    && hasNotice([{ body: noticeMarker({ runId: 1, attempt: ATTEMPT }) }], { runId: RUN_ID, attempt: ATTEMPT }) === false
    && hasNotice(null, { runId: RUN_ID, attempt: ATTEMPT }) === false);
  const md = renderComment({ runId: RUN_ID, attempt: ATTEMPT, runUrl: RUN_URL, failedJobs: ['browser (2)'], suites: ['design-tokens'] });
  t.ok('コメントに印・落ちた job・落ちた suite・run の URL を書く',
    md.startsWith(marker) && md.includes('`browser (2)`') && md.includes('`design-tokens`') && md.includes(RUN_URL) && md.includes('もう一度キューに入れてください'), md);
  const manyJobs = Array.from({ length: MAX_FAILED_JOBS + 3 }, (_, i) => `job ${i}`);
  t.ok('落ちた job が多いときは先頭から MAX_FAILED_JOBS 件までと「ほか N 件」を書く',
    renderComment({ runId: RUN_ID, attempt: ATTEMPT, failedJobs: manyJobs }).includes(`ほか 3 件`));

  // ---- コメントする・しない
  {
    const fake = fakeApi();
    const result = await invoke(fake);
    t.ok('落ちた job の名前・ログから取れた suite の名前・run の URL を、その PR に 1 回コメントする',
      result.outcome === 'commented' && result.pr === 954 && result.failedJobs.join() === 'test (windows-latest, 22.16, 2/3),browser (2),test-summary'
      && result.suites.join() === 'design-tokens,mobile-icons'
      && fake.posts.length === 1 && fake.posts[0].apiPath === `repos/${REPO}/issues/954/comments`
      && fake.posts[0].body.startsWith(marker) && fake.posts[0].body.includes('`design-tokens`') && fake.posts[0].body.includes('`browser (2)`')
      && fake.posts[0].body.includes(RUN_URL), JSON.stringify(result));
    t.ok('落ちた job のログだけを読む（成功した job のログは読まない）',
      fake.calls.some((p) => p.endsWith('/actions/jobs/11/logs')) && fake.calls.some((p) => p.endsWith('/actions/jobs/12/logs'))
      && fake.calls.some((p) => p.endsWith('/actions/jobs/14/logs')) && !fake.calls.some((p) => p.endsWith('/actions/jobs/13/logs')), JSON.stringify(fake.calls));
  }
  {
    const fake = fakeApi({ comments: [{ body: '別のコメント' }, { body: noticeMarker({ runId: RUN_ID, attempt: ATTEMPT }) }] });
    const result = await invoke(fake);
    t.ok('同じ run・同じ attempt のコメントが既にあれば二度書かない（キュー・マージの問い合わせもしない）', result.outcome === 'skipped' && result.reason === 'already-commented' && fake.posts.length === 0 && fake.graphqlCalls.length === 0, JSON.stringify(result));
    const retry = fakeApi({ comments: [{ body: noticeMarker({ runId: RUN_ID, attempt: 1 }) }], run: defaultRun({ run_attempt: 2 }) });
    const again = await invoke(retry, { attempt: '2' });
    t.ok('再実行で attempt が変われば、その attempt の失敗は書ける', again.outcome === 'commented' && retry.posts.length === 1, JSON.stringify(again));
  }
  {
    const notQueue = await invoke(fakeApi(), { ref: 'refs/heads/main' });
    const notFailed = await invoke(fakeApi(), { needs: { 'test-summary': { result: 'cancelled' } } });
    t.ok('main 向けの仮ブランチでない・test-summary が失敗でない（取り消しなど）ときは書かない',
      notQueue.outcome === 'skipped' && notQueue.reason === 'not-queue-ref'
      && notFailed.outcome === 'skipped' && notFailed.reason === 'test-summary-not-failed');
    const cancelled = await invoke(fakeApi({ run: defaultRun({ conclusion: 'cancelled' }) }));
    t.ok('取り消された run（後ろの PR の巻き添え）には書かない', cancelled.outcome === 'skipped' && cancelled.reason === 'cancelled');
    const pushRun = await invoke(fakeApi({ run: defaultRun({ event: 'push' }) }));
    const otherBranch = await invoke(fakeApi({ run: defaultRun({ head_branch: 'gh-readonly-queue/main/pr-955-' + 'b'.repeat(40) }) }));
    const otherAttempt = await invoke(fakeApi({ run: defaultRun({ run_attempt: 2 }) }));
    t.ok('merge_group でない run・別の枝の run・attempt が変わった run には書かない',
      pushRun.outcome === 'skipped' && pushRun.reason === 'not-merge-group-run'
      && otherBranch.outcome === 'skipped' && otherBranch.reason === 'head-branch-mismatch'
      && otherAttempt.outcome === 'skipped' && otherAttempt.reason === 'run-attempt-changed', JSON.stringify([pushRun, otherBranch, otherAttempt]));
  }
  {
    const fake = fakeApi({ fail: { jobs: true, logs: true } });
    const result = await invoke(fake);
    t.ok('job の一覧が取れなくても needs の失敗名でコメントし、ログが取れなくても job 名だけでコメントする',
      result.outcome === 'commented' && result.failedJobs.join() === 'test-summary' && result.suites.length === 0 && fake.posts.length === 1, JSON.stringify(result));
    const noComments = fakeApi({ fail: { comments: true } });
    const r2 = await invoke(noComments);
    t.ok('既存のコメントを読めなければ二重を避けて書かない', r2.outcome === 'skipped' && r2.reason.startsWith('comments-unreadable') && noComments.posts.length === 0, JSON.stringify(r2));
    const badPost = fakeApi({ fail: { post: true } });
    const r3 = await invoke(badPost);
    t.ok('コメントを書けなくても例外にしない（警告の結果を返す）', r3.outcome === 'skipped' && r3.reason.startsWith('post-failed'), JSON.stringify(r3));
    const noRun = fakeApi({ fail: { run: true } });
    const r4 = await invoke(noRun);
    t.ok('run を読めなければ書かない（安全側）', r4.outcome === 'skipped' && r4.reason.startsWith('run-unreadable') && noRun.posts.length === 0, JSON.stringify(r4));
  }

  // ---- コメントの前に、その PR がもうキューに居ないこと・まだマージされていないことを確かめる
  {
    t.ok('待ちは 5 秒おき・最大 60 秒（60 秒は 5 秒の倍数）', QUEUE_POLL_MS === 5000 && MAX_QUEUE_WAIT_MS === 60000 && MAX_QUEUE_WAIT_MS % QUEUE_POLL_MS === 0);

    // キューに居る（前の PR の壊れで落ちた後ろの PR）: 60 秒確かめ直しても居るままなら書かない
    const inQueue = fakeApi({ queue: [IN_QUEUE] });
    const r1 = await invoke(inQueue);
    t.ok('キューに居るままなら（数秒おきに最大 60 秒確かめ直して）コメントしない',
      r1.outcome === 'skipped' && r1.reason === 'still-in-queue' && inQueue.posts.length === 0
      && inQueue.sleeps.length === MAX_QUEUE_WAIT_MS / QUEUE_POLL_MS && inQueue.sleeps.every((ms) => ms === QUEUE_POLL_MS)
      && inQueue.graphqlCalls.length === MAX_QUEUE_WAIT_MS / QUEUE_POLL_MS + 1
      && inQueue.graphqlCalls.every((c) => c.variables?.owner === 'OzEngineJP' && c.variables?.name === 'pleiad' && c.variables?.number === 954)
      && /mergeQueueEntry/.test(inQueue.graphqlCalls[0].query) && /merged/.test(inQueue.graphqlCalls[0].query), JSON.stringify([r1, inQueue.sleeps.length, inQueue.graphqlCalls.length]));

    // 外れる処理が少し遅れて、途中でキューから外れる: 外れたのを見てからコメントする
    const leaves = fakeApi({ queue: [IN_QUEUE, IN_QUEUE, OUT_OF_QUEUE] });
    const r2 = await invoke(leaves);
    t.ok('キューに居る間に外れたら、外れたのを確かめてからコメントする',
      r2.outcome === 'commented' && leaves.posts.length === 1 && leaves.sleeps.join() === `${QUEUE_POLL_MS},${QUEUE_POLL_MS}` && leaves.graphqlCalls.length === 3, JSON.stringify([r2, leaves.sleeps]));

    // マージ済み: コメントしない
    const merged = fakeApi({ queue: [MERGED] });
    const r3 = await invoke(merged);
    t.ok('マージ済みの PR にはコメントしない', r3.outcome === 'skipped' && r3.reason === 'already-merged' && merged.posts.length === 0 && merged.sleeps.length === 0, JSON.stringify(r3));
    const mergedEntry = fakeApi({ queue: [{ merged: true, state: 'MERGED', mergeQueueEntry: { state: 'MERGING' } }] });
    const r3b = await invoke(mergedEntry);
    t.ok('マージ済み（キューから外れる前の状態）でもコメントしない', r3b.outcome === 'skipped' && r3b.reason === 'already-merged' && mergedEntry.posts.length === 0, JSON.stringify(r3b));

    // PR が無い・問い合わせが失敗: 安全側で書かない
    const missing = fakeApi({ queue: [null] });
    const r4 = await invoke(missing);
    t.ok('PR が見つからなければコメントしない', r4.outcome === 'skipped' && r4.reason === 'pr-not-found' && missing.posts.length === 0, JSON.stringify(r4));
    const bad = fakeApi({ fail: { graphql: true } });
    const r5 = await invoke(bad);
    t.ok('キュー・マージの問い合わせが失敗したらコメントしない（安全側）', r5.outcome === 'skipped' && r5.reason.startsWith('queue-unreadable') && bad.posts.length === 0, JSON.stringify(r5));

    // waitUntilOutOfQueue を直接（待ちの上限の境界）
    const sleeps = [];
    const out = await waitUntilOutOfQueue({
      graphql: async () => ({ repository: { pullRequest: { merged: false, state: 'OPEN', mergeQueueEntry: { state: 'QUEUED' } } } }),
      repo: REPO, pr: 954, sleep: async (ms) => { sleeps.push(ms); }, pollMs: 1000, maxWaitMs: 3000, log: () => {},
    });
    t.ok('waitUntilOutOfQueue は maxWaitMs を超えて待たず、居るままなら ok:false（still-in-queue）', out.ok === false && out.reason === 'still-in-queue' && sleeps.join() === '1000,1000,1000', JSON.stringify([out, sleeps]));
  }

  // ---- CLI（環境変数と要約）
  {
    const fake = fakeApi();
    const dir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || '.', 'merge-group-comment-'));
    const summary = path.join(dir, 'summary.md');
    const logs = [];
    try {
      const code = await main({
        GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: RUN_ID, GITHUB_RUN_ATTEMPT: ATTEMPT,
        MERGE_GROUP_REF: REF, NEEDS_JSON: JSON.stringify({ 'test-summary': { result: 'failure' } }),
        GITHUB_SERVER_URL: 'https://github.com', GITHUB_STEP_SUMMARY: summary,
      }, { api: fake.api, text: fake.text, post: fake.post, graphql: fake.graphql, log: (s) => logs.push(s), sleep: async () => {} });
      const text = fs.readFileSync(summary, 'utf8');
      t.ok('CLI は環境変数から PR・run を読んでコメントし、job のまとめに残す',
        code === 0 && fake.posts.length === 1 && fake.posts[0].body.includes(RUN_URL) && text.includes('PR #954') && text.includes('design-tokens'), text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---- workflow の形（権限はこの job だけ）
  {
    const { parse } = await import('yaml');
    const wf = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/test.yml'), 'utf8'));
    const job = wf.jobs['merge-group-failure-comment'];
    t.ok('test-summary が失敗した merge_group のときだけ、取り消しでも起きて（!cancelled()）走る',
      JSON.stringify(job?.needs) === JSON.stringify(['test-summary'])
      && job.if === "${{ !cancelled() && github.event_name == 'merge_group' && needs.test-summary.result == 'failure' }}", JSON.stringify([job?.needs, job?.if]));
    t.ok('コメントの job だけが pull-requests: write と actions: read を持ち、ほかの job の権限は広げない',
      JSON.stringify(job.permissions) === JSON.stringify({ contents: 'read', actions: 'read', 'pull-requests': 'write' })
      && Object.entries(wf.jobs).filter(([, j]) => /"write"/.test(JSON.stringify(j.permissions ?? {}))).map(([id]) => id).join() === 'merge-group-failure-comment'
      && Object.entries(wf.jobs).filter(([, j]) => /pull-requests/.test(JSON.stringify(j.permissions ?? {}))).map(([id]) => id).join() === 'merge-group-failure-comment'
      && wf.permissions?.contents === 'read' && Object.keys(wf.permissions ?? {}).join() === 'contents',
    JSON.stringify(Object.fromEntries(Object.entries(wf.jobs).filter(([, j]) => j.permissions).map(([id, j]) => [id, j.permissions]))));
    const step = job.steps.find((s) => s.run === 'node scripts/comment-merge-group-failure.mjs');
    const checkout = job.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    const uses = job.steps.map((s) => s.uses).filter(Boolean);
    t.ok('仮ブランチ名・needs・github.token だけを渡し、資格情報を残さず、action は commit の SHA で固定、秘密は使わない',
      step?.env?.MERGE_GROUP_REF === '${{ github.ref_name }}' && step.env.NEEDS_JSON === '${{ toJSON(needs) }}' && step.env.GH_TOKEN === '${{ github.token }}'
      && checkout?.with?.['persist-credentials'] === false
      && uses.length > 0 && uses.every((u) => /@[0-9a-f]{40}$/.test(u))
      && !JSON.stringify(job).includes('secrets.'), JSON.stringify([step?.env, checkout?.with, uses]));
  }
}
