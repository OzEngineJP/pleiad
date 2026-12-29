// runHostShell の起動役（launcher）: 起動役ありでは [launcher, shell, ...args] を起こし、渡すと決めた変数だけを接頭辞を付けて渡す。
// 起こし方はサーバーの起動用の変数（takeBootEnv が process.env から外したもの）で決まり、保持役の包み（shell-held-child）は run の行で受け取る。
// Hooks のコマンドと stdio の MCP も同じ起動役を通る。LLM は呼ばない。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultCommandCwd, inheritedEnv, runHostShell, runThroughLauncher, SHELL_VAR_PREFIX, throughLauncher, wrapperCwd } from '../../core/host-shell.mjs';
import { claudeHookCallbacks, hookCommandRunner } from '../../core/hooks-unify.mjs';
import { runCommand } from '../../core/hook-adapter.mjs';
import { mcpTransportConfig } from '../../core/context-runtime.mjs';
import { ROOT, startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'host-shell-launcher';
export const title = '起動役: 引数・渡す変数だけ・作業フォルダー・標準入力・終わり方・クラウドで起動役が無ければ走らせない（シェル・Hooks・stdio の MCP・保持役の包み）';

const CHILD = fileURLToPath(new URL('../../core/shell-held-child.mjs', import.meta.url));
const core = file => new URL(`../../core/${file}`, import.meta.url).href;

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-shell-launcher-'));
  const shell = path.join(dir, 'probe-shell.mjs');
  await fs.writeFile(shell, `const carried = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith(${JSON.stringify(SHELL_VAR_PREFIX)})));
console.log(JSON.stringify({
  argv: process.argv.slice(2),
  carried,
  cwd: process.cwd(),
  target: process.env.PLEIAD_SHELL_CWD ?? null,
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

/** 起動役を使わないホスト（PC） */
const DIRECT = { launcher: null, required: false };

/** 標準入力と、fd 3 の終わり方 */
async function launcherReport(t, dir, launch) {
  const ending = path.join(dir, 'ending.mjs');
  await fs.writeFile(ending, `import fs from 'node:fs';
let size = 0;
if (process.env.PLEIAD_SHELL_STDIN === '1') for await (const chunk of process.stdin) size += chunk.length;
console.log(JSON.stringify({ size, stdin: process.env.PLEIAD_SHELL_STDIN ?? null }));
if (process.argv[2]) fs.writeSync(3, process.argv[2]);
process.exitCode = 9;
`);
  const go = (args, input = null) => runThroughLauncher({ file: ending, args, cwd: dir, env: {}, input }, { timeoutMs: 20_000 }, launch);
  const plain = await go([]);
  assert.deepEqual([plain.exitCode, plain.signal, plain.leftover, 'status' in plain], [9, null, undefined, false], JSON.stringify(plain));
  assert.deepEqual(JSON.parse(plain.stdout), { size: 0, stdin: null });
  const ended = await go([JSON.stringify({ code: null, signal: 'SIGTERM', leftover: true })]);
  assert.deepEqual([ended.exitCode, ended.signal, ended.leftover], [null, 'SIGTERM', true], JSON.stringify(ended));
  assert.equal((await go(['not json'])).exitCode, 9);
  t.ok('終わり方（終了コード・シグナル・leftover）は起動役の知らせを使い、知らせが無ければ起動役の終了コードを使う', true);
  const big = 'x'.repeat(3_000_000);
  assert.deepEqual(JSON.parse((await go([], big)).stdout), { size: big.length, stdin: '1' });
  assert.deepEqual(JSON.parse((await go([], '')).stdout), { size: 0, stdin: '1' });
  t.ok('標準入力は渡すと決めたときだけ起動役へ流し、大きい入力も末尾まで届く', true);

  assert.equal(throughLauncher({ file: 'x' }, DIRECT), null);
  assert.throws(() => throughLauncher({ file: 'x' }, { launcher: null, required: true }), { code: 'SHELL_LAUNCHER_MISSING' });
  assert.deepEqual(inheritedEnv({ A: '1' }, DIRECT), { A: '1' });
  assert.deepEqual(inheritedEnv({ A: '1' }, launch), {});
  t.ok('起動役を使わないホストでは直に起こし、環境も今までどおり継ぐ', true);
}

/** 試験の起動役（Linux・mac）: 接頭辞を外した変数だけで、渡された作業フォルダーへ移ってコマンドを起こす。Windows は .mjs を実行ファイルとして起こせない */
async function movingLauncher(dir) {
  const launcher = path.join(dir, 'launcher.mjs');
  await fs.writeFile(launcher, `#!${process.execPath}
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('${SHELL_VAR_PREFIX}')).map(([name, value]) => [name.slice(${SHELL_VAR_PREFIX.length}), value]));
const child = spawn(process.argv[2], process.argv.slice(3), { cwd: process.env.PLEIAD_SHELL_CWD, env: { PATH: '/usr/bin:/bin', ...env }, stdio: [process.env.PLEIAD_SHELL_STDIN ? 'inherit' : 'ignore', 'inherit', 'inherit'] });
child.on('exit', (code, signal) => { try { fs.writeSync(3, JSON.stringify({ code, signal })); } catch {} process.exit(code ?? 1); });
`, { mode: 0o755 });
  return launcher;
}

/** Hooks のコマンド */
async function hooks(t, dir) {
  assert.equal(hookCommandRunner(DIRECT), runCommand);
  const missing = await hookCommandRunner({ launcher: null, required: true })('echo never', { input: {}, cwd: dir, timeoutMs: 5000 });
  assert.match(missing.startError ?? '', /launcher is unavailable/, JSON.stringify(missing));
  assert.equal(missing.stdout, '');
  for (const event of ['PostToolUse', 'PreToolUse']) {
    const runs = [];
    const callbacks = claudeHookCallbacks({ cwd: dir, supplied: [{
      hook: { id: 'test', name: 'test', agent: 'antigravity', command: 'echo never' },
      d: { event, adapter: true, innerTimeout: 5, timeout: 10 },
    }] }, { run: hookCommandRunner({ launcher: null, required: true }), onRun: r => runs.push(r) });
    const value = await callbacks[event][0].hooks[0]({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'echo hi' } });
    if (event === 'PreToolUse') assert.equal(value.hookSpecificOutput?.permissionDecision, 'deny');
    else assert.deepEqual(value, {});
    assert.equal(runs[1].outcome, 'error');
    assert.ok(!('exitCode' in runs[1]));
  }
  t.ok('Hooks: 起動役を使わないホストは今までの起こし方のまま。クラウドで起動役が無ければ走らせない', true);
  if (process.platform === 'win32') return;   // 起動役の先は /bin/sh（クラウドのホストは Linux）

  const launcher = await movingLauncher(dir);
  const run = hookCommandRunner({ launcher, required: true });
  const options = { input: { tool_name: '日本語' }, cwd: dir, env: { __pleiadFrom: 'claude', CLAUDE_PROJECT_DIR: '/project' }, timeoutMs: 20_000 };
  process.env.CONTROL_ONLY = 'control-secret';
  try {
    const seen = await run('cat; echo; pwd; echo "$CLAUDE_PROJECT_DIR"; echo "[$CONTROL_ONLY$__pleiadFrom]"; echo why >&2; exit 2', options);
    assert.deepEqual(seen, { code: 2, stdout: `{"tool_name":"日本語"}\n${await fs.realpath(dir)}\n/project\n[]\n`, stderr: 'why\n', overflow: false });
  } finally { delete process.env.CONTROL_ONLY; }
  t.ok('Hooks: 入力の JSON・作業フォルダー・設定の変数が届き、制御プロセスの環境は届かず、出力と終了コードが返る', true);

  assert.equal((await run('exec >&-; exec 2>&-; sleep 30', { ...options, timeoutMs: 300 })).timedOut, true);
  assert.equal((await run('head -c 2000000 /dev/zero', options)).overflow, true);
  const stopping = new AbortController();
  const stopped = run('sleep 30', { ...options, signal: stopping.signal });
  setTimeout(() => stopping.abort(), 200);
  assert.equal((await stopped).aborted, true);
  assert.deepEqual(await run('echo never', { ...options, signal: AbortSignal.abort() }), { aborted: true });
  t.ok('Hooks: 時間切れ・大きすぎる出力・中断で止まる', true);
}

/** stdio の MCP（保持役の子が起動役になる） */
async function mcp(t, dir, inherited) {
  const item = source => ({ name: 'probe', origins: [{ source }], definition: { command: 'npx', args: ['probe'], env: { OWN: 'own', PATHLIKE: '${CONTROL_ONLY:-none}' }, ...(source === 'codex' ? { env_vars: ['CONTROL_ONLY'] } : {}) } });
  const saved = { kind: process.env.PLEIAD_KIND, control: process.env.CONTROL_ONLY };
  process.env.CONTROL_ONLY = 'control-secret';
  try {
    assert.equal(mcpTransportConfig(item('claude'), dir).env.CONTROL_ONLY, 'control-secret');
    process.env.PLEIAD_KIND = 'cloud';
    for (const source of ['claude', 'codex']) {
      const config = mcpTransportConfig(item(source), dir);
      assert.deepEqual([config.command, config.env], ['npx', { OWN: 'own', PATHLIKE: 'none' }], source);
    }
  } finally {
    for (const [name, value] of [['PLEIAD_KIND', saved.kind], ['CONTROL_ONLY', saved.control]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  t.ok('MCP: 起動役を通すホストでは、設定に書かれた変数だけを渡す（PC は今までどおり継ぐ）', true);

  // 本物の保持役で、サーバーと同じ順（起動用の変数を外してから）に起こす。Linux・mac は作業フォルダーへ移る起動役を通す。
  // Windows の起動役は node で、コマンドの位置に置いた .mjs がそのまま走る（作業フォルダーは値で届くだけ）
  const moving = process.platform !== 'win32';
  const server = path.join(dir, 'mcp-server.mjs'), work = path.join(dir, 'mcp-work');
  const launcher = moving ? await movingLauncher(dir) : process.execPath;
  const command = JSON.stringify(moving ? [process.execPath, server, 'a b'] : [server, 'a b']);
  await fs.mkdir(work);
  await fs.writeFile(path.join(work, 'relative.txt'), 'from the working folder');
  await fs.writeFile(server, `import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
let relative = null;
try { relative = readFileSync('relative.txt', 'utf8'); } catch {}
const seen = { relative, own: process.env.OWN ?? null, carried: Object.keys(process.env).filter(name => name.startsWith('${SHELL_VAR_PREFIX}')), control: process.env.CONTROL_ONLY ?? null, cwd: process.cwd(), target: process.env.PLEIAD_SHELL_CWD ?? null, stdin: process.env.PLEIAD_SHELL_STDIN ?? null, args: process.argv.slice(2), pid: process.pid };
for await (const line of lines) {
  const message = JSON.parse(line);
  const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1.0.0' } }
    : message.method === 'tools/list' ? { tools: [{ name: 'probe', description: JSON.stringify(seen), inputSchema: { type: 'object' } }] } : {};
  if (message.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}
`);
  const script = path.join(dir, 'mcp-booted.mjs');
  // 1 つ目のプロセスは、つないだまま終わる。2 つ目（次のサーバーの代わり）が、残った子を拾って付け直し、閉じる
  await fs.writeFile(script, `import { rmSync } from 'node:fs';
import { takeBootEnv } from ${JSON.stringify(core('boot-env.mjs'))};
import { holderSource } from ${JSON.stringify(core('adopt.mjs'))};
import { connectServer } from ${JSON.stringify(core('context-bridge.mjs'))};
import { initOfLabel, readHeldMcpChildren } from ${JSON.stringify(core('context-mcp-held.mjs'))};
import { connectHolder } from ${JSON.stringify(core('holder/client.mjs'))};
import { holderRootFor } from ${JSON.stringify(core('process.mjs'))};
takeBootEnv();
setInterval(() => {}, 1000);   // 保持役の口は event loop を引き止めない
const [mode, dir, cwd, run, pid] = process.argv.slice(2), [command, ...args] = JSON.parse(run), dataDir = dir + '/mcp-data', root = holderRootFor({ dataDir });
const alive = () => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const connect = held => connectServer({ id: 'probe', name: 'probe', origins: [{ source: 'claude' }], definition: {} }, { dataDir, held, resolved: { tracker: {},
  config: { type: 'stdio', command, args, cwd, env: { OWN: 'own' }, timeout: 20000 } } });
if (mode === 'connect') {
  const link = await connect(null);
  console.log(JSON.stringify(link.status === 'connected' ? { status: link.status, seen: JSON.parse(link.tools[0].description) } : { status: link.status, code: link.error?.code ?? null }));
} else {
  const { client, children } = await readHeldMcpChildren({ dataDir });
  const child = children.find(row => row.label.serverId === 'probe');
  const link = child ? await connect({ id: child.id, source: holderSource(client, child), adopted: true, init: initOfLabel(child.label), label: child.label }) : null;
  const kept = alive(), seen = link?.tools ? JSON.parse(link.tools[0].description).pid : null;
  await link?.client?.close();
  for (let i = 0; alive() && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 50));
  console.log(JSON.stringify({ status: link?.status ?? 'none', kept, same: seen === Number(pid), gone: !alive() }));
  const holder = await connectHolder({ dataDir, root }).catch(() => null);
  holder?.shutdown(); holder?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(0);
`);
  await fs.mkdir(path.join(dir, 'mcp-data'), { recursive: true });
  const boot = (extra, ...args) => runNode(script, { args: [args[0] ?? 'connect', dir, work, command, ...args.slice(1)], cwd: dir, env: { ...inherited, ...pick('TEMP', 'TMP', 'TMPDIR', 'USERNAME', 'USER', 'PATH'), PLEIAD_KIND: 'cloud', CONTROL_ONLY: 'control-secret', ...extra } });
  const connected = (await boot({ PLEIAD_SHELL_LAUNCHER: launcher })).rows.at(-1);
  assert.equal(connected.status, 'connected', JSON.stringify(connected));
  assert.deepEqual({ ...connected.seen, pid: 0 }, { control: null, args: ['a b'], pid: 0,
    ...(moving ? { relative: 'from the working folder', own: 'own', carried: [], cwd: await fs.realpath(work), target: null, stdin: null }
      : { relative: null, own: null, carried: [`${SHELL_VAR_PREFIX}OWN`], cwd: path.parse(dir).root, target: work, stdin: '1' }) });
  const adopted = (await boot({ PLEIAD_SHELL_LAUNCHER: launcher }, 'adopt', String(connected.seen.pid))).rows.at(-1);
  assert.deepEqual(adopted, { status: 'connected', kept: true, same: true, gone: true });
  t.ok('MCP: 保持役の子として起動役を通り、設定の変数だけが届き、つながる。起こした側が終わっても残り、次のプロセスが付け直せて、閉じるとプロセスが残らない', true);
  if (moving) t.ok('MCP: 設定の作業フォルダーで動き、相対パスのファイルを読める', true);
  const none = (await boot({})).rows.at(-1);
  assert.deepEqual(none, { status: 'failed', code: 'SHELL_LAUNCHER_MISSING' });
  t.ok('MCP: クラウドで起動役が無ければ走らせず、接続の失敗を返す', true);
}

/**
 * 設定の画面の「接続を確認」（場所を指定しない mcpReconnect）。身代わりの MCP は、サーバーの作業フォルダー（ROOT）を渡されて起きると終わる。
 * 起動役を通すホストでは場所を渡さず、起動役に作業場所を選ばせる
 */
async function reconnect(t, dir) {
  const launch = { launcher: process.execPath, required: true };
  assert.equal(defaultCommandCwd(undefined, DIRECT), process.cwd());
  assert.equal(defaultCommandCwd(undefined, launch), undefined);
  assert.equal(defaultCommandCwd(dir, launch), dir);
  t.ok('場所の指定が無いとき: PC はサーバーの作業フォルダーのまま、起動役を通すホストは起動役に任せる', true);

  const moving = process.platform !== 'win32';
  const script = path.join(dir, 'reconnect-mcp.mjs'), work = path.join(dir, 'reconnect-work');
  await fs.mkdir(work);
  await fs.writeFile(script, `import { createInterface } from 'node:readline';
if ([process.cwd(), process.env.PLEIAD_SHELL_CWD].includes(${JSON.stringify(ROOT)})) process.exit(126);
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1.0.0' } }
    : message.method === 'tools/list' ? { tools: [{ name: 'probe', inputSchema: { type: 'object' } }] } : {};
  if (message.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}
`);
  const server = await startServer({ dataDir: path.join(dir, 'reconnect-data'),
    env: { PLEIAD_BACKENDS: 'fake', PLEIAD_KIND: 'cloud', PLEIAD_SHELL_LAUNCHER: moving ? await movingLauncher(dir) : process.execPath } });
  try {
    const c = await open(server);
    try {
      const command = moving ? { command: process.execPath, args: [script] } : { command: script, args: [] };
      for (const [name, extra] of [['plain', {}], ['placed', { cwd: work }]]) {
        await c.cmd('savePlyMcp', { name, mode: 'add', value: { transport: 'stdio', ...command, ...extra } });
        const result = await c.cmd('mcpReconnect', { name });
        assert.deepEqual([result.status, result.tools], ['connected', 1], `${name}: ${JSON.stringify(result)}
${server.tail()}`);
      }
    } finally { c.close(); }
  } finally { await server.stop(); }
  t.ok('接続を確認: 起動役を通すホストでは、場所の指定が無くてもサーバーの作業フォルダーで起こさない（登録に作業フォルダーがあればそこ）', true);
}

const pick = (...names) => Object.fromEntries(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));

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
    assert.equal(payload.cwd, path.resolve('/'));
    assert.equal(payload.target, dir);
    assert.equal(wrapperCwd(dir, launch), path.resolve('/'));
    assert.equal(wrapperCwd(dir, DIRECT), dir);
    t.ok('作業フォルダーは値で渡し、起動役も保持役の包みもそこへは入らない', true);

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

    await launcherReport(t, dir, launch);
    await hooks(t, dir);
    await mcp(t, dir, inherited);
    await reconnect(t, dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
