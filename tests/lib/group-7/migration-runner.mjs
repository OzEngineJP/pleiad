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
let secretFile;
fs.lstatSync = () => { throw new Error('absent'); };
fs.rmSync = file => assert.equal(file, path.join(process.env.RUNNER_TEMP, 'mac-migtest-run', 'e-secret.json'));
fs.mkdirSync = () => {};
fs.existsSync = file => file === secretFile;
fs.readFileSync = file => {
  assert.equal(file, secretFile);
  return JSON.stringify({ ok: true, ciphertext: 'sample-encrypted', value: 'sample-plain' });
};
childProcess.spawnSync = (cmd, args) => {
  const ok = stdout => ({ status: 0, stdout, stderr: '' });
  if (cmd.endsWith('/pgrep')) {
    signals.push('poll');
    return ok(signals.length === 1 ? '42' : '');
  }
  if (cmd.endsWith('/pkill')) signals.push(args[0]);
  if (cmd.endsWith('/security')) throw new Error('cleanup fixture');
  if (cmd.endsWith('/PlistBuddy')) return ok(args[1].endsWith('Identifier') ? MIGTEST.oldId : VARIANTS.old101.version);
  if (args[0]?.startsWith('--migtest-write-secret=')) secretFile = args[0].split('=').slice(1).join('=');
  return ok('');
};
syncBuiltinESMExports();

await runner.record('fixture', async () => {
  assert.equal(await runner.secretRoundtripSetup({ old101: 'fixture' }, target, 'e'),
    path.join(process.env.RUNNER_TEMP, 'mac-migtest-run', 'e-secret.json'));
  runner.check('first', () => { throw new Error('expected rejection'); });
  runner.check('second', () => {});
});
assert.deepEqual(signals, ['poll', '-TERM', 'poll', 'poll']);
const [result] = runner.results;
assert.equal(result.ok, false);
assert.deepEqual(result.checks.map(item => item.ok), [false, true]);
assert.ok(result.cleanupWarnings.some(line => line.includes('cleanup fixture')));
