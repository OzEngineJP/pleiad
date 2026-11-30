import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareResults } from '../tests/lib/react-perf-results.mjs';
import { monitorPerfLoad } from './perf-machine-load.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const initial = '6a840fad1';
const blocksPerVersion = 6;
const iterationsPerBlock = process.env.PLEIAD_PERF_ITERATIONS ?? '10';
const args = process.argv.slice(2);
const sameVersion = args.includes('--same-version');
const calibrationArg = args.find(arg => arg.startsWith('--calibration='));
const candidateArg = args.find(arg => arg.startsWith('--candidate='));
const [reference = initial, directory = 'temporary/react-perf/comparison'] =
  args.filter(arg => arg !== '--same-version' && arg !== calibrationArg && arg !== candidateArg);
const output = path.resolve(root, directory);
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(path.join(output, 'distribution-'));
const resolveCommit = ref => execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
const initialCommit = resolveCommit(initial);
const referenceCommit = resolveCommit(reference);
const candidateCommit = sameVersion ? initialCommit : resolveCommit(candidateArg?.slice('--candidate='.length) ?? 'HEAD');
assert(!sameVersion || referenceCommit === initialCommit, '--same-version requires the initial baseline');
assert(!sameVersion || !calibrationArg, '--same-version collects its own calibration');
assert(!sameVersion || !candidateArg, '--same-version uses the initial baseline as the candidate');
const readCalibration = (directory, name) => Array.from({ length: blocksPerVersion }, (_, index) =>
  JSON.parse(readFileSync(path.resolve(root, directory, `${name}-${index + 1}.json`), 'utf8')));
const recordedCalibration = calibrationArg?.slice('--calibration='.length);
const calibrationBaseline = recordedCalibration && readCalibration(recordedCalibration, 'baseline');
const load = [];
const monitor = monitorPerfLoad(entry => {
  load.push(entry);
  writeFileSync(path.join(output, 'machine-load.json'), JSON.stringify(load, null, 2));
  const tests = entry.processes.map(item => `${item.kind}:${item.pid}`).join(', ');
  console.log(`[${entry.at}] ${entry.run} ${entry.phase}: CPU ${entry.cpuPercent}%${tests ? ' | ' + tests : ''}`);
});

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args[0]} failed`);
}

async function measure(name, commit, distribution, stage3Confirmations = '') {
  await monitor.before(name);
  const file = path.join(output, name + '.json');
  try {
    run(process.execPath, ['tests/browser/react-migration-perf.mjs', file], {
      env: {
        ...process.env, PLEIAD_PERF_ROOT: distribution, PLEIAD_PERF_COMMIT: commit,
        PLEIAD_PERF_ITERATIONS: iterationsPerBlock,
        PLEIAD_PERF_STAGE3_CONFIRMATIONS: stage3Confirmations,
      },
    });
  } finally {
    await monitor.after(name);
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

function archive(commit) {
  const directory = path.join(scratch, commit);
  mkdirSync(directory);
  const archive = path.join(scratch, commit + '.tar');
  run('git', ['archive', '--output', archive, commit]);
  run('tar', ['-xf', archive, '-C', directory]);
  // Use the same browser fixture for every version. Its relative imports
  // still start the host and load the web assets from each distribution.
  const fixture = 'tests/lib/child-modal-rig.mjs';
  copyFileSync(path.join(root, fixture), path.join(directory, fixture));
  if (commit !== initialCommit) {
    run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: directory });
  }
  return { commit, directory };
}

await monitor.before('prepare');
const baseline = archive(initialCommit);
const previous = referenceCommit === initialCommit ? baseline : archive(referenceCommit);
const candidate = candidateArg ? archive(candidateCommit) : { commit: candidateCommit, directory: root };
if (!sameVersion && !candidateArg) run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
await monitor.after('prepare');

const baselines = [];
const calibration = recordedCalibration ? readCalibration(recordedCalibration, 'calibration') : [];
const references = [];
const candidates = [];
for (let block = 1; block <= blocksPerVersion; block++) {
  const baselineRun = async () => baselines.push(await measure(`baseline-${block}`, baseline.commit, baseline.directory));
  const calibrationRun = async () => {
    if (!recordedCalibration) calibration.push(await measure(`calibration-${block}`, baseline.commit, baseline.directory));
  };
  const referenceRun = async () => {
    if (previous !== baseline) references.push(await measure(`previous-${block}`, previous.commit, previous.directory));
  };
  const candidateRun = async () => {
    if (!sameVersion) candidates.push(await measure(`candidate-${block}`, candidate.commit, candidate.directory,
      process.env.PLEIAD_PERF_STAGE3_CONFIRMATIONS));
  };
  const sequence = block % 2 ? [baselineRun, referenceRun, candidateRun, calibrationRun]
    : recordedCalibration ? [candidateRun, referenceRun, baselineRun]
    : [calibrationRun, referenceRun, candidateRun, baselineRun];
  for (const measureVersion of sequence) await measureVersion();
}

const result = compareResults(baselines, references, sameVersion ? calibration : candidates, calibration,
  calibrationBaseline || baselines);
if (recordedCalibration) result.calibrationDirectory = recordedCalibration;
writeFileSync(path.join(output, 'comparison.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ summary: result.summary, failures: result.failures }, null, 2));
if (result.failures.length) process.exitCode = 1;
if (references.length) {
  const fromBaseline = compareResults(baselines, [], candidates, calibration, calibrationBaseline || baselines);
  if (recordedCalibration) fromBaseline.calibrationDirectory = recordedCalibration;
  writeFileSync(path.join(output, 'comparison-baseline.json'), JSON.stringify(fromBaseline, null, 2));
  console.log(JSON.stringify({ baselineFailures: fromBaseline.failures }, null, 2));
  if (fromBaseline.failures.length) process.exitCode = 1;
}
