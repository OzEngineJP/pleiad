// プロセスの口。
// 子を起こす API をこのファイルに集める。**ほかのモジュールは node:child_process を読まない**（tests/lint-child-process.mjs が数える）。
//
//   run()        完了を待つ短命の子（git・gh・--version・taskkill・`!` の 1 回のシェルなど）。プロセスのハンドルは返さない。
//                出力は上限つきで集め、onOutput で流す。止める・時間切れはこの中で木ごとに止める
//   runBackground()  run() の、Pleiad が自分から始める裏の作業向け。止めても終わらない子を待たずに戻る（killDeadlineMs）
//   start()      保持役（core/holder/）に起こさせる長く生きる子。戻り値は { id, client, source }（source は記録・write・ack）。
//                保持役を使えないときは null（呼び出し側は短命の run() に落とすか、起動不能を返す）
//   detach()     サーバーの子でない形で起こす（保持役自身の起動。core/holder/client.mjs）。pid だけ返す
//   spawnChild() 生の spawn。保持役本体と tests/lint-child-process.mjs の固定例外だけが使う
//
// run()・runBackground()（と、止めるための taskkill）は、子を起こす呼び出し（Windows では CreateProcess を同期に待つ。
// ウイルス対策のスキャンで 0.3〜2 秒）をメインスレッドの外の起動専用の子プロセスで行う（core/spawn-pool.mjs・core/spawn-helper.mjs）。
// 時間切れ・signal・出力の上限・止める操作・結果の組み立ては、今までどおりここ（メインスレッド）で行う。使えない呼び出し
// （'inherit' の stdio など）と PLEIAD_SPAWN_WORKERS=0 は、今までどおりここで spawn する。起動専用プロセスは Windows だけが既定で使う
// （Linux・macOS は PLEIAD_SPAWN_WORKERS が無ければ今までどおりここで spawn する。core/spawn-pool.mjs の defaultSpawnWorkers）。
// detach()・spawnChild()・runSync() は、今までどおりこのプロセスの主スレッドで起こす（親の pid・同期の kill・'inherit' の stdio・同期の待ちを前提にする）。
// スレッドではなくプロセスに出すので、ここで直に起こす子（Claude Agent SDK の claude CLI・spawnChild）が、起動専用プロセスの子のパイプを
// 受け継ぐことはない（Windows のハンドルの表はプロセスごと。同じプロセスのスレッド同士だと、CreateProcess が重なった時に受け継ぐ）。鍵も、主スレッドを止める待ちも要らない。
//
// 保持役の置き場: PLEIAD_RUNTIME_ROOT（パッケージ版の main が渡す）が無ければ、データ置き場ごとの一時フォルダー
// （os.tmpdir()/pleiad-holder/<データ置き場のハッシュ>）を使う。同じデータ置き場のサーバーを起こし直しても同じ保持役につながる。
// Electron の utilityProcess もデータ置き場ごとの一時フォルダーで同じ保持役を使う。
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootEnv } from './boot-env.mjs';
import { holderKey } from './holder/protocol.mjs';
import { trackChild, trackPending } from './proc-track.mjs';
import { spawnOffloaded } from './spawn-pool.mjs';
import { systemTool } from './win-system.mjs';

/** taskkill 自身が返ってこないときの上限（非同期なので誰も待たないが、残さない） */
const TASKKILL_TIMEOUT_MS = 10_000;

/** 時間切れを見送った子（起動専用プロセスの遅れで終了の知らせが遅れた）の終了が届いた後、close を待つ猶予（killedCloseGraceMs が 0 のとき） */
const SKIPPED_TIMEOUT_CLOSE_GRACE_MS = 500;

// 同期の終了処理を、process には 1 本だけ登録して配る。短命の子を片付けたら戻り値で解除する。
const exitCleanups = new Set();
const dispatchExit = code => { for (const cleanup of [...exitCleanups]) cleanup(code); };
export function onExit(cleanup) {
  const entry = code => cleanup(code);
  if (!exitCleanups.size) process.once('exit', dispatchExit);
  exitCleanups.add(entry);
  return () => {
    exitCleanups.delete(entry);
    if (!exitCleanups.size) process.off('exit', dispatchExit);
  };
}

/** 保持役の置き場が無いときの、データ置き場ごとの一時の置き場（同じデータ置き場なら同じ場所） */
export function defaultHolderRoot(dataDir, { tmpdir = os.tmpdir() } = {}) {
  return path.join(tmpdir, 'pleiad-holder', holderKey(dataDir));
}

/**
 * この起動で保持役を使える置き場。無ければ null。
 * root（PLEIAD_RUNTIME_ROOT）が無いときは、データ置き場ごとの一時の置き場を使う。
 */
export function holderRootFor({ dataDir, root = bootEnv('PLEIAD_RUNTIME_ROOT') } = {}) {
  if (!dataDir) return null;
  if (root) return root;
  return defaultHolderRoot(dataDir);
}

/**
 * /proc/<pid>/stat の中身が「終わっている」状態か（Z = ゾンビ・X = 死んだ）。形は `pid (comm) S ...` で、comm は空白や ')' を含みうるので、最後の ')' の後ろを見る。
 * 読めない・形が違えば false（今までの判定に戻る）
 */
export function procStatIsDead(stat) {
  if (typeof stat !== 'string') return false;
  const close = stat.lastIndexOf(')');
  if (close < 0) return false;
  const state = stat.slice(close + 1).trimStart()[0];
  return state === 'Z' || state === 'X';
}

/**
 * pid のプロセスが本当に無くなっているか（signal 0 は何も送らない。EPERM は居る）。pid が分からなければ false。
 * Linux では、終わった子は親が回収する（wait する）までゾンビとして残り、signal 0 は成功し続ける。親が起動専用プロセスで、それが遅い起動の途中で
 * 止まっていると、終わった子はその間ゾンビのまま。/proc/<pid>/stat の状態が Z・X なら「居ない」とみなす（読めなければ signal 0 の判定のまま。
 * macOS にはゾンビを安く見分ける手が無いので、起動専用プロセスは Windows だけが既定で使う: core/spawn-pool.mjs の defaultSpawnWorkers）
 */
export function pidIsGone(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (error) { return error?.code === 'ESRCH'; }
  if (process.platform !== 'linux') return false;
  try { return procStatIsDead(readFileSync(`/proc/${pid}/stat`, 'latin1')); } catch { return false; }
}

/** run() が fd 3 から受け取る知らせの上限（文字数） */
const STATUS_LIMIT = 4096;

/**
 * 完了を待つ子を 1 回走らせる。プロセスのハンドルは返さない。
 * @returns Promise<{ exitCode, signal, stdout, stderr, durationMs, timedOut, stopped, truncated, leftover?, stuck?, startError? }>
 *   exitCode は分からなければ null（止めた・時間切れ・起こせない）
 *   leftover は、子は終わったが出力のパイプを握ったプロセスが残った（exitCloseGraceMs を過ぎても close が来ない）
 *   stuck は、止めても killDeadlineMs の間に子が終わらなかった（I/O 待ちで kill が効かない）。待たずに戻り、onLeftover({ pid, ended, command, cwd }) を 1 回呼ぶ。
 *     ended は、その子が本当に終わったときに解ける Promise（呼び出し側が「まだ生きている子」を数えるのに使う）。killDeadlineMs が 0 なら使わない（今までどおり close まで待つ）
 *   killWith(child) は、止める操作の差し込み口（試験が「kill を無視する子」を作るため。ふだんは渡さない）
 *   treeKill は、Windows の木ごとの停止を taskkill の代わりに行う口（core/win-shell-kill.mjs の shellTreeKill）。子が起きた時点で now() を取り、
 *     止めるときに kill(pid, その時刻) を呼ぶ。'unavailable' なら taskkill に戻す。'gone'（子はもう居ない）では何もしない。終わるまで結果を返さない
 *   onOutput(stream, piece) は、上限（maxOutputChars。文字数。runHostShell の OUTPUT_LIMIT と同じ数え方）に収まった分だけ呼ぶ
 *   stdio の 4 つ目を 'pipe' にすると、子が fd 3 へ書いたもの（先頭の STATUS_LIMIT 字）を status で返す（出力と混ぜずに受け取る知らせ。core/host-shell.mjs の起動役）
 */
export function run(command, args = [], {
  cwd, env, input = null, timeoutMs = 0, signal = null, onOutput = null,
  maxOutputChars = Infinity, windowsHide = true, detached = process.platform !== 'win32',
  stdio = ['ignore', 'pipe', 'pipe'], killTree = false, shell = false,
  exitCloseGraceMs = 0, killedCloseGraceMs = 0,
  killDeadlineMs = 0, onLeftover = null, killWith = null, treeKill = null, priority = false,
} = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const out = { stdout: '', stderr: '', ...(stdio[3] === 'pipe' ? { status: '' } : {}) };
    let truncated = false, timedOut = false, stopped = false, done = false;
    // 子が終わっているのに知らせが届いていないせいで、時間切れを見送った（下の startTimer）
    let timeoutSkipped = false;
    let child = null, exited = null, closeTimer = null, timer = null, deadlineTimer = null;
    let onAbort = () => {};
    let treeKilling = null, spawnedAt = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(closeTimer);
      clearTimeout(deadlineTimer);
      signal?.removeEventListener?.('abort', onAbort);
      const settle = () => resolve({ exitCode: null, signal: null, ...out, durationMs: Date.now() - started, timedOut, stopped, truncated, ...result });
      // treeKill の拾い直しが終わってから返す（呼び出し側がすぐ終了しても、止め残さない）
      if (treeKilling) treeKilling.then(settle); else settle();
    };
    const taskkill = () => {
      try {
        // taskkill の起動も起動専用プロセスへ（遅い起動の後ろに並ばず、空いたものか止めるための専用へ。priority）。
        // 使えなければ（空きが無い・起きる前など）ここで起こす。taskkill は待たない（同期版だとサーバー全体が止まる）
        const taskkillArgs = ['/pid', String(child.pid), '/t', '/f'];
        const taskkillOptions = { windowsHide: true, stdio: 'ignore', timeout: TASKKILL_TIMEOUT_MS };
        const killer = spawnOffloaded(systemTool('taskkill'), taskkillArgs, { ...taskkillOptions, priority: true })
          ?? spawn(systemTool('taskkill'), taskkillArgs, taskkillOptions);
        killer.on('error', () => {});
        killer.unref();
      } catch { /* 起こせない。あとは killDeadlineMs が締める */ }
    };
    let killOnSpawn = false;
    const kill = () => {
      if (!child) return;
      // 起動専用プロセスで起こしている途中（pid がまだ無い）: まだ待ち行列にあるなら起こさずに取り消す。渡した後なら、起きた時に止める
      // （止める操作が起きる前に出ても、起きた子を残さない）
      if (!child.pid) {
        if (child.pending) {
          if (child.cancelQueued()) return;
          if (!killOnSpawn) { killOnSpawn = true; child.once('spawn', kill); }
        }
        return;
      }
      if (killWith) { try { killWith(child); } catch { /* 試験の差し込み */ } return; }
      if (!killTree) { try { child.kill('SIGKILL'); } catch { /* 既に終わっている */ } return; }
      // taskkill は待たない（同期版だとサーバー全体が止まる。止まらないプロセスを相手にすると長く掛かる）。終わりは exit / close で見る
      if (process.platform === 'win32') {
        // treeKill（Git Bash）が使えなかったときだけ taskkill に戻す。子がもう居ないときは戻さない（同じ PID が別のプロセスのことがある）
        if (!treeKill) taskkill();
        else treeKilling ??= treeKill.kill(child.pid, spawnedAt).catch(() => 'unavailable').then((outcome) => { if (outcome === 'unavailable' && !exited) taskkill(); });
      }
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* 既に終わっている */ } } }
    };
    // 止めた（上限・stop）後、killDeadlineMs が過ぎても子が終わらなければ（Google Drive 等の I/O 待ちで kill が効かない）、待たずに締める。
    // 子は残るので、onLeftover に pid と「本当に終わったとき解ける ended」を渡す（呼び出し側が生き残りを数える）
    const stopChild = () => {
      kill();
      if (!(killDeadlineMs > 0) || deadlineTimer || done) return;
      deadlineTimer = setTimeout(() => {
        if (done) return;
        // 起動専用プロセスの起動がまだ終わっていない（pid が無い）: 生き残りとは言えない。戻って、起きた時に止める（kill の予約が残っている）
        if (child.pending) { child.stdout?.destroy(); child.stderr?.destroy(); finish({}); return; }
        // 起動専用プロセスで起こした子は、終わりの知らせが起動専用プロセスの遅れ（遅い CreateProcess の途中）で届かないことがある。
        // pid が本当に無くなっていれば、知らせを待たずに「終わった」とする（生き残りに数えない）
        const alive = !exited && !(offloaded && pidIsGone(child.pid));
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (alive) { try { onLeftover?.({ pid: child.pid, ended, command, cwd }); } catch { /* 通知の失敗で締めを止めない */ } }
        finish(alive ? { stuck: true } : {});
        // 終わった子は、起動専用プロセスの知らせを待たずにホスト側でも閉じる（起動専用プロセスが固まっていても、ref のまま残さない）
        if (!alive) child.abandon?.();
      }, killDeadlineMs);
    };
    let ended = Promise.resolve();
    onAbort = () => { stopped = true; if (exited) finish({}); else stopChild(); };
    if (signal?.aborted) { stopped = true; finish({}); return; }
    // input を渡すときは、標準入力を開ける（既定は 'ignore'）
    const childStdio = input != null && stdio[0] === 'ignore' ? ['pipe', ...stdio.slice(1)] : stdio;
    const argv = Array.isArray(args) ? args.map(String) : [];
    let offloaded = false;
    try {
      // 起こす呼び出し（CreateProcess の同期待ち）は起動専用プロセスで。使えなければ（stdio が 'inherit' など・無効化・起きる前）ここで起こす
      child = spawnOffloaded(command, argv, { cwd, env, windowsHide, detached, stdio: childStdio, shell, input, priority });
      offloaded = child !== null;
      if (offloaded) {
        // killUnder が、まだ待ち行列にある起動は待たずに取り消せるように、取り消しも渡す
        trackPending(cwd, child.started, () => child.cancelQueued());
        child.once('spawn', () => { spawnedAt = treeKill?.now() ?? null; trackChild(child, cwd); });
      } else {
        child = spawn(command, argv, { cwd, env, windowsHide, detached, stdio: childStdio, shell });
        spawnedAt = treeKill?.now() ?? null;
        trackChild(child, cwd);
      }
    } catch (error) { finish({ startError: String(error?.message ?? error) }); return; }
    ended = new Promise(settle => { child.once('exit', () => settle()); child.once('error', () => { if (!child.pid) settle(); }); });
    signal?.addEventListener?.('abort', onAbort, { once: true });
    // 時間切れは、子が起きた時から数える（今までも spawn が戻った後に数え始めていた）
    const startTimer = () => {
      if (!(timeoutMs > 0) || done || timer) return;
      timer = setTimeout(() => {
        // 起動専用プロセスで起こした子が、もう終わっている（pid が無い）のに、終わりの知らせだけが届いていない（起動専用プロセスが別の子の遅い
        // CreateProcess の途中）: 時間切れにも、止めるにもしない。起動専用プロセスが動けるようになれば、本当の終了コードと close が届く
        // （固まったままなら、起動専用プロセスの側が止めて、その子も閉じる）
        // ただし、出力のパイプを握る子孫が残っていると close は来ない。見送ったことは覚えておき、知らせが届いたときに短い猶予で締める（exit の側）
        if (offloaded && !exited && pidIsGone(child.pid)) { timeoutSkipped = true; return; }
        timedOut = true;
        if (exited) finish({}); else stopChild();
      }, timeoutMs);
    };
    if (child.pending) child.once('spawn', startTimer); else startTimer();
    if (input != null && child.stdin) {
      // 子が入力を読まずに終わる・落ちると、書き込みが EPIPE で失敗して 'error' になる。受け手が無いと未処理の例外でホストが落ちるので、
      // ここでは捨てる（子の結果は exit・close が決める。入力が届かなかった失敗は、子の終了コードに出る）
      child.stdin.on('error', () => {});
      // 起動専用プロセスへは spawn と一緒に入力を渡してある（起きた直後に書いて閉じる。ほかの起動で待たされない）
      if (!offloaded) child.stdin.end(input);
    }
    for (const stream of ['stdout', 'stderr']) {
      const readable = child[stream];
      if (!readable) continue;
      readable.setEncoding('utf8');
      readable.on('data', (text) => {
        // 締めた後（止めて戻った後に、遅れて起きた子）に届いたものは、結果にも onOutput にも入れない
        if (done) return;
        const room = maxOutputChars - out[stream].length;
        // 上限を超えた出力は、もう読まない（起動専用プロセスは子のパイプを読み捨てる。ホストのメモリに溜めない）
        if (room <= 0) { truncated = true; child.discardOutput?.(stream); return; }
        const piece = text.length > room ? text.slice(0, Math.max(0, room)) : text;
        if (piece.length < text.length) truncated = true;
        out[stream] += piece;
        onOutput?.(stream, piece);
      });
    }
    child.stdio?.[3]?.setEncoding('utf8').on('error', () => {}).on('data', text => { out.status = (out.status + text).slice(0, STATUS_LIMIT); });
    // 起動専用プロセスで spawn が同期に投げた失敗（error.syncThrow）は、今までメインスレッドで投げられた時と同じく startCode を付けない
    child.on('error', error => finish(error?.syncThrow
      ? { startError: String(error?.message ?? error) }
      : { startError: String(error?.message ?? error), startCode: error?.code ?? null }));
    child.on('close', (code, sig) => finish(stopped || timedOut ? {} : { exitCode: code, signal: sig ?? null }));
    child.on('exit', (code, sig) => {
      if (done) return;
      exited = { exitCode: code, signal: sig ?? null };
      // 時間切れを見送った子の終了が、時間切れを過ぎてから届いた: exitCloseGraceMs が 0 でも短い猶予（killedCloseGraceMs か既定）を張る。
      // 子孫がパイプを握り続けていれば、猶予の後に時間切れとして締める（今までの時間切れと同じ結果。いつまでも戻らない道を残さない）。
      // 子孫が居ない普通の子は、猶予の前に close が届き、今までどおり終了コードで終わる
      const lateTimeout = timeoutSkipped && !timedOut && !stopped;
      const grace = stopped || timedOut ? killedCloseGraceMs
        : lateTimeout ? (killedCloseGraceMs > 0 ? killedCloseGraceMs : SKIPPED_TIMEOUT_CLOSE_GRACE_MS)
          : exitCloseGraceMs;
      if (grace <= 0) return;
      closeTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.stdio?.[3]?.destroy();
        if (lateTimeout) timedOut = true;
        finish(stopped || timedOut ? {} : { ...exited, leftover: true });
      }, grace);
      closeTimer.unref?.();
    });
  });
}

/**
 * 裏の作業（runBackground）の子は、止めてからこの時間たっても終わらなければ待たずに戻る。
 * 3 秒の根拠: 正常な木ごとの停止（taskkill /t /f の起動 + 終了）が、この PC で約 1.3 秒かかった（1 秒では、止まる子まで詰まり扱いになる）
 */
export const BACKGROUND_KILL_DEADLINE_MS = 3_000;

/**
 * Pleiad が自分から始める裏の作業（git の状態・撮影、gh、ps の確認など。誰も結果を待たない）の子を走らせる。run() との違い:
 *   - 止めた（上限・stop）後 BACKGROUND_KILL_DEADLINE_MS で、終われない子（遅いファイルシステムの I/O 待ち）を待たずに戻る。結果に stuck: true、onLeftover に { pid, ended }
 *   - 出力のパイプを握ったまま残るプロセスは、終わった 2 秒後に待たずに締める（leftover: true。終了コードは残す）
 *   - 止めるのは木ごと（Windows は taskkill /t /f を非同期で）
 * エージェント・人が頼んだコマンド（pleiad_shell・`!` の runHostShell）はこれを使わず、run() のまま。
 */
export function runBackground(command, args = [], options = {}) {
  return run(command, args, {
    killTree: true, exitCloseGraceMs: 2_000, killedCloseGraceMs: 500, killDeadlineMs: BACKGROUND_KILL_DEADLINE_MS,
    ...options,
  });
}

/**
 * 完了を待つ短命の子の同期版（spawnSync）。**イベントループを止める**ので、起動の準備・後片付けの小さなコマンドだけが使う
 * （core/backends/opencode-accounts.mjs の whoami・icacls。同期の prepareAccount から呼ばれる）。ふだんは run()
 * 戻り値の形は run() と同じ
 */
export function runSync(command, args = [], { cwd, env, input = null, timeoutMs = 0, maxOutputChars = Infinity, windowsHide = true, stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
  const started = Date.now();
  const result = spawnSync(command, Array.isArray(args) ? args.map(String) : [], {
    cwd, env, windowsHide, timeout: timeoutMs > 0 ? timeoutMs : undefined, input: input ?? undefined, encoding: 'utf8', stdio,
    ...(Number.isFinite(maxOutputChars) ? { maxBuffer: Math.max(1024, maxOutputChars * 4) } : {}),
  });
  const stdout = String(result.stdout ?? ''), stderr = String(result.stderr ?? '');
  const timedOut = result.error?.code === 'ETIMEDOUT';
  return {
    exitCode: result.error ? null : result.status, signal: result.signal ?? null,
    stdout: stdout.slice(0, maxOutputChars), stderr: stderr.slice(0, maxOutputChars),
    durationMs: Date.now() - started, timedOut, stopped: false,
    truncated: stdout.length > maxOutputChars || stderr.length > maxOutputChars,
    ...(result.error && !timedOut ? { startError: String(result.error.message ?? result.error), startCode: result.error.code ?? null } : {}),
  };
}

/**
 * サーバーの子でない形（detached・stdio なし）で起こし、pid を返す。保持役自身の起動と、OS の既定のアプリで開くのが使う。
 * 起こせなければ投げる（ENOENT など）。起こした後の終了は見ない（unref）。
 * windowsVerbatimArguments は explorer.exe の /select,"…" を Node に引用させないために要る（core/os-open.mjs）
 */
export async function detach(command, args = [], { cwd, env, windowsHide = true, windowsVerbatimArguments = false } = {}) {
  // 主スレッドで起こす（起動専用プロセスの子にしない）: 保持役のような長く生きる子が、起動専用プロセスの IPC・stderr のパイプの端を受け継いで握り続けると、
  // 起動専用プロセスの終わり（ホストと一緒に終わる）が見えなくなる。起こすのは保持役の起動 1 回と、OS の既定のアプリで開く時だけ
  const child = spawn(command, Array.isArray(args) ? args.map(String) : [], { cwd, env, detached: true, stdio: 'ignore', windowsHide, windowsVerbatimArguments });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.on('error', () => {});
  child.unref();
  trackChild(child, cwd);
  return { pid: child.pid };
}

/** 生の spawn（stdin・stdout・stderr・pid・kill を持つハンドルを返す）。利用箇所は tests/lint-child-process.mjs の固定例外だけ */
export function spawnChild(command, args = [], options = {}) {
  // 主スレッドのまま（同期の pid・process.on('exit') の中の kill・'inherit' の stdio を前提にする呼び出しが多い）。
  // 起動専用プロセスは別のプロセスなので、ここで起こす子と CreateProcess が重なっても、パイプの端を受け継ぎ合わない
  const child = spawn(command, args.map(String), options);
  trackChild(child, options?.cwd);
  return child;
}

/**
 * 親（サーバー）が居ないまま残った子を、保持役が止めるまでの既定（アプリが落ちた後も残り続けない保険）。
 * 引き継ぎ・落ちた後の起こし直しの数秒〜数十秒よりずっと長く、Pleiad を閉じた後に残り続けない長さ。保持して待つ子（Claude・Codex・OpenCode・ACP）は全部これを使う
 */
export const KEEP_MS = 10 * 60_000;

/**
 * 保持役に子を起こさせる。戻り値は { id, client, source }。source は core/adopt.mjs の holderSource（記録・write・ack）。
 * marks は { 名前: 通番 }（既定は 1）。起こした子の記録を、起動で拾い直せるように印を置く。
 * keepMs は、親が居ない状態が続いたら保持役が子を止めるまでの ms（既定は KEEP_MS。0 で止めない）。
 * 保持役を使えない（置き場が無い）ときは null。呼び出し側は短命の run() に落とすか起動不能を返す。起こせない・つなげないときは投げる。
 */
export async function start({
  id, command, args = [], cwd, env, policy = 'none', label = null, marks = {}, keepMs = KEEP_MS,
  dataDir, root, key = '', appVersion = '', log = () => {}, idleMs = undefined,
} = {}) {
  const holderRoot = holderRootFor({ dataDir, root });
  if (!holderRoot || !id || !command) return null;
  const { holderLink } = await import('./holder/link.mjs');
  const { holderSource } = await import('./adopt.mjs');
  const client = await holderLink({
    dataDir, root: holderRoot, key, appVersion, log,
    ...(idleMs !== undefined ? { idleMs } : bootEnv('PLEIAD_HOLDER_BOOT_IDLE_MS') ? { idleMs: Number(bootEnv('PLEIAD_HOLDER_BOOT_IDLE_MS')) } : {}),
  });
  // 出来事の購読は spawn より前に始める（spawn の直後の行を取りこぼさない。core/adopt.mjs の holderSource）
  const source = holderSource(client, { id, acked: 0, seq: 0, marks }, { spawned: true });
  const sent = client.spawn({ id, command, args, cwd, env: env ?? process.env, policy, label, keepMs });
  if (!sent) { source.dispose(); throw Object.assign(new Error('the holder connection is closed'), { code: 'HOLDER_CLOSED' }); }
  for (const [name, seq] of Object.entries(marks)) client.mark(id, name, Number.isInteger(seq) && seq >= 1 ? seq : 1);
  return { id, client, source };
}
