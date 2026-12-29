// 主の窓で開いた別ホストの会話から、ファイル・画像・可視化が本当に別窓（プレビューの窓）へ読み込まれるかを、本物の Electron で確かめる。
//
//   node tests/desktop/host-page-window.mjs [画像を置くフォルダー]
//
// 立てるもの（どれも一時のフォルダーと空きポート。終わったら自分が立てたものだけ止める）:
//   - 別ホスト: 本物のサーバー（fake バックエンド）と、本物の中継
//   - 手元: 本物の desktop/main.cjs（tests/desktop/host-page-window-worker.cjs が、窓を人の画面に出さずに起動する）
// 結果は 1 行ずつの JSON。終了コードは 0 = 全部通った。
import '../lib/source-read-guard.cjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay, openRows } from '../../relay/server.mjs';
import { keepOnRelay } from '../lib/desktop-hosts.mjs';
import { seedPageHost } from '../lib/host-page-fixture.mjs';
import { serverBaseEnv } from '../lib/inherited-env.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const WORKER = fileURLToPath(new URL('./host-page-window-worker.cjs', import.meta.url));
const LIMIT_MS = 180_000; // wait: Electron が応答しないときの打ち切り（中継ごしの 2 台の起動を含む）
const electron = createRequire(import.meta.url)('electron');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : '';

const base = (await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-host-page-window-')))).replaceAll('\\', '/');
const closers = [];
let code = 1;
try {
  const login = async client => { await client.cmd('authLogin', { backend: 'fake' }); await client.cmd('completeSetup', { backend: 'fake' }); };
  const start = async name => {
    const dir = `${base}/${name}`, cwd = `${dir}/work`, home = `${dir}/home`, dataDir = `${dir}/data`;
    for (const folder of [cwd, home, dataDir]) await fs.mkdir(folder, { recursive: true });
    const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja', HOME: home, USERPROFILE: home } });
    const client = await open(server);
    const stop = async () => { client.close(); await server.stop().catch(() => {}); };
    closers.push(stop);
    await login(client);
    return { cwd, home, dataDir, server, client, stop };
  };
  // 手元は、初回の設定だけ済ませて止め、同じ置き場で本物の main を起動する（会話は起動した後に作る。fake の履歴はプロセスの中にしか無い）
  const near = await start('near');
  await near.stop();
  const far = await start('far');
  const farSeed = await seedPageHost(far, 'far');

  const enrollSecret = crypto.randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret, trustProxy: false, logger: () => {}, rows: await openRows({ dataDir: `${base}/relay` }) });
  const { port } = await relay.listen(0, '127.0.0.1');
  closers.push(() => relay.close());
  /** 中継につなぎ、会話の行を中継へ置く。主の窓の一覧に出るのは、手元のホストと同じ保存先の行だけなので、2 台とも置く */
  const join = async client => {
    await client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true });
    await client.waitFor(event => event.type === 'remoteStatus' && event.status.connection.state === 'connected', { from: 0, ms: 20_000 });
    await keepOnRelay(client);
    await client.cmd('invoke', { op: 'settings.set', args: { key: 'rowsNoticeShown', value: ['relay'] } });   // 行の保存の案内を見た後と同じ（見るまで行は送られない）
  };
  await join(far.client);
  const { payload } = await far.client.cmd('remotePairingStart');
  const from = far.client.mark();
  void far.client.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from, ms: LIMIT_MS })
    .then(({ request }) => far.client.cmd('remotePairingApprove', { id: request.id })).catch(() => {});

  const input = `${base}/input.json`;
  await fs.writeFile(input, JSON.stringify({ payload, far: farSeed, shots, nearFile: `${base}/near.json` }));
  if (shots) await fs.mkdir(shots, { recursive: true });
  const env = { ...serverBaseEnv(process.env), HOME: near.home, USERPROFILE: near.home, PLEIAD_DATA: near.dataDir, PLEIAD_RUNTIME_ROOT: `${base}/holder`,
    PLEIAD_SERVER_LOG: `${base}/server-dev.log`, PLEIAD_BACKENDS: 'fake', PLEIAD_HANDOVER: 'off', PLEIAD_AGENT_BROWSER_PRESTART: 'off', PLEIAD_LOCALE: 'ja', PLEIAD_HOST_PAGE_INPUT: input };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [...(process.platform === 'linux' ? ['--no-sandbox'] : []), WORKER, `--user-data-dir=${base}/user-data`], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  /** 本物の main が起こした手元のサーバーに、会話を作る（資格はこの 2 つの間だけで渡し、出力へは出さない） */
  const seedNear = async server => {
    const client = await open(server);
    closers.push(() => client.close());
    await login(client);
    const seed = await seedPageHost({ client, server, cwd: near.cwd, dataDir: near.dataDir }, 'near');
    await join(client);
    await fs.writeFile(`${base}/near.tmp`, JSON.stringify(seed));
    await fs.rename(`${base}/near.tmp`, `${base}/near.json`);
  };
  let output = '';
  child.stdout.on('data', chunk => {
    output += chunk;
    for (let end; (end = output.indexOf('\n')) >= 0; output = output.slice(end + 1)) {
      const line = output.slice(0, end).trim();
      if (line.startsWith('{"server"')) seedNear(JSON.parse(line).server).catch(error => { console.error(`seed: ${error.message}`); child.kill(); });
      else if (line.startsWith('{"')) console.log(line);
    }
  });
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-3000); });
  const timer = setTimeout(() => child.kill(), LIMIT_MS);
  code = await new Promise(resolve => child.on('exit', value => resolve(value ?? 1)));
  clearTimeout(timer);
  if (code) console.error(errors.replace(/token=[\w-]+/g, 'token=…'));
} finally {
  for (const close of closers.reverse()) await Promise.resolve(close()).catch(() => {});
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
process.exit(code);
