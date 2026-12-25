// 子を起こす専用のプロセス（core/spawn-pool.mjs が起こす。IPC でホストとつながる）。
//
// child_process.spawn は Windows の CreateProcess を呼び出したスレッドで同期に待つ（ウイルス対策のスキャンなどで 0.5〜2 秒かかることがある）。
// ホストの主スレッドで呼ぶとホスト全体のイベントループが止まるので、spawn の呼び出しだけをこのプロセスに任せる。
// ここは「起こす」と「入出力・終了の中継」だけを行う。時間切れ・signal・出力の上限・止める操作・結果の組み立ては、ホストの
// run()（core/process.mjs）が今までどおり行う。子の stdout / stderr / 終了は、ホスト側の SpawnedChild（core/spawn-pool.mjs）へ流す。
// 出力はホストが受け取った量（credit）を見て流す（ホストが読まない間は、子のパイプを読むのをやめて、子の書き込みを詰まらせる）。
//
// 別のプロセスにする理由: Windows の libuv は、子へ渡すパイプの端を「継承できる」状態で作って CreateProcess(bInheritHandles=TRUE) を呼ぶ。
// 同じプロセスの別のスレッドが同時に CreateProcess を呼ぶと、その子がこの端も受け継ぎ、先の子の stdout は後の子が終わるまで EOF にならない
// （close = run() の完了が遅れる）。ハンドルの表はプロセスごとなので、起こす役を別のプロセスにすれば、ホストが直に起こす子（Claude Agent SDK の
// claude CLI・spawnChild など）がここの子のパイプを受け継ぐことはない。このプロセスの中で起こすのはメインスレッドだけ（1 つずつ）なので、
// ここの中でも重ならない。だから鍵（スレッドをまたぐ排他）も、メインスレッドを止める待ちも要らない。
//
// ホストと一緒に終わる: ホストが落ちて IPC が切れたら（または親の pid が消えたら）、ここの子（木ごと）を止めて終わる。
//
// 生の child_process を読む口なので、tests/lint-child-process.mjs の MOUTH に入れてある。
import { spawn, spawnSync } from 'node:child_process';
import { openWindowsJob } from './win-job.mjs';
import { systemTool } from './win-system.mjs';

const hostPid = Number(process.argv[2]) || 0;
const jobs = new Map();       // id -> { child, quietStdin, detached, flow }
const cancelled = new Set();  // 起動の前に取り消された id
let lastSpawnId = 0;
const noop = () => {};
// 出力の流れの制御: ホストが「ここまで受け取った」と返した量（credit）より WINDOW 先まで送ったら、子のパイプを読むのをやめる
// （子は、パイプが詰まると書けずに待つ）。返事で WINDOW の半分より手前に戻ったら読み直す。読まれないまま送り続けて、ホストのメモリに溜めない
const WINDOW = 256 * 1024;
/** 親が居ない・チャネルが閉じていても、未処理の例外にしない（コールバックを必ず付ける） */
const send = (message) => { try { process.send(message, noop); } catch { /* 親が居ない */ } };

/** Error の中身（ホスト側で同じ message・code の Error に組み直す） */
const describeError = (error) => ({
  message: String(error?.message ?? error),
  code: error?.code, errno: error?.errno, syscall: error?.syscall, path: error?.path, spawnargs: error?.spawnargs,
});

// 試験用: spawn メッセージの test.stallMs は、spawn の直前にこのプロセスをその間止める（遅い CreateProcess の再現。止まるのはこのプロセスだけで、
// ホストのイベントループが止まらないことを tests/unit/process-offload.mjs が確かめる）。test.crash は before（起動の前）・after（起きた直後）にこのプロセスを落とす
const stallBuffer = new Int32Array(new SharedArrayBuffer(4));

/** 子を木ごと止める（同期。ホストが居なくなった・取り消された起動を残さない） */
function killTree(pids, detached) {
  const live = pids.filter(pid => Number.isInteger(pid) && pid > 0);
  if (!live.length) return;
  if (process.platform === 'win32') {
    const args = live.flatMap(pid => ['/pid', String(pid)]);
    try { spawnSync(systemTool('taskkill'), [...args, '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 5_000 }); } catch { /* 済み */ }
    return;
  }
  for (const pid of live) {
    try { process.kill(detached ? -pid : pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 済み */ } }
  }
}

function startJob({ id, command, args, options, input, quietStdin, jobName, test }) {
  lastSpawnId = Math.max(lastSpawnId, id);
  if (cancelled.delete(id)) return;   // 届く前に取り消された起動は起こさない
  let child;
  try {
    if (test?.crash === 'before') process.exit(1);
    if (test?.stallMs > 0) Atomics.wait(stallBuffer, 0, 0, test.stallMs);
    // ここが同期で長く掛かりうる呼び出し（ホストの外で待つ）。このプロセスで起こすのは 1 つずつ（ホストが次を渡すのは確認が返った後）
    child = spawn(command, args, options);
  } catch (error) {
    // 同期に投げられた失敗（run() の startError と同じ扱いにするため、投げられたことを印にして返す）
    send({ t: 'err', id, sync: true, error: describeError(error) });
    return;
  }
  const flow = { stdout: { sent: 0, credit: 0, paused: false, discard: false }, stderr: { sent: 0, credit: 0, paused: false, discard: false } };
  let windowsJob = null, jobAssigned = false, jobAssignError = null;
  if (jobName) {
    windowsJob = openWindowsJob(jobName);
    if (windowsJob) {
      const assigned = windowsJob.assignPid(child.pid);
      jobAssigned = assigned.ok === true;
      jobAssignError = assigned.error ?? null;
      // 止めるのはホストだけ（サーバーが終わるときの掃除は今までどおり taskkill）。ここは入れたら閉じる
      windowsJob.close();
      windowsJob = null;
    }
  }
  jobs.set(id, { child, quietStdin, detached: options?.detached === true, flow });
  // 'spawn' は spawn() が戻った後の nextTick に出る。pid はここで確定している
  child.once('spawn', () => {
    send({ t: 'spawn', id, pid: child.pid, ...(jobName ? { job: { assigned: jobAssigned, error: jobAssignError } } : {}) });
    if (test?.crash === 'after') setTimeout(() => process.exit(1), 100);
  });
  child.on('error', (error) => send({ t: 'err', id, sync: false, error: describeError(error) }));
  for (const stream of ['stdout', 'stderr']) {
    const readable = child[stream];
    if (!readable) continue;
    const state = flow[stream];
    readable.on('data', (chunk) => {
      if (state.discard) return;   // ホストがもう読まない（run() の上限を超えた）: 読み捨てて、子を詰まらせない
      state.sent += chunk.length;
      send({ t: 'data', id, s: stream, chunk });
      if (!state.paused && state.sent - state.credit >= WINDOW) { state.paused = true; readable.pause(); }
    });
    readable.on('end', () => send({ t: 'end', id, s: stream }));
    readable.on('error', noop);
  }
  if (child.stdin) {
    // 子が入力を読まずに終わると EPIPE になる。受け手が無いと未処理の例外でこのプロセスが落ちるので、必ず受ける
    child.stdin.on('error', (error) => { if (!quietStdin) send({ t: 'in-err', id, error: describeError(error) }); });
    if (input != null) child.stdin.end(input);
  }
  child.on('exit', (code, signal) => send({ t: 'exit', id, code, signal: signal ?? null }));
  child.on('close', (code, signal) => {
    jobs.delete(id);
    send({ t: 'close', id, code, signal: signal ?? null });
  });
}

function cancelJob(id) {
  const job = jobs.get(id);
  if (job) { killTree([job.child.pid], job.detached); return; }
  // まだ届いていない起動（通常は起きない。ホストは確認が返るまで次を渡さない）だけ覚える。終わった起動の取り消しは覚えない
  if (id > lastSpawnId) cancelled.add(id);
}

/** ホストが居なくなった: 子を木ごと止めて終わる */
let leaving = false;
function leave() {
  if (leaving) return;
  leaving = true;
  const live = [...jobs.values()];
  const plain = live.filter(job => !job.detached).map(job => job.child.pid);
  const grouped = live.filter(job => job.detached).map(job => job.child.pid);
  killTree(plain, false);
  killTree(grouped, true);
  process.exit(0);
}

process.on('message', (message) => {
  switch (message?.t) {
    case 'spawn': startJob(message); return;
    case 'cancel': cancelJob(message.id); return;
    case 'in': {
      const stdin = jobs.get(message.id)?.child?.stdin;
      if (!stdin || stdin.destroyed) { send({ t: 'ack', id: message.id, seq: message.seq, error: { message: 'write after end', code: 'ERR_STREAM_DESTROYED' } }); return; }
      stdin.write(message.chunk, (error) => send({ t: 'ack', id: message.id, seq: message.seq, error: error ? describeError(error) : null }));
      return;
    }
    case 'in-end': jobs.get(message.id)?.child?.stdin?.end(); return;
    case 'in-destroy': jobs.get(message.id)?.child?.stdin?.destroy(); return;
    case 'destroy': jobs.get(message.id)?.child?.[message.s]?.destroy(); return;
    case 'credit': {
      const job = jobs.get(message.id);
      const state = job?.flow?.[message.s];
      if (!state) return;
      state.credit = Math.max(state.credit, Number(message.n) || 0);
      if (state.paused && !state.discard && state.sent - state.credit < WINDOW / 2) { state.paused = false; job.child[message.s]?.resume(); }
      return;
    }
    case 'discard': {
      const job = jobs.get(message.id);
      const state = job?.flow?.[message.s];
      if (!state) return;
      state.discard = true;
      state.paused = false;
      job.child[message.s]?.resume();
      return;
    }
    case 'shutdown': leave(); return;
    default: return;
  }
});
process.on('disconnect', leave);
// IPC が切れずに親だけ消えた場合の保険（子が IPC の端を受け継いで握っているときなど）。pid の再利用は気にしない（2 秒ごとに見るだけ）
if (hostPid > 0) {
  const watch = setInterval(() => { try { process.kill(hostPid, 0); } catch (error) { if (error?.code !== 'EPERM') leave(); } }, 2_000);
  watch.unref();
}
// 1 つの子の中継の失敗で、ほかの子の中継まで巻き込んで落ちない
process.on('uncaughtException', (error) => { try { process.stderr.write(`spawn helper: ${error?.stack ?? error}\n`); } catch { /* 出せない */ } });

send({ t: 'ready', pid: process.pid });
