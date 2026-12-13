// 子プロセスに閉じ込め、macOS のコマンド・ファイル操作はすべて模擬する。
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { MIGTEST, VARIANTS } from '../../../scripts/mac-migtest/lib.mjs';

const runner = await import('../../../scripts/mac-migtest/runner.mjs');
const target = path.join(os.homedir(), 'Applications', MIGTEST.appName);
runner.assertTestPath(target);
assert.throws(() => runner.assertTestPath(path.join(os.homedir(), 'Applications', 'Pleiad.app')));
assert.throws(() => runner.assertTestPath(target + '.other'));

const signals = [];
const reports = new Map();
const supportDir = path.join(os.homedir(), 'Library', 'Application Support', MIGTEST.supportName);
const legacyApp = path.join(supportDir, 'legacy-app', MIGTEST.appName);
const legacyPlist = path.join(legacyApp, 'Contents', 'Info.plist');
const executableOf = app => path.join(app, 'Contents', 'MacOS', MIGTEST.executable);
const homeExecutable = executableOf(path.join(os.homedir(), 'Applications', MIGTEST.appName));
let swapped = false;
let secretFile;
fs.lstatSync = () => { throw new Error('absent'); };
fs.rmSync = file => reports.delete(file);
fs.mkdirSync = () => {};
fs.writeFileSync = () => {};
fs.statSync = () => ({ size: 3 });
fs.existsSync = file => reports.has(file) || file.endsWith('Info.plist');
fs.readFileSync = file => file.endsWith('.zip') ? Buffer.from('zip') : JSON.stringify(reports.get(file));
childProcess.spawnSync = (cmd, args) => {
  const ok = stdout => ({ status: 0, stdout, stderr: '' });
  if (cmd.endsWith('/pgrep')) {
    signals.push('poll');
    return ok(signals.length === 1 ? '42' : '');
  }
  if (cmd.endsWith('/pkill')) signals.push(args[0]);
  if (cmd.endsWith('/security')) throw new Error('cleanup fixture');
  if (cmd.endsWith('/PlistBuddy')) {
    const variant = swapped && args[2] !== legacyPlist ? VARIANTS.new200 : VARIANTS.old101;
    return ok(args[1].endsWith('Identifier') ? variant.bundleId : variant.version);
  }
  if (args[0]?.startsWith('--migtest-write-secret=')) {
    secretFile = args[0].slice('--migtest-write-secret='.length);
    reports.set(secretFile, { ok: true, ciphertext: 'sample-encrypted', value: 'sample-plain' });
  }
  if (args[0]?.startsWith('--migtest-bridge=')) {
    swapped = true;
    reports.set(args[0].slice('--migtest-bridge='.length), { phase: 'launched' });
  }
  // 最初の読み出しだけ失敗させ、後の 2 件もそれぞれ結果が残ることを見る。
  if (args[3]?.endsWith('e-positive.json')) reports.set(args[3], { ok: false, value: 'sample-plain' });
  if (args[0] === '--pleiad-legacy-secrets') return ok('{"error":"forbidden"}');
  if (args[3]?.endsWith('e-outside.json') && args[1] === homeExecutable) reports.set(args[3], { ok: false, childError: 'forbidden' });
  return ok('');
};
syncBuiltinESMExports();

await runner.record('fixture', () => runner.testLegacySecrets({ old101: 'fixture' }));
assert.equal(secretFile, path.join(process.env.RUNNER_TEMP, 'mac-migtest-run', 'e-secret.json'));
assert.deepEqual(signals, ['poll', '-TERM', 'poll', 'poll']);
const [result] = runner.results;
assert.equal(result.ok, false);
assert.deepEqual(result.checks.map(item => item.ok), [false, true, true]);
assert.ok(result.cleanupWarnings.some(line => line.includes('cleanup fixture')));
