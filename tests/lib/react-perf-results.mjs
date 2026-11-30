import assert from 'node:assert/strict';

function stats(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
}

export function summarize(samples) {
  const summary = {};
  for (const operation of new Set(samples.map(sample => sample.operation))) {
    const rows = samples.filter(sample => sample.operation === operation);
    const tasks = rows.flatMap(sample => sample.tasks);
    summary[operation] = {
      times: Object.fromEntries(Object.keys(rows[0].times).map(key => [key, stats(rows.map(row => row.times[key]))])),
      longTasks: tasks.length,
      stops: tasks.filter(task => task.duration >= 100).length,
      longestTask: Math.max(0, ...tasks.map(task => task.duration)),
      fullLists: rows.reduce((count, sample) => count + sample.fullLists, 0),
    };
  }
  return summary;
}

export function compareResults(baselines, previous, candidates) {
  const [first] = baselines;
  const middle = baselines.length / 2;
  assert(Number.isInteger(middle) && middle > 0, 'expected two equal baseline groups');
  assert.equal(candidates.length, baselines.length, 'different baseline and candidate block counts');
  if (previous.length) assert.equal(previous.length, baselines.length, 'different previous version block count');
  for (const result of [...baselines.slice(1), ...previous, ...candidates]) {
    for (const key of ['node', 'platform', 'chromium', 'viewport', 'iterations', 'listSize', 'historyDelay', 'script', 'fixture']) {
      assert.deepEqual(result[key], first[key], `different measurement condition: ${key}`);
    }
    assert.deepEqual(Object.keys(result.summary), Object.keys(first.summary), 'different measured operations');
  }
  const reference = previous.length ? previous : baselines;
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
    limit(`${operation}.longestTask`, actual.longestTask, referenceOperation.longestTask, Math.abs(a.longestTask - b.longestTask));
    check({ name: `${operation}.stops`, current: actual.stops, threshold: referenceOperation.stops });
  }
  const bundles = { baseline: first.sizes, candidate: candidates[0].sizes };
  for (const run of baselines.slice(1)) assert.deepEqual(run.sizes, bundles.baseline, 'baseline startup assets differ between runs');
  for (const run of candidates.slice(1)) assert.deepEqual(run.sizes, bundles.candidate, 'candidate startup assets differ between runs');
  if (bundles.candidate.initialJs - bundles.baseline.initialJs > 100 * 1024) failures.push({ name: 'initial JS gzip increment', ...bundles });
  if (bundles.candidate.staticGzip > bundles.baseline.staticGzip * 1.1) failures.push({ name: 'static bundle gzip increment', ...bundles });
  return {
    baseline: first.commit, reference: reference[0].commit, candidate: candidates[0].commit,
    iterationsPerVersion: first.iterations * baselines.length,
    summary: { baseline, reference: before, candidate: current },
    bundles, checks, failures,
  };
}
