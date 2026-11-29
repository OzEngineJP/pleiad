import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const initial = '6a840fad1';
const [reference = initial, directory = 'temporary/react-perf/comparison'] = process.argv.slice(2);
const output = path.resolve(root, directory);
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(path.join(output, 'distribution-'));
const resolveCommit = ref => execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
const initialCommit = resolveCommit(initial);
const referenceCommit = resolveCommit(reference);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args[0]} failed`);
}

function measure(name, commit, distribution = root) {
  const file = path.join(output, name + '.json');
  run(process.execPath, ['tests/browser/react-migration-perf.mjs', file], {
    env: { ...process.env, PLEIAD_PERF_ROOT: distribution, PLEIAD_PERF_COMMIT: commit },
  });
  return JSON.parse(readFileSync(file, 'utf8'));
}

function archive(commit) {
  const directory = path.join(scratch, commit);
  mkdirSync(directory);
  const archive = path.join(scratch, commit + '.tar');
  run('git', ['archive', '--output', archive, commit]);
  run('tar', ['-xf', archive, '-C', directory]);
  if (commit !== initialCommit) {
    run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: directory });
  }
  return { commit, directory };
}

const baseline = archive(initialCommit);
const first = measure('baseline-1', baseline.commit, baseline.directory);
const second = measure('baseline-2', baseline.commit, baseline.directory);
const previous = referenceCommit === initialCommit ? second : (() => {
  const version = archive(referenceCommit);
  return measure('previous', version.commit, version.directory);
})();

run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
const candidate = measure('candidate', resolveCommit('HEAD'));
for (const result of [second, previous, candidate]) {
  for (const key of ['node', 'platform', 'chromium', 'viewport', 'iterations', 'listSize', 'historyDelay', 'script', 'fixture']) {
    assert.deepEqual(result[key], first[key], `different measurement condition: ${key}`);
  }
}

const failures = [];
function limit(name, current, previous, noise, target = Infinity) {
  const threshold = Math.min(previous <= target ? target : Infinity, previous + Math.max(previous * 0.1, noise));
  if (current > threshold) failures.push({ name, current, threshold, noise });
}
for (const [operation, actual] of Object.entries(candidate.summary)) {
  const a = first.summary[operation];
  const b = second.summary[operation];
  const before = previous.summary[operation];
  for (const [key, time] of Object.entries(actual.times)) {
    const noise = Math.abs(a.times[key].p95 - b.times[key].p95);
    limit(`${operation}.${key}.p95`, time.p95, before.times[key].p95, noise,
      key === 'first' && operation !== 'startup' ? 100 : Infinity);
    if (operation === 'openOrdinary' && key === 'body' && before.times[key].median <= 350 && time.median > 350) {
      failures.push({ name: 'openOrdinary.body.median', current: time.median, threshold: 350 });
    }
  }
  limit(`${operation}.longestTask`, actual.longestTask, before.longestTask, Math.abs(a.longestTask - b.longestTask));
  if (actual.stops > before.stops) failures.push({ name: `${operation}.stops`, current: actual.stops, threshold: before.stops });
}
assert.equal(Object.keys(candidate.summary).length, Object.keys(first.summary).length);
const bundles = { baseline: first.sizes, candidate: candidate.sizes };
assert.deepEqual(second.sizes, first.sizes, 'baseline startup assets differ between runs');
if (bundles.candidate.initialJs - bundles.baseline.initialJs > 100 * 1024) failures.push({ name: 'initial JS gzip increment', ...bundles });
if (bundles.candidate.staticGzip > bundles.baseline.staticGzip * 1.1) failures.push({ name: 'static bundle gzip increment', ...bundles });
const result = { baseline: baseline.commit, reference: previous.commit, candidate: candidate.commit, bundles, failures };
writeFileSync(path.join(output, 'comparison.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
if (failures.length) process.exitCode = 1;
