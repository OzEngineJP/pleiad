// main がサーバーを見つける・起こす・付け直す（段階 1 の 1-4。docs/specs/desktop.md）。
// PLEIAD_HANDOVER=on のとき main.cjs が使う配布用サーバー接続。off の utilityProcess も同じ保持役・復元規則を使う。
//
// 流れ（chooseServer が決め、connect() が実行する）:
//   1. 走っているサーバーが居るか: データ置き場の main-link.json（パイプの名前・秘密）のパイプにつながれるか。居れば付け直す（起こさない）
//   2. 居なければ、起こせるかを決める: main の Job の制限（desktop/job.cjs）・版ごとの実行場所（desktop/runtime-boot.cjs）。
//      起こせなければ null（今の utilityProcess に落とす。理由は log に残す）
//   3. 実行場所の pleiad-node.exe で core/server.mjs を、main の子でない形（detached・stdio なし）で起こす。標準出力・標準エラーは
//      サーバー自身が logs\server.log に書く（core/server-log.mjs）。サーバーが書く main-link.json（pid が起こしたプロセスのもの）を待ってつなぐ
// worker と同じ形の包み（desktop/server-link.cjs）を返す。つなぐ前に main.cjs が on('message') を付ける（つながった直後に最新の ready が届く）。
// 画面のトークンとポートは、居るサーバーなら ready から、起こすなら PLEIAD_TOKEN・PLEIAD_PORT（保存したポート。切り替えは前のサーバーの値）で決まる。
const fs = require('node:fs');
const path = require('node:path');
const { dataDir } = require('../core/paths.cjs');
const { spawnDetached } = require('./process.cjs');
const { serverArgs, pruneReports, trackLaunch } = require('./server-process.cjs');
const { createServerLink, readLinkInfo, LINK_FILE } = require('./server-link.cjs');
const { legacyBootEnv } = require('../core/legacy-names.mjs');

// 起こしたサーバーを待つ上限。起動の速さは PC の混み具合と、拾うもの（付け直すターン・外部 MCP・pleiad_shell のジョブ）の数で大きく変わる
// （更新の直後、重い PC で 63 秒掛かり、以前の 60 秒の上限を越えて開かなかった）。起こしたプロセスが生きている間はこの上限まで待ち、
// 遅いことは main が画面で知らせる（desktop/boot-wait.cjs）。プロセスが終われば上限を待たずに exited
const SERVER_START_TIMEOUT_MS = 10 * 60_000;
const POLL_MS = 100;
/** 起こしたサーバーが、起動の途中で終わった後に、先に居たサーバーへ付け直せるかを待つ間（データ置き場のロックを取れなかった場合） */
const LATE_ATTACH_MS = 5_000;
/**
 * つなぎ直しで、サーバーのプロセスが居るのに付けられない間の待ちの締め切り（ms）。守るもの: 口を開かないままのサーバーの前で、付け直しが止まったままにならないこと。
 * 口が開けば（main-link.json が現れれば）この時間より前に付け直す
 */
const REATTACH_WAIT_MS = 15_000;
const LOG_TAIL_CHARS = 2000;
/** パイプが無い・誰も待っていない・切られた。古い main-link.json として扱い、新しく起こす */
const STALE_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'LINK_CLOSED']);

class ServerBootError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'ServerBootError'; this.code = code; Object.assign(this, extra); }
}

const redact = text => String(text).replace(/token=\S+/g, 'token=[redacted]');

/** データ置き場（サーバーの core/store.mjs と同じ決め方） */
function resolveDataDir({ env = process.env, home = require('node:os').homedir() } = {}) {
  return dataDir({ env, home, absolute: true });
}

/** サーバーが書く control.json（pid・origin・appVersion・mainLink）。無い・壊れていれば null。付け直しの判断には使わず、記録・エラー文のため */
function readControl(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'control.json'), 'utf8')); } catch { return null; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** ログの末尾（トークンは伏せる）。起動の失敗の理由をエラーに出すため */
function readLogTail(file, { chars = LOG_TAIL_CHARS } = {}) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const length = Math.min(size, chars * 4);   // UTF-8 は 1 文字が最大 4 バイト
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      return redact(buffer.toString('utf8')).slice(-chars).replace(/^�+/, '').trim();
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/**
 * link を、データ置き場の main-link.json が指す居るサーバーへつなぐ。
 * 戻り値 { attached: true, pid, welcome } / { attached: false, reason }（居ない・古い main-link.json）。
 * つなげたが付け直せないときは ServerBootError: 'ipc'（口の版の範囲が合わない。.server に { range, appVersion, pid }）・'unresponsive'（握手に答えない）
 */
async function attachRunning({ link, dataDir, readLink = readLinkInfo, log = () => {} }) {
  const info = readLink(dataDir);
  if (!info) return { attached: false, reason: 'no main-link.json' };
  try {
    const welcome = await link.connect({ pipe: info.pipe, secret: info.secret });
    log(`attached to the running server (pid ${welcome.pid}, version ${welcome.appVersion || '?'}, ipc ${welcome.ipc})`);
    return { attached: true, pid: welcome.pid, welcome };
  } catch (error) {
    if (error.code === 'LINK_REJECTED') throw new ServerBootError('ipc', error.message, { server: error.server ?? null });
    if (STALE_CODES.has(error.code)) return { attached: false, reason: `stale main-link.json (${error.code})` };
    throw new ServerBootError('unresponsive', error.message, { cause: error });
  }
}

/** パイプにつなげる（握手はしない）か。居るサーバーが居るかだけを見る。切るとサーバー側は握手の前の接続として捨てる */
function probeRunning({ dataDir, readLink = readLinkInfo, netConnect = require('node:net').connect, timeoutMs = 1500 }) {
  const info = readLink(dataDir);
  if (!info) return Promise.resolve(false);
  return new Promise(resolve => {
    const socket = netConnect(info.pipe);
    const done = alive => { clearTimeout(timer); socket.destroy(); resolve(alive); };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * サーバーを起こす。戻り値 { pid, stop }（detached は子の PID。起動口が成功したとき）。
 * stop() は、まだ走っていれば止めて true。終わった後の pid は別のプロセスの物かもしれないので、pid が生きているかでは決めない
 * （終わりを読むまではプロセスのハンドルを持っているので、pid は使い回されない）
 *   mode 'detached'  Node の child_process（detached・stdio なし・windowsHide）
 *   mode 'breakaway' koffi の CreateProcessW + CREATE_BREAKAWAY_FROM_JOB（desktop/job.cjs）
 */
async function launchServer({ mode, nodeExe, args, cwd, env, spawnProcess = spawnDetached, breakaway = options => require('./job.cjs').launchBreakaway(options) }) {
  if (env?.PLEIAD_SERVER_LOG) pruneReports(path.dirname(env.PLEIAD_SERVER_LOG));
  if (mode === 'breakaway') {
    const started = await breakaway({ exe: nodeExe, args, cwd, env, watchExit: true });
    return launchedServer(started.pid, started.exit);
  }
  let exit = null;
  const child = spawnProcess(nodeExe, args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
  child.once('exit', (code, signal) => { exit = { code, signal }; });   // unref しても、main が生きている間は届く
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.on('error', () => {});   // 起こした後の失敗は、サーバーが居ないこと（main-link.json が現れない・PID が居ない）で分かる
  child.unref();
  return launchedServer(child.pid, () => exit);
}

/** exit は終了を返す関数（走っている間は null） */
function launchedServer(pid, exit) {
  trackLaunch(pid, exit);
  return { pid, stop() { if (exit()) return false; try { process.kill(pid); } catch { /* もう居ない */ } return true; } };
}

/** サーバーに渡す env。ELECTRON_RUN_AS_NODE は外す（pleiad-node.exe は素の Node。残すと会話のシェルへ漏れる） */
function serverEnv({ baseEnv = process.env, agentBrowserDir = null, root, key, logFile, port = 0, token = null, systemLocale = '', execPath = process.execPath, resourcesPath = process.resourcesPath, stableCliEnv = {}, queuedResumeVersion = '' } = {}) {
  const env = { ...baseEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
  if (agentBrowserDir) env[pathKey] = `${agentBrowserDir}${path.delimiter}${env[pathKey] || ''}`;
  Object.assign(env, stableCliEnv, {
    PLEIAD_HANDOVER: 'on', PLEIAD_BIND: '127.0.0.1', PLEIAD_PORT: String(port || 0), PLEIAD_SYSTEM_LOCALE: systemLocale,
    PLEIAD_SERVER_LOG: logFile, PLEIAD_RUNTIME_ROOT: root, PLEIAD_RUNTIME_KEY: key,
    PLEIAD_QUEUED_RESUME_VERSION: queuedResumeVersion,
  });
  if (token) env.PLEIAD_TOKEN = token;
  return legacyBootEnv(env);
}

const serverLogFile = root => path.join(root, 'logs', 'server.log');

/**
 * サーバーを起こして、パイプにつなぐまで待つ。起こしたプロセス（pid）が書いた main-link.json だけを見る（前のサーバーの古いものを掴まない）。
 * 待つ間に起こしたプロセスが終わったら、ログの末尾を持つ ServerBootError('exited')。上限を超えたら 'timeout'。
 * signal が中断されたら（利用者が待つのをやめた）'cancelled'。起こしたサーバーは止めない（起動を終えれば、次の main が付け直す）
 */
async function startAndConnect({ link, dataDir, launch, logFile, readLink = readLinkInfo, log = () => {}, timeoutMs = SERVER_START_TIMEOUT_MS, lateAttachMs = LATE_ATTACH_MS, pollMs = POLL_MS,
  alive = isAlive, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = () => Date.now(), signal = null }) {
  let started;
  try { started = await launch(); }
  catch (error) { throw new ServerBootError('launch', `could not start the server: ${error.message}`, { cause: error, detail: error.message }); }
  log(`started the server (pid ${started.pid})`);
  const from = now();
  const deadline = from + timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new ServerBootError('cancelled', 'stopped waiting for the server', { pid: started.pid });
    const info = readLink(dataDir);
    if (info?.pid === started.pid) {
      try {
        const welcome = await link.connect({ pipe: info.pipe, secret: info.secret });
        log(`connected to the new server (pid ${welcome.pid}, ipc ${welcome.ipc}) after ${now() - from} ms`);
        return { attached: false, pid: started.pid, welcome };
      } catch (error) {
        if (error.code === 'LINK_REJECTED') throw new ServerBootError('ipc', error.message, { server: error.server ?? null });
        if (!STALE_CODES.has(error.code)) throw new ServerBootError('unresponsive', error.message, { cause: error });
      }
    }
    if (!alive(started.pid)) {
      // 前の main が起こしたサーバーがまだ起動の途中で、データ置き場を持っていたのかもしれない。付け直せるなら付け直す
      const lateDeadline = now() + lateAttachMs;
      for (;;) {
        const late = await attachRunning({ link, dataDir, readLink, log }).catch(() => ({ attached: false }));
        if (late.attached) return late;
        if (now() >= lateDeadline) break;
        await sleep(pollMs);
      }
      throw new ServerBootError('exited', 'the server exited during startup', { detail: readLogTail(logFile) });
    }
    if (now() >= deadline) throw new ServerBootError('timeout', 'the server did not come up in time', { pid: started.pid, detail: readLogTail(logFile) });
    await sleep(pollMs);
  }
}

/**
 * 付いていた main とのつながりだけが切れたとき（サーバーが落ちたのではなく、パイプが切れた・別の main に替わりかけた）、同じ包みでつなぎ直す。
 * つながれば true。サーバーのプロセス（pid。既定は link が最後に握手した値）が居なくなったと分かれば、待たずに false（呼び出し側が「サーバーが終了しました」にする）。
 * プロセスが居る間は、回数で諦めず、データ置き場の main-link.json が現れた・書き替わった（サーバーがパイプの待ち受けを始めた）出来事で付け直す。
 * 待つのは waitMs まで（プロセスが居るのに口を開かないサーバーの前で、止まったままにならないため）。
 * 口の版が合わない（LINK_REJECTED）サーバーは、待っても変わらないので、すぐ false
 */
async function reattachServer({ link, dataDir, pid = link?.pid, alive = isAlive, waitMs = REATTACH_WAIT_MS, pollMs = POLL_MS, readLink = readLinkInfo, log = () => {}, watch = fs.watch,
  now = () => Date.now() }) {
  let wake = () => {};
  let finalTried = false;
  let changed = true;   // 最初は、出来事を待たずにすぐ 1 回つなぐ
  const onLinkFile = (_event, file) => { if (file == null || String(file) === LINK_FILE) { changed = true; wake(); } };
  let watcher = null;
  try { watcher = watch(dataDir, { persistent: false }, onLinkFile); watcher.on?.('error', () => {}); } catch { /* 見張れなければ、pollMs ごとにつなぎ直して代わりにする */ }
  const deadline = now() + waitMs;
  try {
    for (;;) {
      if (changed || !watcher) {
        changed = false;
        const result = await attachRunning({ link, dataDir, readLink, log }).catch(error => ({ attached: false, reason: error.message, rejected: error?.code === 'ipc' }));
        if (result.attached) return true;
        // 口の版の範囲が合わない（LINK_REJECTED）のは、待っても変わらない（同じサーバーが同じ範囲で答える）。締め切りまで待たずに諦める
        if (result.rejected) { log(`reattach gave up: ${result.reason}`); return false; }
      }
      // プロセスが居ない（pid が分からないときは、待つ相手が居ないので 1 回で諦める）
      if (pid == null || !alive(pid)) return false;
      if (now() >= deadline) { if (finalTried) return false; finalTried = true; changed = true; continue; }   // 締め切りの時に、もう 1 回だけつなぐ
      // 出来事（main-link.json の変化）か、プロセスの生死を見る間隔（OS はプロセスの終わりを他人のプロセスに知らせない）まで待つ
      await new Promise(resolve => { wake = resolve; const timer = setTimeout(resolve, pollMs); timer.unref?.(); });
    }
  } finally { try { watcher?.close(); } catch { /* 閉じていてもよい */ } }
}

/**
 * 起動の失敗を、利用者向けの文にする（t は desktop/i18n.cjs の t）
 */
function describeBootError(error, t) {
  switch (error?.code) {
    case 'ipc': return t('server.linkRejected', { version: error.server?.appVersion || '?' });
    case 'exited': return t('server.startFailed', { detail: error.detail });
    case 'timeout': return `${t('server.startTimeout')}${error.detail ? `\n${error.detail}` : ''}`;
    case 'launch': return t('server.launchFailed', { detail: error.detail });
    case 'unresponsive': return t('server.unresponsive', { detail: error.cause?.message ?? error.message });
    default: return error?.message ?? String(error);
  }
}

/**
 * どのサーバーを使うかを決める。戻り値:
 *   null（今の utilityProcess に落とす。log に理由。Windows 以外はいつも null）か、
 *   { link, connect, logFile, root, prepared }  link は worker と同じ形の包み（まだつながっていない）。connect() で付け直す・起こす。
 *     prepared はこの版の実行場所（prepareRuntime の結果。組めなければ null）の Promise
 *     connect() の戻り値 { attached, pid, welcome }。失敗は ServerBootError（describeBootError で文にする）
 * 引数:
 *   resourcesPath・execPath  配布物の resources\ と main の実行ファイル（process.resourcesPath・process.execPath）。1-3 の実行場所を組む
 *   appVersion               この main の版（hello に載せる）
 *   port・token              起こすときの画面のポートとトークン（token は切り替えで前のサーバーのものを引き継ぐとき。無ければサーバーが決める）
 */
async function chooseServer({ resourcesPath, execPath, dataDir = resolveDataDir(), appVersion = '', systemLocale = '', port = 0, token = null, cwd = undefined, env = process.env,
  queuedResumeVersion, log = () => {}, prepareRuntime = options => require('./runtime-boot.cjs').prepareRuntime(options), inspectJob = () => require('./job.cjs').inspectJob(),
  decideLaunch = info => require('./job.cjs').decideLaunch(info), stableCliEnv = options => require('./runtime.cjs').stableCliEnv(options), probe = probeRunning,
  launch = launchServer, createLink = createServerLink, resolveRoot = options => require('./runtime.cjs').resolveRuntimeRoot(options), readLink = readLinkInfo, link = null, startTimeoutMs = SERVER_START_TIMEOUT_MS,
  platform = process.platform } = {}) {
  // 版ごとの実行場所は Windows だけのもの。ほかの OS は試さず、失敗の記録も残さない
  if (platform !== 'win32') return null;
  const prepareOptions = { resourcesPath, execPath, env, log: line => log(`runtime: ${line}`) };
  // サーバーのログ（起動の失敗の理由を読む）は実行場所の置き場の下。置き場が決まらなければ無い（その環境ではどのみち起こさない）
  let root = null;
  try { root = resolveRoot({ installDir: path.dirname(execPath), env }).root; } catch { /* 起こす段で落とす */ }
  const logFile = root ? serverLogFile(root) : null;
  const alive = await probe({ dataDir, readLink });
  let plan = null;
  let prepared;
  if (alive) {
    const control = readControl(dataDir);
    log(`a server is running${control ? ` (pid ${control.pid}, version ${control.appVersion || '?'})` : ''}`);
    // 居るサーバーに付け直す。この版の実行場所は裏で組む（無停止の切り替え desktop/switch.cjs が prepared で受ける）。待たない
    prepared = Promise.resolve(prepareRuntime(prepareOptions)).catch(() => null);
  } else {
    const job = decideLaunch(inspectJob());
    log(`job: ${job.mode} (${job.reason})`);
    if (job.mode === 'unsupported') { log('zero-downtime update is not used: falling back to the utility process'); return null; }
    const runtime = await prepareRuntime(prepareOptions);
    if (!runtime) { log('zero-downtime update is not used: the runtime location could not be prepared; falling back to the utility process'); return null; }
    plan = { mode: job.mode, runtime };
    prepared = Promise.resolve(runtime);
  }
  const serverLink = link ?? createLink({ appVersion, log: line => log(`link: ${line}`) });
  return {
    link: serverLink, logFile, root, prepared,
    async connect({ signal = null } = {}) {
      const attached = await attachRunning({ link: serverLink, dataDir, readLink, log });
      if (attached.attached) return attached;
      if (!plan) throw new ServerBootError('gone', `the running server went away (${attached.reason})`);
      log(`no running server (${attached.reason}); starting one`);
      const { runtime, mode } = plan;
      const startEnv = serverEnv({ baseEnv: env, agentBrowserDir: runtime.agentBrowserDir, root: runtime.root, key: runtime.key, logFile: serverLogFile(runtime.root), port, token, systemLocale, execPath, resourcesPath,
        stableCliEnv: stableCliEnv({ execPath, resourcesPath, runtimeRoot: runtime.root }), queuedResumeVersion });
      const started = await startAndConnect({ link: serverLink, dataDir, logFile: serverLogFile(runtime.root), readLink, log, timeoutMs: startTimeoutMs, signal,
        launch: () => launch({ mode, nodeExe: runtime.nodeExe, args: serverArgs({ appDir: runtime.appDir, logFile: serverLogFile(runtime.root), cwd }), cwd, env: startEnv }) });
      if (!started.attached) await require('./runtime.cjs').activateCli({ root: runtime.root, key: runtime.key });
      return started;
    },
  };
}

module.exports = {
  ServerBootError, SERVER_START_TIMEOUT_MS, LATE_ATTACH_MS, STALE_CODES,
  resolveDataDir, readControl, isAlive, readLogTail, attachRunning, probeRunning, launchServer, serverEnv, serverLogFile, startAndConnect, reattachServer, describeBootError, chooseServer,
};
