import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STATIC_GZIP_LIMIT_RATIO, assertCompleteShards, compareResults, confirmFailures, confirmationMarkdown, isRetryable, parseShard, shardBlocks, summarize,
} from '../lib/react-perf-results.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const compareScript = path.join(root, 'scripts/compare-react-perf.mjs');
const throws = (fn, pattern) => {
  try {
    fn();
    return false;
  } catch (error) {
    return pattern.test(error.message);
  }
};

export const name = 'react-perf-results';
export const title = '画面の性能比較と主スレッド停止の集計';

const sample = durations => ({
  operation: 'startup',
  times: { first: 150 },
  tasks: durations.map(duration => ({ duration })),
  fullLists: 1,
});

function group(commit, ...blocks) {
  return blocks.map(durations => ({
    commit, iterations: 10, sizes: { initialJs: 1, staticGzip: 1 },
    raw: Array.from({ length: 10 }, () => sample(durations)),
    summary: { startup: {} },
  }));
}

export default function (t) {
  const rows = Array.from({ length: 60 }, () => sample([49]));
  rows[0] = sample([50, 100, 900]);
  const aggregate = summarize(rows).startup;
  t.ok('停止なしの試行も含め、極端な 1 試行は 95 パーセンタイルを動かさない', aggregate.trialMaxTaskP95 === 0);
  t.ok('停止の最大と合計を記録し、判定用の件数は全試行で割る',
    aggregate.longestTask === 900 && aggregate.stops === 2 && aggregate.averageStops === 2 / 60);
  rows[1] = rows[2] = rows[3] = sample([50]);
  t.ok('50 ms の停止を含む', summarize(rows).startup.trialMaxTaskP95 === 50);

  const reference = group('baseline', [100], [100]);
  const candidate = group('candidate', [110], [110]);
  const stable = compareResults(reference, [], candidate, reference);
  t.ok('揺れ幅がない場合、最長停止は 10% 増まで通る', stable.failures.length === 0);
  const worse = group('candidate', [111, 100], [111, 100]);
  const regression = compareResults(reference, [], worse, reference);
  t.ok('最長停止が 10% を超え、平均件数も増えた場合は両方失敗する',
    regression.failures.map(check => check.name).join() === 'startup.trialMaxTaskP95,startup.averageStops');

  const calibration = group('baseline', [150, 120], [100]);
  const variable = compareResults(reference, [], worse, calibration);
  const duration = variable.checks.find(check => check.name === 'startup.trialMaxTaskP95');
  const count = variable.checks.find(check => check.name === 'startup.averageStops');
  t.ok('対にしたブロックの再抽出で、最長停止の 10% より大きい揺れ幅を使う',
    duration.noise === 50 && duration.threshold === 150);
  t.ok('件数の上限には 10% を足さず、平均件数の揺れ幅を足す',
    count.noise === 0.5 && count.threshold === 1.5 && variable.failures.length === 1);

  const shifted = group('baseline', [120, 110], [120, 110]);
  const biased = compareResults(reference, [], shifted, shifted);
  t.ok('全ブロックに共通する差を揺れ幅に含めない', biased.failures.length === 2);

  const sparse = group('baseline', [], []);
  sparse[0].raw[0] = sample(Array(7).fill(100));
  const nearLimit = group('baseline', [], []);
  nearLimit[0].raw[0] = sample(Array(8).fill(100));
  const boundary = compareResults(sparse, [], nearLimit, nearLimit);
  t.ok('平均件数が揺れ幅を含めた上限と等しければ通る', boundary.failures.length === 0);

  // 測り直し: 上限は同じ値のまま、越えた項目だけを測り直しと見比べる
  const failedFirst = compareResults(reference, [], worse, reference);
  const passedRetry = compareResults(reference, [], candidate, reference);
  const recoveredOnly = confirmFailures(failedFirst, passedRetry);
  t.ok('測り直しで通った項目は落とさず、1 回目と測り直しの値を recovered に残す',
    recoveredOnly.failures.length === 0 && recoveredOnly.retried.length === 2
    && recoveredOnly.recovered.map(item => item.name).join() === 'startup.trialMaxTaskP95,startup.averageStops'
    && recoveredOnly.recovered[0].first.current === 111 && recoveredOnly.recovered[0].retry.current === 110);
  t.ok('測り直しの上限は 1 回目と同じ値',
    recoveredOnly.recovered.every(item => item.first.threshold === item.retry.threshold));
  const stillWorse = compareResults(reference, [], group('candidate', [112, 100], [112, 100]), reference);
  const confirmed = confirmFailures(failedFirst, stillWorse);
  t.ok('測り直しでも越えた項目は落とす（本当の遅れは今までどおり）',
    confirmed.failures.map(item => item.name).join() === 'startup.trialMaxTaskP95,startup.averageStops'
    && confirmed.failures[0].retry.current === 112 && confirmed.recovered.length === 0);
  const halfRecovered = compareResults(reference, [], group('candidate', [112], [112]), reference);
  const mixed = confirmFailures(failedFirst, halfRecovered);
  t.ok('項目ごとに判定し、測り直しで通った項目だけを落とさない',
    mixed.failures.map(item => item.name).join() === 'startup.trialMaxTaskP95'
    && mixed.recovered.map(item => item.name).join() === 'startup.averageStops');
  const bigBundle = group('candidate', [110], [110]);
  for (const run of bigBundle) run.sizes = { initialJs: 1, staticGzip: 2 };
  const bundleFirst = compareResults(reference, [], bigBundle, reference);
  const bundleConfirmed = confirmFailures(bundleFirst, passedRetry);
  t.ok('同梱サイズの増加は測り直しで救わない',
    bundleFirst.failures.length === 1 && !isRetryable(bundleFirst.failures[0])
    && bundleConfirmed.failures.length === 1 && bundleConfirmed.retried.length === 0);
  const edge = (staticGzip) => {
    const runs = group('candidate', [110], [110]);
    for (const run of runs) run.sizes = { initialJs: 1, staticGzip };
    const base = group('base', [110], [110]);
    for (const run of base) run.sizes = { initialJs: 1, staticGzip: 1000 };
    return compareResults(base, [], runs, base).failures.filter(item => item.name === 'static bundle gzip increment').length;
  };
  t.ok('束の gzip は初期基準の 1.15 倍までは通し、越えたら落とす',
    edge(Math.floor(1000 * STATIC_GZIP_LIMIT_RATIO)) === 0 && edge(Math.floor(1000 * STATIC_GZIP_LIMIT_RATIO) + 1) === 1);
  t.ok('測り直しの結果が 1 回目に落ちた項目を測っていなければ、見逃さず異常にする', (() => {
    try {
      confirmFailures(failedFirst, { checks: [], failures: [] });
      return false;
    } catch { return true; }
  })());
  const note = confirmationMarkdown('Comparison', recoveredOnly);
  t.ok('ジョブのまとめに「1 回目は越えた・測り直しで通った」を項目ごとに書く',
    note.includes('1 回目は越えた・測り直しで通った: `startup.trialMaxTaskP95`')
    && note.includes('`startup.averageStops`') && !note.includes('失敗'));
  t.ok('測り直しでも越えた項目はまとめに失敗と書く', confirmationMarkdown('Comparison', confirmed).includes('測り直しでも越えた（失敗）'));
  t.ok('測り直しをしなければまとめは空', confirmationMarkdown('Comparison', confirmFailures(stable, stable)) === '');

  // CI で compare:web を並べて測る分け方（--shard k/n）。6 つの block が漏れなく重複なく分かれる
  const allBlocks = [1, 2, 3, 4, 5, 6];
  for (const count of [1, 2, 3, 6]) {
    const parts = Array.from({ length: count }, (_, index) => shardBlocks({ index: index + 1, count }, 6));
    const measured = parts.flat().sort((a, b) => a - b);
    t.ok(`${count} つに分けても、全部の block がちょうど 1 回ずつ測られる`, JSON.stringify(measured) === JSON.stringify(allBlocks), JSON.stringify(parts));
  }
  const three = [1, 2, 3].map(index => shardBlocks({ index, count: 3 }, 6));
  t.ok('3 つに分けると {1,4}・{2,5}・{3,6}', JSON.stringify(three) === '[[1,4],[2,5],[3,6]]', JSON.stringify(three));
  t.ok('どの shard も、揺れ幅を見る前半（1〜3）と後半（4〜6）から 1 つずつ持つ',
    three.every(blocks => blocks.filter(block => block <= 3).length === 1 && blocks.filter(block => block > 3).length === 1));
  t.ok('どの shard も、基準が先の並び（奇数）と較正が先の並び（偶数）を 1 つずつ持つ',
    three.every(blocks => blocks.filter(block => block % 2).length === 1));
  t.ok('--shard k/n を読む', JSON.stringify(parseShard('2/3')) === '{"index":2,"count":3}');
  t.ok('k が 1〜n の外・形の違う --shard は受け付けない',
    ['0/3', '4/3', 'a', '1/0', '', '1/3/1', ' 1/3'].every(text => throws(() => parseShard(text), /--shard/)));
  t.ok('block の数を割り切れない分け方は受け付けない（shard の重さがそろわない）',
    throws(() => shardBlocks({ index: 1, count: 4 }, 6), /cannot be split evenly/));

  const manifest = (index, extra = {}) => ({
    shard: index, shards: 3, blocks: shardBlocks({ index, count: 3 }, 6), retries: shardBlocks({ index, count: 3 }, 6),
    baseline: 'base', reference: 'base', candidate: 'cand', sameVersion: false, calibration: null, iterations: 10, ...extra,
  });
  const complete = [manifest(3), manifest(1), manifest(2)];
  t.ok('3 つの shard がそろえば、測った条件を返す', assertCompleteShards(complete, 6).candidate === 'cand' && assertCompleteShards(complete, 6).shards === 3);
  t.ok('shard が 1 つ足りなければ判定しない', throws(() => assertCompleteShards([manifest(1), manifest(3)], 6), /shard 2\/3 is missing/));
  t.ok('同じ shard が 2 つあれば判定しない', throws(() => assertCompleteShards([manifest(1), manifest(2), manifest(2), manifest(3)], 6), /shard 2\/3 is duplicated/));
  t.ok('別の版を測った shard が混ざれば判定しない',
    throws(() => assertCompleteShards([manifest(1), manifest(2, { candidate: 'other' }), manifest(3)], 6), /different candidate/));
  t.ok('受け持ちと違う block を測った shard があれば判定しない',
    throws(() => assertCompleteShards([manifest(1), manifest(2, { blocks: [2, 6] }), manifest(3)], 6), /unexpected blocks/));
  t.ok('shard の印が 1 つも無ければ判定しない', throws(() => assertCompleteShards([], 6), /no shard measurements/));

  // --judge: 3 つの shard が保存した測定を集め、1 本で測ったときと同じ判定をする（ブラウザーは使わない）
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const directory = mkdtempSync(path.join(os.tmpdir(), 'pleiad-perf-judge-'));
  try {
    const save = (name, runs) => runs.forEach((run, index) => writeFileSync(path.join(directory, `${name}-${index + 1}.json`), JSON.stringify(run)));
    const saveShards = extra => [1, 2, 3].forEach(index =>
      writeFileSync(path.join(directory, `shard-${index}.json`), JSON.stringify(manifest(index, { reference: head, ...extra }))));
    const judge = () => spawnSync(process.execPath, [compareScript, '--judge', 'HEAD', directory], {
      cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    });
    const checkShards = () => spawnSync(process.execPath, [compareScript, '--check-shards', directory], {
      cwd: root, encoding: 'utf8',
    });
    const read = name => JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
    const reason = result => result.stderr.match(/AssertionError[^\n]*/)?.[0] ?? `exit ${result.status}`;
    const withFirst = (runs, firsts) => runs.map((run, index) =>
      ({ ...run, raw: run.raw.map(sample => ({ ...sample, times: { first: firsts[index] } })) }));
    // 前半（block 1〜3）と後半（4〜6）で基準の時間を変える。揺れ幅は前半と後半の差（50）なので、
    // block を shard の順（1,4,2,5,3,6）に並べると揺れ幅が 0 になり、180 は上限（165）を越えて落ちる
    const blockBaselines = withFirst(group('base', ...Array(6).fill([100])), [150, 150, 150, 200, 200, 200]);
    const blockPrevious = group(head, ...Array(6).fill([100]));
    const blockCandidates = withFirst(group('cand', ...Array(6).fill([105])), Array(6).fill(180));
    const shardOrder = [0, 3, 1, 4, 2, 5].map(index => blockBaselines[index]);
    t.ok('（前提）shard の順に並べると、同じ測定でも 180 は上限を越える',
      compareResults(shardOrder, blockPrevious, blockCandidates, shardOrder).failures.some(check => check.name === 'startup.first.p95'));
    save('baseline', blockBaselines);
    save('previous', blockPrevious);
    save('candidate', blockCandidates);
    save('calibration', blockBaselines);
    const noShards = checkShards();
    t.ok('--check-shards は shard の印が 0 件なら失敗で終わる', noShards.status !== 0 && /no shard measurements/.test(noShards.stderr), reason(noShards));
    saveShards();
    const completeShards = checkShards();
    t.ok('--check-shards はそろった shard を通し、判定はしない', completeShards.status === 0 && completeShards.stdout.includes('Shard measurements are complete')
      && !existsSync(path.join(directory, 'comparison.json')), `${completeShards.status} ${completeShards.stderr}`);
    const passed = judge();
    const expected = compareResults(blockBaselines, blockPrevious, blockCandidates, blockBaselines);
    const judged = existsSync(path.join(directory, 'comparison.json')) ? read('comparison.json') : null;
    const startup = judged?.checks.find(check => check.name === 'startup.first.p95');
    t.ok('--judge は block の番号の順に集め、1 本で測ったときと同じ値で判定する',
      passed.status === 0 && judged && JSON.stringify(judged.checks) === JSON.stringify(expected.checks)
      && startup.noise === 50 && startup.threshold === 200 && judged.failures.length === 0
      && existsSync(path.join(directory, 'comparison-baseline.json')),
      passed.status === 0 ? JSON.stringify(startup) : reason(passed));

    // 越えた項目は、各 shard が同じ runner で先に測っておいた candidate の測り直しと見比べる
    save('candidate', group('cand', ...Array(6).fill([111, 100])));
    save('retry-candidate', group('cand', ...Array(6).fill([110])));
    save('baseline', group('base', ...Array(6).fill([100])));
    save('calibration', group('base', ...Array(6).fill([100])));
    const recovered = judge();
    const settled = read('comparison.json');
    t.ok('--judge は越えた項目を shard の測り直しで確かめ、通れば落とさない',
      recovered.status === 0 && settled.failures.length === 0 && settled.firstFailures.length === 2
      && settled.confirmation.recovered.length === 2 && existsSync(path.join(directory, 'comparison-retry.json')),
      reason(recovered));
    save('retry-candidate', group('cand', ...Array(6).fill([112, 100])));
    const failed = judge();
    t.ok('測り直しでも越えれば、--judge は失敗で終わる（1 本で測ったときと同じ）', failed.status === 1 && read('comparison.json').failures.length === 2,
      reason(failed));

    rmSync(path.join(directory, 'candidate-5.json'));
    const lostBlock = judge();
    t.ok('どれかの block の測定が無ければ判定しない', lostBlock.status !== 0 && /candidate-5\.json is missing/.test(lostBlock.stderr), reason(lostBlock));
    save('candidate', group('cand', ...Array(6).fill([105])));
    rmSync(path.join(directory, 'shard-2.json'));
    const lostShard = judge();
    t.ok('途中で落ちた shard（印が無い）があれば判定しない', lostShard.status !== 0 && /shard 2\/3 is missing/.test(lostShard.stderr), reason(lostShard));
    saveShards({ candidate: 'other' });
    const otherCandidate = judge();
    t.ok('shard が測った版と保存された測定の版が違えば判定しない', otherCandidate.status !== 0 && /measured on a different commit/.test(otherCandidate.stderr), reason(otherCandidate));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
