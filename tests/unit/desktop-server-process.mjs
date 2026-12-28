// 実行場所の pleiad-node.exe で起こすサーバーの起動引数と、終わった理由の 1 行（desktop/server-process.cjs、docs/specs/desktop.md）。
//   - 起動引数: ヒープの上限は物理メモリの全量（メモリの多い PC・少ない PC）・診断レポートの向け先（ASCII でないパスは相対）
//   - 古いレポートを消す・読む（別の pid・古い分は読まない）・終了コードが分からないときの書き方
//   - 本物: 小さいヒープの別プロセスを実際にメモリ不足で落とし、レポートが出る・環境変数が入っていない・1 行に理由が出る
//     （置き場が ASCII だけ・日本語を含むの両方。Windows は breakaway の起こし方も）
//   - 本物: 起こしたサーバーの stop() は、走っていれば止め、終わった後は pid が別のプロセスの物になっていても止めない
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testDataDir, testDataOwned } from '../lib/test-env.mjs';

const require = createRequire(import.meta.url);
const processes = require('../../desktop/server-process.cjs');
const boot = require('../../desktop/server-boot.cjs');
const job = require('../../desktop/job.cjs');

export const name = 'desktop-server-process';
export const title = 'サーバーの起動引数（ヒープの上限・診断レポート）と、メモリ不足で落ちた理由の 1 行（終了コード・使用量と上限・環境変数を書かない）';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tempDir = () => fs.mkdtempSync(path.join(testDataOwned ? testDataDir : os.tmpdir(), 'pleiad-server-process-'));
const rm = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** サーバーの代わり。小さいヒープが尽きるまで配列を積む */
const OOM_SERVER = 'const held = [];\nfor (;;) held.push(new Array(100_000).fill(held.length));\n';
const CANARY = 'canary-must-not-be-reported';

const reportName = (pid, second) => `report.20260101.0000${String(second).padStart(2, '0')}.${pid}.0.001.json`;
const writeReport = (dir, pid, second, event) => fs.writeFileSync(path.join(dir, reportName(pid, second)), JSON.stringify({ header: { event },
  javascriptHeap: { usedMemory: 100 * MB, memoryLimit: 128 * MB }, resourceUsage: { rss: 200 * MB } }));

/**
 * 本物のメモリ不足。home の下の logDir をログの置き場にし、home を作業フォルダーにして起こす（デスクトップと同じ形）。
 * 起動引数は serverArgs のもので、ヒープの上限だけを後ろから小さく上書きする
 */
async function crash(t, label, { home, logDir, mode }) {
  const appDir = path.join(home, 'app');
  fs.mkdirSync(path.join(appDir, 'core'), { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'core', 'server.mjs'), OOM_SERVER);
  const logFile = path.join(logDir, 'server.log');
  const args = processes.serverArgs({ appDir, logFile, cwd: home });
  args.splice(args.length - 1, 0, '--max-old-space-size=48');
  const env = { ...process.env, PLEIAD_SERVER_LOG: logFile, PLEIAD_TEST_SECRET: CANARY };
  const started = await boot.launchServer({ mode, nodeExe: process.execPath, args, cwd: home, env });
  const end = Date.now() + 60_000;
  while (boot.isAlive(started.pid) && Date.now() < end) await sleep(50);
  const line = await processes.describeStop({ pid: started.pid, logDir, waitMs: 10_000 });
  const reports = fs.readdirSync(logDir).filter(file => file.startsWith('report.'));
  const text = reports.length ? fs.readFileSync(path.join(logDir, reports[0]), 'utf8') : '';
  t.ok(`本物のメモリ不足（${label}）: ログと同じ置き場に診断レポートが 1 つ出る`, reports.length === 1, `${reports.join()} / ${line}`);
  t.ok(`本物のメモリ不足（${label}）: レポートに環境変数が無い（名前も値も）`, text.length > 0 && !text.includes(CANARY) && !text.includes('PLEIAD_TEST_SECRET') && !('environmentVariables' in JSON.parse(text)));
  t.ok(`本物のメモリ不足（${label}）: 1 行に pid・終了コード・理由・ヒープの使用量と上限が出る`,
    line.startsWith(`the server stopped (pid ${started.pid}, `) && /exit code 134|signal SIGABRT/.test(line) && /heap out of memory/i.test(line)
    && /heap \d+ MB of limit \d+ MB, rss \d+ MB \(report\.[\d.]+json\)$/.test(line) && !line.includes('\n'), line);
}

/** 起こしたサーバーの後片付け。終わった後は、その pid が生きて見えても（使い回し）止めない */
async function stopLaunched(t, mode) {
  const launch = script => boot.launchServer({ mode, nodeExe: process.execPath, args: ['-e', script], cwd: os.tmpdir(), env: { ...process.env } });
  const gone = async pid => { const end = Date.now() + 30_000; while (boot.isAlive(pid) && Date.now() < end) await sleep(50); await sleep(100); return !boot.isAlive(pid); };
  const running = await launch('setInterval(() => {}, 1000)');
  t.ok(`後片付け（${mode}）: 走っているサーバーは止める`, running.stop() === true && await gone(running.pid));
  const ended = await launch('0');
  await gone(ended.pid);
  const signals = [];
  const original = process.kill;
  process.kill = (pid, signal) => { signals.push([pid, signal]); return true; };   // pid は、もう別のプロセスの物
  let stopped;
  try { stopped = ended.stop(); } finally { process.kill = original; }
  t.ok(`後片付け（${mode}）: 自分で終わったサーバーは、その pid が別のプロセスの物になっていても止めない`, stopped === false && !signals.length, JSON.stringify(signals));
}

export default async function (t) {
  await stopLaunched(t, 'detached');
  if (process.platform === 'win32') await stopLaunched(t, 'breakaway');

  // ---- 起動引数
  {
    const appDir = path.join('R', 'app', 'k');
    const logFile = path.join('R', 'logs', 'server.log');
    const big = processes.serverArgs({ appDir, logFile, cwd: '.', totalMemory: 64 * GB });
    const small = processes.serverArgs({ appDir, logFile, cwd: '.', totalMemory: 8 * GB - 100 * MB });
    t.ok('起動引数: ヒープの上限は物理メモリの全量（MB）。メモリの多い PC', big[0] === '--max-old-space-size=65536', big[0]);
    t.ok('起動引数: ヒープの上限は物理メモリの全量（MB）。メモリの少ない PC', small[0] === '--max-old-space-size=8092', small[0]);
    t.ok('起動引数: 致命的エラーの診断レポートをログと同じ置き場へ。環境変数とネットワークは書かせない。最後がサーバー',
      big.slice(1).join('\n') === ['--report-on-fatalerror', `--report-directory=${path.join('R', 'logs')}`, '--report-exclude-env', '--report-exclude-network', '--report-compact', path.join(appDir, 'core', 'server.mjs')].join('\n'), big.join(' '));
    const heapLimit = extra => Number(spawnSync(process.execPath, [...extra, '-p', "require('v8').getHeapStatistics().heap_size_limit"], { encoding: 'utf8', windowsHide: true }).stdout);
    const own = processes.serverArgs({ appDir, logFile })[0];
    const [plain, raised] = [heapLimit([]), heapLimit([own])];
    t.ok('起動引数: この PC で、何も付けないときの上限を下回らない', plain > 0 && raised >= plain, `${own}: ${raised} / default ${plain}`);
  }
  {
    const home = path.join(os.tmpdir(), '利用者');
    t.ok('レポートの置き場: ASCII だけならそのまま', processes.reportDirectory(path.join('R', 'logs'), 'H') === path.join('R', 'logs'));
    t.ok('レポートの置き場: ASCII でない字があれば作業フォルダーからの相対（Node がファイルを開けないため）',
      processes.reportDirectory(path.join(home, 'AppData', 'logs'), home) === path.join('AppData', 'logs'));
    t.ok('レポートの置き場: 相対にしても ASCII にならなければ、そのまま', processes.reportDirectory(path.join(home, 'ログ'), home) === path.join(home, 'ログ'));
  }

  // ---- 古いレポートを消す・読む・1 行
  {
    const dir = tempDir();
    for (let i = 1; i <= 8; i++) writeReport(dir, 4_100_000 + i, i, 'e');
    fs.writeFileSync(path.join(dir, 'server.log'), 'log');
    fs.writeFileSync(path.join(dir, 'report.json'), '{}');
    await boot.launchServer({ mode: 'breakaway', nodeExe: 'N', args: [], env: { PLEIAD_SERVER_LOG: path.join(dir, 'server.log') }, breakaway: () => ({ pid: 4_100_100 }) });
    t.ok(`古いレポート: 起こすときに新しい ${processes.REPORT_KEEP} 件だけを残す（ほかのファイルは残す）`,
      fs.readdirSync(dir).sort().join() === [...[4, 5, 6, 7, 8].map(i => reportName(4_100_000 + i, i)), 'report.json', 'server.log'].sort().join(), fs.readdirSync(dir).join());
    t.ok('理由: 別の pid のレポートは読まない', processes.readReport(dir, 4_100_099) === null);
    t.ok('理由: 古いレポート（pid の使い回し）は読まない', processes.readReport(dir, 4_100_008, Date.now() + 3_600_000) === null);

    writeReport(dir, 4_100_200, 20, 'Allocation failed -\nJavaScript heap out of memory');
    const attached = await processes.describeStop({ pid: 4_100_200, logDir: dir, alive: () => false });
    t.ok('1 行: この main が起こしていないサーバーは、終了コードが分からないと書き、レポートの理由は出す',
      attached === `the server stopped (pid 4100200, exit code unknown: this app process did not start it): Allocation failed - JavaScript heap out of memory; heap 100 MB of limit 128 MB, rss 200 MB (${reportName(4_100_200, 20)})`, attached);
    const bare = await processes.describeStop({ pid: 4_100_201, logDir: dir, alive: () => false });
    t.ok('1 行: レポートが無ければ無いと書く', bare.endsWith('exit code unknown: this app process did not start it): no diagnostic report'), bare);
    processes.trackLaunch(4_100_202, () => ({ code: 0xC0000005, signal: null }));
    const native = await processes.describeStop({ pid: 4_100_202, logDir: dir, alive: () => false });
    t.ok('1 行: Windows の例外の終了コードは 16 進も添える', native.includes('exit code 3221225477 (0xC0000005)'), native);
    processes.trackLaunch(4_100_203, () => null);
    const running = await processes.describeStop({ pid: 4_100_203, logDir: dir, alive: () => true, waitMs: 100 });
    t.ok('1 行: つながりが切れてもプロセスが生きていれば、終わったと書かない', running === 'lost the server (pid 4100203), but its process is still running', running);
    t.ok('1 行: pid が分からないとき', (await processes.describeStop({ pid: null })).includes('pid unknown'));
    rm(dir);
  }

  // ---- 本物のメモリ不足
  {
    const base = tempDir();
    await crash(t, 'detached', { home: path.join(base, 'plain home'), logDir: path.join(base, 'plain home', 'pleiad-runtime', 'logs'), mode: 'detached' });
    await crash(t, '日本語のユーザー名', { home: path.join(base, '利用者 太郎'), logDir: path.join(base, '利用者 太郎', 'AppData', 'logs'), mode: 'detached' });
    if (process.platform === 'win32') {
      const real = job.inspectJob({ koffi: require('koffi') });
      if (real.inJob === false || real.flags & (job.LIMIT.BREAKAWAY_OK | job.LIMIT.SILENT_BREAKAWAY_OK)) {
        await crash(t, 'breakaway', { home: path.join(base, 'breakaway'), logDir: path.join(base, 'breakaway', 'logs'), mode: 'breakaway' });
      } else t.ok('本物のメモリ不足（breakaway）: この環境の Job は抜け道を許さないので試さない', true);
    }
    // breakaway の子の作業フォルダーは、プロセスが消えた直後は掴まれていることがある
    await sleep(200);
    rm(base);
  }
}
