// runHostShell の起動役（launcher）: 起動役ありでは [launcher, shell, ...args] を起こし、渡すと決めた変数だけを接頭辞を付けて渡す。
// 起こし方はサーバーの起動用の変数（takeBootEnv が process.env から外したもの）で決まり、保持役の包み（shell-held-child）は run の行で受け取る。LLM は呼ばない。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHostShell, SHELL_VAR_PREFIX } from '../../core/host-shell.mjs';

export const name = 'host-shell-launcher';
export const title = 'runHostShell の起動役: 引数・渡す変数だけ・クラウドで起動役が無ければ走らせない・保持役の包み';

const CHILD = fileURLToPath(new URL('../../core/shell-held-child.mjs', import.meta.url));
const core = file => new URL(`../../core/${file}`, import.meta.url).href;

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-launcher-'));
  const shell = path.join(dir, 'probe-shell.mjs');
  await fs.writeFile(shell, `const carried = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith(${JSON.stringify(SHELL_VAR_PREFIX)})));
console.log(JSON.stringify({
  argv: process.argv.slice(2),
  carried,
  allowed: process.env.LAUNCH_FORWARD ?? null,
  control: process.env.CONTROL_ONLY ?? null,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
}));
console.error('probe-error');
process.exit(7);
`);
  // サーバーと同じ順（起動用の変数を外してから走らせる）で 1 回走らせる
  const booted = path.join(dir, 'booted.mjs');
  await fs.writeFile(booted, `import { takeBootEnv } from ${JSON.stringify(core('boot-env.mjs'))};
import { runHostShell } from ${JSON.stringify(core('host-shell.mjs'))};
takeBootEnv();
const result = await runHostShell({ command: 'echo ran', cwd: process.argv[2], timeoutMs: 20_000, passEnv: ['LAUNCH_FORWARD'] });
console.log(JSON.stringify({ left: ['PLEIAD_KIND', 'PLEIAD_SHELL_LAUNCHER'].filter(name => name in process.env), result }));
`);
  return { dir, shell, booted };
}

async function runNode(script, { args = [], cwd, env, input }) {
  const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', text => { out += text; });
  child.stderr.on('data', text => { errors += text; });
  child.stdin.end(input ?? '');
  const [code] = await once(child, 'close');
  assert.equal(code, 0, errors);
  return { rows: out.trim().split('\n').map(line => JSON.parse(line)), errors };
}

export default async function (t) {
  const { dir, shell, booted } = await fixture();
  try {
    const command = 'echo 日本語\necho "x y"';
    const env = { PLEIAD_SHELL: shell, CONTROL_ONLY: 'control-secret', LAUNCH_FORWARD: 'forwarded-value' };
    const launch = { launcher: process.execPath, required: true };
    const result = await runHostShell({ command, cwd: dir, timeoutMs: 20_000, env, passEnv: ['LAUNCH_FORWARD'], launch });
    assert.equal(result.exitCode, 7, JSON.stringify(result));
    assert.equal(result.stderr.trim(), 'probe-error');
    const payload = JSON.parse(result.stdout.trim());
    assert.deepEqual(payload.argv, ['-c', command]);
    assert.deepEqual(payload.carried, { [`${SHELL_VAR_PREFIX}LAUNCH_FORWARD`]: 'forwarded-value' });
    assert.equal(payload.allowed, null);
    assert.equal(payload.control, null);
    t.ok('起動役あり: [launcher, shell, ...args] で起き、stdout・stderr・終了コードを保ち、変数は接頭辞の付いた名前だけで届く', true);

    const unlisted = await runHostShell({ command, cwd: dir, timeoutMs: 20_000, env, passEnv: [], launch });
    const empty = JSON.parse(unlisted.stdout.trim());
    assert.deepEqual(empty.carried, {});
    assert.equal(empty.control, null);
    t.ok('渡す変数が無ければ、制御プロセスの変数も預けた変数も起動役へ渡さない', true);

    const missing = await runHostShell({ command: 'echo never', cwd: dir, timeoutMs: 20_000, env, passEnv: ['LAUNCH_FORWARD'], launch: { launcher: path.join(dir, 'missing-launcher'), required: true } });
    assert.equal(missing.exitCode, null);
    assert.ok(missing.startError, JSON.stringify(missing));
    assert.equal(missing.stdout, '');
    t.ok('起動役を起こせないときは直接のシェルへ落ちず、起動の失敗を返す', true);

    // 起こし方を起動用の変数から決める。process.env から外れた後でも効くことを、別のプロセスで見る
    const inherited = { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
    const cloud = (await runNode(booted, { args: [dir], cwd: dir, env: { ...inherited, PLEIAD_KIND: 'cloud' } })).rows.at(-1);
    assert.deepEqual(cloud.left, []);
    assert.match(cloud.result.startError ?? '', /launcher is unavailable/, JSON.stringify(cloud));
    assert.equal(cloud.result.stdout, '');
    t.ok('クラウドで起動役が無ければ、起動用の変数を外した後でも走らせず、起動の失敗を返す', true);

    const configured = (await runNode(booted, { args: [dir], cwd: dir,
      env: { ...inherited, PLEIAD_KIND: 'cloud', PLEIAD_SHELL_LAUNCHER: process.execPath, PLEIAD_SHELL: shell, LAUNCH_FORWARD: 'forwarded-value' } })).rows.at(-1);
    assert.deepEqual(configured.left, []);
    assert.equal(configured.result.exitCode, 7, JSON.stringify(configured));
    assert.equal(JSON.parse(configured.result.stdout.trim()).carried[`${SHELL_VAR_PREFIX}LAUNCH_FORWARD`], 'forwarded-value');
    t.ok('起動用の変数の起動役を、外した後でも使う', true);

    // 保持役の包み: 起こし方と変数は run の行で受ける。包みは起動用の変数を持たない
    const held = async plan => {
      const { rows, errors } = await runNode(CHILD, { cwd: dir, env: { ...inherited, PLEIAD_SHELL: shell, CONTROL_ONLY: 'control-secret' },
        input: JSON.stringify({ t: 'run', command, cwd: dir, timeoutMs: 20_000, env: { LAUNCH_FORWARD: 'forwarded-value', NODE_OPTIONS: '--import=/definitely/not-found.mjs' }, launch: plan }) + '\n' });
      assert.equal(errors, '');
      return { rows, done: rows.find(row => row.t === 'done'), out: rows.filter(row => row.t === 'o').map(row => row.x).join('') };
    };
    const through = await held(launch);
    assert.equal(through.done?.exitCode, 7, JSON.stringify(through.rows));
    const heldPayload = JSON.parse(through.out.trim());
    assert.deepEqual(heldPayload.argv, ['-c', command]);
    assert.equal(heldPayload.carried[`${SHELL_VAR_PREFIX}LAUNCH_FORWARD`], 'forwarded-value');
    assert.equal(heldPayload.carried[`${SHELL_VAR_PREFIX}NODE_OPTIONS`], '--import=/definitely/not-found.mjs');
    assert.equal(heldPayload.allowed, null);
    assert.equal(heldPayload.control, null);
    assert.equal(heldPayload.nodeOptions, null);
    assert.ok(through.rows.some(row => row.t === 'e' && row.x.includes('probe-error')));
    t.ok('保持役の包みも run の行の起動役を通し、NODE_OPTIONS は包みにも起動役にも効かない', true);

    const refused = await held({ launcher: null, required: true });
    assert.match(refused.done?.startError ?? '', /launcher is unavailable/, JSON.stringify(refused.rows));
    assert.equal(refused.out, '');
    t.ok('保持役の包みも、起動役が要るのに無ければ走らせない', true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
