// 主の窓に埋め込む別ホストのページの境界を、本物の Electron と本物の端末内プロキシ 2 台で確かめる（中身は tests/lib/host-page-attack.mjs）。
//
//   node tests/desktop/host-page-origin.mjs
import '../lib/source-read-guard.cjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHostPageAttack } from '../lib/host-page-attack.mjs';
import { serverBaseEnv } from '../lib/inherited-env.mjs';

const LIMIT_MS = 90_000; // wait: Electron が応答しないときの打ち切り
const electron = createRequire(import.meta.url)('electron');
const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${detail}`}`); if (!ok) failures.push(name); };
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-host-page-origin-'));
const attack = await startHostPageAttack();
let child;
try {
  const env = { ...serverBaseEnv(process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(electron, [...(process.platform === 'linux' ? ['--no-sandbox'] : []), fileURLToPath(new URL('./host-page-origin-worker.cjs', import.meta.url)), `--user-data-dir=${dir}`],
    { env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const answer = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Electron did not answer')), LIMIT_MS);
    child.once('message', message => { clearTimeout(timer); resolve(message); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Electron exited (${code})`)); });
  });
  child.send({ url: `${attack.urls.main}/`, driver: await attack.driver() });
  const { result, error } = await answer;
  if (error) throw new Error(error);
  attack.verify(check, result);
} finally {
  if (child && child.exitCode === null) { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill(); await gone; }
  await attack.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
console.log('host page origin (electron): ok');
