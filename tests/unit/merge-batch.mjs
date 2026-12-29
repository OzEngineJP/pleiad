import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { body, ensureBase, integrate, options, plan, select } from '../../scripts/merge-batch.mjs';
import { github, monitor, shouldWait } from '../../scripts/merge-batch-queue.mjs';

export const name = 'merge-batch';
export const title = '列の変更をまとめ、試験中の変更を守りながら取り込む';

const pr = number => ({
  number, id: 'p' + number, title: '変更 ' + number, body: 'Closes #61',
  state: 'OPEN', baseRefName: 'main', isDraft: false, mergeable: 'MERGEABLE',
  headRefName: 'feature', headRepositoryOwner: { login: 'owner' }, headRefOid: 'head',
  mergeQueueEntry: { state: 'QUEUED' }, additions: 10, deletions: 20,
  timelineItems: { nodes: [], pageInfo: { hasPreviousPage: false } },
});

export default async function (t) {
  const rows = Array.from({ length: 18 }, (_, i) => pr(i + 1));
  const queue = rows.map(p => ({ state: 'QUEUED', position: p.number, pullRequest: { ...p } }));
  const api = {
    openBatch: () => null, queue: () => queue, read: n => rows[n - 1],
    checks: n => ({ pending: n === 4, failed: n === 5 ? ['ui'] : [] }),
  };
  rows[0].isDraft = true;
  rows[1].timelineItems.nodes.push({ reason: 'failed_checks' }, { reason: 'manual' });
  rows[2].deletions = 5000;
  rows[5].headRefOid = 'another';
  queue[6].state = 'AWAITING_CHECKS';
  const selected = args => select(api, options(args), () => {}).map(p => p.number).join(',');
  t.ok('引数なしは表示だけ', options([]).dry && options(['--queue', '--dry-run']).dry);
  t.ok('試験中・失敗歴・大きい変更・未通過・先端違いを除き最大10件', selected([]) === '8,9,10,11,12,13,14,15,16,17');
  t.ok('番号指定も列順で、失敗歴と大きさは問わない', selected(['3', '1', '2', '3', '6']) === '2,3');
  t.ok('課題番号は重複させない', body(rows).split('Closes #61').length === 2);
  api.openBatch = () => ({ number: 51 });
  let stopped = false;
  try { selected([]); } catch (err) { stopped = err.message.includes('#51'); }
  t.ok('開いているまとめがあれば止まる', stopped);

  const sha = 'a'.repeat(40);
  const running = { ...queue[6], headCommit: { oid: sha } };
  const run = { headBranch: 'gh-readonly-queue/main/pr-7-' + sha, headSha: sha, createdAt: new Date(0).toISOString(), status: 'in_progress' };
  t.ok('4分を過ぎると待つ', !shouldWait([running], [run], 240000) && shouldWait([running], [run], 240001));
  t.ok('完了後・記録不明は待つ', shouldWait([running], [{ ...run, status: 'completed' }], 1)
    && shouldWait([running], [], 1) && shouldWait([{ ...running, state: 'MERGEABLE' }], [run], 1));
  t.ok('先頭に入ったものは待たない', !shouldWait([{ ...running, jump: true }], [], 500000));

  const batch = { ...pr(55), mergeQueueEntry: null };
  const removed = id => ({ ...batch, timelineItems: { nodes: [{ __typename: 'RemovedFromMergeQueueEvent', id, reason: 'invalid_merge_commit' }] } });
  const reads = [batch, batch, removed('one'), removed('one'), pr(55), removed('two')];
  const calls = [];
  let reports = 0;
  const fake = github('owner/project', () => { throw Error('unexpected gh'); }, (q, vars) => {
    calls.push([q, vars]);
    return { enqueuePullRequest: { mergeQueueEntry: { id: 'e' } } };
  });
  let failed = false;
  try {
    await monitor({ ...fake, read: () => reads.shift(), checks: () => ({}), queue: () => [running],
      runs: () => reads.length === 5 ? [] : [run], report() { reports++; } }, batch, true, async () => {}, () => 1);
  } catch (err) { failed = err.message.includes('invalid_merge_commit'); }
  t.ok('最初だけ先頭へ、直後の除外も末尾に一度だけ戻す', failed && reports === 1 && calls.length === 2
    && calls[0][0].includes('jump:true') && !calls[1][0].includes('jump') && calls.every(([q, v]) => q.includes('expectedHeadOid') && v.head === 'head'));
  const resumed = [pr(55), { ...batch, state: 'MERGED' }];
  await monitor({ ...fake, read: () => resumed.shift() }, batch, false, async () => {});
  t.ok('列にいるまとめは再登録せずに待つ', calls.length === 2);

  // 二つの枝が独立に互いの先端を取り込むと、どちらも共通の祖先になる。
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-batch-test-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@users.noreply.github.com',
    '-c', 'commit.gpgSign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git('init', '-b', 'main');
    const commit = (file, value) => {
      writeFileSync(path.join(dir, file), value);
      git('add', file);
      git('commit', '-m', value);
      return git('rev-parse', 'HEAD');
    };
    const root = commit('base', 'root');
    const a = commit('first', 'a');
    git('update-ref', 'refs/remotes/origin/main', a);
    git('checkout', '-b', 'topic', root);
    const b = commit('second', 'b');
    const original = { ...pr(42), headRefOid: b };
    git('checkout', '-b', 'combined', a);
    integrate(git, original, () => {});
    t.ok('元の先端は第2親', git('rev-parse', 'HEAD^2') === b);
    git('checkout', 'topic');
    git('merge', '--no-ff', '-m', 'parallel', a);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', 'combined');
    const common = () => git('merge-base', '--all', 'origin/main', 'HEAD').split(/\s+/);
    t.ok('分岐点が2つなら最新の main を取り込み1つにする', common().length === 2 && ensureBase(git)
      && common().length === 1 && !ensureBase(git));
    git('checkout', '-b', 'conflict', root);
    const bad = commit('second', 'conflict');
    git('checkout', 'combined');
    t.ok('競合は中断し変更を残さない', !integrate(git, { ...original, headRefOid: bad }, () => {}) && !git('status', '--porcelain'));
    git('checkout', 'main');
    git('merge', '--no-ff', '-m', 'batch', 'combined');
    t.ok('main から元の先端を辿れる', git('merge-base', 'main', b) === b);
    const unit = path.join(dir, 'tests', 'unit');
    mkdirSync(unit, { recursive: true });
    writeFileSync(path.join(unit, 'one.mjs'), "export const name = 'one';");
    writeFileSync(path.join(unit, 'two.mjs'), "export const name = 'two';\nimport '../../web/test.mjs';");
    writeFileSync(path.join(unit, 'three.mjs'), "export const name = 'three';\nimport '../../core/test.mjs';");
    const tests = plan(dir, [{ number: 1, files: ['tests/unit/one.mjs'] }, { number: 2, files: ['web/test.mjs'] }]);
    t.ok('変更した試験と直接読む試験、web の変更元を選ぶ', tests.suites.join() === 'one,two'
      && tests.owners.get('two')[0].number === 2 && tests.web.length === 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
