import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { body, ensureBase, integrate, options, plan, recheck, select } from '../../scripts/merge-batch.mjs';
import { github, monitor } from '../../scripts/merge-batch-queue.mjs';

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

  const merged = { ...pr(1), state: 'MERGED' };
  const canContinue = current => {
    try {
      recheck({ ...api, openBatch: () => null, read: () => current }, [pr(1)]);
      return true;
    } catch { return false; }
  };
  t.ok('同じ先端で取り込み済みなら続け、変更・取り下げは止める', canContinue(merged)
    && !canContinue({ ...merged, headRefOid: 'changed' }) && !canContinue({ ...merged, state: 'CLOSED' }));

  const batch = { ...pr(55), mergeQueueEntry: null };
  const clock = { pause: async () => {}, now: () => 1 };
  let lookups = 0;
  let checks = 0;
  let registrations = 0;
  await monitor({
    read() {
      if (++lookups <= 4) throw Error('502');
      return registrations ? { ...batch, state: 'MERGED' } : batch;
    },
    checks() {
      if (++checks <= 5) throw Error('rate limit');
      return { pending: false };
    },
    enqueue() { registrations++; },
  }, batch, [], clock);
  t.ok('登録前の状態と検査の読み取りが復帰しても登録は1回', lookups === 6 && checks === 6 && registrations === 1);
  const removed = id => ({ ...batch, timelineItems: { nodes: [{ __typename: 'RemovedFromMergeQueueEvent', id, reason: 'invalid_merge_commit' }] } });
  const reads = [batch, removed('one'), removed('one'), pr(55), removed('two')];
  const calls = [];
  let reports = 0;
  const fake = github('owner/project', () => { throw Error('unexpected gh'); }, (q, vars) => {
    calls.push([q, vars]);
    return { enqueuePullRequest: { mergeQueueEntry: { id: 'e' } } };
  });
  let failed = false;
  try {
    await monitor({ ...fake, read: () => reads.shift(), checks: () => ({}),
      report() { reports++; } }, batch, [], clock);
  } catch (err) { failed = err.message.includes('invalid_merge_commit'); }
  t.ok('登録直後の除外も末尾に一度だけ戻す', failed && reports === 1 && calls.length === 2
    && calls.every(([q, v]) => !q.includes('jump') && q.includes('expectedHeadOid') && v.head === 'head'));
  const resumed = [pr(55), { ...batch, state: 'MERGED' }];
  await monitor({ ...fake, read: () => resumed.shift() }, batch, [], clock);
  t.ok('列にいるまとめは再登録せずに待つ', calls.length === 2);

  async function simulate(reject) {
    const events = [];
    const originals = [pr(1), pr(2), pr(3), pr(4)];
    originals[1].mergeQueueEntry.state = 'AWAITING_CHECKS';
    originals[2].mergeQueueEntry = null;
    const states = [batch, removed('first'), removed('first'), removed('last'), removed('last')];
    const service = {
      read: n => n === 55 ? states.shift() : originals[n - 1],
      checks: () => ({}),
      enqueue(id, head) {
        events.push('+' + id + '/' + head);
        if (reject) throw Error('registration');
      },
      dequeue(id) {
        events.push('-' + id);
        originals.find(p => p.id === id).mergeQueueEntry = null;
      },
      report() {},
    };
    try {
      await monitor(service, batch, [4, 2, 3, 1], clock);
    } catch (err) {
      if (!err.message.includes(reject ? 'registration' : 'invalid_merge_commit')) throw err;
    }
    return events;
  }
  const events = await simulate(false);
  t.ok('登録後に待機中だけを外し、試験中と列の外には触れない', events.slice(0, 3).join() === '+p55/head,-p4,-p1');
  t.ok('まとめの再登録後も失敗したら外した順に先端を指定して戻す',
    events.join() === '+p55/head,-p4,-p1,+p55/head,+p4/head,+p1/head');
  t.ok('登録失敗時は誰も外さない', (await simulate(true)).join() === '+p55/head');

  async function interrupted(last) {
    let count = 0;
    const original = pr(1);
    const restored = [];
    const service = {
      read(n) {
        if (n === 1) return original;
        if (++count === 1) return pr(55);
        if (count === 8 && last) return last;
        throw Error('502');
      },
      dequeue() { original.mergeQueueEntry = null; },
      enqueue(id) { restored.push(id); },
    };
    try { await monitor(service, batch, [1], clock); }
    catch (err) { if (err.message !== '502') throw err; }
    return count === 8 ? restored.join() : 'unexpected reads';
  }
  t.ok('読み取り失敗後もまとめが列にいれば戻さない', await interrupted(pr(55)) === '');
  t.ok('読み取り失敗後に列の外と確認できたら戻す', await interrupted(batch) === 'p1');
  t.ok('取り込み済みか読み直せなければ戻さない', await interrupted({ ...batch, state: 'MERGED' }) === ''
    && await interrupted(null) === '');

  const restored = [];
  const outside = (n, reason) => ({ ...pr(n), mergeQueueEntry: null,
    timelineItems: { nodes: [{ __typename: 'RemovedFromMergeQueueEvent', reason }] } });
  const failedBatch = outside(55, 'failed_checks');
  try {
    await monitor({
      read: n => n === 55 ? failedBatch : outside(n, n === 1 ? 'manual' : 'failed_checks'),
      report() {}, enqueue(id) { restored.push(id); },
    }, failedBatch, [1, 2], { ...clock, resume: true });
  } catch (err) { if (!err.message.includes('failed_checks')) throw err; }
  t.ok('再開時は最後に手動で外された元の PR だけを戻す', restored.join() === 'p1');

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
