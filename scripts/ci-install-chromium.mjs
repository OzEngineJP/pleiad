// node scripts/ci-install-chromium.mjs
// CI（Linux）で Playwright の Chromium（headless shell）を、--with-deps と同じ環境（共有ライブラリとフォント）で使えるようにする。
// --with-deps は毎回 apt-get update と、依存の全部の install を走らせる。Ubuntu のミラーが遅い日（64 kB/s）は 8 分かかって job の上限で落ち、
// merge queue の回が丸ごと無駄になっていた。そこで次の形にする:
//   1. ブラウザー本体だけを入れる（CDN から。apt ではない）。
//   2. install-deps --dry-run（apt-get install -s。ネットワークを使わない）で、runner に足りない apt パッケージだけを調べる。
//   3. 足りないものだけを apt で入れる。.deb の置き場（PLEIAD_APT_ARCHIVES。actions/cache が持つ）にあればダウンロードしない。
// 共有ライブラリだけでなくフォント（fonts-liberation・fonts-ipafont-gothic・fonts-wqy-zenhei など）も同じ一覧に入る。
// フォントが無いと字の幅・高さが変わり、描画の寸法を見る試験が落ちる（ldd で共有ライブラリだけ見ていた版は、これで merge queue で落ちた）。
// install-deps には timeout もやり直しも付けない。spawnSync の timeout は Playwright の CLI だけを止め、sudo の apt が lock を持ったまま残るため。
// 遅い日の上限は job の timeout-minutes に任せる。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const CLI = path.join('node_modules', 'playwright-core', 'cli.js');
// Playwright が headed 用に入れる仮想画面。ここの試験は headless だけで使わない
const NOT_NEEDED = new Set(['xvfb']);

const run = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { stdio: 'inherit', ...options });
const apt = args => spawnSync('sudo', ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', ...args], { stdio: 'inherit' });

// runner に足りない apt パッケージの一覧。調べられなかったときは null
function missingPackages() {
  const dry = spawnSync(process.execPath, [CLI, 'install-deps', '--dry-run', 'chromium'], { encoding: 'utf8' });
  const output = `${dry.stdout ?? ''}`;
  if (dry.status === 0 && output.includes('All system dependencies are installed.')) return [];
  if (dry.status !== 1 || !output.includes('Missing system dependencies')) return null;
  return [...output.matchAll(/^ {2}(\S+)$/gm)].map(match => match[1]).filter(name => !NOT_NEEDED.has(name));
}

// Azure のミラーが 70 kB/s まで落ちた回は 9 件で 299 秒。apt がまだ持っていない分だけ
// Ubuntu 本家から並行して取り、apt の一覧と一致したものだけを置く。残りは通常の apt に任せる。
export async function prefetchUbuntu(plan, save, request = fetch) {
  const deb = /^'https?:\/\/azure\.archive\.ubuntu\.com(\/ubuntu\/pool\/[^'\s]+)' ([\w.+%~-]+\.deb) (\d+) SHA256:([a-f0-9]{64})$/gm;
  const signal = AbortSignal.timeout(15_000);
  await Promise.all(Array.from(plan.matchAll(deb), async ([, uri, name, size, sha]) => {
    try {
      const response = await request(`https://archive.ubuntu.com${uri}`, { signal, redirect: 'error' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length !== Number(size) || createHash('sha256').update(data).digest('hex') !== sha) {
        throw new Error('サイズまたは SHA256 が不一致');
      }
      save(name, data);
    } catch (error) {
      console.warn(`${name}: ${error.message}。apt で取得します`);
    }
  }));
}

async function main() {
  const install = run(['install', '--only-shell', 'chromium']);
  if (install.status !== 0) process.exit(install.status ?? 1);
  if (process.platform !== 'linux') return;

  const missing = missingPackages();
  if (missing?.length === 0) {
    console.log('Chromium の共有ライブラリとフォントは runner に揃っているので、apt は使いません');
    return;
  }
  if (!missing) {
    // 足りないものを調べられないときは、今までの --with-deps と同じにする
    console.log('足りない apt パッケージを調べられなかったので、install-deps で全部入れます');
    process.exit(run(['install-deps', 'chromium']).status ?? 1);
  }

  console.log(`runner に足りない apt パッケージ（${missing.length}）: ${missing.join(' ')}`);
  const archives = process.env.PLEIAD_APT_ARCHIVES;
  const options = archives ? ['-o', `Dir::Cache::Archives=${path.resolve(archives)}`] : [];
  const args = ['install', '-y', '--no-install-recommends', ...options, ...missing];
  if (archives) {
    mkdirSync(archives, { recursive: true });
    const plan = spawnSync('apt-get', ['--print-uris', '-o', 'Acquire::ForceHash=sha256', ...args], { encoding: 'utf8' });
    if (plan.status === 0) {
      let fetched = 0;
      await prefetchUbuntu(plan.stdout, (name, data) => {
        writeFileSync(path.join(archives, name), data, { flag: 'wx' });
        fetched++;
      });
      console.log(`archive.ubuntu.com から先に取得して SHA256 を確認したパッケージ: ${fetched} 件`);
    }
  }
  const install_ = () => apt(args);
  let result = install_();
  if (result.status !== 0) {
    // runner のパッケージ一覧が古く、置き場の .deb やミラーと合わないとき（404）は、一覧を取り直してもう 1 回
    console.log('apt install が失敗したので、一覧を取り直して 1 回だけやり直します');
    apt(['update']);
    result = install_();
  }
  if (archives) {
    // actions/cache（runner の権限）が読めるように、root が作った置き場の権限を直し、保存しない作業用の中身を消す
    spawnSync('sudo', ['chmod', '-R', 'a+rX', archives], { stdio: 'inherit' });
    spawnSync('sudo', ['rm', '-rf', path.join(archives, 'partial'), path.join(archives, 'lock')], { stdio: 'inherit' });
  }
  process.exit(result.status ?? 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
