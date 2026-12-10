import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCompleteShards, compareResults, confirmFailures, confirmationMarkdown, isRetryable, parseShard, shardBlocks,
} from '../tests/lib/react-perf-results.mjs';
import { monitorPerfLoad } from './perf-machine-load.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const initial = '6a840fad1';
const blocksPerVersion = 6;
const iterationsPerBlock = process.env.PLEIAD_PERF_ITERATIONS ?? '10';
// 引数: [直前版（既定は基準の版）] [保存先] と次の旗。旗が無ければ、全部の block を測って判定する（今までどおり）。
//   --shard k/n  block を n 個に分けた k 番目だけを測って保存し、判定はしない（CI で並べて測る。分け方は shardBlocks）。
//                上限を越えたときの測り直しの候補も、受け持つ block の数だけ先に測っておく（越えたかは全部がそろうまで分からないため）。
//   --judge      保存先に集めた n 個の shard の測定を読み、1 本で測ったときと同じ判定をする。測らない
//                （git を使うのは、直前版・--candidate= を渡して shard の版と照らすときだけ。npm ci も要らない）。
//   --check-shards [保存先]  集めた shard の印が欠けず・重ならず・同じ条件でそろっているかだけを確かめる。判定はしない。
const args = process.argv.slice(2);
let sameVersion = false;
let resume = false;
let judge = false;
let checkShards = false;
let shardText = null;
let calibrationArg;
let candidateArg;
const positional = [];
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === '--same-version') sameVersion = true;
  else if (arg === '--resume') resume = true;
  else if (arg === '--judge') judge = true;
  else if (arg === '--check-shards') checkShards = true;
  else if (arg === '--shard') shardText = args[++index] ?? '';
  else if (arg.startsWith('--shard=')) shardText = arg.slice('--shard='.length);
  else if (arg.startsWith('--calibration=')) calibrationArg = arg;
  else if (arg.startsWith('--candidate=')) candidateArg = arg;
  else positional.push(arg);
}
const [firstPositional, secondPositional] = positional;
const referenceArg = checkShards ? undefined : firstPositional;
const directory = (checkShards ? firstPositional : secondPositional) ?? 'temporary/react-perf/comparison';
const reference = referenceArg ?? initial;
const shard = shardText === null ? null : parseShard(shardText);
assert(!shard || (!judge && !checkShards), '--shard measures one part and --judge/--check-shards read all parts; use one of them');
assert(!judge || !checkShards, '--judge compares the measurements and --check-shards only validates their completeness; use one of them');
assert(!(judge || checkShards) || !resume, '--judge and --check-shards only read saved measurements');
const allBlocks = Array.from({ length: blocksPerVersion }, (_, index) => index + 1);
const blocks = shard ? shardBlocks(shard, blocksPerVersion) : allBlocks;
const browserScript = 'tests/browser/react-migration-perf.mjs';
const fixture = 'tests/lib/child-modal-rig.mjs';
const output = path.resolve(root, directory);
mkdirSync(output, { recursive: true });
const resolveCommit = ref => execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
const readCalibration = (directory, name) => allBlocks.map(block =>
  JSON.parse(readFileSync(path.resolve(root, directory, `${name}-${block}.json`), 'utf8')));
const recordedCalibration = calibrationArg?.slice('--calibration='.length);
const calibrationBaseline = recordedCalibration && readCalibration(recordedCalibration, 'baseline');

// 判定に使う測定。block の番号の順に並べる（前半・後半の揺れ幅と、対にした較正は block の順を前提にする）。
let baselines;
let references;
let candidates;
let calibration;
// 上限を越えたときの、candidate の測り直し（全部の block の数）。
let measureRetry;
let manifest;

const readShardManifests = () => readdirSync(output).filter(name => /^shard-\d+\.json$/.test(name))
  .map(name => JSON.parse(readFileSync(path.join(output, name), 'utf8')));
const shardDescription = manifests => manifests.sort((a, b) => a.shard - b.shard)
  .map(item => `${item.shard}/${item.shards} = blocks ${item.blocks.join(', ')}`).join('; ');

if (checkShards) {
  const manifests = readShardManifests();
  const settings = assertCompleteShards(manifests, blocksPerVersion);
  console.log(`Shard measurements are complete: ${settings.shards} shards cover ${blocksPerVersion} blocks (${shardDescription(manifests)})`);
} else if (judge) {
  const manifests = readShardManifests();
  const settings = assertCompleteShards(manifests, blocksPerVersion);
  assert.equal(settings.sameVersion, sameVersion, '--same-version must match the shards');
  assert.equal(settings.calibration, recordedCalibration ?? null, '--calibration must match the shards');
  if (referenceArg) assert.equal(settings.reference, resolveCommit(reference), 'the reference differs from the one the shards measured');
  if (candidateArg) assert.equal(settings.candidate, resolveCommit(candidateArg.slice('--candidate='.length)), 'the candidate differs from the one the shards measured');
  console.log(`Judging ${blocksPerVersion} blocks measured by ${settings.shards} shards: ${shardDescription(manifests)}`);
  const saved = (name, commit) => allBlocks.map(block => {
    const file = path.join(output, `${name}-${block}.json`);
    assert(existsSync(file), `${name}-${block}.json is missing from the shard measurements`);
    const result = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(result.commit, commit, `${name}-${block}.json was measured on a different commit`);
    return result;
  });
  baselines = saved('baseline', settings.baseline);
  references = settings.reference === settings.baseline ? [] : saved('previous', settings.reference);
  candidates = sameVersion ? [] : saved('candidate', settings.candidate);
  calibration = recordedCalibration ? readCalibration(recordedCalibration, 'calibration') : saved('calibration', settings.baseline);
  measureRetry = async () => saved('retry-candidate', settings.candidate);
} else {
  const hashes = resume ? execFileSync('git', ['hash-object', browserScript, fixture], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/) : [];
  const scratch = mkdtempSync(path.join(output, 'distribution-'));
  const initialCommit = resolveCommit(initial);
  const referenceCommit = resolveCommit(reference);
  const candidateCommit = sameVersion ? initialCommit : resolveCommit(candidateArg?.slice('--candidate='.length) ?? 'HEAD');
  assert(!sameVersion || referenceCommit === initialCommit, '--same-version requires the initial baseline');
  assert(!sameVersion || !calibrationArg, '--same-version collects its own calibration');
  assert(!sameVersion || !candidateArg, '--same-version uses the initial baseline as the candidate');
  // shard ごとに別の名前にする（CI で 1 つの保存先に集めても上書きしない）
  const loadFile = path.join(output, shard ? `machine-load-shard-${shard.index}.json` : 'machine-load.json');
  const load = resume && existsSync(loadFile) ? JSON.parse(readFileSync(loadFile, 'utf8')) : [];
  const monitor = monitorPerfLoad(entry => {
    load.push(entry);
    writeFileSync(loadFile, JSON.stringify(load, null, 2));
    const tests = entry.processes.map(item => `${item.kind}:${item.pid}`).join(', ');
    console.log(`[${entry.at}] ${entry.run} ${entry.phase}: CPU ${entry.cpuPercent}%${tests ? ' | ' + tests : ''}`);
  });

  const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${command} ${args[0]} failed`);
  };

  const measure = async (name, commit, distribution, stage3Confirmations = '') => {
    const file = path.join(output, name + '.json');
    if (resume && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved.sizes) {
        assert.equal(saved.commit, commit, `${name} commit changed`);
        assert.equal(saved.iterations, Number(iterationsPerBlock), `${name} iteration count changed`);
        assert.equal(saved.script, hashes[0], `${name} browser script changed`);
        assert.equal(saved.fixture, hashes[1], `${name} browser fixture changed`);
        assert.equal(Boolean(saved.confirmations), stage3Confirmations === '1', `${name} confirmation mode changed`);
        console.log(`${name}: reusing the completed measurements`);
        return saved;
      }
    }
    await monitor.before(name);
    try {
      run(process.execPath, [browserScript, file], {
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
  };

  const archive = commit => {
    const directory = path.join(scratch, commit);
    mkdirSync(directory);
    const archive = path.join(scratch, commit + '.tar');
    run('git', ['archive', '--output', archive, commit]);
    run('tar', ['-xf', archive, '-C', directory]);
    // Use the same browser fixture for every version. Its relative imports
    // still start the host and load the web assets from each distribution.
    copyFileSync(path.join(root, fixture), path.join(directory, fixture));
    if (commit !== initialCommit) {
      run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: directory });
    }
    return { commit, directory };
  };

  await monitor.before('prepare');
  const baseline = archive(initialCommit);
  const previous = referenceCommit === initialCommit ? baseline : archive(referenceCommit);
  const candidate = candidateArg ? archive(candidateCommit) : { commit: candidateCommit, directory: root };
  if (!sameVersion && !candidateArg) run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
  await monitor.after('prepare');

  baselines = [];
  calibration = recordedCalibration ? readCalibration(recordedCalibration, 'calibration') : [];
  references = [];
  candidates = [];
  for (const block of blocks) {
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

  const measureCandidates = async () => {
    const retryCandidates = [];
    for (const block of blocks) {
      retryCandidates.push(await measure(`retry-candidate-${block}`, candidate.commit, candidate.directory,
        process.env.PLEIAD_PERF_STAGE3_CONFIRMATIONS));
    }
    return retryCandidates;
  };
  if (shard) {
    // 判定は --judge が全部の shard を集めてからする。測り直しが要るかはそこまで分からないので、ここで先に測っておく
    if (!sameVersion) await measureCandidates();
    manifest = {
      shard: shard.index, shards: shard.count, blocks, retries: sameVersion ? [] : blocks,
      baseline: initialCommit, reference: referenceCommit, candidate: candidateCommit,
      sameVersion, calibration: recordedCalibration ?? null, iterations: Number(iterationsPerBlock),
    };
  } else {
    measureRetry = measureCandidates;
  }
}

if (manifest) {
  // 全部の測定が終わってから印を書く（途中で落ちた shard は、判定で「足りない」と分かる）
  writeFileSync(path.join(output, `shard-${manifest.shard}.json`), JSON.stringify(manifest, null, 2));
  console.log(`Measured shard ${manifest.shard}/${manifest.shards} (blocks ${manifest.blocks.join(', ')}). Judge all shards with --judge.`);
} else if (!checkShards) {
  // 同じ基準・直前版・較正のデータに対して、candidate の測定だけを差し替えて比べる。
  const compareCandidates = candidateRuns => {
    const result = compareResults(baselines, references, sameVersion ? calibration : candidateRuns, calibration,
      calibrationBaseline || baselines);
    const fromBaseline = references.length
      ? compareResults(baselines, [], candidateRuns, calibration, calibrationBaseline || baselines) : null;
    for (const item of [result, fromBaseline]) if (item && recordedCalibration) item.calibrationDirectory = recordedCalibration;
    return { result, fromBaseline };
  };

  const first = compareCandidates(candidates);
  const retryable = [first.result, first.fromBaseline].some(item => item?.failures.some(isRetryable));
  let retry = null;
  if (retryable && !sameVersion) {
    // 上限は 1 回目と同じ値のまま。越えた項目だけを、同じ条件で candidate を測り直した結果と見比べる。
    console.log(judge
      ? 'Some limits were exceeded. Comparing the candidate measured again by each shard under the same conditions.'
      : 'Some limits were exceeded. Measuring the candidate again under the same conditions.');
    retry = compareCandidates(await measureRetry());
  }

  const settle = (title, firstResult, retryResult, file) => {
    if (!firstResult) return null;
    const result = { ...firstResult };
    let markdown = '';
    if (retryResult) {
      const confirmation = confirmFailures(firstResult, retryResult);
      result.firstFailures = firstResult.failures;
      result.failures = confirmation.failures;
      result.confirmation = { retried: confirmation.retried, recovered: confirmation.recovered };
      writeFileSync(path.join(output, file.replace('.json', '-retry.json')), JSON.stringify(retryResult, null, 2));
      markdown = confirmationMarkdown(title, confirmation);
    }
    writeFileSync(path.join(output, file), JSON.stringify(result, null, 2));
    return { result, markdown };
  };

  const main = settle('Comparison with the reference', first.result, retry?.result, 'comparison.json');
  console.log(JSON.stringify({ summary: main.result.summary, failures: main.result.failures,
    recovered: main.result.confirmation?.recovered }, null, 2));
  if (main.result.failures.length) process.exitCode = 1;
  const baselineSide = settle('Comparison with the initial baseline', first.fromBaseline, retry?.fromBaseline, 'comparison-baseline.json');
  if (baselineSide) {
    console.log(JSON.stringify({ baselineFailures: baselineSide.result.failures,
      recovered: baselineSide.result.confirmation?.recovered }, null, 2));
    if (baselineSide.result.failures.length) process.exitCode = 1;
  }
  const markdown = [main.markdown, baselineSide?.markdown].filter(Boolean).join('\n');
  if (markdown) {
    console.log(markdown);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## UI performance re-measurement\n\n' + markdown + '\n');
  }
}
