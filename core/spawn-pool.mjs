// 子を起こす呼び出しを、ホストの主スレッドの外（起動専用の小さな子プロセス）へ出す。
//
// なぜ: child_process.spawn は Windows の CreateProcess を呼び出したスレッドで同期に待つ。ウイルス対策のスキャンなどで 1 回 0.3〜2 秒掛かることがあり、
// 主スレッドで呼ぶと、その間ホスト全体（HTTP・WebSocket・タイマー）が止まる。起こす呼び出しだけを別のプロセスに任せる。
//
// なぜスレッドではなくプロセスか: Windows の libuv は、子へ渡すパイプの端を継承できる状態で作って CreateProcess(bInheritHandles=TRUE) を呼ぶ。
// 同じプロセスの別のスレッドが同時に CreateProcess を呼ぶと、その子が相手のパイプの端を受け継ぎ、先の子の close が遅れる。ホストには、
// 鍵の外で直に起こす呼び出し（Claude Agent SDK が claude CLI を起こす・spawnChild）が残るので、スレッドと鍵では守りきれない。
// ハンドルの表はプロセスごとなので、起こす役を別のプロセスにすれば、ホストが直に起こす子は起動専用プロセスの子のパイプを受け継げない。
// 鍵も、主スレッドを止める待ち（Atomics.wait）も要らない（core/spawn-helper.mjs の冒頭）。
//
// やること（core/spawn-helper.mjs が起こす側、このファイルがホストの側）:
//   - spawnOffloaded(command, args, options) は ChildProcess に似た SpawnedChild を返す。pid は子が起きた（'spawn'）時に決まる
//   - stdout / stderr は本物の stream.Readable、stdin は stream.Writable。exit・close・error の順序は本物と同じ（close は stdio が閉じた後）
//   - 時間切れ・signal・出力の上限・止める操作・結果の組み立ては、今までどおりホストの run()（core/process.mjs）が行う
//   - kill はホストの process.kill(pid)（同期の process.on('exit') の中でも使える）。pid が分かる前の kill は、起きた時に実行する。
//     まだ待ち行列にある起動は、起こさずに取り消す（cancelQueued）
//
// 数: 起動専用プロセスは、Windows だけ既定で 1 つ使う（Linux・macOS は既定 0 = 今までどおり主スレッドで起こす。この仕組みの理由は Windows の
// CreateProcess が遅いことで、Linux・macOS では起動が主スレッドを止める問題は測られていない。効き目の無い所に、新しい仕組みの危険を持ち込まない）。
// PLEIAD_SPAWN_WORKERS で明示すれば、どの OS でも使える（最大 4。0 で使わない）。1 つのプロセスが同時に待つ起動は
// 1 つ（起動の確認が返るまで次を渡さない）。待ち行列は先着順。止めるための起動（taskkill。priority）は待ち行列に並ばず、空いたプロセスへ渡す
// （遅い起動の後ろで待って止めるのが遅れないように。空いたものが無ければ、止めるための専用の 1 つを足しながら、この呼び出しは主スレッドで起こす）。
// 起動専用プロセスは、最初に必要になった時に起こす（その起動が済むまでの呼び出しは主スレッドで起こす）。ホストと一緒に終わる。
//
// 期限: 起動の確認が返るまでの上限（PLEIAD_SPAWN_DEADLINE_MS。既定 20 秒）を過ぎたら、その起動を ESPAWNTIMEOUT の失敗にして、そのプロセスには次を渡さない
// （固まった CreateProcess ― 応答しない Google Drive の cwd など ― が、後ろの起動と taskkill を巻き込まない）。そのプロセスが後で起こした子は、起動専用プロセスが止める。
// 代わりのプロセスを起こし、さらに 30 秒（PLEIAD_SPAWN_WEDGE_KILL_MS）たっても固まったままのものは、生きている子が残っていても止める
// （その子は木ごと止めて失敗にする）。待ち行列で 60 秒（PLEIAD_SPAWN_QUEUE_MS）待った起動も失敗にする。
//
// 使えない場合は null を返し、呼び出し側が今までどおり主スレッドで起こす。理由は spawnPoolStats().inline に数え、想定外のもの（無効になった・
// 起動専用プロセスが使えない）は 1 度だけ console.warn に出す:
//   - 引数が素直でない（空の command・NUL を含む文字列・文字列でない引数・URL の cwd・'inherit' や fd の stdio など）: unsupported
//   - PLEIAD_SPAWN_WORKERS=0、または Windows 以外で PLEIAD_SPAWN_WORKERS が無い: off
//   - 起動専用プロセスがまだ起きていない: warming ／ 止めるための起動で空きが無い: priority-busy
//   - 起動専用プロセスを起こせない・続けて落ちた: disabled
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { stripSecretsEnv } from './legacy-names.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';

const HARD_MAX_HELPERS = 4;
const EXPRESS_IDLE_MS = 120_000;
const BOOT_FAILURE_LIMIT = 3;
const LOST_LIMIT = 5;
const LOST_WINDOW_MS = 60_000;
const STREAM_HIGH_WATER_MARK = 64 * 1024;
/** 受け取った量をこれだけ溜めてから、起動専用プロセスへ「ここまで受け取った」と返す（返事の回数を抑える。起動専用プロセスの窓 256 KiB より十分小さい） */
const CREDIT_STEP = 32 * 1024;
const HELPER_PATH = fileURLToPath(new URL('./spawn-helper.mjs', import.meta.url));

const positive = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };
/** 起動の確認が返るまでの上限 */
const spawnDeadlineMs = () => positive('PLEIAD_SPAWN_DEADLINE_MS', 20_000);
/** 待ち行列で待つ上限 */
const queueDeadlineMs = () => positive('PLEIAD_SPAWN_QUEUE_MS', 60_000);
/** 起動専用プロセスが起きる（ready）までの上限 */
const readyDeadlineMs = () => positive('PLEIAD_SPAWN_READY_MS', 15_000);
/** 固まった起動専用プロセスを止めるまでの待ち（期限を過ぎてから。生きている子が残っていても止める。その子は木ごと止めて失敗にする） */
const wedgeKillMs = () => positive('PLEIAD_SPAWN_WEDGE_KILL_MS', 30_000);

/** 環境変数が無いときの起動専用プロセスの数: Windows は 1、それ以外は 0（主スレッドで起こす） */
export function defaultSpawnWorkers(platform = process.platform) {
  return platform === 'win32' ? 1 : 0;
}

/** 使う起動専用プロセスの上限。0 は使わない（主スレッドで起こす） */
export function maxSpawnWorkers() {
  const fallback = defaultSpawnWorkers();
  const raw = process.env.PLEIAD_SPAWN_WORKERS;
  if (raw === undefined || raw === '') return fallback;
  const count = Number(raw);
  return Number.isInteger(count) && count >= 0 ? Math.min(count, HARD_MAX_HELPERS) : fallback;
}

const state = {
  helpers: [],      // { proc, pid, ready, readyPromise, express, busy, jobs, wedged, wedgedJob, gone, ...timers, refd, stderrTail }
  queue: [],        // まだ起動専用プロセスに渡していない SpawnedChild（priority でないもの）
  jobs: new Map(),  // id -> SpawnedChild（close まで）
  nextId: 1,
  holding: 0,       // イベントループを止めずに待つ必要があるものの数（子・ready の待ち）
  disabled: false,  // 起動専用プロセスを起こせない（以後は主スレッドで起こす）
  everReady: false,
  bootFailures: 0,
  lostAt: [],
  warned: new Set(),
  counts: { offloaded: 0, inline: {}, deadline: 0, queueDeadline: 0, helperLost: 0, reclaimed: 0, started: 0 },
};

/** 試験が見る */
export const spawnPoolStats = () => ({
  helpers: state.helpers.length, pids: state.helpers.map(entry => entry.pid), ready: state.helpers.filter(entry => entry.ready).length,
  busy: state.helpers.filter(entry => entry.busy).length, wedged: state.helpers.filter(entry => entry.wedged).length,
  express: state.helpers.filter(entry => entry.express).length,
  queued: state.queue.length, queueIds: state.queue.map(job => job._id), jobs: state.jobs.size,
  holding: state.holding, disabled: state.disabled,
  offloaded: state.counts.offloaded, inline: { ...state.counts.inline }, started: state.counts.started,
  deadlineFailures: state.counts.deadline, queueFailures: state.counts.queueDeadline, helperLost: state.counts.helperLost,
  reclaimed: state.counts.reclaimed,
});

function warnOnce(key, message) {
  if (state.warned.has(key)) return;
  state.warned.add(key);
  try { console.warn(`[spawn-pool] ${message}`); } catch { /* 出せない */ }
}

/** 主スレッドで起こす（null を返す）理由を数える。想定外のものは 1 度だけ警告する */
function inline(reason, warning) {
  state.counts.inline[reason] = (state.counts.inline[reason] ?? 0) + 1;
  if (warning) warnOnce(reason, warning);
  return null;
}

const makeError = (info = {}) => {
  const error = new Error(info.message);
  for (const key of ['code', 'errno', 'syscall', 'path', 'spawnargs']) if (info[key] !== undefined) error[key] = info[key];
  return error;
};

/** Buffer / Uint8Array を、共有のスラブから切り離した別の領域へ写す */
const copyBytes = (chunk) => {
  const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk));
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy;
};

class SpawnedChild extends EventEmitter {
  constructor(id, command, args, stdio, spec) {
    super();
    this.pid = undefined;
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.spawnfile = command;
    this.spawnargs = [command, ...args];
    this.stdin = null;
    this.stdout = null;
    this.stderr = null;
    /** 起こした結果（成功・失敗のどちらでも）が分かった時に解ける。reject しない */
    this.started = new Promise((resolve) => { this._resolveStarted = resolve; });
    this._id = id;
    this._spec = spec;
    this._entry = null;       // 渡した起動専用プロセス
    this._queueTimer = null;
    this._outbox = [];        // 起動専用プロセスに渡す前に積まれた stdin 操作（{ message, onFail }。渡せなかったとき onFail を呼ぶ）
    this._acked = false;      // 'spawn' か起動の失敗が返った
    this._ok = false;         // 起きた
    this._exited = false;
    this._helperClosed = false;
    this._closed = false;
    this._closeInfo = [null, null];
    this._closesNeeded = 0;
    this._closesGot = 0;
    this._pendingKill = null;
    this._unrefd = false;
    this._holding = false;
    // 出力の流れの制御（受け取った量を起動専用プロセスへ返す。返した量より 256 KiB 先まで送ったら、あちらが子のパイプを読むのをやめる）
    this._received = { stdout: 0, stderr: 0 };
    this._credited = { stdout: 0, stderr: 0 };
    this._discarding = { stdout: false, stderr: false };
    this._abandoned = false;
    this._acks = new Map();
    this._seq = 0;
    for (const [index, name] of ['stdin', 'stdout', 'stderr'].entries()) {
      if (stdio[index] !== 'pipe') continue;
      this[name] = index === 0 ? this._makeWritable() : this._makeReadable(name);
      this._closesNeeded++;
      this[name].once('close', () => { this._closesGot++; this._maybeClose(); });
    }
  }

  /** 起こす前（起動専用プロセスが起動を確認する前）か */
  get pending() { return !this._acked; }

  _makeReadable(name) {
    return new Readable({
      highWaterMark: STREAM_HIGH_WATER_MARK,
      // 読み手が受け取れる（バッファーが高水位より下）ときだけ呼ばれる。ここまで受け取ったと返して、起動専用プロセスに続きを送らせる
      read: () => this._credit(name),
      destroy: (error, callback) => { this._send({ t: 'destroy', s: name }); callback(error); },
    });
  }

  /** 受け取った分を起動専用プロセスへ返す（溜まった分だけ。読み手が止まっていれば呼ばれず、あちらは窓いっぱいで子のパイプを読むのをやめる） */
  _credit(name) {
    const received = this._received[name];
    if (received - this._credited[name] < CREDIT_STEP) return;
    this._credited[name] = received;
    this._send({ t: 'credit', s: name, n: received });
  }

  /** この出力は、もう読まない（run() が上限を超えた）。起動専用プロセスは子のパイプを読み捨てる（止めると子が詰まる）。以後に届くものは捨てる */
  discardOutput(name) {
    if (!(name in this._discarding) || this._discarding[name]) return;
    this._discarding[name] = true;
    this._send({ t: 'discard', s: name });
  }

  _makeWritable() {
    return new Writable({
      write: (chunk, _encoding, callback) => {
        const seq = ++this._seq;
        this._acks.set(seq, callback);
        // 渡せなければ（起動専用プロセスが居ない・チャネルが閉じた）、返事は来ない。失敗として返す
        this._send({ t: 'in', seq, chunk: copyBytes(chunk) }, () => this._onAck(seq, { message: 'the spawn helper is not reachable', code: 'EWORKER' }));
      },
      final: (callback) => { this._send({ t: 'in-end' }); callback(); },
      destroy: (error, callback) => {
        this._send({ t: 'in-destroy' });
        for (const [seq, ack] of this._acks) { this._acks.delete(seq); ack(error ?? undefined); }
        callback(error);
      },
    });
  }

  /**
   * 起動専用プロセスへ渡す。まだ渡していなければ積んでおく。終わった子には送らない。
   * 渡せなかった（終わった・チャネルが閉じた・送れなかった）ときは onFail を呼び、false を返す
   */
  _send(message, onFail = null) {
    if (this._closed || this._helperClosed) { onFail?.(); return false; }
    if (!this._entry) { this._outbox.push({ message, onFail }); return true; }
    const sent = sendTo(this._entry, { ...message, id: this._id }, onFail);
    if (!sent) onFail?.();
    return sent;
  }

  /** まだ待ち行列にある起動を、起こさずに取り消す（起きていれば何もしない）。取り消せたら true */
  cancelQueued() {
    if (this._acked || this._entry) return false;
    const index = state.queue.indexOf(this);
    if (index < 0) return false;
    state.queue.splice(index, 1);
    clearTimeout(this._queueTimer);
    this._queueTimer = null;
    this._acked = true;
    this._exited = true;
    this._helperClosed = true;
    this._closeInfo = [null, 'SIGKILL'];
    this._resolveStarted();
    updateHolding(this);
    // 呼び出し側（kill() の中）が戻ってから close を出す
    process.nextTick(() => {
      for (const name of ['stdin', 'stdout', 'stderr']) this[name]?.destroy();
      this._maybeClose();
    });
    return true;
  }

  kill(signal = 'SIGTERM') {
    if (this._exited || this._closed) return false;
    if (!this._acked) {
      if (this.cancelQueued()) return true;   // まだ起こしていない: 起こさない
      this._pendingKill = signal;             // 起きた時に実行する
      return true;
    }
    if (!this.pid) return false;
    try { process.kill(this.pid, signal); } catch (error) {
      if (error?.code === 'ERR_UNKNOWN_SIGNAL' || error?.code === 'ERR_INVALID_ARG_TYPE') throw error;
      return false;
    }
    this.killed = true;
    return true;
  }

  ref() { this._unrefd = false; updateHolding(this); return this; }
  unref() { this._unrefd = true; updateHolding(this); return this; }

  _holds() { return !this._closed && (!this._acked || !this._unrefd); }

  _onSpawn(pid, jobInfo = null) {
    if (this._acked) return;
    this._acked = true;
    this._ok = true;
    this.pid = pid;
    if (jobInfo) {
      this.jobAssigned = jobInfo.assigned === true;
      this.jobAssignError = jobInfo.error ?? null;
    }
    this._resolveStarted();
    updateHolding(this);
    this.emit('spawn');
    if (this._pendingKill) { const signal = this._pendingKill; this._pendingKill = null; try { this.kill(signal); } catch { /* 起きた子を止められなかった。あとは呼び出し側の期限が締める */ } }
  }

  /** 起動の失敗（まだ起きていない）か、起きた後の error */
  _onError(info, sync) {
    const error = makeError(info);
    if (sync) error.syncThrow = true;
    if (this._acked) { if (!this._closed) this.emit('error', error); return; }
    this._acked = true;
    this._resolveStarted();
    updateHolding(this);
    // 本物と同じく、起動の失敗では exit は出ず、error の後に close が出る（終了コードは errno）
    this._exited = true;
    this._helperClosed = true;
    this._closeInfo = [Number.isInteger(info.errno) ? info.errno : -1, null];
    for (const name of ['stdin', 'stdout', 'stderr']) this[name]?.destroy();
    this.emit('error', error);
    this._maybeClose();
  }

  _onData(name, bytes) {
    const stream = this[name];
    if (!stream || stream.destroyed || this._discarding[name]) return;
    // IPC を渡ってきた値は Buffer か Uint8Array。Buffer に揃える
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this._received[name] += buffer.length;
    stream.push(buffer);
  }

  _onEnd(name) {
    const stream = this[name];
    if (stream && !stream.destroyed) stream.push(null);
  }

  _onExit(code, signal) {
    if (this._exited) return;
    this._exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    // 本物と同じく、子が終わったら stdin（パイプ）は閉じる（閉じないと close が来ない）
    if (this.stdin && !this.stdin.destroyed) this.stdin.destroy();
    this.emit('exit', code, signal);
    // 本物の flushStdio と同じ: 誰も読んでいない出力は読み捨てて、閉じられるようにする
    process.nextTick(() => {
      for (const name of ['stdout', 'stderr']) {
        const stream = this[name];
        if (stream && stream.readable && !stream.destroyed && stream.listenerCount('readable') === 0) stream.resume();
      }
    });
  }

  _onClose(code, signal) {
    this._helperClosed = true;
    this._closeInfo = [code, signal];
    this._maybeClose();
  }

  _onAck(seq, info) {
    const ack = this._acks.get(seq);
    if (!ack) return;
    this._acks.delete(seq);
    ack(info ? makeError(info) : undefined);
  }

  _onStdinError(info) { this.stdin?.destroy(makeError(info)); }

  _maybeClose() {
    if (this._closed || !this._helperClosed || this._closesGot < this._closesNeeded) return;
    this._closed = true;
    clearTimeout(this._queueTimer);
    state.jobs.delete(this._id);
    updateHolding(this);
    const entry = this._entry;
    if (entry) { entry.jobs.delete(this); if (!entry.jobs.size && !entry.busy) scheduleIdle(entry); }
    this.emit('close', ...this._closeInfo);
  }

  /**
   * 呼び出し側（run()）が待つのをやめた（止めても終わりの知らせが来ない。pid はもう無い）。起動専用プロセスの知らせを待たずに、この子を閉じる
   * （起動専用プロセスが遅い CreateProcess で固まっていても、ホスト側に残して ref のままにしない）。起こす前のものは何もしない
   */
  abandon() {
    if (this._closed || !this._acked || this._abandoned) return;
    this._abandoned = true;
    if (!this._exited) this._onExit(null, 'SIGKILL');
    // 先に stream を壊す（起動専用プロセスへ destroy を送る。_helperClosed にした後は送らない）
    for (const name of ['stdin', 'stdout', 'stderr']) this[name]?.destroy();
    this._onClose(this.exitCode, this.exitCode != null ? this.signalCode : (this.signalCode ?? 'SIGKILL'));
  }

  /** 起こす側のプロセスが落ちた（子の入出力・終了がもう届かない） */
  _fail(message) {
    if (this._closed) return;
    const info = { message, code: 'EWORKER' };
    // 呼び出し側が error の待ち受けを付ける前に出さない
    if (!this._acked) { process.nextTick(() => this._onError(info, false)); return; }
    if (!this._exited) {
      killTreeByPid(this.pid, this._spec.options.detached === true);
      this._onExit(null, 'SIGKILL');
    }
    for (const name of ['stdout', 'stderr']) { const stream = this[name]; if (stream && !stream.destroyed) stream.push(null); }
    // 終了コードが分かっているのに、signal を後から付けない（付けると、正常に終わった子が SIGKILL で終わったことになる）
    this._onClose(this.exitCode, this.exitCode != null ? this.signalCode : (this.signalCode ?? 'SIGKILL'));
  }
}

/** 落ちた起動専用プロセスの子を止める（出力はもう届かない）。Windows は木ごと（非同期。誰も待たない）、それ以外はプロセスグループか pid */
function killTreeByPid(pid, detached) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn(process.env.SystemRoot ? `${process.env.SystemRoot}\\System32\\taskkill.exe` : 'taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 });
      killer.on('error', () => {});
      killer.unref();
      return;
    } catch { /* pid だけ止める */ }
  } else if (detached) {
    try { process.kill(-pid, 'SIGKILL'); return; } catch { /* pid だけ止める */ }
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* 既に終わっている */ }
}

/** イベントループを止めずに待つ必要があるものが居る間だけ、起動専用プロセスを ref にする（居なければ、ホストの終了を止めない） */
function refreshRefs() {
  const want = state.holding > 0;
  for (const entry of state.helpers) setRef(entry, want);
}

function setRef(entry, want) {
  if (entry.refd === want) return;
  entry.refd = want;
  const method = want ? 'ref' : 'unref';
  try { entry.proc[method](); } catch { /* 済み */ }
  try { entry.proc.channel?.[method](); } catch { /* 済み */ }
  try { entry.proc.stderr?.[method]?.(); } catch { /* 済み */ }
}

function updateHolding(job) {
  const holds = job._holds();
  if (holds !== job._holding) { job._holding = holds; state.holding += holds ? 1 : -1; }
  refreshRefs();
}

/**
 * 起動専用プロセスへ 1 件送る。送れなければ false（チャネルが閉じている）。終了は exit の通知で扱う。
 * 送った後に失敗が分かったとき（コールバックにエラー）は onFail を呼ぶ
 */
function sendTo(entry, message, onFail = null) {
  if (entry.gone) return false;
  try { entry.proc.send(message, (error) => { if (error) onFail?.(error); }); return true; } catch { return false; }
}

/** 起動専用プロセスと IPC がつながっていて、まだ生きているか（終わった直後の tick で、落ちたものへ渡さない） */
const channelUp = (entry) => !entry.gone && entry.proc.connected && entry.proc.exitCode === null && entry.proc.signalCode === null;

function scheduleIdle(entry) {
  if (!entry.express) { trimExtras(); return; }
  // 止めるための専用のプロセスは、使われなければ畳む（既定の 1 つはホストと同じだけ生きる。起こし直しの主スレッドの待ちを繰り返さない）
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => retire(entry), EXPRESS_IDLE_MS);
  entry.idleTimer.unref?.();
}

/**
 * 上限（maxSpawnWorkers）を超えている通常の起動専用プロセスを、空いているものから畳む。固まりから戻ったもの・代わりに起こしたものが
 * 両方生きていても、既定の 1 つに戻る（子を持つもの・起動を受けているものは残る。その子が終わって空いた時にもう一度呼ぶ）
 */
function trimExtras() {
  const ready = usableHelpers().filter(entry => !entry.express && entry.ready);
  // 0（使わない）の間も、動いている 1 つは畳まない（環境変数が一時的に 0 になっても、起こし直しを繰り返さない）
  let extra = ready.length - Math.max(1, maxSpawnWorkers());
  for (const entry of ready) {
    if (extra <= 0) break;
    if (entry.busy || entry.jobs.size) continue;
    retire(entry);
    extra--;
  }
}

function retire(entry) {
  if (entry.busy || entry.jobs.size || entry.gone) return;
  entry.gone = true;
  clearAllTimers(entry);
  state.helpers = state.helpers.filter(other => other !== entry);
  try { entry.proc.send({ t: 'shutdown' }, () => {}); } catch { /* 済み */ }
  const killer = setTimeout(() => { try { entry.proc.kill('SIGKILL'); } catch { /* 済み */ } }, 2_000);
  killer.unref?.();
}

function clearAllTimers(entry) {
  for (const key of ['deadlineTimer', 'wedgeTimer', 'idleTimer', 'bootTimer']) { clearTimeout(entry[key]); entry[key] = null; }
}

function disable(reason, message) {
  if (state.disabled) return;
  state.disabled = true;
  warnOnce('disabled', `${message} — child processes are now spawned on the main thread (${reason})`);
  for (const job of state.queue.splice(0)) { clearTimeout(job._queueTimer); job._fail(`the spawn helper is unavailable: ${reason}`); }
}

/**
 * 起動専用プロセスが落ちた・起きなかった。reclaim は、固まったまま戻らないので止めた場合（落ちた数に数えない: 環境の固まりで無効にして、
 * 主スレッドで起こす（= 同じ固まりでホストが止まる）側へ倒さない）
 */
function onHelperGone(entry, reason, { reclaim = false } = {}) {
  if (entry.gone) return;
  entry.gone = true;
  clearAllTimers(entry);
  state.helpers = state.helpers.filter(other => other !== entry);
  try { entry.proc.kill('SIGKILL'); } catch { /* 済み */ }
  const text = String(reason?.message ?? reason ?? 'exit');
  const tail = entry.stderrTail.trim();
  if (reclaim) {
    state.counts.reclaimed++;
    warnOnce('wedge-reclaim', `${text}; the spawn helper is stopped (its running child processes are stopped with it) and a new one takes over`);
  } else if (!entry.ready) {
    entry.resolveReady(false);
    state.bootFailures++;
    warnOnce(`boot:${state.bootFailures}`, `the spawn helper did not start (${text}${tail ? `: ${tail.slice(-300)}` : ''})`);
    if (state.bootFailures >= BOOT_FAILURE_LIMIT) disable(text, 'the spawn helper cannot start');
  } else {
    state.counts.helperLost++;
    const now = Date.now();
    state.lostAt = [...state.lostAt.filter(at => now - at < LOST_WINDOW_MS), now];
    warnOnce('helper-lost', `the spawn helper stopped (${text}${tail ? `: ${tail.slice(-300)}` : ''}); starting a new one`);
    if (state.lostAt.length >= LOST_LIMIT) disable(text, 'the spawn helper keeps stopping');
  }
  const jobs = [...entry.jobs];
  entry.jobs.clear();
  entry.busy = null;
  for (const job of jobs) job._fail(`the spawn helper stopped: ${text}`);
  refreshRefs();
  if (state.queue.length) pump();
}

function onMessage(entry, message) {
  if (message?.t === 'ready') {
    if (entry.ready) return;
    entry.ready = true;
    clearTimeout(entry.bootTimer);
    state.everReady = true;
    state.bootFailures = 0;
    entry.resolveReady(true);
    refreshRefs();
    if (entry.express) scheduleIdle(entry);
    pump();
    return;
  }
  // 期限を過ぎて失敗にした起動が、遅れて終わった。起こした子は起動専用プロセスが止める（cancel）。このプロセスは使えるようになる
  if (entry.wedged && message?.id === entry.wedgedJob && (message.t === 'spawn' || message.t === 'err')) {
    entry.wedged = false;
    entry.wedgedJob = null;
    clearTimeout(entry.wedgeTimer);
    entry.wedgeTimer = null;
    pump();
    return;
  }
  const job = state.jobs.get(message?.id);
  if (!job || job._entry !== entry) return;
  switch (message.t) {
    case 'spawn': job._onSpawn(message.pid, message.job); release(entry, job); break;
    case 'err': {
      const wasPending = job.pending;
      job._onError(message.error, message.sync);
      if (wasPending) release(entry, job);
      break;
    }
    case 'data': job._onData(message.s, message.chunk); break;
    case 'end': job._onEnd(message.s); break;
    case 'exit': job._onExit(message.code, message.signal); break;
    case 'close': job._onClose(message.code, message.signal); break;
    case 'ack': job._onAck(message.seq, message.error); break;
    case 'in-err': job._onStdinError(message.error); break;
    default: break;
  }
}

/** 起動の確認が返った起動専用プロセスは、次の起動を受けられる */
function release(entry, job) {
  if (entry.busy !== job) return;
  clearTimeout(entry.deadlineTimer);
  entry.deadlineTimer = null;
  entry.busy = null;
  if (entry.express && !entry.jobs.size) scheduleIdle(entry);
  pump();
}

/** 起動の確認が上限を過ぎても返らない（固まった CreateProcess）: その起動を失敗にし、このプロセスには次を渡さない */
function onSpawnDeadline(entry, job, limit, wedgeLimit) {
  entry.deadlineTimer = null;
  if (entry.busy !== job || !job.pending) return;
  state.counts.deadline++;
  warnOnce('spawn-deadline', `a child process did not start within ${limit} ms (a slow or hung CreateProcess); its spawn helper is set aside and a new one takes over`);
  entry.wedged = true;
  entry.wedgedJob = job._id;
  entry.busy = null;
  entry.jobs.delete(job);
  sendTo(entry, { t: 'cancel', id: job._id });
  // 固まったまま戻らないプロセスは、しばらくして止める（以後の起動に使えない。固まっている間は、ほかの子の出力・終了も中継できない）。
  // 生きている子が残っていても止める: 待っても中継は戻らず、待つ側（時間切れのない run()・裏の作業）がその間ずっと返らない。
  // 残った子は、止める時に木ごと止めて失敗（close）にする
  entry.wedgeTimer = setTimeout(() => {
    entry.wedgeTimer = null;
    if (!entry.wedged || entry.gone) return;
    onHelperGone(entry, new Error(`the spawn helper was stuck in a spawn for more than ${limit + wedgeLimit} ms${entry.jobs.size ? ` with ${entry.jobs.size} running child process(es)` : ''}`), { reclaim: true });
  }, wedgeLimit);
  entry.wedgeTimer.unref?.();
  job._onError({ message: `spawning ${job.spawnfile} did not finish within ${limit} ms`, code: 'ESPAWNTIMEOUT' }, false);
  pump();
}

/** 起動専用プロセスの環境変数（ホストと同じ。保持役と同じく Electron は Node として使う） */
function launchEnv() {
  const env = stripSecretsEnv({ ...process.env });   // 画面のトークン（新旧両方）は要らない
  delete env.NODE_OPTIONS;       // ホストの診断用の指定（--inspect など）を引き継がない
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

function createHelper(express) {
  if (state.disabled) return null;
  let proc;
  try {
    // 起動専用プロセスの起動自体は主スレッドの CreateProcess（ホストの寿命に 1 回。止めるための専用は足す時だけ）。
    // cwd は一時フォルダー（ホストの cwd のフォルダーを掴み続けて、worktree の削除を邪魔しない）
    proc = spawn(process.execPath, [HELPER_PATH, String(process.pid)], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced', windowsHide: true, env: launchEnv(), cwd: os.tmpdir(),
    });
  } catch (error) {
    state.bootFailures++;
    warnOnce(`boot:${state.bootFailures}`, `the spawn helper could not be launched (${String(error?.message ?? error)})`);
    if (state.bootFailures >= BOOT_FAILURE_LIMIT) disable(String(error?.message ?? error), 'the spawn helper cannot start');
    return null;
  }
  let resolveReady;
  const entry = {
    proc, pid: proc.pid, express, ready: false, readyPromise: new Promise((resolve) => { resolveReady = resolve; }), resolveReady,
    busy: null, jobs: new Set(), wedged: false, wedgedJob: null, gone: false, refd: true, stderrTail: '',
    deadlineTimer: null, wedgeTimer: null, idleTimer: null, bootTimer: null,
  };
  state.helpers.push(entry);
  proc.on('message', message => onMessage(entry, message));
  proc.on('error', error => onHelperGone(entry, error));
  // 受け取り済みの通知を処理してから落ちたことにする
  proc.on('exit', (code, signal) => setImmediate(() => onHelperGone(entry, new Error(`exit ${code ?? signal}`))));
  proc.on('disconnect', () => { try { proc.kill('SIGKILL'); } catch { /* 済み */ } });
  proc.stderr?.on('data', (chunk) => { entry.stderrTail = (entry.stderrTail + chunk).slice(-2_000); });
  proc.stderr?.on('error', () => {});
  const readyLimit = readyDeadlineMs();
  entry.bootTimer = setTimeout(() => {
    if (entry.ready) return;
    try { proc.kill('SIGKILL'); } catch { /* 済み */ }
    onHelperGone(entry, new Error(`not ready within ${readyLimit} ms`));
  }, readyLimit);
  entry.bootTimer.unref?.();
  setRef(entry, false);
  refreshRefs();
  return entry;
}

const usableHelpers = () => state.helpers.filter(entry => !entry.gone && !entry.wedged);

/**
 * 今すぐ起動を受けられる起動専用プロセス。priority なら止めるための専用を優先し、そうでなければ専用でないものだけ。
 * 落ちた直後のもの（まだ落ちた通知の前）は選ばない。複数あるときは、生きている子が少ない方（子を持つものの中継の遅れに、次の起動を巻き込まない）
 */
function pickIdle(priority) {
  const idle = usableHelpers().filter(entry => entry.ready && !entry.busy && channelUp(entry) && (priority || !entry.express));
  const lightest = (list) => list.reduce((best, entry) => (!best || entry.jobs.size < best.jobs.size ? entry : best), null);
  return priority ? (lightest(idle.filter(entry => entry.express)) ?? lightest(idle)) : lightest(idle);
}

function dispatch(job, entry) {
  clearTimeout(job._queueTimer);
  job._queueTimer = null;
  clearTimeout(entry.idleTimer);
  entry.busy = job;
  entry.jobs.add(job);
  job._entry = entry;
  state.counts.started++;
  // 上限はこの起動を渡した時のもの（失敗の文面に、後から変わった環境の値を出さない）
  const limit = spawnDeadlineMs();
  const wedgeLimit = wedgeKillMs();
  entry.deadlineTimer = setTimeout(() => onSpawnDeadline(entry, job, limit, wedgeLimit), limit);
  entry.deadlineTimer.unref?.();
  const { command, args, options, input, quietStdin, jobName } = job._spec;
  const message = { t: 'spawn', id: job._id, command, args, options, input, quietStdin, ...(jobName ? { jobName } : {}) };
  // 試験用（core/spawn-helper.mjs の冒頭）。ふだんは付けない
  const stallMs = Number(process.env.PLEIAD_TEST_SPAWN_STALL_MS) || 0;
  const crash = process.env.PLEIAD_TEST_SPAWN_CRASH || '';
  if (stallMs > 0 || crash) message.test = { ...(stallMs > 0 ? { stallMs } : {}), ...(crash ? { crash } : {}) };
  let sent = false;
  try { sent = sendTo(entry, message); } catch { sent = false; }
  if (!sent) {
    // 渡せなかった（チャネルが閉じている・複製できない値）。起こさずに失敗にする
    clearTimeout(entry.deadlineTimer);
    entry.deadlineTimer = null;
    entry.busy = null;
    entry.jobs.delete(job);
    job._entry = null;
    process.nextTick(() => { job._onError({ message: 'the spawn helper is not reachable', code: 'EWORKER' }, false); pump(); });
    return;
  }
  // 待ち行列の間に積まれた stdin 操作。渡せなかった（送れない・送った後の失敗）ときは、積んだ時に渡された onFail で知らせる
  // （stdin.write のコールバックが、返事の来ないまま残らない）
  for (const item of job._outbox.splice(0)) {
    if (!sendTo(entry, { ...item.message, id: job._id }, item.onFail)) item.onFail?.();
  }
}

function pump() {
  while (state.queue.length) {
    const entry = pickIdle(false);
    if (!entry) break;
    dispatch(state.queue.shift(), entry);
  }
  if (!state.queue.length) { trimExtras(); return; }
  if (state.disabled) {
    if (!state.helpers.length) for (const job of state.queue.splice(0)) { clearTimeout(job._queueTimer); job._fail('the spawn helper is unavailable'); }
    return;
  }
  // 空いたものが無い。上限まで足す（落ちた・固まったものの代わりも、ここで起こす）
  const base = usableHelpers().filter(entry => !entry.express);
  if (base.length < maxSpawnWorkers()) createHelper(false);
}

const hasNul = value => typeof value === 'string' && value.includes('\0');

function plainStdio(stdio) {
  const items = typeof stdio === 'string' ? [stdio, stdio, stdio] : Array.isArray(stdio) ? stdio : null;
  if (!items || items.length > 3) return null;
  const normalized = [0, 1, 2].map(index => items[index] ?? 'pipe');
  return normalized.every(item => item === 'pipe' || item === 'ignore') ? normalized : null;
}

function plainEnv(env) {
  if (env == null) return undefined;
  if (typeof env !== 'object' || Array.isArray(env)) return null;
  const copy = {};
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (value === undefined) continue;
    if (value !== null && (typeof value === 'object' || typeof value === 'function' || typeof value === 'symbol')) return null;
    const text = String(value);
    if (hasNul(key) || hasNul(text)) return null;
    copy[key] = text;
  }
  return copy;
}

/**
 * 起動専用プロセスを起こして、ready になるまでの Promise を返す（true: 使える・false: 使えない）。ホストが落ち着いた頃に呼ぶと、
 * 最初の起動も専用プロセスに渡せる（呼ばなくても、最初に必要になった時に起こす。その間の呼び出しは主スレッドで起こす）。試験も使う
 */
export function warmSpawnPool() {
  if (maxSpawnWorkers() === 0 || state.disabled) return Promise.resolve(false);
  const entry = usableHelpers().find(candidate => !candidate.express) ?? createHelper(false);
  if (!entry) return Promise.resolve(false);
  if (entry.ready) return Promise.resolve(true);
  state.holding++;
  refreshRefs();
  return entry.readyPromise.finally(() => { state.holding--; refreshRefs(); });
}

/**
 * 子を起動専用プロセスで起こす。使えないときは null（呼び出し側が主スレッドで起こす）。
 * options: cwd・env・windowsHide・detached・stdio（'pipe'・'ignore' だけ）・shell（真偽）・windowsVerbatimArguments・timeout・
 *   input（起きた直後に stdin へ書いて閉じる。子が読まずに終わる EPIPE は捨てる）・priority（待ち行列に並ばず、空いたプロセスへ渡す。止めるための起動）
 * 戻り値は ChildProcess に似たもの（pid は 'spawn' の後。stdin / stdout / stderr・kill・ref・unref・'spawn'・'error'・'exit'・'close'）。
 * started は、起きた（または失敗した）時に解ける Promise。
 */
export function spawnOffloaded(command, args = [], options = {}) {
  if (maxSpawnWorkers() === 0) return inline('off');
  if (state.disabled) return inline('disabled');
  if (typeof command !== 'string' || !command || hasNul(command)) return inline('unsupported');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || hasNul(arg))) return inline('unsupported');
  const { cwd, env, windowsHide, detached, stdio = ['pipe', 'pipe', 'pipe'], shell = false, windowsVerbatimArguments, timeout, input = null, priority = false, jobName } = options;
  if (cwd !== undefined && (typeof cwd !== 'string' || hasNul(cwd))) return inline('unsupported');
  if (jobName !== undefined && (typeof jobName !== 'string' || hasNul(jobName))) return inline('unsupported');
  if (typeof shell !== 'boolean') return inline('unsupported');
  for (const flag of [windowsHide, detached, windowsVerbatimArguments]) if (flag !== undefined && typeof flag !== 'boolean') return inline('unsupported');
  if (timeout !== undefined && !(Number.isFinite(timeout) && timeout >= 0)) return inline('unsupported');
  const normalizedStdio = plainStdio(stdio);
  // env を渡さない呼び出しは、ホストの今の env を明示して渡す（起動専用プロセスの env は起こした時点のもの）。cwd も同じ
  const copiedEnv = plainEnv(env ?? process.env);
  if (!normalizedStdio || copiedEnv === null) return inline('unsupported');
  let sentInput = null;
  if (input != null) {
    if (typeof input === 'string') sentInput = input;
    else if (input instanceof Uint8Array) sentInput = copyBytes(input);
    else return inline('unsupported');
    if (normalizedStdio[0] !== 'pipe') return inline('unsupported');
  }
  // 相対の cwd は、起動専用プロセスの cwd（一時フォルダー）ではなく、ホストの cwd から解く
  const spawnOptions = { stdio: normalizedStdio, shell, env: copiedEnv, cwd: cwd === undefined ? process.cwd() : path.resolve(cwd) };
  for (const [key, value] of Object.entries({ windowsHide, detached, windowsVerbatimArguments, timeout })) if (value !== undefined) spawnOptions[key] = value;

  let target = null;
  if (priority) {
    // 止めるための起動: 遅い起動の後ろで待たない。空いたものが無ければ専用を 1 つ足し、この呼び出しは主スレッドで起こす
    target = pickIdle(true);
    if (!target) {
      if (!usableHelpers().some(entry => entry.express) && usableHelpers().length < maxSpawnWorkers() + 1) createHelper(true);
      return inline('priority-busy');
    }
  } else {
    const base = usableHelpers().filter(entry => !entry.express);
    if (base.some(entry => entry.ready)) {
      // 空いたものが無く上限まで増やせるなら、増やしながら待ち行列に並ぶ
      if (!pickIdle(false) && base.length < maxSpawnWorkers()) createHelper(false);
    } else {
      if (base.length < maxSpawnWorkers()) createHelper(false);
      // 起きるまで（または代わりを待つ間）。固まったプロセスしか無いときは、主スレッドで起こすと同じ固まりに巻き込まれるので、代わりを待つ
      if (state.disabled) return inline('disabled');
      if (!state.helpers.some(entry => entry.wedged) || !state.everReady) return inline('warming');
    }
  }
  const id = state.nextId++;
  const job = new SpawnedChild(id, command, args, normalizedStdio, { command, args, options: spawnOptions, input: sentInput, quietStdin: sentInput != null, ...(jobName ? { jobName } : {}) });
  state.jobs.set(id, job);
  state.counts.offloaded++;
  updateHolding(job);
  if (target) { dispatch(job, target); return job; }
  state.queue.push(job);
  const queueLimit = queueDeadlineMs();
  job._queueTimer = setTimeout(() => {
    const index = state.queue.indexOf(job);
    if (index < 0) return;
    state.queue.splice(index, 1);
    state.counts.queueDeadline++;
    job._onError({ message: `spawning ${job.spawnfile} waited more than ${queueLimit} ms in the queue`, code: 'ESPAWNTIMEOUT' }, false);
  }, queueLimit);
  job._queueTimer.unref?.();
  pump();
  return job;
}
