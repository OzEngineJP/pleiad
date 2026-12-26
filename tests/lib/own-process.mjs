// 試験が起こしたプロセスを、後から pid で止める。
//
// 終わったプロセスの pid は、OS がほかのプロセスへ使い回す。「生きているか」だけを見て止めると、同時に走っている別の suite の worker などを落とす。
// 止めるのは、自分の物だと分かっていた時刻より前に作られたプロセスだけ: その時刻から今まで生き続けているので、間に別のプロセスは入れない。
// 作られた時刻を読めなければ止めない。ChildProcess を持っているなら、ここではなく child.kill() を使う（終わった子には何もしない）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createWinProcesses } from "../../core/win-shell-kill.mjs";

/** 作られた時刻と、覚えた時刻の時計の差。Windows は時計の刻み（約 16ms）、ほかは ps の時刻が秒まで */
const CLOCK_SLACK_MS = process.platform === "win32" ? 50 : 1000;
/** FILETIME（1601 年からの 100ns）と epoch ms の差 */
const FILETIME_EPOCH_MS = 11_644_473_600_000;

const known = new Map();   // pid -> 自分の物だと分かっていた時刻
let windows;

/** pid が、今（または at に）自分の起こしたプロセスの物だと覚える。pid をそのまま返す */
export function ownPid(pid, at = Date.now()) {
  if (Number.isInteger(pid) && pid > 1) known.set(pid, at);
  return pid;
}

/** 起こしたプロセスが pid を書いたファイルを読んで覚える。後で読んでも、書かれた時刻で見分ける。まだ無ければ空 */
export function ownPidsIn(file) {
  try {
    const at = fs.statSync(file).mtimeMs;
    return (fs.readFileSync(file, "utf8").match(/\d+/g) ?? []).map((pid) => ownPid(Number(pid), at));
  } catch { return []; }
}

/** 今その pid を持つプロセスを開く。{ createdAt(ms), exited(), kill(signal), close() }。居ない・読めなければ null */
function openProcess(pid) {
  if (process.platform === "win32") {
    windows ??= createWinProcesses() ?? { open: () => null };
    // 開いている間は pid が使い回されないので、確かめた相手をそのまま止められる
    const handle = windows.open(pid);
    return handle && { ...handle, createdAt: Number(handle.createdAt / 10_000n) - FILETIME_EPOCH_MS };
  }
  try { process.kill(pid, 0); } catch { return null; }
  const found = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  const createdAt = Date.parse(found.stdout?.trim());
  return Number.isNaN(createdAt) ? null : { createdAt, exited: () => false, close: () => {},
    kill: (signal) => { try { return process.kill(pid, signal); } catch { return false; } } };
}

function withOwn(pid, act) {
  const found = known.has(pid) ? openProcess(pid) : null;
  if (!found) return false;
  try { return found.createdAt <= known.get(pid) + CLOCK_SLACK_MS && !found.exited() && act(found); }
  finally { found.close(); }
}

/** 覚えたプロセスが、まだ生きているか（pid が別のプロセスの物になっていれば false） */
export const ownAlive = (pid) => withOwn(pid, () => true);

/** 覚えたプロセスがまだ生きていれば止める。止めたら true */
export const stopOwn = (pid, signal = "SIGTERM") => withOwn(pid, (found) => found.kill(signal));
