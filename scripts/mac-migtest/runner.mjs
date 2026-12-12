// mac-migtest の §6.1 a〜e を macOS runner の上で順に確かめる。
// 触るのは試験用の名前だけ: PleiadMigTest.app、~/Library/Application Support/PleiadMigTest、~/.pleiad-migtest、
// ~/Library/Application Support/pleiad-migtest-runtime、/Applications/PleiadMigTest.app。本物の Pleiad には触れない。
//
// 落ちた項目は、原因が分かる記録をジョブのログ（::group:: の折りたたみ）へ出す。artifact（1 GB）を落とさなくても読めるように、
// 起こしたプロセスの出力・結果ファイル・プロセスの残り・フォルダーの中身・Squirrel と ShipIt の記録を、ここで一緒に出す（秘密の値は出さない）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
// 片付けで消してよい場所は、この 5 つだけ（試験用の名前の置き場）。それ以外は消さずに投げる
const TEST_PATHS = Object.freeze([homeTarget, rootTarget, supportDir, dataDir, runtimeDir]);
// 試験用の app の中で動くものすべて（本体・ヘルパー・入れ替えの手順・展開しただけの版）を指す
const PROCESS_PATTERN = `${MIGTEST.appName}/Contents/`;
const executableOf = app => path.join(app, 'Contents', 'MacOS', MIGTEST.executable);
const plistOf = app => path.join(app, 'Contents', 'Info.plist');
const HARNESS_TIMEOUT_MS = 4 * 60 * 1000;
const CHILD_TIMEOUT_MS = 30 * 1000;
const EVENT_TIMEOUT_MS = 90 * 1000;
// プロセスの終わり・フォルダーの消えるのを待つ上限（出来事で待つ。この時間は「来なかった」と決めるためだけ）
const SETTLE_TIMEOUT_MS = 30 * 1000;
const DIAG_TIMEOUT_MS = 40 * 1000;
const LOG_TAIL_LINES = 60;
const LOG_TAIL_CHARS = 6000;
const DESCRIBE_ERROR_CHARS = 200;
const REPORT_ERROR_CHARS = 300;
export const SQUIRREL_REJECT_DOMAIN = 'SQRLUpdaterErrorDomain';
export const SQUIRREL_REJECT_MESSAGE = 'Could not locate update bundle';
const REDACTED_KEYS = new Set(['ciphertext', 'value']);
const results = [];
export { assertTestPath, check, record, results, secretRoundtripSetup };
// 今走っている項目の記録の入れ物。起こしたプロセスの結果・確かめの 1 つずつ・片付けの警告が入る
let current = null;

function fail(message) { throw new Error(message); }
function assert(condition, message) { if (!condition) fail(message); }
function exists(file) { return fs.existsSync(file); }
function present(file) { try { fs.lstatSync(file); return true; } catch { return false; } }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

function run(command, args, { sudo = false, ignore = false, timeout = CHILD_TIMEOUT_MS, input, env } = {}) {
  const result = spawnSync(sudo ? 'sudo' : command, sudo ? ['-n', command, ...args] : args, { encoding: 'utf8', timeout, input, env: env ? { ...process.env, ...env } : process.env });
  if (!ignore && (result.error || result.status !== 0)) {
    throw new Error(`${sudo ? 'sudo ' : ''}${command} ${args.join(' ')} failed: ${result.error?.message ?? `exit ${result.status}`}\n${result.stderr ?? ''}`);
  }
  return result;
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

// ---- 記録 ----

/** 結果ファイル・プロセスの出力を出す前に、秘密の値（暗号文・復号した値）を落とす */
function redact(value) {
  return JSON.stringify(value, (key, inner) => (REDACTED_KEYS.has(key) ? '[redacted]' : inner));
}

function tail(text, lines = LOG_TAIL_LINES, chars = LOG_TAIL_CHARS) {
  const picked = String(text ?? '').split('\n').slice(-lines).join('\n');
  return picked.length > chars ? picked.slice(-chars) : picked;
}

/** ジョブのログの折りたたみ。行頭の「::」をワークフローの命令に取られないよう、中身は字下げして出す */
function logGroup(title, body) {
  console.log(`::group::${title}`);
  console.log(String(body).split('\n').map(line => `  ${line}`).join('\n'));
  console.log('::endgroup::');
}

/** 記録のためのシェル。落ちても投げず、出力（なければ理由）を返す */
function capture(script, timeout = DIAG_TIMEOUT_MS) {
  const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', timeout, env: process.env });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return text || (result.error ? `(${result.error.message})` : '(empty)');
}

/** プロセスを起こして結果を現在の項目の記録に残す。投げない（呼び出し側が status を見る）。keepOutput: false は出力を残さない（平文が出うる子） */
function runLogged(label, command, args, { sudo = false, timeout = CHILD_TIMEOUT_MS, input, env, keepOutput = true } = {}) {
  const result = run(command, args, { sudo, timeout, input, env, ignore: true });
  const entry = {
    label, status: result.status, signal: result.signal ?? null, error: result.error?.message ?? null,
    stdout: keepOutput ? tail(result.stdout) : '(not kept)', stderr: keepOutput ? tail(result.stderr) : '(not kept)',
  };
  current?.runs.push(entry);
  return Object.assign(result, { entry });
}

/** 確かめを 1 つずつ記録する。1 つが落ちても次を続ける（秘密が読めるか・関所が断るかの結果を、片方が落ちても残すため） */
function check(name, fn) {
  try {
    const detail = fn();
    current.checks.push({ name, ok: true, ...(detail && typeof detail === 'object' ? detail : {}) });
  } catch (error) {
    current.checks.push({ name, ok: false, error: error?.message ?? String(error) });
  }
}

function processList() {
  return capture(`/bin/ps -axo pid,ppid,etime,stat,command | grep -i '${MIGTEST.productName}' | grep -v grep`);
}

function updaterLogs() {
  const cacheDirs = [MIGTEST.oldId, MIGTEST.newId].map(id => path.join(home, 'Library', 'Caches', `${id}.ShipIt`));
  const lines = [];
  for (const dir of cacheDirs) {
    lines.push(`echo '== ${dir}'`, `if [ -d '${dir}' ]; then ls -laO '${dir}'`,
      `for f in '${dir}'/*.log; do [ -f "$f" ] && { echo "-- tail $f"; tail -n 40 "$f"; }; done`,
      `[ -f '${dir}/ShipItState.plist' ] && { echo '-- ShipItState.plist'; plutil -p '${dir}/ShipItState.plist'; }`,
      'else echo "(no such folder)"; fi');
  }
  lines.push(
    "echo '== launchctl'; launchctl list | grep -i -e migtest -e shipit || echo '(no matching job)'",
    `echo '== Logs'; ls -laR '${path.join(home, 'Library', 'Logs', MIGTEST.supportName)}' 2>&1 | head -n 40`,
    `echo '== app logs'; for f in '${supportDir}'/logs/*.log; do [ -f "$f" ] && { echo "-- tail $f"; tail -n 30 "$f"; }; done`,
    "echo '== log show (ShipIt / migtest)'; log show --style compact --last 5m --predicate 'process == \"ShipIt\" OR eventMessage CONTAINS[c] \"ShipIt\" OR eventMessage CONTAINS[c] \"migtest\"' | tail -n 60",
  );
  return capture(lines.join('\n'));
}

function treeListing() {
  return capture([
    `echo '== ${supportDir}'`,
    `find '${supportDir}' -maxdepth 3 -not -path '*.app/*' -ls | head -n 80`,
    `echo '== open files under ${supportDir}'`,
    `lsof -w +D '${supportDir}' 2>&1 | head -n 40`,
    `echo '== installed apps'`,
    `ls -laO '${path.dirname(homeTarget)}' '/Applications' 2>&1 | grep -i -e '${MIGTEST.productName}' -e total || echo '(none)'`,
  ].join('\n'));
}

/** 落ちた項目の記録をジョブのログへ出す（落ちた直後、プロセスを止める前に呼ぶ） */
function dumpFailure(ctx, error) {
  const head = [`error: ${tail(error?.message ?? error, LOG_TAIL_LINES, LOG_TAIL_CHARS)}`];
  for (const item of ctx.checks) head.push(`check ${item.ok ? 'ok' : 'NOT OK'}: ${item.name}${item.ok ? '' : ` — ${item.error}`}`);
  for (const warning of ctx.warnings) head.push(`cleanup warning: ${warning}`);
  logGroup(`[${ctx.name}] failure`, head.join('\n'));
  for (const entry of ctx.runs) {
    const body = [`status=${entry.status} signal=${entry.signal} error=${entry.error ?? '-'}`];
    if (entry.report) body.push(`report: ${entry.report}`);
    if (entry.stdout) body.push('-- stdout --', entry.stdout);
    if (entry.stderr) body.push('-- stderr --', entry.stderr);
    logGroup(`[${ctx.name}] run: ${entry.label}`, body.join('\n'));
  }
  logGroup(`[${ctx.name}] processes`, processList());
  if (ctx.diagnose.includes('updater')) logGroup(`[${ctx.name}] Squirrel / ShipIt`, updaterLogs());
  logGroup(`[${ctx.name}] folders`, treeListing());
}

// ---- 片付け ----

function assertTestPath(target) {
  assert(TEST_PATHS.includes(target), `refusing to remove a path outside the test locations: ${target}`);
}

function liveProcesses() {
  const result = run('/usr/bin/pgrep', ['-f', PROCESS_PATTERN], { ignore: true });
  return result.status === 0 ? String(result.stdout).split('\n').filter(Boolean) : [];
}

/** 試験用の app から起こしたものを、終わるまで待って止める（TERM の後、終わらなければ KILL）。終わりを待たずに消すと、書いている最中のフォルダーが消せない */
async function stopProcesses() {
  if (!liveProcesses().length) return;
  run('/usr/bin/pkill', ['-TERM', '-f', PROCESS_PATTERN], { ignore: true });
  try {
    await waitFor('test processes to exit after TERM', () => liveProcesses().length === 0, SETTLE_TIMEOUT_MS);
    return;
  } catch { /* KILL に進む */ }
  run('/usr/bin/pkill', ['-KILL', '-f', PROCESS_PATTERN], { ignore: true });
  await waitFor('test processes to exit after KILL', () => liveProcesses().length === 0, SETTLE_TIMEOUT_MS);
}

function cleanTarget(target) {
  assertTestPath(target);
  if (!present(target)) return;
  if (target.startsWith('/Applications/')) run('/bin/rm', ['-rf', target], { sudo: true, ignore: true });
  else fs.rmSync(target, { recursive: true, force: true });
}

/** 消えるまで消し直す（消している間に書き込むものが残っていても、なくなった時点で終わる） */
async function removeTestPath(target) {
  await waitFor(`${target} to be removed`, () => { cleanTarget(target); return !present(target); }, SETTLE_TIMEOUT_MS);
}

/** 項目の前後の片付け。落ちても投げず、警告として返す（片付けの失敗で、確かめの結果を失わない） */
async function resetState() {
  const warnings = [];
  const attempt = async (label, fn) => { try { await fn(); } catch (error) { warnings.push(`${label}: ${error?.message ?? error}`); } };
  await attempt('stop processes', stopProcesses);
  for (const target of TEST_PATHS) await attempt(`remove ${target}`, () => removeTestPath(target));
  await attempt('delete keychain item', () => run('/usr/bin/security', ['delete-generic-password', '-s', MIGTEST.keychainService], { ignore: true }));
  return warnings;
}

// ---- 部品 ----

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
  const result = runLogged(argument.split('=')[0], executableOf(target), [argument], { timeout: HARNESS_TIMEOUT_MS });
  const report = exists(reportFile) ? readJson(reportFile) : null;
  result.entry.report = report ? redact(report) : '(no report file)';
  return { result, report };
}

function eventNames(report) {
  return Array.isArray(report?.events) ? report.events.map(event => event.name) : [];
}

function describeReport(report) {
  if (!report) return 'no report file';
  const meta = [report.domain ? `domain=${report.domain}` : null, report.code != null ? `code=${report.code}` : null].filter(Boolean).join(' ');
  return `phase=${report.phase ?? '-'} last=${report.last ?? eventNames(report).at(-1) ?? '-'}${meta ? ` ${meta}` : ''} error=${String(report.error ?? '-').slice(0, DESCRIBE_ERROR_CHARS)} events=[${eventNames(report).join(', ')}]`;
}

/**
 * 項目 b（id をまたぐ Squirrel 更新の断り）の結果を判定する。
 * update-available → update-downloaded の後に、SQRLUpdaterErrorDomain の断り（Could not locate update bundle を含む）で終わり、
 * かつアプリが元の id・元の版のままであることだけを ok とする。断りの文が無い・別のエラー・途中のまま終わったのは not ok。
 */
export function evaluateSquirrelCrossIdRejection({
  report,
  actualVersion,
  actualBundleId,
  expectedVersion = VARIANTS.old101.version,
  expectedBundleId = MIGTEST.oldId,
}) {
  if (!report || report.phase !== 'error' || report.ok === true) {
    return { ok: false, reason: `cross-id Squirrel update was not refused with an error: ${describeReport(report)}` };
  }
  const names = eventNames(report);
  const availableAt = names.indexOf('updater:update-available');
  const downloadedAt = names.indexOf('updater:update-downloaded');
  if (availableAt < 0 || downloadedAt < 0 || downloadedAt <= availableAt) {
    return { ok: false, reason: `the 2.0.0 update was refused before Squirrel looked at it, so this does not show the cross-id refusal (${describeReport(report)})` };
  }
  const errorIndices = names.reduce((list, name, index) => (name === 'updater:error' || name === 'native:error' ? [...list, index] : list), []);
  const lastName = names.at(-1);
  if (errorIndices.length === 0 || errorIndices[0] <= downloadedAt || (lastName !== 'updater:error' && lastName !== 'native:error')) {
    return { ok: false, reason: `cross-id Squirrel update did not end with an error after update-downloaded (${describeReport(report)})` };
  }
  const message = typeof report.error === 'string' ? report.error : '';
  if (report.domain !== SQUIRREL_REJECT_DOMAIN || !message.includes(SQUIRREL_REJECT_MESSAGE)) {
    return { ok: false, reason: `cross-id Squirrel update failed with an unexpected error instead of ${SQUIRREL_REJECT_DOMAIN} (${describeReport(report)})` };
  }
  if (actualVersion !== expectedVersion) {
    return { ok: false, reason: `cross-id Squirrel update replaced the app (version=${actualVersion}, expected=${expectedVersion})` };
  }
  if (actualBundleId !== expectedBundleId) {
    return { ok: false, reason: `cross-id Squirrel update changed the bundle id (bundleId=${actualBundleId}, expected=${expectedBundleId})` };
  }
  return {
    ok: true,
    errorPhase: report.phase,
    domain: report.domain,
    code: report.code ?? null,
    message: message.slice(0, REPORT_ERROR_CHARS),
  };
}

function assertBridgeFinished(target) {
  assert(bundleId(target) === MIGTEST.newId, `target did not become ${MIGTEST.newId}`);
  assert(bundleVersion(target) === VARIANTS.new200.version, 'target did not become 2.0.0');
  assert(exists(plistOf(legacyApp)), 'legacy-app copy is missing');
  assert(bundleId(legacyApp) === MIGTEST.oldId, 'legacy-app does not have the old id');
  assert(bundleVersion(legacyApp) === VARIANTS.old101.version, 'legacy-app is not 1.0.1');
  assert(!exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')), 'swap record was not removed');
  assert(!exists(path.join(supportDir, 'bridge', 'bridge-failed.json')), 'bridge failure marker exists');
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
  // 暗号文はレポートの artifact に入れない（作業場所に置く）
  const secretFile = path.join(workDir, `${name}-secret.json`);
  const { report } = runHarness(target, `--migtest-write-secret=${secretFile}`, secretFile);
  assert(report?.ok === true && typeof report.ciphertext === 'string', `secret write failed: ${redact(report)}`);
  return secretFile;
}

// ---- 項目 ----

// 同じ id の普通の更新（1.0.0 → 1.0.1）。今の利用者が毎回使っている道。アプリが更新を取り込んで終わると、ShipIt が入れ替える
async function testSquirrelUpdate(extracted) {
  writeLatest('old101');
  installApp(extracted, 'old100', homeTarget);
  const file = path.join(reportDir, 'a-squirrel-update.json');
  const { report } = runHarness(homeTarget, `--migtest-squirrel=${file}`, file);
  const names = eventNames(report);
  assert(names.includes('updater:update-downloaded') && names.includes('updater:quit-and-install'),
    `the app did not get as far as quitAndInstall (${describeReport(report)})`);
  try {
    await waitFor('Squirrel update to 1.0.1 (ShipIt replaces the app after it quit)', () => bundleVersion(homeTarget) === VARIANTS.old101.version);
  } catch (error) {
    throw new Error(`${error.message}; harness: ${describeReport(report)}`);
  }
  assert(bundleId(homeTarget) === MIGTEST.oldId, 'Squirrel update changed the bundle id');
}

async function testSquirrelRejectsNewId(extracted) {
  writeLatest('new200', VARIANTS.new200.version); writeBridge();
  installApp(extracted, 'old101', homeTarget);
  const file = path.join(reportDir, 'b-squirrel-reject.json');
  const { report } = runHarness(homeTarget, `--migtest-squirrel=${file}`, file);
  const verdict = evaluateSquirrelCrossIdRejection({
    report,
    actualVersion: bundleVersion(homeTarget),
    actualBundleId: bundleId(homeTarget),
  });
  assert(verdict.ok, verdict.reason);
  return { errorPhase: verdict.errorPhase, domain: verdict.domain, code: verdict.code, message: verdict.message };
}

async function testBridgeUser(extracted) {
  const secretFile = await secretRoundtripSetup(extracted, homeTarget, 'c-user');
  await bridgeNow(homeTarget, path.join(reportDir, 'c-user-bridge.json'));
  assert(ownerOf(homeTarget) === os.userInfo().username, 'swapped app is not owned by the runner user');
  assert(ownerOf(legacyApp) === os.userInfo().username, 'legacy-app is not owned by the runner user');
  assert(exists(secretFile), 'secret setup report missing');
}

async function testBridgeRootOwned(extracted) {
  installApp(extracted, 'old101', rootTarget, { rootOwned: true });
  assert(ownerOf(rootTarget) === 'root', 'root-owned setup did not produce a root-owned app');
  writeBridge();
  const file = path.join(reportDir, 'c-root-bridge.json');
  const { report } = runHarness(rootTarget, `--migtest-bridge=${file}`, file);
  assert(report?.phase === 'admin-guidance' && report.guided === true, `root-owned install did not stop at the DMG guidance: ${JSON.stringify(report)}`);
  assert(bundleId(rootTarget) === MIGTEST.oldId && ownerOf(rootTarget) === 'root', 'root-owned installation changed even though it needs administrator privileges');
  assert(!exists(legacyApp), 'root-owned installation produced legacy-app');
  assert(!exists(path.join(supportDir, 'bridge', 'stage')), 'root-owned installation downloaded the zip before the guidance');
}

async function testBridgeRejectsBadInputs(extracted) {
  installApp(extracted, 'old101', homeTarget);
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
  installApp(extracted, 'old101', homeTarget);
  writeBridge();
  const reportFile = path.join(reportDir, 'd-terminated-launch.json');
  runHarness(homeTarget, `--migtest-bridge=${reportFile}`, reportFile);
  const pidFile = path.join(supportDir, 'migtest-swap.pid');
  const pidText = await waitFor('swap pid', () => exists(pidFile) && fs.readFileSync(pidFile, 'utf8').trim());
  run('/bin/kill', ['-TERM', pidText], { ignore: true });
  await waitFor('terminated swap rollback', () => exists(plistOf(homeTarget)) && bundleId(homeTarget) === MIGTEST.oldId);
  assert(bundleVersion(homeTarget) === VARIANTS.old101.version, 'terminated swap did not restore old 1.0.1');
  const failedMarker = path.join(supportDir, 'bridge', 'bridge-failed.json');
  assert(!exists(failedMarker) || readJson(failedMarker).step === 'swap', 'unexpected bridge failure marker');
}

// SIGKILL は入れ替えの手順が rollback を走らせられない（入れ先が消えたまま、旧い版は作業場所の old.app に残る）。
// 入れ先とは別の実行ファイル（展開しただけの 1.0.1）の起動時の復元が、記録をたどって旧い版を入れ先へ戻す
async function testKilledSwapRecoversAtNextStart(extracted) {
  installApp(extracted, 'old101', homeTarget);
  writeBridge();
  const reportFile = path.join(reportDir, 'd-killed-launch.json');
  runHarness(homeTarget, `--migtest-bridge=${reportFile}`, reportFile);
  const pidFile = path.join(supportDir, 'migtest-swap.pid');
  const pidText = await waitFor('swap pid', () => exists(pidFile) && fs.readFileSync(pidFile, 'utf8').trim());
  run('/bin/kill', ['-KILL', pidText], { ignore: true });
  await waitFor('swap shell exit', () => run('/bin/kill', ['-0', pidText], { ignore: true }).status !== 0);
  // 入れ先が消えたままで、記録が残っていること（kill した直後の状態）
  await waitFor('killed swap leaves the target missing and the record in place', () => !exists(homeTarget) && exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')));
  const recoverFile = path.join(reportDir, 'd-killed-recover.json');
  const { report } = runHarness(extracted.old101, `--migtest-recover=${recoverFile}`, recoverFile);
  assert(report?.outcome === 'recovered', `next start did not recover the old app: ${JSON.stringify(report)}`);
  assert(bundleId(homeTarget) === MIGTEST.oldId && bundleVersion(homeTarget) === VARIANTS.old101.version, 'recovery did not restore old 1.0.1');
  assert(!exists(path.join(supportDir, 'legacy-app', '.swap-in-progress.json')), 'swap record was not cleared after recovery');
}

function parseChildOutput(result) {
  try { return JSON.parse(String(result.stdout ?? '').trim()); } catch { return null; }
}

// 橋を通した後、署名済みの新しい版が旧い版（legacy-app）の秘密を読めること、署名のない親・legacy-app の外の実行ファイルは断られること。
// 3 つは独立に確かめ、1 つが落ちても残りを続ける。結果は checks に残る
async function testLegacySecrets(extracted) {
  const secretFile = await secretRoundtripSetup(extracted, homeTarget, 'e');
  await bridgeNow(homeTarget, path.join(reportDir, 'e-bridge.json'));
  const child = executableOf(legacyApp);
  const parent = path.join(root, 'scripts', 'mac-migtest', 'legacy-parent.cjs');
  const parentOut = path.join(reportDir, 'e-positive.json');
  const signed = runLogged('e signed legacy parent', executableOf(homeTarget), [parent, child, secretFile, parentOut], { timeout: HARNESS_TIMEOUT_MS, env: { ELECTRON_RUN_AS_NODE: '1' } });
  check('signed parent reads the legacy secret', () => {
    assert(signed.status === 0, `signed legacy parent failed: ${signed.stderr}`);
    const positive = readJson(parentOut);
    assert(positive.ok === true, `legacy secret roundtrip failed or timed out (prompt classification): ${redact(positive)}`);
  });

  const ciphertext = readJson(secretFile).ciphertext;
  const input = JSON.stringify({ items: [{ id: 'roundtrip', ciphertext }] });
  // 平文が出うる出力は記録に残さない
  const unsigned = runLogged('e unsigned parent', child, ['--pleiad-legacy-secrets'], { input, keepOutput: false });
  check('unsigned parent is forbidden', () => {
    assert(parseChildOutput(unsigned)?.error === 'forbidden', 'unsigned parent was not forbidden');
  });

  // /Applications 側・~/Applications 側の実行ファイル（legacy-app の外）は、親が署名済みでも答えない
  const outsideOut = path.join(reportDir, 'e-outside.json');
  const outside = runLogged('e signed parent, outside executable', executableOf(homeTarget), [parent, executableOf(homeTarget), secretFile, outsideOut], { timeout: HARNESS_TIMEOUT_MS, env: { ELECTRON_RUN_AS_NODE: '1' } });
  check('executable outside legacy-app is forbidden', () => {
    assert(outside.status === 0, `signed parent for the outside executable failed: ${outside.stderr}`);
    const outsideReport = readJson(outsideOut);
    assert(outsideReport.ok === false && outsideReport.childError === 'forbidden', `executable outside legacy-app was not forbidden: ${redact(outsideReport)}`);
  });
}

/**
 * 1 項目を流す。前に、前の項目が残したものを片付ける（落ちても警告に残すだけで、確かめは続ける）。
 * 確かめが落ちたら、記録をジョブのログへ出してから、起こしたプロセスを止める。
 * 確かめの 1 つずつ（ctx.checks）と、片付けの警告は、成否にかかわらず結果に残る
 */
async function record(name, fn, { diagnose = [] } = {}) {
  const ctx = { name, diagnose, checks: [], runs: [], warnings: [] };
  current = ctx;
  const started = new Date().toISOString();
  ctx.warnings.push(...await resetState());
  let extra; let error = null;
  try { extra = await fn(); } catch (caught) { error = caught; }
  const failedChecks = ctx.checks.filter(item => !item.ok);
  const ok = !error && failedChecks.length === 0;
  const message = error ? (error.message ?? String(error)) : failedChecks.map(item => `${item.name}: ${item.error}`).join('; ');
  if (!ok) dumpFailure(ctx, error ?? new Error(message));
  try { await stopProcesses(); } catch (stopError) { ctx.warnings.push(`stop processes: ${stopError?.message ?? stopError}`); }
  if (ctx.warnings.length) logGroup(`[${name}] cleanup warnings`, ctx.warnings.join('\n'));
  results.push({
    name, ok, started, finished: new Date().toISOString(),
    ...(extra && typeof extra === 'object' ? extra : {}),
    ...(ctx.checks.length ? { checks: ctx.checks } : {}),
    ...(ctx.warnings.length ? { cleanupWarnings: ctx.warnings } : {}),
    ...(ok ? {} : { error: message }),
  });
  console[ok ? 'log' : 'error'](ok ? `ok ${name}` : `not ok ${name}: ${message}`);
  current = null;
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
    await record('a squirrel same-id update', () => testSquirrelUpdate(extracted), { diagnose: ['updater'] });
    await record('b squirrel cross-id rejection', () => testSquirrelRejectsNewId(extracted), { diagnose: ['updater'] });
    await record('c bridge user-owned install', () => testBridgeUser(extracted));
    await record('c bridge root-owned install', () => testBridgeRootOwned(extracted));
    await record('d bad sha512 and wrong signature rejection', () => testBridgeRejectsBadInputs(extracted));
    await record('d terminated swap rollback', () => testTerminatedSwapRestores(extracted));
    await record('d killed swap recovery at next start', () => testKilledSwapRecoversAtNextStart(extracted));
    await record('e legacy secrets and caller guard', () => testLegacySecrets(extracted));
  } finally {
    server.kill('SIGTERM');
    const warnings = await resetState();
    if (warnings.length) logGroup('final cleanup warnings', warnings.join('\n'));
  }
  const summary = {
    productName: MIGTEST.productName,
    oldId: MIGTEST.oldId,
    newId: MIGTEST.newId,
    notarized: true,
    limitations: [
      'The interruption cases stop the swap during a test-only pause after the first mv (TERM: the swap script rolls back; KILL: the record is recovered at the next start of a different executable, because the killed target no longer exists to open).',
      'The bridge feed is served locally while using the production parser through a fake HTTPS base URL; download bytes still come from the local feed and all sha512/signature/spctl checks run.',
      'The root-owned install check verifies that the bridge stops at the DMG guidance without downloading or elevating. The quarantine attribute of a browser download is not reproducible on a runner; use the manual checks in docs/desktop-releases.md.',
      'The Keychain confirmation window cannot be answered on a runner; it is detected as a timeout in the signed parent (timeout-or-prompt).',
    ],
    results,
  };
  writeJson(path.join(reportDir, 'summary.json'), summary);
  if (results.some(result => !result.ok)) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error?.stack ?? error); process.exit(1); });
}
