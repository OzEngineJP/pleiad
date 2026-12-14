// node scripts/ci-install-chromium.mjs
// CI（Linux）で Playwright の Chromium（headless shell）を使えるようにする。
// 先にブラウザー本体だけを入れ、実行に要る共有ライブラリが runner に足りているかを ldd で確かめる。
// 足りていれば apt は使わない。足りない lib があるときだけ、apt で OS の依存を入れる（install-deps）。
// 理由: --with-deps は毎回 apt-get update と install を走らせ、Ubuntu のミラーが遅い日（64 kB/s）に 8 分かかって job の上限で落ちていた。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = path.join('node_modules', 'playwright-core', 'cli.js');
const BINARY = 'chrome-headless-shell';
// apt が遅い日に job ごと落ちないよう、1 回ごとに区切って 1 回だけやり直す（足りない lib があるときだけ通る道）
const DEPS_ATTEMPTS = 2;
const DEPS_TIMEOUT_MS = 180_000;

const run = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { stdio: 'inherit', ...options });

function findBinary(dir) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { recursive: true })) {
    if (path.basename(entry) === BINARY) return path.join(dir, entry);
  }
  return null;
}

function missingLibraries(lddOutput) {
  return [...lddOutput.matchAll(/^\s*(\S+)\s+=>\s+not found/gm)].map(match => match[1]);
}

function main() {
  const install = run(['install', '--only-shell', 'chromium']);
  if (install.status !== 0) process.exit(install.status ?? 1);
  if (process.platform !== 'linux') return;

  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
  const binary = findBinary(root);
  if (!binary) throw new Error(`${BINARY} が ${root} に見つかりません`);
  const ldd = spawnSync('ldd', [binary], { encoding: 'utf8' });
  const missing = missingLibraries(`${ldd.stdout ?? ''}\n${ldd.stderr ?? ''}`);
  if (ldd.status === 0 && missing.length === 0) {
    console.log('Chromium の共有ライブラリは runner に揃っているので、apt は使いません');
    return;
  }
  console.log(`足りない共有ライブラリ（${ldd.status === 0 ? missing.join(' ') : 'ldd が失敗: ' + ldd.stderr}）を apt で入れます`);
  for (let attempt = 1; attempt <= DEPS_ATTEMPTS; attempt++) {
    const deps = run(['install-deps', 'chromium'], { timeout: DEPS_TIMEOUT_MS });
    if (deps.status === 0) return;
    console.log(`install-deps が ${attempt} 回目に失敗しました（${deps.error?.code ?? 'exit ' + deps.status}）`);
  }
  process.exit(1);
}

main();
