import { compareResults, summarize } from '../lib/react-perf-results.mjs';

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
}
