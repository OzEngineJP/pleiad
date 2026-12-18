import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  buildGitAuthEnv,
  checkMergeGroupHead,
  evaluateQueueCommits,
  gitPullRequestHeads,
  gitQueueCommits,
  main,
  parseLsRemotePullHeads,
  parseMergePrFromSubject,
  parseQueueRef,
  resultMessage,
} from '../../scripts/check-merge-group-head.mjs';

export const name = 'merge-group-head';
export const title = 'merge queue が古い PR head を試しているときに重い試験の前に落とす';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = '1'.repeat(40);
const TESTED = 'a'.repeat(40);
const CURRENT = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const MERGE_FIRST = 'd'.repeat(40);
const TESTED_FIRST = 'e'.repeat(40);
const CURRENT_FIRST = 'f'.repeat(40);
const REF = `refs/heads/gh-readonly-queue/main/pr-954-${BASE}`;
const BRANCH_REF = `gh-readonly-queue/main/pr-954-${BASE}`;

const singleCommit = (over = {}) => [{
  sha: MERGE,
  parents: [BASE, TESTED],
  subject: 'Merge pull request #954 from OzEngineJP/pleiad/pr-954',
  ...over,
}];

const batchCommits = () => [
  { sha: MERGE, parents: [MERGE_FIRST, TESTED], subject: 'Merge pull request #954 from OzEngineJP/pleiad/pr-954' },
  { sha: MERGE_FIRST, parents: [BASE, TESTED_FIRST], subject: 'Merge pull request #953 from OzEngineJP/pleiad/pr-953' },
];

const invoke = (over = {}) => checkMergeGroupHead({
  ref: REF,
  headSha: MERGE,
  baseSha: BASE,
  readCommits: () => singleCommit(),
  readPrHeads: async () => new Map([[954, TESTED]]),
  ...over,
});

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_TERMINAL_PROMPT: '0',
    },
  }).trim();
}

function setupGitFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-group-head-git-'));
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  fs.mkdirSync(remote);
  fs.mkdirSync(work);
  git(remote, ['init', '--bare']);
  git(work, ['init', '-b', 'main']);
  git(work, ['remote', 'add', 'origin', remote]);

  fs.writeFileSync(path.join(work, 'base.txt'), 'base\n');
  git(work, ['add', 'base.txt']);
  git(work, ['commit', '-m', 'base']);
  const baseSha = git(work, ['rev-parse', 'HEAD']);

  // PR #953
  git(work, ['checkout', '-b', 'pr-953', baseSha]);
  fs.writeFileSync(path.join(work, 'pr953.txt'), 'v1\n');
  git(work, ['add', 'pr953.txt']);
  git(work, ['commit', '-m', 'pr 953 v1']);
  const pr953v1 = git(work, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(work, 'pr953.txt'), 'v2\n');
  git(work, ['add', 'pr953.txt']);
  git(work, ['commit', '-m', 'pr 953 v2']);
  const pr953v2 = git(work, ['rev-parse', 'HEAD']);

  // PR #954
  git(work, ['checkout', '-b', 'pr-954', baseSha]);
  fs.writeFileSync(path.join(work, 'pr954.txt'), 'v1\n');
  git(work, ['add', 'pr954.txt']);
  git(work, ['commit', '-m', 'pr 954 v1']);
  const pr954v1 = git(work, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(work, 'pr954.txt'), 'v2\n');
  git(work, ['add', 'pr954.txt']);
  git(work, ['commit', '-m', 'pr 954 v2']);
  const pr954v2 = git(work, ['rev-parse', 'HEAD']);

  // 1 本目のマージ（PR #953 v1 を base にマージ）
  git(work, ['checkout', '-B', 'queue-1', baseSha]);
  git(work, ['merge', '--no-ff', pr953v1, '-m', 'Merge pull request #953 from OzEngineJP/pr-953']);
  const merge953 = git(work, ['rev-parse', 'HEAD']);

  // 2 本目のマージ（PR #954 v1 を merge953 にマージ）
  git(work, ['checkout', '-B', 'queue-2', merge953]);
  git(work, ['merge', '--no-ff', pr954v1, '-m', 'Merge pull request #954 from OzEngineJP/pr-954']);
  const merge954 = git(work, ['rev-parse', 'HEAD']);

  // remote に refs/pull/<n>/head を作る
  git(work, ['push', 'origin', `${pr953v1}:refs/pull/953/head`, `${pr954v1}:refs/pull/954/head`]);

  return { dir, remote, work, baseSha, pr953v1, pr953v2, pr954v1, pr954v2, merge953, merge954 };
}

export default async function (t) {
  {
    t.ok('main 向けの仮ブランチ名から PR 番号と base の sha を読む',
      parseQueueRef(REF)?.pr === 954 && parseQueueRef(REF)?.baseSha === BASE
      && parseQueueRef(BRANCH_REF)?.pr === 954
      && parseQueueRef('gh-readonly-queue/develop/pr-954-' + BASE) === null
      && parseQueueRef('gh-readonly-queue/main/pr-abc-' + BASE) === null
      && parseQueueRef('gh-readonly-queue/main/pr-954-' + '1'.repeat(39)) === null);
    t.ok('マージコミットの題名から PR 番号を読む',
      parseMergePrFromSubject('Merge pull request #1455 from OzEngineJP/pleiad/pleiad-a408') === 1455
      && parseMergePrFromSubject('Merge branch main') === null);
    const parsed = parseLsRemotePullHeads(`${TESTED}\trefs/pull/954/head\n${CURRENT}\trefs/pull/953/head\ninvalid\n`);
    t.ok('git ls-remote の出力から PR ごとの head sha を引く',
      parsed.get(954) === TESTED && parsed.get(953) === CURRENT && parsed.size === 2);
  }

  {
    const env = buildGitAuthEnv({ remoteUrl: 'https://github.com/OzEngineJP/pleiad', token: 'tok-secret', baseEnv: {} });
    const expectedHeader = `AUTHORIZATION: basic ${Buffer.from('x-access-token:tok-secret').toString('base64')}`;
    t.ok('HTTPS リモートとトークンがあるときは環境変数経由で http extraheader を渡す（引数の漏れを防ぐ）',
      env.GIT_TERMINAL_PROMPT === '0'
      && env.GIT_CONFIG_COUNT === '1'
      && env.GIT_CONFIG_KEY_0 === 'http.https://github.com/.extraheader'
      && env.GIT_CONFIG_VALUE_0 === expectedHeader, JSON.stringify(env));
    const localEnv = buildGitAuthEnv({ remoteUrl: '/tmp/repo.git', token: 'tok-secret', baseEnv: {} });
    t.ok('HTTP/HTTPS 以外のリモートには認証ヘッダーを付けない',
      localEnv.GIT_TERMINAL_PROMPT === '0' && localEnv.GIT_CONFIG_COUNT === undefined, JSON.stringify(localEnv));
  }

  {
    const valid = evaluateQueueCommits({ ref: REF, headSha: MERGE, baseSha: BASE, commits: singleCommit() });
    t.ok('MERGE 方法の単一 queue commit は 1 番目の親が base、2 番目の親が試す PR head',
      valid.outcome === 'shape-ok' && valid.pr === 954 && valid.testedHead === TESTED && valid.entries.length === 1, JSON.stringify(valid));
    const withoutRefsPrefix = evaluateQueueCommits({ ref: BRANCH_REF, headSha: MERGE, baseSha: BASE, commits: singleCommit() });
    t.ok('refs/heads が無い枝名でも同じ判定にする', withoutRefsPrefix.outcome === 'shape-ok');

    const batch = evaluateQueueCommits({ ref: REF, headSha: MERGE, baseSha: BASE, commits: batchCommits() });
    t.ok('1 回に複数の PR をまとめた queue でも base..head の全マージコミットから各 PR の head を取る',
      batch.outcome === 'shape-ok' && batch.entries.length === 2
      && batch.entries[0].pr === 954 && batch.entries[0].testedHead === TESTED
      && batch.entries[1].pr === 953 && batch.entries[1].testedHead === TESTED_FIRST, JSON.stringify(batch));

    const cases = [
      ['queue-commits-empty', { commits: [] }],
      ['head-commit-mismatch', { commits: singleCommit({ sha: 'd'.repeat(40) }) }],
      ['merge-commit-shape', { commits: singleCommit({ parents: [BASE] }) }],
      ['merge-commit-shape', { commits: singleCommit({ parents: [BASE, TESTED, CURRENT] }) }],
      ['base-parent-mismatch', { commits: singleCommit({ parents: [CURRENT, TESTED] }) }],
      ['parent-chain-mismatch', { commits: [
        { sha: MERGE, parents: ['9'.repeat(40), TESTED], subject: 'Merge pull request #954 from OzEngineJP/pr-954' },
        { sha: MERGE_FIRST, parents: [BASE, TESTED_FIRST], subject: 'Merge pull request #953 from OzEngineJP/pr-953' },
      ] }],
      ['group-pr-unreadable', { commits: [
        { sha: MERGE, parents: [MERGE_FIRST, TESTED], subject: 'Merge pull request #954 from OzEngineJP/pr-954' },
        { sha: MERGE_FIRST, parents: [BASE, TESTED_FIRST], subject: 'Manual merge' },
      ] }],
      ['duplicate-pr-in-group', { commits: [
        { sha: MERGE, parents: [MERGE_FIRST, TESTED], subject: 'Merge pull request #954 from OzEngineJP/pr-954' },
        { sha: MERGE_FIRST, parents: [BASE, TESTED_FIRST], subject: 'Merge pull request #954 from OzEngineJP/pr-954' },
      ] }],
      ['ref-base-mismatch', { baseSha: '2'.repeat(40) }],
      ['not-main-queue-ref', { ref: 'refs/heads/main' }],
    ];
    for (const [reason, over] of cases) {
      const got = evaluateQueueCommits({ ref: REF, headSha: MERGE, baseSha: BASE, commits: singleCommit(), ...over });
      t.ok(`merge queue の形が外れるときは通さない（${reason}）`, got.outcome === 'failed' && got.reason === reason, JSON.stringify(got));
    }
  }

  {
    const current = await invoke();
    t.ok('PR の今の head と merge commit の PR 側の親が同じなら通す',
      current.outcome === 'current' && current.pr === 954 && current.testedHead === TESTED && current.currentHead === TESTED, JSON.stringify(current));
    const stale = await invoke({ readPrHeads: async () => new Map([[954, CURRENT]]) });
    t.ok('PR の今の head が進んでいれば stale と判定する',
      stale.outcome === 'stale' && stale.reason === 'pr-head-changed' && stale.testedHead === TESTED && stale.currentHead === CURRENT, JSON.stringify(stale));
    const message = resultMessage(stale);
    t.ok('落ちる理由に「キューに入った後の push」「古い head」「今の head」を書く',
      message.includes('キューに入った後に PR #954 へ push があった。古い head ' + TESTED) && message.includes(`今の head は ${CURRENT}`) && message.includes('重い試験を走らせず'), message);

    const batchCurrent = await invoke({
      readCommits: () => batchCommits(),
      readPrHeads: async () => new Map([[954, TESTED], [953, TESTED_FIRST]]),
    });
    t.ok('複数 PR のグループで全部が最新なら通す',
      batchCurrent.outcome === 'current' && batchCurrent.entries.length === 2, JSON.stringify(batchCurrent));

    const batchOlderStale = await invoke({
      readCommits: () => batchCommits(),
      readPrHeads: async () => new Map([[954, TESTED], [953, CURRENT_FIRST]]),
    });
    t.ok('複数 PR のグループで途中の PR だけ古くても stale で落とす',
      batchOlderStale.outcome === 'stale' && batchOlderStale.pr === 953
      && batchOlderStale.staleEntries.length === 1 && batchOlderStale.staleEntries[0].currentHead === CURRENT_FIRST,
      JSON.stringify(batchOlderStale));

    const batchBothStale = await invoke({
      readCommits: () => batchCommits(),
      readPrHeads: async () => new Map([[954, CURRENT], [953, CURRENT_FIRST]]),
    });
    const multiMessage = resultMessage(batchBothStale);
    t.ok('複数 PR が古いときは全 PR を理由に含める',
      batchBothStale.outcome === 'stale' && batchBothStale.staleEntries.length === 2
      && multiMessage.includes('#954・#953') && multiMessage.includes(CURRENT) && multiMessage.includes(CURRENT_FIRST),
      multiMessage);
  }

  {
    let calls = 0;
    const badShape = await invoke({
      readCommits: () => singleCommit({ parents: [BASE] }),
      readPrHeads: async () => { calls++; return new Map([[954, TESTED]]); },
    });
    t.ok('commit の形が読めないときはリモートを叩かずに落とす', badShape.outcome === 'failed' && calls === 0, JSON.stringify(badShape));
    const unreadable = await invoke({ readPrHeads: async () => { throw new Error('ls-remote failed'); } });
    t.ok('PR の head を読めなければ安全側に落とす', unreadable.outcome === 'failed' && unreadable.reason.startsWith('pr-head-unreadable'), JSON.stringify(unreadable));
    const missing = await invoke({ readPrHeads: async () => new Map() });
    t.ok('PR の refs/pull/<n>/head が欠けていても安全側に落とす', missing.outcome === 'failed' && missing.reason === 'pr-head-missing', JSON.stringify(missing));
  }

  // 本物のローカル git リポジトリ（bare remote + merge commit）で単一 PR（2 本目スタック含む）と複数 PR まとめを実測確認
  {
    const fx = setupGitFixture();
    try {
      // ケース 1: 今の設定（max_entries_to_merge: 1, max_entries_to_build: 2）での 2 本目（baseSha = merge953）
      const stackedCurrent = await checkMergeGroupHead({
        ref: `refs/heads/gh-readonly-queue/main/pr-954-${fx.merge953}`,
        headSha: fx.merge954,
        baseSha: fx.merge953,
        readCommits: (args) => gitQueueCommits({ ...args, cwd: fx.work }),
        readPrHeads: (prs) => gitPullRequestHeads(prs, { cwd: fx.work }),
      });
      t.ok('実 git: 2 本目スタック（base=前の queue merge）で最新なら current',
        stackedCurrent.outcome === 'current' && stackedCurrent.pr === 954 && stackedCurrent.testedHead === fx.pr954v1, JSON.stringify(stackedCurrent));

      // ケース 2: 複数 PR まとめ（baseSha = baseSha, headSha = merge954 → #954 と #953 の両方を検査）
      const groupedCurrent = await checkMergeGroupHead({
        ref: `refs/heads/gh-readonly-queue/main/pr-954-${fx.baseSha}`,
        headSha: fx.merge954,
        baseSha: fx.baseSha,
        readCommits: (args) => gitQueueCommits({ ...args, cwd: fx.work }),
        readPrHeads: (prs) => gitPullRequestHeads(prs, { cwd: fx.work }),
      });
      t.ok('実 git: 複数 PR まとめ（#953 + #954）で両方最新なら current',
        groupedCurrent.outcome === 'current' && groupedCurrent.entries.length === 2, JSON.stringify(groupedCurrent));

      // ケース 3: PR #953 に新しい push があった場合（refs/pull/953/head が進む）
      git(fx.work, ['push', 'origin', `--force`, `${fx.pr953v2}:refs/pull/953/head`]);
      const groupedStale = await checkMergeGroupHead({
        ref: `refs/heads/gh-readonly-queue/main/pr-954-${fx.baseSha}`,
        headSha: fx.merge954,
        baseSha: fx.baseSha,
        readCommits: (args) => gitQueueCommits({ ...args, cwd: fx.work }),
        readPrHeads: (prs) => gitPullRequestHeads(prs, { cwd: fx.work }),
      });
      t.ok('実 git: 複数 PR まとめで 1 本目（#953）に新しい push があれば stale で落とす',
        groupedStale.outcome === 'stale' && groupedStale.pr === 953
        && groupedStale.testedHead === fx.pr953v1 && groupedStale.currentHead === fx.pr953v2,
        JSON.stringify(groupedStale));

      // ケース 4: PR #954 に新しい push があった場合（単一エントリの stale）
      git(fx.work, ['push', 'origin', `--force`, `${fx.pr954v2}:refs/pull/954/head`]);
      const stackedStale = await checkMergeGroupHead({
        ref: `refs/heads/gh-readonly-queue/main/pr-954-${fx.merge953}`,
        headSha: fx.merge954,
        baseSha: fx.merge953,
        readCommits: (args) => gitQueueCommits({ ...args, cwd: fx.work }),
        readPrHeads: (prs) => gitPullRequestHeads(prs, { cwd: fx.work }),
      });
      t.ok('実 git: 単一エントリ（#954）に新しい push があれば stale で落とす',
        stackedStale.outcome === 'stale' && stackedStale.pr === 954
        && stackedStale.testedHead === fx.pr954v1 && stackedStale.currentHead === fx.pr954v2,
        JSON.stringify(stackedStale));
    } finally {
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
  }

  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-group-head-cli-'));
    const summary = path.join(dir, 'summary.md');
    try {
      const code = await main({
        MERGE_GROUP_REF: REF,
        MERGE_GROUP_HEAD_SHA: MERGE,
        MERGE_GROUP_BASE_SHA: BASE,
        GITHUB_STEP_SUMMARY: summary,
      }, {
        readCommits: () => singleCommit(),
        readPrHeads: async () => new Map([[954, CURRENT]]),
      });
      const text = fs.readFileSync(summary, 'utf8');
      t.ok('CLI は stale で終了コード 1 を返し、job のまとめに古い head と今の head を残す',
        code === 1 && text.includes(`\`${TESTED}\``) && text.includes(`\`${CURRENT}\``) && text.includes('キューに入った後'), text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  {
    const wf = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/test.yml'), 'utf8'));
    const ledger = wf.jobs?.['decision-ledger'];
    const steps = ledger?.steps ?? [];
    const checkIndexes = steps.flatMap((step, index) => step.run === 'node scripts/check-merge-group-head.mjs' ? [index] : []);
    const setupIndex = steps.findIndex((step) => String(step.uses ?? '').startsWith('actions/setup-node@'));
    const npmIndex = steps.findIndex((step) => step.run === 'npm ci --ignore-scripts');
    const generatedIndex = steps.findIndex((step) => step.name === 'Check generated files are in sync');
    t.ok('古い head の検査は setup-node の後・npm ci の前と、重い試験へ進む直前の 2 か所に置く',
      checkIndexes.length === 2 && setupIndex >= 0 && npmIndex >= 0 && generatedIndex >= 0
      && setupIndex < checkIndexes[0] && checkIndexes[0] < npmIndex && generatedIndex < checkIndexes[1],
      JSON.stringify({ setupIndex, checkIndexes, npmIndex, generatedIndex }));
    const expectedEnv = {
      GH_TOKEN: '${{ github.token }}',
      MERGE_GROUP_REF: '${{ github.event.merge_group.head_ref || github.ref }}',
      MERGE_GROUP_HEAD_SHA: '${{ github.event.merge_group.head_sha }}',
      MERGE_GROUP_BASE_SHA: '${{ github.event.merge_group.base_sha }}',
    };
    t.ok('merge_group だけで queue ref・head・base と github.token を渡す',
      checkIndexes.every((index) => steps[index]?.if === "github.event_name == 'merge_group'" && JSON.stringify(steps[index]?.env) === JSON.stringify(expectedEnv)),
      JSON.stringify(checkIndexes.map((index) => steps[index])));
    const gated = ['test', 'browser', 'ui', 'safe-storage', 'windows-installers'];
    t.ok('重い試験は decision-ledger が通るまで始まらない',
      gated.every((id) => wf.jobs[id]?.needs === 'decision-ledger' || wf.jobs[id]?.needs?.includes('decision-ledger')),
      JSON.stringify(gated.map((id) => [id, wf.jobs[id]?.needs])));
    t.ok('この検査のために test.yml へ書く権限や pull-requests 権限を足していない（contents: read のまま）',
      JSON.stringify(wf.permissions ?? {}) === JSON.stringify({ contents: 'read' })
      && !ledger?.permissions
      && !Object.values(wf.jobs ?? {}).some((job) => /"write"/.test(JSON.stringify(job?.permissions ?? {}))),
      JSON.stringify({ top: wf.permissions, ledger: ledger?.permissions ?? null }));
  }
}
