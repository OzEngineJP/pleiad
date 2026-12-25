// サーバーが落ちたときの起こし直し（無停止の更新 段階 2 の 2e。docs/specs/desktop.md 2e）。
// If the pipe disconnects, restart the server only when it is no longer available.
// 窓の読み直し・見張りの付け直し・ダイアログは呼び出し側（main.cjs）。ここは「起こせたか」だけを返す。
//
// 起こす版: 落ちたサーバーの ready の runtimeKey の版（実行場所に残っていれば）。無ければ（掃除された・印が無い）この main の版（chooseServer の prepared）。
// 短い間に何度も落ちる（windowMs の間に maxCrashes 回）ときと、間を空けて落ち続ける（slowWindowMs の間に maxSlowCrashes 回）ときは
// 起こし直さない（起動の直後・起動の 1〜2 分後に落ち続けるサーバーを回し続けない。Issue #225）。
// utilityProcess の経路（macOS・独立の実行場所を使わない環境）は下の createUtilityRestarter。回数の上限は同じ createCrashLimiter を使う。
// 起こした後に呼ぶ afterRestart(ready) が、保持役に載ったターンの付け直しの口（2b 以降。サーバー自身が起動で付け直す形なら要らない）。今は何もしない。
const path = require('node:path');
const { serverArgs, describeStop } = require('./server-process.cjs');

const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 60_000;
// 間の空いた繰り返し（起動の 1〜2 分後に毎回落ちる。Issue #225 では 80 秒ごとに 8 時間）も止める
const MAX_SLOW_CRASHES = 5;
const SLOW_CRASH_WINDOW_MS = 15 * 60_000;

const errorText = error => String(error?.message ?? error);

/** 落ちた回数を数え、上限に達したら loop: true。hit() を落ちるたびに 1 回呼ぶ */
function createCrashLimiter({ maxCrashes = MAX_CRASHES, windowMs = CRASH_WINDOW_MS, maxSlowCrashes = MAX_SLOW_CRASHES, slowWindowMs = SLOW_CRASH_WINDOW_MS, now = () => Date.now(), log = () => {} } = {}) {
  let crashes = [];
  return {
    hit() {
      const at = now();
      crashes = crashes.filter(time => at - time < Math.max(windowMs, slowWindowMs));
      crashes.push(at);
      const fast = crashes.filter(time => at - time < windowMs).length;
      const slow = crashes.filter(time => at - time < slowWindowMs).length;
      const loop = fast >= maxCrashes || slow >= maxSlowCrashes;
      if (loop) {
        const [count, span] = fast >= maxCrashes ? [fast, windowMs] : [slow, slowWindowMs];
        log(`the server stopped ${count} times within ${Math.round(span / 1000)}s: not restarting it`);
      }
      return { loop, recent: slow };
    },
  };
}

/**
 * 引数:
 *   link        main とサーバーの包み（つながりが切れた後。同じ包みでつなぎ直す。'message' の登録は残る）
 *   getReady    落ちたサーバーの最後の ready（port・token・runtimeKey）を返す関数
 *   prepared    この main の版の実行場所（chooseServer の prepared。runtimeKey の版が無いときに使う）
 *   root        実行場所の置き場（runtimeKey の版を locate する）
 * 戻り値 { restart() }。restart() は { ok: true, ready } / { ok: false, reason: 'loop' | 'failed', error? }。同時に 2 つは走らせない
 */
function createServerRestarter({ link, getReady, prepared, root, dataDir, resourcesPath, execPath, systemLocale = '', cwd, env = process.env, log = () => {}, afterRestart = null,
  maxCrashes, windowMs, maxSlowCrashes, slowWindowMs, readyTimeoutMs, now,
  boot = require('./server-boot.cjs'), job = () => require('./job.cjs'), runtimeLib = () => require('./runtime.cjs'),
  waitForReady = (target, timeoutMs) => require('./switch.cjs').waitForReady(target, timeoutMs), alive = pid => boot.isAlive(pid) }) {
  const limiter = createCrashLimiter({ maxCrashes, windowMs, maxSlowCrashes, slowWindowMs, now, log });
  let running = null;
  /** 終わったサーバーの終了コードと理由を 1 行残す（理由は root の logs の診断レポート） */
  const logStop = async pid => log(await describeStop({ pid, logDir: root ? path.dirname(boot.serverLogFile(root)) : null, alive }));

  async function run() {
    const last = getReady() ?? {};
    const decision = job().decideLaunch(job().inspectJob());
    if (decision.mode === 'unsupported') throw new Error(`the server cannot be started: ${decision.reason}`);
    const same = last.runtimeKey && root ? await runtimeLib().locate({ root, key: last.runtimeKey }).catch(() => null) : null;
    const runtime = same ?? await prepared;
    if (!runtime) throw new Error('the runtime location is not available');
    log(`restarting the server (${same ? `version ${last.runtimeKey}` : 'this version'}, port ${last.port ?? '?'})`);
    const env2 = boot.serverEnv({ baseEnv: env, agentBrowserDir: runtime.agentBrowserDir, root: runtime.root, key: runtime.key, logFile: boot.serverLogFile(runtime.root),
      port: last.port, token: last.token, systemLocale, execPath, resourcesPath, stableCliEnv: runtimeLib().stableCliEnv({ execPath, resourcesPath, runtimeRoot: runtime.root }) });
    let launched = null;
    const next = waitForReady(link, readyTimeoutMs ?? boot.SERVER_START_TIMEOUT_MS);
    try {
      await boot.startAndConnect({ link, dataDir, logFile: boot.serverLogFile(runtime.root), log,
        launch: async () => (launched = await boot.launchServer({ mode: decision.mode, nodeExe: runtime.nodeExe,
          args: serverArgs({ appDir: runtime.appDir, logFile: boot.serverLogFile(runtime.root), cwd }), cwd, env: env2 })) });
      const started = await next.promise;
      await runtimeLib().activateCli({ root: runtime.root, key: runtime.key });
      return started;
    } catch (error) {
      next.cancel();
      // 立ちかけたサーバーがデータ置き場を持ったままだと、次の試みが起こせない。自分が起こしたものだけを止める
      if (launched?.pid && alive(launched.pid)) {
        link.leave?.('restart-failed');
        try { process.kill(launched.pid); } catch { /* もう居ない */ }
      } else if (launched?.pid) await logStop(launched.pid);   // 起こし直した先も起動の途中で終わった
      throw error;
    }
  }

  async function restart() {
    await logStop(link.pid ?? getReady()?.pid);
    if (limiter.hit().loop) return { ok: false, reason: 'loop' };
    try {
      const ready = await run();
      log(`the server is back (pid ${ready.pid ?? '?'}, port ${ready.port})`);
      await Promise.resolve(afterRestart?.(ready)).catch(error => log(`after restart failed: ${errorText(error)}`));
      return { ok: true, ready };
    } catch (error) {
      log(`the server could not be restarted: ${errorText(error)}`);
      return { ok: false, reason: 'failed', error };
    }
  }

  return { restart: () => (running ??= restart().finally(() => { running = null; })) };
}

/** 起こし直す前の間（ms）。slowWindowMs の間に落ちた回数で伸ばす */
const BACKOFF_MS = [500, 1_000, 2_000, 4_000];
const GONE_POLL_MS = 100;

/** データ置き場のロックを、ほかのプロセスが持っているか。確かめられない失敗は「持っていない」（起こしたサーバーが理由を出す） */
function dataLocked(dir) {
  const lock = require('../core/data-lock.mjs');
  try { return lock.dataDirBusy(dir); } catch (error) { return lock.isBusy(error); }
}

/**
 * utilityProcess のサーバーの起こし直し。橋は包み（desktop/utility-server.cjs）に付いたままなので、ここは中のプロセスだけを替える。
 *   server     包み。getReady は落ちたサーバーの ready（同じポート・トークンで起こす）
 *   stopping   アプリが終わりかけているか。待ちの間に終わりかけたら起こさない
 * Electron の 'exit' はプロセスが消える前に届くことがあるので、プロセスが消えてデータ置き場のロックが外れるのを待ってから起こす。
 * 起動の途中で落ちた分も 1 回と数えて、上限まで続ける。
 * 戻り値 { restart() }。{ ok: true, ready } / { ok: false, reason: 'loop' | 'failed' | 'stopping', error? }。同時に 2 つは走らせない
 */
function createUtilityRestarter({ server, getReady, dataDir, stopping = () => false, log = () => {}, maxCrashes, windowMs, maxSlowCrashes, slowWindowMs, now = () => Date.now(),
  backoffMs = BACKOFF_MS, readyTimeoutMs = require('./server-boot.cjs').SERVER_START_TIMEOUT_MS, goneTimeoutMs, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  alive = pid => require('./server-boot.cjs').isAlive(pid), locked = dataLocked,
  waitForReady = (target, timeoutMs) => require('./switch.cjs').waitForReady(target, timeoutMs) }) {
  const limiter = createCrashLimiter({ maxCrashes, windowMs, maxSlowCrashes, slowWindowMs, now, log });
  let running = null;

  async function waitGone(pid) {
    const deadline = now() + (goneTimeoutMs ?? require('../core/data-lock.mjs').LOCK_WAIT_MS);
    while ((pid && alive(pid)) || locked(dataDir)) {
      if (stopping()) return;
      if (now() >= deadline) throw new Error('the previous server still holds the data directory');
      await sleep(GONE_POLL_MS);
    }
  }

  async function startOnce(last) {
    const next = waitForReady(server, readyTimeoutMs);
    let onExit;
    const exited = new Promise((_resolve, reject) => {
      onExit = code => reject(Object.assign(new Error(`the server exited during startup (code ${code ?? '?'})`), { code: 'exited' }));
      server.once('exit', onExit);
    });
    try {
      server.start({ port: last.port, token: last.token });
      return await Promise.race([next.promise, exited]);
    } finally { next.cancel(); server.off('exit', onExit); }
  }

  async function restart() {
    for (;;) {
      const crash = limiter.hit();
      if (crash.loop) return { ok: false, reason: 'loop' };
      try {
        await sleep(backoffMs[Math.min(crash.recent, backoffMs.length) - 1]);
        if (!stopping()) await waitGone(server.pid);
        if (stopping()) return { ok: false, reason: 'stopping' };
        const last = getReady() ?? {};
        log(`restarting the utility process (port ${last.port ?? '?'})`);
        const ready = await startOnce(last);
        log(`the server is back (pid ${ready.pid ?? server.pid ?? '?'}, port ${ready.port})`);
        return { ok: true, ready };
      } catch (error) {
        log(`the server could not be restarted: ${errorText(error)}`);
        if (server.running) server.kill();   // ready を出さないまま残ったもの
        if (stopping()) return { ok: false, reason: 'stopping' };
        if (error?.code === 'exited') continue;
        return { ok: false, reason: 'failed', error };
      }
    }
  }

  return { restart: () => (running ??= restart().finally(() => { running = null; })) };
}

module.exports = { createServerRestarter, createUtilityRestarter, createCrashLimiter, BACKOFF_MS, MAX_CRASHES, CRASH_WINDOW_MS, MAX_SLOW_CRASHES, SLOW_CRASH_WINDOW_MS };
