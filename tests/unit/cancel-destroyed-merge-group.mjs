// merge queue の組み直しで消えた仮ブランチの古い test run だけを止める確かめ（.github/workflows/merge-queue-cleanup.yml、scripts/cancel-destroyed-merge-group.mjs）。
// GitHub は呼ばず、偽の API で現行 ref・古い ref・main への取り込み・再実行・別 PR を確かめる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  WORKFLOW_PATH,
  parseQueueBranch,
  newRunTarget,
  oldRunDecision,
  mergeState,
  cancelDestroyedMergeGroup,
  githubActionsApi,
} from '../../scripts/cancel-destroyed-merge-group.mjs';

export const name = 'cancel-destroyed-merge-group';
export const title = '新しい merge queue run を現役と確かめ、同じ PR の消えた古い test run だけを止める';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = 'OzEngineJP/pleiad';
const WORKFLOW = { id: 364722610, path: WORKFLOW_PATH, state: 'active' };
const OLD_BASE = '1'.repeat(40);
const NEW_BASE = '2'.repeat(40);
const OLD_SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const OLD_BRANCH = `gh-readonly-queue/main/pr-954-${OLD_BASE}`;
const NEW_BRANCH = `gh-readonly-queue/main/pr-954-${NEW_BASE}`;
const OTHER_BRANCH = `gh-readonly-queue/main/pr-955-${OLD_BASE}`;

const baseRun = (over = {}) => ({
  id: 100,
  path: WORKFLOW_PATH,
  event: 'merge_group',
  head_branch: OLD_BRANCH,
  head_sha: OLD_SHA,
  workflow_id: WORKFLOW.id,
  run_attempt: 1,
  status: 'in_progress',
  conclusion: null,
  created_at: '2026-12-15T07:58:02Z',
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  ...over,
});
const oldRun = (over = {}) => baseRun({ id: 49492777955, ...over });
const newRun = (over = {}) => baseRun({
  id: 49492959783,
  head_branch: NEW_BRANCH,
  head_sha: NEW_SHA,
  status: 'queued',
  created_at: '2026-12-15T07:59:15Z',
  ...over,
});
const targetOf = (run = newRun()) => newRunTarget(run, REPO);

function fakeApi({ runs = [], refs = {}, compare = {}, postResult = { accepted: true, status: 202 }, failGet = null, individualRuns = new Map() } = {}) {
  const calls = [];
  const posts = [];
  const allRuns = new Map(runs.map((r) => [r.id, r]));
  const get = async (apiPath) => {
    calls.push(['GET', apiPath]);
    if (failGet?.(apiPath)) throw new Error('api failed');
    if (apiPath.endsWith('/actions/workflows/test.yml')) return WORKFLOW;
    if (apiPath.includes('/git/ref/heads/')) {
      const branch = apiPath.split('/git/ref/heads/')[1];
      const value = typeof refs === 'function' ? refs(branch) : refs[branch];
      return value ?? null;
    }
    if (apiPath.includes(`/actions/workflows/${WORKFLOW.id}/runs?`)) {
      const query = new URLSearchParams(apiPath.split('?')[1]);
      const status = query.get('status');
      const page = runs.filter((r) => r.status === status);
      return { total_count: page.length, workflow_runs: page };
    }
    if (apiPath.includes('/compare/main...')) {
      const sha = apiPath.split('/compare/main...')[1];
      return { status: compare[sha] ?? 'diverged' };
    }
    const one = apiPath.match(/\/actions\/runs\/(\d+)$/);
    if (one) return individualRuns.get(Number(one[1])) ?? allRuns.get(Number(one[1])) ?? null;
    throw new Error(`unexpected GET ${apiPath}`);
  };
  const post = async (apiPath) => {
    posts.push(apiPath);
    return postResult;
  };
  return { get, post, calls, posts };
}

const invoke = (api, trigger = newRun()) => cancelDestroyedMergeGroup({ get: api.get, post: api.post, repo: REPO, triggerRun: trigger, log: () => {} });

export default async function (t) {
  // ---- run の判定
  {
    t.ok('枝名から同じ PR 番号を読む', parseQueueBranch(NEW_BRANCH)?.pr === 954 && parseQueueBranch('gh-readonly-queue/develop/pr-954-' + NEW_BASE) === null);
    const target = targetOf();
    t.ok('新しい merge_group の test run を現役確認の起点にできる', target.ok === true && target.pr === 954 && target.branch === NEW_BRANCH && target.headSha === NEW_SHA, JSON.stringify(target));
    const expected = { workflowId: WORKFLOW.id, repo: REPO };
    t.ok('同じ PR・別の枝・先に作られた初回の動作中 test run は候補', oldRunDecision(oldRun(), target, expected).cancel === true);
    t.ok('別 PR は候補にすら入らない', oldRunDecision(oldRun({ head_branch: OTHER_BRANCH }), target, expected).related === false);
    t.ok('同じ枝・同じ run・後から作られた runは残す',
      oldRunDecision(newRun(), target, expected).why === 'same-branch'
      && oldRunDecision(oldRun({ id: target.id }), target, expected).why === 'same-run'
      && oldRunDecision(oldRun({ id: target.id + 1, created_at: '2026-12-15T08:00:00Z' }), target, expected).why === 'not-earlier');
    t.ok('作成時刻が新しい run と同じか後なら残す', oldRunDecision(oldRun({ created_at: newRun().created_at }), target, expected).why === 'not-earlier');
    t.ok('再実行・終了済み・別 workflow・push は残す',
      oldRunDecision(oldRun({ run_attempt: 2 }), target, expected).why === 'rerun'
      && oldRunDecision(oldRun({ status: 'completed', conclusion: 'failure' }), target, expected).why === 'status:completed'
      && oldRunDecision(oldRun({ workflow_id: 1 }), target, expected).why === 'identity'
      && oldRunDecision(oldRun({ event: 'push' }), target, expected).why === 'identity');
    t.ok('main の compare は identical/behind だけ merged、ahead/diverged は未取り込み、それ以外は不明',
      mergeState({ status: 'identical' }) === 'merged' && mergeState({ status: 'behind' }) === 'merged'
      && mergeState({ status: 'ahead' }) === 'unmerged' && mergeState({ status: 'diverged' }) === 'unmerged'
      && mergeState(null) === 'unknown');
  }

  // 一覧の件数がずれたときは、再取得した明細だけを使う。
  for (const [label, pages, expected, reads] of [
    ['一時的な不足から回復', [{ total_count: 1, workflow_runs: [] }], 'cancelled', 2],
    ['読み直しで候補が消えた', [{ total_count: 2, workflow_runs: [oldRun()] }, { total_count: 0, workflow_runs: [] }], 'noop', 2],
    ['不足が続く', Array(2).fill({ total_count: 2, workflow_runs: [oldRun()] }), 'skipped', 2],
    ['総数を超える明細が続く', Array(2).fill({ total_count: 0, workflow_runs: [oldRun()] }), 'skipped', 2],
    ['ページ上限超過', [{ total_count: 101, workflow_runs: [oldRun()] }], 'skipped', 1],
    ['再取得の応答が不正', [{ total_count: 2, workflow_runs: [oldRun()] }, null], 'error', 2],
  ]) {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } } });
    const get = api.get;
    let count = 0;
    api.get = async (p) => {
      if (p.includes('status=in_progress') && count++ < pages.length) return pages[count - 1];
      return get(p);
    };
    let outcome;
    try { outcome = (await invoke(api)).outcome; } catch (err) {
      if (err.message !== 'Unreadable in_progress runs') throw err;
      outcome = 'error';
    }
    t.ok(label, outcome === expected && count === reads && api.posts.length === (expected === 'cancelled' ? 1 : 0));
  }

  // ---- 全体: 必要な条件がそろうときだけ止める
  {
    const trigger = newRun();
    const runs = [
      trigger,
      oldRun(),
      oldRun({ id: 49492777001, run_attempt: 2 }),
      oldRun({ id: 49492777002, status: 'completed', conclusion: 'cancelled' }),
      oldRun({ id: 49492777003, head_branch: OTHER_BRANCH }),
      oldRun({ id: 49492777004, event: 'push', head_branch: 'alpha-v1.2.3-alpha.1', status: 'queued' }),
    ];
    const api = fakeApi({ runs, refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } }, compare: { [OLD_SHA]: 'diverged' } });
    const result = await invoke(api, trigger);
    t.ok('新しい ref が現存して sha が一致し、古い ref が無く、main 未取り込みの初回 run だけを止める',
      result.outcome === 'cancelled' && result.cancelled.length === 1 && result.cancelled[0] === oldRun().id
      && api.posts.length === 1 && api.posts[0].endsWith(`/actions/runs/${oldRun().id}/cancel`),
      JSON.stringify({ result, posts: api.posts }));
    t.ok('別 PR・再実行・完了済み・α の push・新しい run 自身には POST しない', api.posts.every((p) => p.endsWith(`/actions/runs/${oldRun().id}/cancel`)), JSON.stringify(api.posts));
    t.ok('active な status ごとに run を読む', ['requested', 'queued', 'in_progress', 'waiting', 'pending'].every((s) => api.calls.some(([, p]) => p.includes(`status=${s}`))), JSON.stringify(api.calls.filter(([, p]) => p.includes('/runs?'))));
  }

  {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: {}, compare: { [OLD_SHA]: 'diverged' } });
    const result = await invoke(api);
    t.ok('新しい ref が無い・sha が違えば、古い run を探しに行かず残す',
      result.cancelled.length === 0 && api.posts.length === 0 && !api.calls.some(([, p]) => p.includes('/runs?')), JSON.stringify({ result, calls: api.calls }));
  }

  {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } }, [OLD_BRANCH]: { object: { sha: '0'.repeat(40) } } }, compare: { [OLD_SHA]: 'diverged' } });
    const result = await invoke(api);
    t.ok('古い ref が残っている・同名で作り直されている場合は安全側に残す', result.cancelled.length === 0 && api.posts.length === 0 && result.skipped.some((s) => s.includes('old-ref-exists')), JSON.stringify(result));
  }

  for (const status of ['identical', 'behind']) {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } }, compare: { [OLD_SHA]: status } });
    const result = await invoke(api);
    t.ok(`main へ取り込み済み（compare ${status}）の run は公開の再利用のため残す`, result.cancelled.length === 0 && api.posts.length === 0 && result.skipped.some((s) => s.includes('main-merged')), JSON.stringify(result));
  }

  {
    const original = oldRun();
    const api = fakeApi({
      runs: [newRun(), original],
      refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } },
      compare: { [OLD_SHA]: 'ahead' },
      individualRuns: new Map([[original.id, oldRun({ run_attempt: 2 })], [newRun().id, newRun()]]),
    });
    const result = await invoke(api);
    t.ok('cancel 前に再実行へ変わっていれば残す', result.cancelled.length === 0 && api.posts.length === 0 && result.skipped.some((s) => s.includes('changed-before-cancel')), JSON.stringify(result));
  }

  {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } }, compare: { [OLD_SHA]: 'diverged' }, failGet: (p) => p.includes('/compare/main...') });
    let error = null;
    try { await invoke(api); } catch (err) { error = err; }
    t.ok('main への取り込みを読めなければ POST しない（API 失敗は安全側）', error != null && api.posts.length === 0, String(error));
  }

  {
    const api = fakeApi({ runs: [newRun(), oldRun()], refs: { [NEW_BRANCH]: { object: { sha: NEW_SHA } } }, compare: { [OLD_SHA]: 'diverged' }, postResult: { accepted: false, status: 409 } });
    const result = await invoke(api);
    t.ok('cancel が受け付けられなければ止めたことにしない', result.cancelled.length === 0 && result.skipped.some((s) => s.includes('cancel-not-accepted')), JSON.stringify(result));
  }

  // ---- workflow の形: workflow_run(requested)、既定ブランチ、最小権限
  {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'merge-queue-cleanup.yml'), 'utf8');
    const wf = parse(text);
    t.ok('test workflow の requested を gh-readonly-queue/main/** で受ける',
      Object.keys(wf.on).join(',') === 'workflow_run'
      && JSON.stringify(wf.on.workflow_run.workflows) === JSON.stringify(['test'])
      && JSON.stringify(wf.on.workflow_run.types) === JSON.stringify(['requested'])
      && JSON.stringify(wf.on.workflow_run.branches) === JSON.stringify(['gh-readonly-queue/main/**']), JSON.stringify(wf.on));
    t.ok('Actions が checks_requested だけしか動かさない merge_group destroyed には依存しない', !text.includes('destroyed]') && wf.on.merge_group === undefined, text.match(/merge_group|destroyed/)?.[0] ?? '');
    t.ok('merge_group の run だけを対象にする', wf.jobs['cancel-obsolete-test-run'].if === "github.event.workflow_run.event == 'merge_group'", wf.jobs['cancel-obsolete-test-run'].if);
    t.ok('workflow 全体は read だけ、job だけ actions: write を持つ',
      wf.permissions?.contents === 'read' && wf.permissions?.actions === undefined
      && Object.keys(wf.jobs['cancel-obsolete-test-run'].permissions ?? {}).sort().join(',') === 'actions,contents'
      && wf.jobs['cancel-obsolete-test-run'].permissions?.actions === 'write'
      && wf.jobs['cancel-obsolete-test-run'].permissions?.contents === 'read', JSON.stringify({ top: wf.permissions, job: wf.jobs['cancel-obsolete-test-run'].permissions }));
    const uses = wf.jobs['cancel-obsolete-test-run'].steps.filter((s) => s.uses).map((s) => s.uses);
    t.ok('使う action は commit の SHA で固定', uses.length > 0 && uses.every((u) => /@[0-9a-f]{40}$/.test(u)), JSON.stringify(uses));
    const checkout = wf.jobs['cancel-obsolete-test-run'].steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    t.ok('既定ブランチの信頼したコードだけを読み、資格情報を残さない',
      checkout?.with?.ref === '${{ github.event.repository.default_branch }}' && checkout?.with?.['persist-credentials'] === false, JSON.stringify(checkout));
    const step = wf.jobs['cancel-obsolete-test-run'].steps.find((s) => s.run === 'node scripts/cancel-destroyed-merge-group.mjs');
    t.ok('起こした run の payload と github.token だけを渡す', step?.env?.WORKFLOW_RUN_JSON === '${{ toJSON(github.event.workflow_run) }}' && step?.env?.GH_TOKEN === '${{ github.token }}', JSON.stringify(step?.env));
  }

  // ---- API の小さな部品
  {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push([url, init.method, init.headers.Authorization]);
      if (init.method === 'POST') return { ok: true, status: 202, text: async () => '' };
      if (url.includes('/missing')) return { ok: false, status: 404, text: async () => '{"message":"missing"}' };
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    };
    const api = githubActionsApi({ token: 'secret-token', apiUrl: 'https://api.invalid', fetchImpl, timeoutMs: 1000 });
    t.ok('GET の 404 は null、POST の 202 は accepted', (await api.get('/missing')) === null && (await api.post('/repos/x/y/actions/runs/1/cancel')).accepted === true);
    t.ok('Authorization にはトークンを付けるが、URL には入れない', seen.every(([, , authorization]) => authorization === 'Bearer secret-token') && seen.every(([url]) => !url.includes('secret-token')), JSON.stringify(seen.map(([url, method]) => [url, method])));
  }
}
