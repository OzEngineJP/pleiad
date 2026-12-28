// runHostShell の起動役（launcher）: 起動役ありでは [launcher, shell, ...args] を起こし、許可した環境変数だけを渡す。
// 保持役の包み（shell-held-child）も同じ起動役と許可名を使う。LLM は呼ばない。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHostShell, SHELL_LAUNCHER_ENV_JSON } from '../../core/host-shell.mjs';

export const name = 'host-shell-launcher';
export const title = 'runHostShell の起動役: 引数・許可した環境変数だけ・起動できないときは直接実行へ落ちない・保持役の包み';

const CHILD = fileURLToPath(new URL('../../core/shell-held-child.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-launcher-'));
  const shell = path.join(dir, 'probe-shell.mjs');
  await fs.writeFile(shell, `const payload = {
  argv: process.argv.slice(2),
  transport: JSON.parse(process.env.PLEIAD_SHELL_ENV_JSON || '{}'),
  allowed: process.env.LAUNCH_FORWARD ?? null,
  control: process.env.CONTROL_ONLY ?? null,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
};
console.log(JSON.stringify(payload));
console.error('probe-error');
process.exit(7);
`);
  return { dir, shell };
}

function readPayload(result) {
  return JSON.parse(result.stdout.trim());
}

export default async function (t) {
  const { dir, shell } = await fixture();
  try {
    const command = 'echo 日本語\necho "x y"';
    const env = { PLEIAD_SHELL: shell, CONTROL_ONLY: 'control-secret', LAUNCH_FORWARD: 'forwarded-value' };
    const result = await runHostShell({ command, cwd: dir, timeoutMs: 20_000, env, passEnv: ['LAUNCH_FORWARD'], launcher: process.execPath });
    assert.equal(result.exitCode, 7, JSON.stringify(result));
    assert.equal(result.stderr.trim(), 'probe-error');
    const payload = readPayload(result);
    assert.deepEqual(payload.argv, ['-c', command]);
    assert.equal(payload.transport.LAUNCH_FORWARD, 'forwarded-value');
    assert.equal(payload.allowed, null);
    assert.equal(payload.control, null);
    t.ok('起動役あり: [launcher, shell, ...args] で起き、stdout・stderr・終了コードを保ち、預けた変数は実 env ではなく JSON で届く', true);

    const unlisted = await runHostShell({ command, cwd: dir, timeoutMs: 20_000, env, passEnv: [], launcher: process.execPath });
    const empty = readPayload(unlisted);
    assert.deepEqual(empty.transport, {});
    assert.equal(empty.allowed, null);
    assert.equal(empty.control, null);
    t.ok('渡す変数が無ければ、制御プロセスの変数も預けた変数も起動役へ渡さない', true);

    const missing = await runHostShell({ command: 'echo never', cwd: dir, timeoutMs: 20_000, env, passEnv: ['LAUNCH_FORWARD'], launcher: path.join(dir, 'missing-launcher') });
    assert.equal(missing.exitCode, null);
    assert.ok(missing.startError, JSON.stringify(missing));
    assert.equal(missing.stdout, '');
    t.ok('起動役を起こせないときは直接のシェルへ落ちず、起動の失敗を返す', true);

    // 保持役の包み: run 行の env をデータとして runHostShell へ渡す。包みの実 env に無い値だけが届き、制御側だけの変数は届かない。
    const child = spawn(process.execPath, [CHILD], {
      cwd: dir, env: { PLEIAD_SHELL: shell, CONTROL_ONLY: 'control-secret' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let record = '', errors = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => { record += text; });
    child.stderr.on('data', text => { errors += text; });
    child.stdin.end(JSON.stringify({ t: 'run', command, cwd: dir, timeoutMs: 20_000, env: { LAUNCH_FORWARD: 'forwarded-value', NODE_OPTIONS: '--import=/definitely/not-found.mjs' }, launcher: process.execPath }) + '\n');
    const [code] = await once(child, 'close');
    assert.equal(code, 0, errors);
    assert.equal(errors, '');
    const rows = record.trim().split('\n').map(line => JSON.parse(line));
    const done = rows.find(row => row.t === 'done');
    assert.equal(done?.exitCode, 7, record);
    const output = rows.filter(row => row.t === 'o').map(row => row.x).join('');
    const heldPayload = JSON.parse(output.trim());
    assert.deepEqual(heldPayload.argv, ['-c', command]);
    assert.equal(heldPayload.transport.LAUNCH_FORWARD, 'forwarded-value');
    assert.equal(heldPayload.transport.NODE_OPTIONS, '--import=/definitely/not-found.mjs');
    assert.equal(heldPayload.allowed, null);
    assert.equal(heldPayload.control, null);
    assert.equal(heldPayload.nodeOptions, null);
    assert.ok(rows.some(row => row.t === 'e' && row.x.includes('probe-error')));
    t.ok('保持役の包みも、run 行に載せた起動役と env のデータで runHostShell を通す（NODE_OPTIONS は包みに効かない）', true);

    const cloudMissing = await runHostShell({ command: 'echo never', cwd: dir, timeoutMs: 20_000, env: { PLEIAD_SHELL: shell, PLEIAD_KIND: 'cloud' }, launcher: null });
    assert.equal(cloudMissing.exitCode, null);
    assert.match(cloudMissing.startError ?? '', /launcher is unavailable/);
    assert.equal(cloudMissing.stdout, '');
    t.ok('クラウドで起動役が無ければ、1000 側へ落とさず起動の失敗を返す', true);

    assert.equal(SHELL_LAUNCHER_ENV_JSON, 'PLEIAD_SHELL_ENV_JSON');
  } finally {
    // 終わったはずの包みが残っていても掃除の妨げにしない
    await sleep(10);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
