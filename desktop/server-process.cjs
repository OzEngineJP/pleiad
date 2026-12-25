// 実行場所の pleiad-node.exe で起こすサーバーの起動引数（3 経路で共通）と、そのサーバーが終わった理由の読み取り（docs/specs/desktop.md）。
// V8 の致命的エラー（ヒープの上限など）は JavaScript を通らないので、server.log には残らない（Issue #1559）。Node の診断レポートを
// ログと同じ置き場に出し、起こし直すときに main が終了コードとレポートの理由を 1 行にする。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MB = 1024 * 1024;
/** 残す診断レポートの数。起こすたびに古いものから消す */
const REPORT_KEEP = 5;
const REPORT_NAME = /^report\.\d{8}\.\d{6}\.(\d+)\.\d+\.\d+\.json$/;
/** これより古いレポートは、今の終了のものとして読まない（プロセス ID の使い回し） */
const REPORT_FRESH_MS = 10 * 60_000;
/** パイプが切れてから、プロセスの終了が届くまで待つ上限 */
const EXIT_WAIT_MS = 2_000;

const isAscii = text => /^[\x20-\x7e]*$/.test(text);

/**
 * --report-directory の値。Windows の Node は、ASCII でない字を含むパスを渡すとレポートのファイルを開けない（Node 24.22.1 で errno 2）。
 * ユーザー名が日本語でも書けるように、そのときは作業フォルダーからの相対（ASCII だけになるとき）にする
 */
function reportDirectory(logDir, cwd) {
  if (isAscii(logDir)) return logDir;
  const relative = path.relative(cwd, logDir);
  return relative && isAscii(relative) && !path.isAbsolute(relative) ? relative : logDir;
}

/**
 * pleiad-node.exe に渡す起動引数。logFile はサーバーのログ（レポートは同じ置き場）、cwd は起こすときの作業フォルダー。
 * ヒープの上限は物理メモリの全量（Node の既定は多くても半分・4 GB なので、下回ることは無い。上限は先に確保される量ではない）。
 * レポートには環境変数（秘密を含む）とネットワークを書かせない
 */
function serverArgs({ appDir, logFile, cwd = process.cwd(), totalMemory = os.totalmem() }) {
  return [
    `--max-old-space-size=${Math.floor(totalMemory / MB)}`,
    '--report-on-fatalerror', `--report-directory=${reportDirectory(path.dirname(logFile), cwd)}`,
    '--report-exclude-env', '--report-exclude-network', '--report-compact',
    path.join(appDir, 'core', 'server.mjs'),
  ];
}

const reportFiles = dir => { try { return fs.readdirSync(dir).filter(name => REPORT_NAME.test(name)).sort(); } catch { return []; } };

/** 古い診断レポートを消す（名前は日時の順に並ぶ） */
function pruneReports(dir, keep = REPORT_KEEP) {
  for (const name of reportFiles(dir).slice(0, -keep)) {
    try { fs.rmSync(path.join(dir, name)); } catch { /* 次に起こすときに消す */ }
  }
}

/** この main が起こしたプロセス。pid → 終了を返す関数（走っている間は null） */
const launched = new Map();

/** 起こした口（desktop/server-boot.cjs の launchServer）が、終了の読み方を渡す */
function trackLaunch(pid, exit) { if (pid && exit) launched.set(pid, exit); }

/** pid が直前に書いた診断レポート。無い・読めなければ null */
function readReport(dir, pid, now = Date.now()) {
  if (!dir || !pid) return null;
  const name = reportFiles(dir).filter(file => Number(REPORT_NAME.exec(file)[1]) === pid).pop();
  if (!name) return null;
  try {
    const file = path.join(dir, name);
    if (now - fs.statSync(file).mtimeMs > REPORT_FRESH_MS) return null;
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mb = bytes => (Number.isFinite(bytes) ? `${Math.round(bytes / MB)} MB` : '?');
    return {
      name,
      event: String(report.header?.event ?? '?').replace(/\s+/g, ' ').slice(0, 200),
      heapUsed: mb(report.javascriptHeap?.usedMemory),
      heapLimit: mb(report.javascriptHeap?.memoryLimit),
      rss: mb(report.resourceUsage?.rss),
    };
  } catch { return null; }
}

/** Windows の例外の終了コード（0xC0000005 など）は 16 進も添える */
const exitText = ({ code, signal }) => (signal ? `signal ${signal}` : `exit code ${code}${code > 0xffff ? ` (0x${code.toString(16).toUpperCase()})` : ''}`);

/** サーバーとのつながりが切れたときの 1 行（updater.log）。終了コードと、診断レポートがあれば理由・ヒープの使用量と上限 */
async function describeStop({ pid, logDir = null, waitMs = EXIT_WAIT_MS, alive = target => require('./server-boot.cjs').isAlive(target),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!pid) return 'the server stopped (pid unknown, exit code unknown)';
  const read = launched.get(pid);
  let exit = read?.() ?? null;
  for (let waited = 0; read && !exit && waited < waitMs; waited += 50) { await sleep(50); exit = read(); }   // wait: 切れてから終了が届くまで（breakaway は問い合わせるしかない）。届かない相手は waitMs で打ち切る
  if (!exit && alive(pid)) return `lost the server (pid ${pid}), but its process is still running`;
  const how = exit ? exitText(exit) : `exit code unknown: ${read ? 'the exit was not reported' : 'this app process did not start it'}`;
  const report = readReport(logDir, pid);
  const why = report ? `${report.event}; heap ${report.heapUsed} of limit ${report.heapLimit}, rss ${report.rss} (${report.name})` : 'no diagnostic report';
  return `the server stopped (pid ${pid}, ${how}): ${why}`;
}

module.exports = { REPORT_KEEP, reportDirectory, serverArgs, pruneReports, trackLaunch, readReport, describeStop };
