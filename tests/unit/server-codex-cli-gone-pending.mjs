// Codex の実行ファイルの切り替え: 新しい版の保留が裏の端末で残った後、
// 動いている実行ファイルが消えたら、busy を待たずに起こし直すことを server 越しに確かめる。
// 本物の codex は起動しない（tests/lib/fake-codex.mjs）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-codex-cli-gone-pending';
export const title = '保留中の Codex 切り替えは実行ファイルが消えると busy を待たずに進む';

const OLD_VERSION = '99.0.0';
const NEW_VERSION = '99.0.1';

async function writeFakeCodex(dir, version) {
  await fs.mkdir(dir, { recursive: true });
  const wrapper = path.join(dir, 'codex-wrapper.mjs');
  const fake = path.join(ROOT, 'tests', 'lib', 'fake-codex.mjs');
  await fs.writeFile(wrapper, [
    "import process from 'node:process';",
    `if (process.argv[2] === '--version') { console.log(${JSON.stringify(`codex-cli ${version}`)}); process.exit(0); }`,
    `await import(${JSON.stringify(pathToFileURL(fake).href)});`,
    '',
  ].join('\n'));
  if (process.platform === 'win32') {
    const shim = path.join(dir, 'codex.cmd');
    // cli-installation.mjs はこの包みを codex-wrapper.mjs へ解いて起こす（cmd.exe は挟まない）
    await fs.writeFile(shim, '@echo off\r\nnode "%dp0%\\codex-wrapper.mjs" %*\r\n');
    return shim;
  }
  const exe = path.join(dir, 'codex');
  await fs.writeFile(exe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(wrapper)} "$@"\n`);
  await fs.chmod(exe, 0o755);
  return exe;
}

async function fakeRows(file) {
  let text = '';
  try { text = await fs.readFile(file, 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

const turnPid = async (file, input) => (await fakeRows(file)).filter((row) => row.method === 'turn/start' && row.input === input).at(-1)?.pid ?? null;

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-codex-gone-pending-')));
  const home = path.join(scratch, 'home');
  const oldDir = path.join(scratch, 'bin-old');
  const newDir = path.join(scratch, 'bin-new');
  const stateDir = path.join(scratch, 'codex-state');
  const logFile = path.join(scratch, 'fake-codex.jsonl');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(newDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  const oldExe = await writeFakeCodex(oldDir, OLD_VERSION);

  const server = await startServer({
    env: {
      PLEIAD_BACKENDS: 'codex',
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      PATH: [oldDir, newDir].join(path.delimiter),
      PLEIAD_CODEX_BIN: '',
      PLEIAD_CODEX_CLI_RETRY_MS: '50',
      FAKE_CODEX_LOG: logFile,
      FAKE_CODEX_STATE_DIR: stateDir,
    },
    dataDir: path.join(scratch, 'data'),
    timeoutMs: 30_000,
  });
  const c = await open({ port: server.port, token: server.token });

  try {
    const first = await c.runTurn(
      { prompt: 'bgterm first', sessionId: null, cwd: ROOT, backend: 'codex', mode: 'auto' },
      { ms: 20_000 },
    );
    const sessionId = first.sessionId;
    t.ok('裏の端末を残す最初のターンが終わる', first.outcome === 'ok', JSON.stringify({ outcome: first.outcome, error: first.error }));
    const firstPid = await turnPid(logFile, 'bgterm first');
    t.ok('最初のターンの app-server が分かる', firstPid != null, logFile);

    await writeFakeCodex(newDir, NEW_VERSION);
    const second = await c.runTurn(
      { prompt: 'bgterm second', sessionId, cwd: ROOT, backend: 'codex', mode: 'auto' },
      { ms: 20_000 },
    );
    t.ok('新しい版を置いた後のターンが終わる', second.outcome === 'ok', JSON.stringify({ outcome: second.outcome, error: second.error }));
    t.ok('裏の端末がある間は、版が新しいだけでは起こし直さない', (await turnPid(logFile, 'bgterm second')) === firstPid, logFile);
    const pendingStatus = await c.cmd('cliSelectionStatus', { backend: 'codex' });
    t.ok('新しい版への切り替えが保留に残る', pendingStatus.pending?.automatic === true && pendingStatus.executableUpdate?.available === true,
      JSON.stringify({ pending: pendingStatus.pending, executableUpdate: pendingStatus.executableUpdate }));

    await fs.rm(oldExe, { force: true });
    const third = await c.runTurn(
      { prompt: 'bgterm third', sessionId, cwd: ROOT, backend: 'codex', mode: 'auto' },
      { ms: 20_000 },
    );
    t.ok('消えた後のターンが終わる', third.outcome === 'ok', JSON.stringify({ outcome: third.outcome, error: third.error }));
    const thirdPid = await turnPid(logFile, 'bgterm third');
    t.ok('保留が upgrade のまま残っていても、実行ファイルが消えたら busy を待たず起こし直す', thirdPid != null && thirdPid !== firstPid, JSON.stringify({ firstPid, thirdPid }));
    const after = await c.cmd('cliSelectionStatus', { backend: 'codex' });
    t.ok('新しい実行ファイルへ切り替わり保留が解ける', after.pending === null && after.runningExecutable?.version === NEW_VERSION,
      JSON.stringify({ pending: after.pending, runningExecutable: after.runningExecutable }));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
