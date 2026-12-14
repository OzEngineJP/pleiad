// node scripts/ci-install-chromium.mjs
// CI（Linux）で Playwright の Chromium（headless shell）を使えるようにする。
// 先にブラウザー本体だけを入れ、実行に要る共有ライブラリが runner に足りているかを ldd で確かめる。
// 足りていれば apt は使わない。足りない lib があるとき・確かめられないときだけ、apt で OS の依存を入れる（install-deps）。
// 理由: --with-deps は毎回 apt-get update と install を走らせ、Ubuntu のミラーが遅い日（64 kB/s）に 8 分かかって job の上限で落ちていた。
// install-deps は timeout もやり直しも付けず 1 回だけ走らせる。spawnSync の timeout は Playwright の CLI だけを止め、
// sudo の apt が lock を持ったまま残って 2 回目が lock で落ちるため。遅い日の上限は job の timeout-minutes に任せる。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const CLI = path.join('node_modules', 'playwright-core', 'cli.js');
const BINARY = 'chrome-headless-shell';

const run = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { stdio: 'inherit', ...options });

// headless shell の置き場は Playwright 自身に聞く（install --dry-run が Install location を出す。
// PLAYWRIGHT_BROWSERS_PATH=0・XDG_CACHE_HOME などの解決も Playwright に任せる）。聞けなければ null
function installLocation() {
  const dry = spawnSync(process.execPath, [CLI, 'install', '--dry-run', '--only-shell', 'chromium'], { encoding: 'utf8' });
  if (dry.status !== 0) return null;
  return /Chrome Headless Shell[^\n]*\n\s*Install location:\s*(.+)/.exec(dry.stdout)?.[1].trim() ?? null;
}

function findBinary(dir) {
  if (!dir || !existsSync(dir)) return null;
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

  // 見つからない・ldd が動かないときは、今までの --with-deps と同じく apt へ進む（悪くならない側に倒す）
  const binary = findBinary(installLocation());
  const ldd = binary ? spawnSync('ldd', [binary], { encoding: 'utf8' }) : null;
  const missing = ldd ? missingLibraries(`${ldd.stdout ?? ''}\n${ldd.stderr ?? ''}`) : [];
  if (ldd?.status === 0 && missing.length === 0) {
    console.log('Chromium の共有ライブラリは runner に揃っているので、apt は使いません');
    return;
  }
  console.log(`共有ライブラリを確かめられないか足りない（${binary ? missing.join(' ') || 'ldd が失敗' : `${BINARY} が見つからない`}）ので、apt で入れます`);
  process.exit(run(['install-deps', 'chromium']).status ?? 1);
}

main();
