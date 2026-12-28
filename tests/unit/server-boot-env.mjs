import { bootDesktop } from '../lib/desktop-boot.mjs';
// main がサーバーを起こすときにだけ渡す変数（core/boot-env.mjs）を、サーバーが子（エージェントの CLI・`!` の行・外部の MCP）へ渡さない。LLM は呼ばない。
//   - 一覧: desktop/server-boot.cjs の serverEnv と desktop/main.cjs の utilityProcess が渡すもののうち、子へ渡すためのもの（PLEIAD_CLI_*・PATH・データの場所）以外を全部含む
//   - takeBootEnv: 外して値を返す（大小を区別しない）。PLEIAD_CONTROL_*・AGENT_HOST_DATA・ELECTRON_RUN_AS_NODE は残す
//   - env を組む所ごと: 外した後の process.env から組む Claude の env（会話・使用量・ログイン）・外部の MCP（stdio）・`!` の行のシェル
//   - テストのサーバーの起動（tests/lib/server.mjs の serverBaseEnv）も、実行元のシェルの起動用の変数と PLEIAD_CLI_*・PLEIAD_CONTROL_* を継がない
//   - サーバー越し: 起動用の変数を付けて起こしたサーバーの `!` の行と Codex の CLI に届かない。サーバー自身は読んでいる（使用中の印・main とのパイプ）
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BOOT_ENV_NAMES, isBootEnvName, takeBootEnv, withoutBootEnv } from '../../core/boot-env.mjs';
import { createBrowserHaltMonitor } from '../../core/remote/browser-halt.mjs';
import { claudeOwnDirEnv } from '../../core/claude-connectors-auth.mjs';
import { usageEnv } from '../../core/backends/claude-usage.mjs';
import { loginEnv } from '../../core/claude-login.mjs';
import { mcpTransportConfig } from '../../core/context-runtime.mjs';
import { runHostShell } from '../../core/host-shell.mjs';
import { linkFilePath } from '../../core/main-link.mjs';
import { RUN_DIR } from '../../core/runtime-use.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { serverBaseEnv } from '../lib/inherited-env.mjs';
import { open } from '../lib/ws-client.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

export const name = 'server-boot-env';
export const title = '起動用の変数を子へ渡さない: 一覧・外し方・env を組む所ごと・サーバー越しの `!` の行と Codex の CLI';

const require = createRequire(import.meta.url);
const boot = require('../../desktop/server-boot.cjs');
const { stableCliEnv } = require('../../desktop/runtime.cjs');

// 子へ渡すために main が付けるもの（外さない）
const FOR_CHILDREN = new Set(['AGENT_HOST_DATA', 'PLEIAD_DATA', 'PATH', 'PLEIAD_CLI_EXEC', 'PLEIAD_CLI_SCRIPT', 'PLEIAD_CLI_ELECTRON']);
const leaked = (names) => names.filter(isBootEnvName);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** 保持役が終わるのを待つ（上限 10 秒。過ぎたら止める） */
async function waitGone(pid) {
  const end = Date.now() + 10_000;
  while (alive(pid) && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
  stopOwn(pid);
}

// 起動用の変数を一通り付けた env（値は偽物。実行場所は一時ディレクトリ）
const bootValues = (scratch) => ({
  PLEIAD_HANDOVER: 'on', PLEIAD_PORT: '0', PLEIAD_BIND: '127.0.0.1', PLEIAD_TOKEN: 'boot-token',
  PLEIAD_QUEUED_RESUME_VERSION: '1.0.0',
  PLEIAD_SYSTEM_LOCALE: 'en', PLEIAD_SERVER_LOG: path.join(scratch, 'server.log'),
  PLEIAD_RUNTIME_ROOT: path.join(scratch, 'runtime'), PLEIAD_RUNTIME_KEY: 'test-key',
  PLEIAD_RUNTIME_RESOURCES: path.join(scratch, 'resources'), AGENT_HOST_RUNTIME_DIR: path.join(scratch, 'runtime-dir'),
  PLEIAD_LINE_SHELL_HOLDER: 'on', PLEIAD_SHELL_LAUNCHER: '/boot/shell-launcher',
  PLEIAD_TOOL_SHELL_HOLDER: 'on', PLEIAD_HOLDER_BOOT_IDLE_MS: '5000',
});

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-boot-env-')));

  // ---- 一覧
  const fromBoot = boot.serverEnv({ baseEnv: {}, agentBrowserDir: 'D', root: 'r', key: 'k', logFile: 'l', port: 7421, token: 'tok', systemLocale: 'ja',
    stableCliEnv: stableCliEnv({ execPath: 'C:\\Ply\\Ply.exe', resourcesPath: 'C:\\Ply\\resources' }) });
  const bootMissing = Object.keys(fromBoot).filter(k => !FOR_CHILDREN.has(k) && !isBootEnvName(k));
  t.ok('serverEnv が渡すもの（PATH・PLEIAD_CLI_* 以外）は全部一覧にある', bootMissing.length === 0, JSON.stringify(bootMissing));
  const queuedResumeEnv = { PLEIAD_QUEUED_RESUME_VERSION: 'stale' };
  t.ok('起動時に確認した対象版だけをサーバーに渡し、通常の起動には引き継がない',
    boot.serverEnv({ baseEnv: queuedResumeEnv, queuedResumeVersion: '1.0.0' }).PLEIAD_QUEUED_RESUME_VERSION === '1.0.0' &&
    !boot.serverEnv({ baseEnv: queuedResumeEnv }).PLEIAD_QUEUED_RESUME_VERSION);
  const { forkOptions } = await bootDesktop();
  const forkNames = Object.keys(forkOptions.env);
  t.ok('utilityProcess が渡す起動専用の変数も全部一覧にある', ['PLEIAD_PORT', 'PLEIAD_BIND', 'PLEIAD_SYSTEM_LOCALE', 'PLEIAD_SERVER_LOG'].every(k => forkNames.includes(k)) && forkNames.every(k => FOR_CHILDREN.has(k) || isBootEnvName(k)), JSON.stringify(forkNames));
  t.ok('子へ渡すもの（PLEIAD_CONTROL_*・PLEIAD_CLI_*・AGENT_HOST_DATA・ELECTRON_RUN_AS_NODE）は一覧にない',
    !['PLEIAD_CONTROL_URL', 'PLEIAD_CONTROL_TOKEN', 'PLEIAD_CLI_EXEC', 'AGENT_HOST_DATA', 'ELECTRON_RUN_AS_NODE', 'PATH'].some(isBootEnvName));

  // ---- takeBootEnv・withoutBootEnv
  const env = { ...bootValues(scratch), pleiad_port: '7421', PLEIAD_CONTROL_URL: 'http://127.0.0.1:1', PLEIAD_CLI_EXEC: 'x', AGENT_HOST_DATA: 'd', ELECTRON_RUN_AS_NODE: '1', Path: 'p' };
  const copy = withoutBootEnv(env);
  t.ok('withoutBootEnv: 写しから除き、元は書き換えない', leaked(Object.keys(copy)).length === 0 && env.PLEIAD_HANDOVER === 'on' && copy.PLEIAD_CONTROL_URL === env.PLEIAD_CONTROL_URL);
  const taken = takeBootEnv(env);
  t.ok('takeBootEnv: 一覧の変数を全部外す（小文字の名前も）', leaked(Object.keys(env)).length === 0, JSON.stringify(Object.keys(env)));
  t.ok('takeBootEnv: 外した値を一覧の名前で返す', taken.PLEIAD_HANDOVER === 'on' && taken.PLEIAD_RUNTIME_KEY === 'test-key' && taken.PLEIAD_PORT !== undefined
    && Object.keys(taken).every(k => BOOT_ENV_NAMES.includes(k)) && Object.isFrozen(taken), JSON.stringify(taken));
  t.ok('takeBootEnv: 子へ渡すものは残す', env.PLEIAD_CONTROL_URL && env.PLEIAD_CLI_EXEC && env.AGENT_HOST_DATA && env.ELECTRON_RUN_AS_NODE && env.Path);

  // ---- テストのサーバーの起動（tests/lib/server.mjs）は、実行元のシェルの起動用の変数と、会話のシェルへ渡す PLEIAD_CLI_*・PLEIAD_CONTROL_* を継がない
  const { PLEIAD_BROWSER_HALT_URL, ...base } = serverBaseEnv({ ...bootValues(scratch), PLEIAD_BROWSER_HALT_URL: 'https://example.invalid/', PLEIAD_CLI_EXEC: 'Ply.exe', PLEIAD_CLI_SCRIPT: 's', PLEIAD_CLI_ELECTRON: '1', PLEIAD_CONTROL_URL: 'u',
    PLEIAD_MCP_RELAY_CONTEXT_URL: 'c', AGENT_BROWSER_SESSION: 'b', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', ANTIGRAVITY_AGENT: '1', PLEIAD_TEST_GUARD_HOME: 'g', AGENT_HOST_DATA: 'd', PLEIAD_CODEX_BIN: 'codex', Path: 'p' });
  t.ok('serverBaseEnv: 起動用の変数・PLEIAD_CLI_*・PLEIAD_CONTROL_*・PLEIAD_MCP_RELAY_*・PLY_*・AGENT_BROWSER_*・AGY_CLI_*・ANTIGRAVITY_* を除き、PLEIAD_TEST_*・テストが入れる PLEIAD_* は残す',
    JSON.stringify(Object.keys(base).sort()) === JSON.stringify(['AGENT_HOST_DATA', 'PLEIAD_CODEX_BIN', 'PLEIAD_TEST_GUARD_HOME', 'Path']), JSON.stringify(Object.keys(base)));

  // ---- env を組む所ごと（サーバーと同じく process.env から外した後に組む）
  const saved = Object.fromEntries(BOOT_ENV_NAMES.map(k => [k, process.env[k]]));
  t.ok('試験内のホストと startServer の停止確認は起動元にかかわらず手元に向く',
    process.env.PLEIAD_BROWSER_HALT_URL === 'http://127.0.0.1:1/' && PLEIAD_BROWSER_HALT_URL === 'http://127.0.0.1:1/');
  const processBootValues = bootValues(scratch);
  delete processBootValues.PLEIAD_SHELL_LAUNCHER;   // 起動役そのものの検査は host-shell-launcher。ここでは従来どおりのシェルへ入らないことを見る
  Object.assign(process.env, processBootValues, { PLEIAD_BROWSER_HALT_URL });
  try {
    takeBootEnv(process.env);
    let destination;
    const monitor = createBrowserHaltMonitor({
      fetchImpl: async url => { destination = url; throw new Error('offline'); },
    });
    t.ok('起動用の変数を外した後も停止の印は手元にだけ問い合わせ、読めなければ通す',
      !await monitor.check() && destination === 'http://127.0.0.1:1/' && !('PLEIAD_BROWSER_HALT_URL' in process.env));
    t.ok('Claude の会話の env（登録したアカウントの claudeOwnDirEnv）に入らない', leaked(Object.keys(claudeOwnDirEnv(process.env, { CLAUDE_CONFIG_DIR: 'x', CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' }))).length === 0);
    t.ok('Claude の使用量の env（usageEnv）に入らない', leaked(Object.keys(usageEnv(process.env, { configDir: scratch }))).length === 0);
    t.ok('Claude のログインの env（loginEnv）に入らない', leaked(Object.keys(loginEnv(process.env, { configDir: scratch }))).length === 0);
    const item = source => ({ name: 'fixture', definition: { command: process.execPath, args: ['x.mjs'], env: { TOKEN: 'v' } }, origins: [{ source }] });
    for (const source of ['claude', 'codex']) {
      const mcp = mcpTransportConfig(item(source), scratch);
      t.ok(`外部の MCP（stdio・${source} の登録）の env に入らない`, mcp.type === 'stdio' && mcp.env.TOKEN === 'v' && leaked(Object.keys(mcp.env)).length === 0);
    }
    const printer = path.join(scratch, 'print-env.mjs');
    await fs.writeFile(printer, "console.log('ENV=' + JSON.stringify(Object.keys(process.env)));\n");
    const shell = await runHostShell({ command: `node "${printer.replaceAll('\\', '/')}"`, cwd: scratch, timeoutMs: 30_000 });
    const names = JSON.parse(/ENV=(\[.*\])/.exec(shell.stdout)?.[1] ?? 'null');
    t.ok('`!` の行のシェル（runHostShell）に入らない', Array.isArray(names) && names.length > 0 && leaked(names).length === 0, JSON.stringify(Array.isArray(names) ? leaked(names) : shell.stdout + shell.stderr));
  } finally {
    // 外した値（bootEnv が読む）を空に戻してから env を戻す。残すと、同じプロセスで後に走る本が置き場のある起動と取り違える（shell-held の切り替え）
    takeBootEnv(process.env);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }

  // ---- サーバー越し: 起動用の変数を付けて起こす（PLEIAD_SERVER_LOG は付けない。出力がファイルへ向き、起動の合図が見えない）
  const dataDir = path.join(scratch, 'data');
  const codexEnvFile = path.join(scratch, 'codex-env.json');
  const codexWrapper = path.join(scratch, 'codex-wrapper.mjs');
  await fs.writeFile(codexWrapper, [
    "import fs from 'node:fs';",
    `fs.writeFileSync(${JSON.stringify(codexEnvFile)}, JSON.stringify(Object.keys(process.env)));`,
    `await import(${JSON.stringify(new URL('../lib/fake-codex.mjs', import.meta.url).href)});`,
  ].join('\n'));
  const values = bootValues(scratch);
  delete values.PLEIAD_SERVER_LOG;
  delete values.PLEIAD_PORT;   // startServer が 0 を渡す
  delete values.PLEIAD_TOKEN;
  delete values.PLEIAD_SHELL_LAUNCHER;   // ここでは従来どおりのシェルへ起動用の変数が届かないことを見る
  await fs.mkdir(values.PLEIAD_RUNTIME_ROOT, { recursive: true });
  // 実行場所の置き場があるので `!` の行は保持役の子に載る（無停止の更新 段階 3）。保持役はテストが先に起こし（detached）、終わりに止める
  // （サーバーが起こした保持役は、止めるまで実行場所のファイルを持ち、一時ディレクトリを消せない）
  const holder = await ensureHolder({ dataDir, root: values.PLEIAD_RUNTIME_ROOT, mode: 'detached', idleMs: 20_000, timeoutMs: 20_000 });
  ownPid(holder.pid);
  holder.client.close();
  const server = await startServer({
    env: { ...values, PLEIAD_BACKENDS: 'fake,codex', PLEIAD_CODEX_BIN: `node "${codexWrapper}"`, FAKE_CODEX_LOG: path.join(scratch, 'codex.log') },
    dataDir, timeoutMs: 60_000,
  });
  const c = await open({ ...server, autoAllow: true });
  try {
    t.ok('サーバーは起動用の変数を読んでいる（PLEIAD_HANDOVER=on の main とのパイプ）', existsSync(linkFilePath(dataDir)));
    const marks = await fs.readdir(path.join(values.PLEIAD_RUNTIME_ROOT, RUN_DIR)).catch(() => []);
    t.ok('サーバーは起動用の変数を読んでいる（PLEIAD_RUNTIME_ROOT・KEY の使用中の印）', marks.some(f => f.startsWith('test-key-')), JSON.stringify(marks));

    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });
    const from = c.mark();
    const printer = path.join(scratch, 'print-env.mjs').replaceAll('\\', '/');
    await c.cmd('runShell', { sessionId, runId: 'boot-env-run-0001', command: `node "${printer}"`, cwd: ROOT });
    await c.waitFor(e => e.type === 'shell.done' && e.runId === 'boot-env-run-0001', { from, ms: 30_000 });
    const out = c.since(from).filter(e => e.type === 'shell.output' && e.runId === 'boot-env-run-0001').map(e => e.text).join('');
    const shellNames = JSON.parse(/ENV=(\[.*\])/.exec(out)?.[1] ?? 'null');
    t.ok('サーバー越し: `!` の行に起動用の変数が届かない', Array.isArray(shellNames) && leaked(shellNames).length === 0, JSON.stringify(Array.isArray(shellNames) ? leaked(shellNames) : out));

    await c.runTurn({ backend: 'codex', prompt: 'hello', cwd: ROOT });
    const codexNames = JSON.parse(await fs.readFile(codexEnvFile, 'utf8').catch(() => 'null'));
    t.ok('サーバー越し: エージェントの CLI（Codex）に起動用の変数が届かない', Array.isArray(codexNames) && leaked(codexNames).length === 0, JSON.stringify(Array.isArray(codexNames) ? leaked(codexNames) : codexNames));
  } finally {
    await c.close?.();
    await server.stop();
    const probe = await connectHolder({ dataDir, root: values.PLEIAD_RUNTIME_ROOT }).catch(() => null);
    probe?.shutdown();
    probe?.close();
    await waitGone(holder.pid);
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
