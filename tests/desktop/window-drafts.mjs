// node tests/desktop/window-drafts.mjs。試験用の保存領域だけを使う。本文も Electron のエラーも出力しない。
import '../lib/source-read-guard.cjs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverBaseEnv } from '../lib/inherited-env.mjs';

const worker = fileURLToPath(new URL('./window-drafts-worker.cjs', import.meta.url));
const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-window-drafts-')));
try {
  const env = { ...serverBaseEnv(), HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PLEIAD_DATA: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [...(process.platform === 'linux' ? ['--no-sandbox'] : []), worker, '--user-data-dir=' + dir];
  const result = spawnSync(createRequire(import.meta.url)('electron'), args, {
    env, windowsHide: true, encoding: 'utf8', timeout: 60_000, // wait: 子の応答が無いときの打ち切り
  });
  const steps = result.stdout?.match(/^window-drafts: [a-z-]+/gm) ?? [];
  for (const step of steps) console.log(step);
  if (result.status !== 0 || !steps.includes('window-drafts: done')) process.exitCode = 1;
} finally {
  await fs.rm(dir, { force: true, recursive: true, maxRetries: 5 });
}
