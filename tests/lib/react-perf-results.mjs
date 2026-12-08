import assert from 'node:assert/strict';

// Plus へ配る束（/static-bundle）の gzip の上限は、初期基準（6a840fad1）の何倍までか。
// 1.1 は 12/8 の夜に越えた（2,445,347 B / 基準 2,206,750 B = 1.108）。12/7→12/8 の増えた 18.5 kB は、
// 中断の確かめ・スレッドを開く時の合わせ直し・委譲の設定・bot の休憩の画面と、リリースノートの追記だけで、
// 新しい依存は入っていない。意図した機能の分なので 1.15 に取り直した（上限は約 2,537 kB）。
export const STATIC_GZIP_LIMIT_RATIO = 1.15;

function stats(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
}

const p95 = numbers => [...numbers].sort((a, b) => a - b)[Math.ceil(numbers.length * 0.95) - 1];
const trialMax = sample => Math.max(0, ...sample.tasks.filter(task => task.duration >= 50).map(task => task.duration));
const trialStops = sample => sample.tasks.filter(task => task.duration >= 100).length;
const sum = numbers => numbers.reduce((total, value) => total + value, 0);

export function summarize(samples) {
  const summary = {};
  for (const operation of new Set(samples.map(sample => sample.operation))) {
    const rows = samples.filter(sample => sample.operation === operation);
    const tasks = rows.flatMap(sample => sample.tasks);
    const stops = sum(rows.map(trialStops));
    summary[operation] = {
      times: Object.fromEntries(Object.keys(rows[0].times).map(key => [key, stats(rows.map(row => row.times[key]))])),
      longTasks: tasks.length,
      stops,
      longestTask: Math.max(...rows.map(trialMax)),
      trialMaxTaskP95: p95(rows.map(trialMax)),
      averageStops: stops / rows.length,
      fullLists: rows.reduce((count, sample) => count + sample.fullLists, 0),
    };
  }
  return summary;
}

function pairedNoise(baselines, calibration, operation, metric, aggregate) {
  const trialValues = run => run.raw.filter(sample => sample.operation === operation).map(metric);
  const left = baselines.map(trialValues);
  const right = calibration.map(trialValues);
  const center = aggregate(right.flat()) - aggregate(left.flat());
  const deviations = [];
  // Enumerate the paired block bootstrap. Six blocks have only 6^6 draws.
  // Center the differences so a systematic shift does not become its own allowance.
  function draw(indices) {
    if (indices.length === left.length) {
      const estimate = blocks => aggregate(indices.flatMap(index => blocks[index]));
      deviations.push(Math.abs(estimate(right) - estimate(left) - center));
      return;
    }
    for (let index = 0; index < left.length; index++) draw([...indices, index]);
  }
  draw([]);
  return p95(deviations);
}

// 測り直しの対象は、測った値と上限の比べで落ちた項目だけ。
// 同梱サイズの増加は測定のぶれではなく、測り直さずそのまま落とす。
export const isRetryable = failure => 'threshold' in failure;

// first は 1 回目の compareResults の結果、retry は同じ基準・較正のデータに対して
// candidate だけを測り直した compareResults の結果。上限は同じ値のまま、
// 測り直しでも越えた項目だけを failures に残し、通った項目は recovered に記録する。
export function confirmFailures(first, retry) {
  const again = new Map(retry.checks.map(check => [check.name, check]));
  const failures = [];
  const recovered = [];
  const retried = [];
  for (const failure of first.failures) {
    if (!isRetryable(failure)) {
      failures.push(failure);
      continue;
    }
    retried.push(failure.name);
    const second = again.get(failure.name);
    assert(second, `retry did not measure ${failure.name}`);
    const pair = {
      first: { current: failure.current, threshold: failure.threshold },
      retry: { current: second.current, threshold: second.threshold },
    };
    if (second.current > second.threshold) failures.push({ ...failure, retry: pair.retry });
    else recovered.push({ name: failure.name, ...pair });
  }
  return { failures, recovered, retried };
}

const round = value => Math.round(value * 100) / 100;

// GITHUB_STEP_SUMMARY に書く Markdown。測り直しをしなければ空文字。
export function confirmationMarkdown(title, confirmation) {
  if (!confirmation.retried.length) return '';
  const lines = [`### ${title}`, ''];
  for (const item of confirmation.recovered) {
    lines.push(`- 1 回目は越えた・測り直しで通った: \`${item.name}\` — 1 回目 ${round(item.first.current)} / 上限 ${round(item.first.threshold)}、測り直し ${round(item.retry.current)} / 上限 ${round(item.retry.threshold)}`);
  }
  for (const item of confirmation.failures.filter(isRetryable)) {
    lines.push(`- 測り直しでも越えた（失敗）: \`${item.name}\` — 1 回目 ${round(item.current)}、測り直し ${round(item.retry.current)} / 上限 ${round(item.threshold)}`);
  }
  return lines.join('\n') + '\n';
}

export function compareResults(baselines, previous, candidates, calibration, calibrationBaseline = baselines) {
  const [first] = baselines;
  const middle = baselines.length / 2;
  assert(Number.isInteger(middle) && middle > 0, 'expected two equal baseline groups');
  assert.equal(candidates.length, baselines.length, 'different baseline and candidate block counts');
  if (previous.length) assert.equal(previous.length, baselines.length, 'different previous version block count');
  assert.equal(calibration.length, baselines.length, 'different calibration block count');
  assert.equal(calibrationBaseline.length, baselines.length, 'different calibration baseline block count');
  for (const result of [...baselines.slice(1), ...previous, ...candidates, ...calibrationBaseline, ...calibration]) {
    for (const key of ['node', 'platform', 'chromium', 'viewport', 'iterations', 'listSize', 'historyDelay', 'script', 'fixture']) {
      assert.deepEqual(result[key], first[key], `different measurement condition: ${key}`);
    }
    assert.deepEqual(Object.keys(result.summary), Object.keys(first.summary), 'different measured operations');
  }
  for (const run of [...calibrationBaseline, ...calibration]) {
    assert.equal(run.commit, first.commit, 'calibration must use the baseline commit');
    assert.deepEqual(run.sizes, first.sizes, 'calibration assets differ');
  }
  const reference = previous.length ? previous : baselines;
  const iterationsPerVersion = first.iterations * baselines.length;
  const pooled = runs => summarize(runs.flatMap(run => run.raw));
  const firstBaseline = pooled(baselines.slice(0, middle));
  const secondBaseline = pooled(baselines.slice(middle));
  const baseline = pooled(baselines);
  const before = reference === baselines ? baseline : pooled(reference);
  const current = pooled(candidates);
  const checks = [];
  const failures = [];
  function check(result) {
    checks.push(result);
    if (result.current > result.threshold) failures.push(result);
  }
  function limit(name, current, previous, noise, target = Infinity) {
    const threshold = Math.min(previous <= target ? target : Infinity, previous + Math.max(previous * 0.1, noise));
    check({ name, current, threshold, noise });
  }
  for (const [operation, actual] of Object.entries(current)) {
    const a = firstBaseline[operation];
    const b = secondBaseline[operation];
    const referenceOperation = before[operation];
    for (const [key, time] of Object.entries(actual.times)) {
      const noise = Math.abs(a.times[key].p95 - b.times[key].p95);
      limit(`${operation}.${key}.p95`, time.p95, referenceOperation.times[key].p95, noise,
        key === 'first' && operation !== 'startup' ? 100 : Infinity);
      if (operation === 'openOrdinary' && key === 'body' && referenceOperation.times[key].median <= 350) {
        check({ name: 'openOrdinary.body.median', current: time.median, threshold: 350 });
      }
    }
    limit(`${operation}.trialMaxTaskP95`, actual.trialMaxTaskP95, referenceOperation.trialMaxTaskP95,
      pairedNoise(calibrationBaseline, calibration, operation, trialMax, p95));
    // Scale the count allowance only once so equality remains inclusive.
    const noiseCount = pairedNoise(calibrationBaseline, calibration, operation, trialStops, sum);
    check({ name: `${operation}.averageStops`, current: actual.averageStops,
      threshold: (referenceOperation.stops + noiseCount) / iterationsPerVersion, noise: noiseCount / iterationsPerVersion });
  }
  const bundles = { baseline: first.sizes, candidate: candidates[0].sizes };
  for (const run of baselines.slice(1)) assert.deepEqual(run.sizes, bundles.baseline, 'baseline startup assets differ between runs');
  for (const run of candidates.slice(1)) assert.deepEqual(run.sizes, bundles.candidate, 'candidate startup assets differ between runs');
  if (bundles.candidate.initialJs - bundles.baseline.initialJs > 100 * 1024) failures.push({ name: 'initial JS gzip increment', ...bundles });
  if (bundles.candidate.staticGzip > bundles.baseline.staticGzip * STATIC_GZIP_LIMIT_RATIO) failures.push({ name: 'static bundle gzip increment', ...bundles });
  return {
    baseline: first.commit, reference: reference[0].commit, candidate: candidates[0].commit,
    iterationsPerVersion,
    summary: { baseline, reference: before, candidate: current },
    bundles, checks, failures,
  };
}
