// mac-migtest の §6.1 a〜e を macOS runner の上で順に確かめる。
// 触るのは試験用の名前だけ: PleiadMigTest.app、~/Library/Application Support/PleiadMigTest、~/.pleiad-migtest、
// ~/Library/Application Support/pleiad-migtest-runtime、/Applications/PleiadMigTest.app。本物の Pleiad には触れない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { MIGTEST, VARIANTS, assertMacMigtestIsolated, feedYaml, feedZipName, writeJson, repoRoot } from './lib.mjs';

const root = repoRoot;
const artifactsDir = path.join(root, 'mac-migtest-artifacts');
const reportDir = path.join(root, 'mac-migtest-report');
const workDir = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'mac-migtest-run');
const feedDir = path.join(workDir, 'feed');
const home = os.homedir();
const homeTarget = path.join(home, 'Applications', MIGTEST.appName);
const rootTarget = path.join('/Applications', MIGTEST.appName);
const supportDir = path.join(home, 'Library', 'Application Support', MIGTEST.supportName);
const legacyApp = path.join(supportDir, 'legacy-app', MIGTEST.appName);
const dataDir = path.join(home, MIGTEST.dataDirName);
const runtimeDir = path.join(home, 'Library', 'Application Support', MIGTEST.runtimeDirName);
const executableOf = app => path.join(app, 'Contents', 'MacOS', MIGTEST.executable);
const plistOf = app => path.join(app, 'Contents', 'Info.plist');
const HARNESS_TIMEOUT_MS = 4 * 60 * 1000;
const CHILD_TIMEOUT_MS = 30 * 1000;
const EVENT_TIMEOUT_MS = 90 * 1000;
const results = [];

function fail(message) { throw new Error(message); }
function assert(condition, message) { if (!condition) fail(message); }
function exists(file) { return fs.existsSync(file); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

function run(command, args, { sudo = false, ignore = false, timeout = CHILD_TIMEOUT_MS, input, env } = {}) {
  const result = spawnSync(sudo ? 'sudo' : command, sudo ? ['-n', command, ...args] : args, { encoding: 'utf8', timeout, input, env: env ? { ...process.env, ...env } : process.env });
  if (!ignore && (result.error || result.status !== 0)) {
    throw new Error(`${sudo ? 'sudo ' : ''}${command} ${args.join(' ')} failed: ${result.error?.message ?? `exit ${result.status}`}\n${result.stderr ?? ''}`);
  }
  return result;
}

function runShell(script, options = {}) {
  return run('/bin/sh', ['-c', script], options);
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate, timeoutMs = EVENT_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await predicate(); if (last) return last; } catch (error) { last = error?.message ?? error; }
    await sleep(250);
  }
  fail(`timed out waiting for ${label}${last ? ` (last: ${last})` : ''}`);
}

function plistValue(app, key) {
  return run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plistOf(app)]).stdout.trim();
}
function bundleId(app) { return plistValue(app, 'CFBundleIdentifier'); }
function bundleVersion(app) { return plistValue(app, 'CFBundleShortVersionString'); }
function ownerOf(file) { return run('/usr/bin/stat', ['-f', '%Su', file]).stdout.trim(); }

function artifactZip(key) {
  const file = path.join(artifactsDir, feedZipName(key));
  assert(exists(file), `zip artifact missing for ${key}: ${feedZipName(key)}`);
  return file;
}

function cleanupProcesses() {
  runShell(`/usr/bin/pkill -f '${MIGTEST.appName}/Contents/MacOS/${MIGTEST.executable}' 2>/dev/null || true`, { ignore: true });
}

function cleanTarget(target) {
  if (exists(target)) {
    if (target.startsWith('/Applications/')) runShell(`/bin/rm -rf ${JSON.stringify(target)}`, { sudo: true, ignore: true });
    else fs.rmSync(target, { recursive: true, force: true });
  }
}

function resetState() {
  cleanupProcesses();
  cleanTarget(homeTarget);
  cleanTarget(rootTarget);
  for (const dir of [supportDir, dataDir, runtimeDir]) fs.rmSync(dir, { recursive: true, force: true });
  run('/usr/bin/security', ['delete-generic-password', '-s', MIGTEST.keychainService], { ignore: true });
}

function extractApps() {
  const out = {};
  fs.rmSync(path.join(workDir, 'extract'), { recursive: true, force: true });
  for (const key of Object.keys(VARIANTS)) {
    const dir = path.join(workDir, 'extract', key);
    fs.mkdirSync(dir, { recursive: true });
    run('/usr/bin/ditto', ['-x', '-k', artifactZip(key), dir], { timeout: HARNESS_TIMEOUT_MS });
    const app = path.join(dir, MIGTEST.appName);
    assert(exists(plistOf(app)), `extracted app missing for ${key}`);
    out[key] = app;
  }
  return out;
}

function installApp(extracted, key, target, { rootOwned = false } = {}) {
  cleanTarget(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (rootOwned) {
    run('/usr/bin/ditto', [extracted[key], target], { sudo: true, timeout: HARNESS_TIMEOUT_MS });
    run('/usr/sbin/chown', ['-R', 'root:wheel', target], { sudo: true, timeout: HARNESS_TIMEOUT_MS });
  } else {
    run('/usr/bin/ditto', [extracted[key], target], { timeout: HARNESS_TIMEOUT_MS });
  }
  assert(bundleId(target) === VARIANTS[key].bundleId, `installed ${key} has wrong bundle id`);
  assert(bundleVersion(target) === VARIANTS[key].version, `installed ${key} has wrong version`);
}

function copyZipsToFeed() {
  fs.rmSync(feedDir, { recursive: true, force: true });
  fs.mkdirSync(feedDir, { recursive: true });
  for (const key of Object.keys(VARIANTS)) fs.copyFileSync(artifactZip(key), path.join(feedDir, feedZipName(key)));
}

function writeLatest(key, version = VARIANTS[key].version) {
  write(path.join(feedDir, 'latest-mac.yml'), feedYaml({ version, zipName: feedZipName(key), zipFile: path.join(feedDir, feedZipName(key)) }));
}

function writeBridge({ zipKey = 'new200', badSha = false } = {}) {
  let text = feedYaml({ version: VARIANTS.new200.version, zipName: feedZipName(zipKey), zipFile: path.join(feedDir, feedZipName(zipKey)), bundleId: MIGTEST.newId });
  if (badSha) text = text.replace(/sha512: .*/g, 'sha512: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
  write(path.join(feedDir, 'pleiad-mac.yml'), text);
}

function runHarness(target, argument, reportFile) {
  fs.rmSync(reportFile, { force: true });
  const result = run(executableOf(target), [argument], { timeout: HARNESS_TIMEOUT_MS, ignore: true });
  return { result, report: exists(reportFile) ? readJson(reportFile) : null };
}

function assertBridgeFinished(target) {
  assert(bundleId(target) === MIGTEST.newId, `target did not become ${MIGTEST.newId}`);
  assert(bundleVersion(target) === VARIANTS.new200.version, 'target did not become 2.0.0');
  assert(exists(plistOf(legacyApp)), 'legacy-app copy is missing');
  assert(bundleId(legacyApp) === MIGTEST.oldId, 'legacy-app does not have the old id');
  assert(bundleVersion(legacyApp) === VARIANTS.old101.version, 'legacy-app is not 1.0.1');
  assert(!exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')), 'swap record was not removed');
  assert(!exists(path.join(supportDir, 'bridge-failed.json')), 'bridge failure marker exists');
}

async function bridgeNow(target, reportFile) {
  writeBridge();
  const { report } = runHarness(target, `--migtest-bridge=${reportFile}`, reportFile);
  assert(report?.phase === 'launched', `bridge did not launch: ${JSON.stringify(report)}`);
  await waitFor('swap completion', () => bundleId(target) === MIGTEST.newId && !exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')));
  assertBridgeFinished(target);
  return report;
}

async function secretRoundtripSetup(extracted, target, name) {
  installApp(extracted, 'old101', target);
  const secretFile = path.join(reportDir, `${name}-secret.json`);
  const { report } = runHarness(target, `--migtest-write-secret=${secretFile}`, secretFile);
  assert(report?.ok === true && typeof report.ciphertext === 'string', `secret write failed: ${JSON.stringify(report)}`);
  return secretFile;
}

async function testSquirrelUpdate(extracted) {
  resetState(); writeLatest('old101');
  installApp(extracted, 'old100', homeTarget);
  const file = path.join(reportDir, 'a-squirrel-update.json');
  runHarness(homeTarget, `--migtest-squirrel=${file}`, file);
  await waitFor('Squirrel update to 1.0.1', () => bundleVersion(homeTarget) === VARIANTS.old101.version);
  assert(bundleId(homeTarget) === MIGTEST.oldId, 'Squirrel update changed the bundle id');
}

async function testSquirrelRejectsNewId(extracted) {
  resetState(); writeLatest('new200', VARIANTS.new200.version); writeBridge();
  installApp(extracted, 'old101', homeTarget);
  const file = path.join(reportDir, 'b-squirrel-reject.json');
  runHarness(homeTarget, `--migtest-squirrel=${file}`, file);
  const report = exists(file) ? readJson(file) : null;
  assert(report && ['error', 'download-error', 'check-error'].includes(report.phase), `cross-id Squirrel update was not refused with an error: ${JSON.stringify(report)}`);
  assert(bundleVersion(homeTarget) === VARIANTS.old101.version, 'cross-id Squirrel update replaced the app');
  assert(bundleId(homeTarget) === MIGTEST.oldId, 'cross-id Squirrel update changed the bundle id');
  return { errorPhase: report.phase, message: String(report.error ?? '').slice(0, 300) };
}

async function testBridgeUser(extracted) {
  resetState();
  const secretFile = await secretRoundtripSetup(extracted, homeTarget, 'c-user');
  await bridgeNow(homeTarget, path.join(reportDir, 'c-user-bridge.json'));
  assert(ownerOf(homeTarget) === os.userInfo().username, 'swapped app is not owned by the runner user');
  assert(ownerOf(legacyApp) === os.userInfo().username, 'legacy-app is not owned by the runner user');
  assert(exists(secretFile), 'secret setup report missing');
}

async function testBridgeRootOwned(extracted) {
  resetState();
  installApp(extracted, 'old101', rootTarget, { rootOwned: true });
  assert(ownerOf(rootTarget) === 'root', 'root-owned setup did not produce a root-owned app');
  await bridgeNow(rootTarget, path.join(reportDir, 'c-root-bridge.json'));
  assert(ownerOf(rootTarget) === os.userInfo().username, 'root-owned swap did not give the new app to the runner user');
  assert(ownerOf(legacyApp) === os.userInfo().username, 'root-owned swap did not give legacy-app to the runner user');
}

async function testBridgeRejectsBadInputs(extracted) {
  resetState(); installApp(extracted, 'old101', homeTarget);
  writeBridge({ badSha: true });
  let file = path.join(reportDir, 'd-sha512-reject.json');
  let outcome = runHarness(homeTarget, `--migtest-bridge=${file}`, file).report;
  assert(outcome?.phase === 'error' && outcome.step === 'checksum', `sha512 mismatch was not rejected at checksum: ${JSON.stringify(outcome)}`);
  assert(bundleId(homeTarget) === MIGTEST.oldId && !exists(legacyApp), 'sha512 mismatch changed the installation');

  writeBridge({ zipKey: 'old101' });
  file = path.join(reportDir, 'd-wrong-signature-reject.json');
  outcome = runHarness(homeTarget, `--migtest-bridge=${file}`, file).report;
  assert(outcome?.phase === 'error' && outcome.step === 'verify', `wrongly identified signed zip was not rejected at verify: ${JSON.stringify(outcome)}`);
  assert(bundleId(homeTarget) === MIGTEST.oldId && !exists(legacyApp), 'wrongly identified zip changed the installation');
}

async function testTerminatedSwapRestores(extracted) {
  resetState(); installApp(extracted, 'old101', homeTarget);
  writeBridge();
  const reportFile = path.join(reportDir, 'd-terminated-launch.json');
  runHarness(homeTarget, `--migtest-bridge=${reportFile}`, reportFile);
  const pidFile = path.join(supportDir, 'migtest-swap.pid');
  const pidText = await waitFor('swap pid', () => exists(pidFile) && fs.readFileSync(pidFile, 'utf8').trim());
  run('/bin/kill', ['-TERM', pidText], { ignore: true });
  await waitFor('terminated swap rollback', () => exists(plistOf(homeTarget)) && bundleId(homeTarget) === MIGTEST.oldId);
  assert(bundleVersion(homeTarget) === VARIANTS.old101.version, 'terminated swap did not restore old 1.0.1');
  assert(!exists(path.join(supportDir, 'bridge-failed.json')) || readJson(path.join(supportDir, 'bridge-failed.json')).step === 'swap', 'unexpected bridge failure marker');
}

// SIGKILL は入れ替えの手順が rollback を走らせられない（入れ先が消えたまま、旧い版は作業場所の old.app に残る）。
// 入れ先とは別の実行ファイル（展開しただけの 1.0.1）の起動時の復元が、記録をたどって旧い版を入れ先へ戻す
async function testKilledSwapRecoversAtNextStart(extracted) {
  resetState(); installApp(extracted, 'old101', homeTarget);
  writeBridge();
  const reportFile = path.join(reportDir, 'd-killed-launch.json');
  runHarness(homeTarget, `--migtest-bridge=${reportFile}`, reportFile);
  const pidFile = path.join(supportDir, 'migtest-swap.pid');
  const pidText = await waitFor('swap pid', () => exists(pidFile) && fs.readFileSync(pidFile, 'utf8').trim());
  run('/bin/kill', ['-KILL', pidText], { ignore: true });
  await waitFor('swap shell exit', () => run('/bin/kill', ['-0', pidText], { ignore: true }).status !== 0);
  await sleep(1000);
  assert(!exists(homeTarget), 'killed swap should have left the target missing');
  assert(exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')), 'swap record should remain after SIGKILL');
  const recoverFile = path.join(reportDir, 'd-killed-recover.json');
  const { report } = runHarness(extracted.old101, `--migtest-recover=${recoverFile}`, recoverFile);
  assert(report?.outcome === 'recovered', `next start did not recover the old app: ${JSON.stringify(report)}`);
  assert(bundleId(homeTarget) === MIGTEST.oldId && bundleVersion(homeTarget) === VARIANTS.old101.version, 'recovery did not restore old 1.0.1');
  assert(!exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')), 'swap record was not cleared after recovery');
}

function parseChildOutput(result) {
  try { return JSON.parse(String(result.stdout ?? '').trim()); } catch { return null; }
}

async function testLegacySecrets(extracted) {
  resetState();
  const secretFile = await secretRoundtripSetup(extracted, homeTarget, 'e');
  await bridgeNow(homeTarget, path.join(reportDir, 'e-bridge.json'));
  const child = executableOf(legacyApp);
  const parentOut = path.join(reportDir, 'e-positive.json');
  const parent = path.join(root, 'scripts', 'mac-migtest', 'legacy-parent.cjs');
  const signed = run(executableOf(homeTarget), [parent, child, secretFile, parentOut], {
    timeout: HARNESS_TIMEOUT_MS,
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert(signed.status === 0, `signed legacy parent failed: ${signed.stderr}`);
  const positive = readJson(parentOut);
  assert(positive.ok === true, `legacy secret roundtrip failed or timed out (prompt classification): ${JSON.stringify(positive)}`);

  const ciphertext = readJson(secretFile).ciphertext;
  const input = JSON.stringify({ items: [{ id: 'roundtrip', ciphertext }] });
  const unsigned = spawnSync(child, ['--pleiad-legacy-secrets'], { input, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS });
  assert(parseChildOutput(unsigned)?.error === 'forbidden', 'unsigned parent was not forbidden');
  // /Applications 側・~/Applications 側の実行ファイル（legacy-app の外）は、親が署名済みでも答えない
  const outsideOut = path.join(reportDir, 'e-outside.json');
  const outside = run(executableOf(homeTarget), [parent, executableOf(homeTarget), secretFile, outsideOut], {
    timeout: HARNESS_TIMEOUT_MS,
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert(outside.status === 0, `signed parent for the outside executable failed: ${outside.stderr}`);
  const outsideReport = readJson(outsideOut);
  assert(outsideReport.ok === false && outsideReport.childError === 'forbidden', `executable outside legacy-app was not forbidden: ${JSON.stringify(outsideReport)}`);
}

async function record(name, fn, details = undefined) {
  const started = new Date().toISOString();
  try {
    const extra = await fn();
    results.push({ name, ok: true, started, finished: new Date().toISOString(), ...(details ?? {}), ...(extra && typeof extra === 'object' ? extra : {}) });
    console.log(`ok ${name}`);
  } catch (error) {
    results.push({ name, ok: false, started, finished: new Date().toISOString(), error: error?.message ?? String(error) });
    console.error(`not ok ${name}: ${error?.message ?? error}`);
  } finally {
    cleanupProcesses();
  }
}

async function startServer() {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'mac-migtest', 'serve-feed.mjs'), feedDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  await waitFor('local feed server', async () => (await fetch(`http://${MIGTEST.feedHost}:${MIGTEST.feedPort}/latest-mac.yml`)).status !== 0, 10 * 1000);
  return child;
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('mac-migtest runner must run on macOS');
  assertMacMigtestIsolated();
  run('sudo', ['-n', 'true'], { ignore: false });
  fs.rmSync(reportDir, { recursive: true, force: true });
  fs.mkdirSync(reportDir, { recursive: true });
  copyZipsToFeed();
  writeLatest('old101'); writeBridge();
  const server = await startServer();
  try {
    const extracted = extractApps();
    await record('a squirrel same-id update', () => testSquirrelUpdate(extracted));
    await record('b squirrel cross-id rejection', () => testSquirrelRejectsNewId(extracted));
    await record('c bridge user-owned install', () => testBridgeUser(extracted));
    await record('c bridge root-owned install', () => testBridgeRootOwned(extracted));
    await record('d bad sha512 and wrong signature rejection', () => testBridgeRejectsBadInputs(extracted));
    await record('d terminated swap rollback', () => testTerminatedSwapRestores(extracted));
    await record('d killed swap recovery at next start', () => testKilledSwapRecoversAtNextStart(extracted));
    await record('e legacy secrets and caller guard', () => testLegacySecrets(extracted));
  } finally {
    server.kill('SIGTERM');
    resetState();
  }
  const summary = {
    productName: MIGTEST.productName,
    oldId: MIGTEST.oldId,
    newId: MIGTEST.newId,
    notarized: true,
    limitations: [
      'The interruption cases stop the swap during a test-only pause after the first mv (TERM: the swap script rolls back; KILL: the record is recovered at the next start of a different executable, because the killed target no longer exists to open).',
      'The bridge feed is served locally while using the production parser through a fake HTTPS base URL; download bytes still come from the local feed and all sha512/signature/spctl checks run.',
      'The administrator step is exercised through sudo (elevate: sudo). The osascript administrator dialog and the quarantine attribute of a browser download are not reproducible on a runner; use the manual checks in docs/desktop-releases.md.',
      'The Keychain confirmation window cannot be answered on a runner; it is detected as a timeout in the signed parent (timeout-or-prompt).',
    ],
    results,
  };
  writeJson(path.join(reportDir, 'summary.json'), summary);
  if (results.some(result => !result.ok)) process.exit(1);
}

main().catch(error => { console.error(error?.stack ?? error); process.exit(1); });
