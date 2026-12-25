// Windows の Git Bash のコマンドを、子のプロセスごと止める（docs/specs/host.md）。
//
// taskkill /T は Windows の親子関係しか辿れない。Git Bash（MSYS2）は中間の親が先に終わる起こし方をするので、そこで切れる。
// 止める直前に Windows の一覧と MSYS の一覧（ps.exe）の両方を取り、根から両方の親子関係・プロセスグループを辿って落とす。
// Job Object は使わない（子を Job に入れると、ホストの終了で裏に残したプロセスまで消え、CREATE_BREAKAWAY_FROM_JOB の起動も失敗する）。
//
// 無関係なプロセスを落とさないための決まり:
//   - 根は停止の最初に開く。起きたと分かった時刻より後に作られていれば、PID が使い回された別のプロセスなので何もしない
//   - 見つけた相手はハンドルを開いて、落とし終わるまで閉じない（その間、pid は使い回されない）
//   - Windows の「子」は、親より後に作られたものだけ（親の pid が使い回された、前の持ち主の子を混ぜない）
//   - MSYS の表から辿った相手は、根のシェルより後に作られたものだけ
//   - このプロセス・その親と祖先は落とさない
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { run } from './process.mjs';
import { ancestorsOf } from './process-tree.mjs';

const require = createRequire(import.meta.url);

/** MSYS の一覧の読み取りを諦めるまで */
const PS_TIMEOUT_MS = 2000;
/** 停止の全体を諦めて taskkill に戻すまで */
const KILL_TIMEOUT_MS = 3000;
/** 落とした後に起きていた相手を拾い直す回数の上限（新しい相手が無くなれば、そこで終える） */
const MAX_ROUNDS = 3;

/** Git Bash（MSYS2）のシェルなら、同じ配布の ps.exe。PowerShell・cmd など MSYS でないシェルは null */
export function msysPsFor(shellFile, { exists = fs.existsSync } = {}) {
  if (typeof shellFile !== 'string' || !path.win32.isAbsolute(shellFile)) return null;
  const dir = path.win32.dirname(shellFile);
  // Git/bin/bash.exe（入れ物）と Git/usr/bin/bash.exe の両方から、usr/bin の ps.exe に着く
  for (const bin of [dir, path.win32.join(dir, '..', 'usr', 'bin')]) {
    const ps = path.win32.join(bin, 'ps.exe');
    if (exists(path.win32.join(bin, 'msys-2.0.dll')) && exists(ps)) return ps;
  }
  return null;
}

/** `ps -a -l` の出力 → [{ pid, ppid, pgid, winpid }]。見出しが違えば null（読めたことにしない） */
export function parseMsysPs(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (!/\bPID\s+PPID\s+PGID\s+WINPID\b/.test(lines[0] ?? '')) return null;
  const rows = [];
  for (const line of lines.slice(1)) {
    // 行頭には状態の 1 文字（S・I など）が付くことがある
    const m = /^\s*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), winpid: Number(m[4]) });
  }
  return rows;
}

async function readMsysPs(ps) {
  const result = await run(ps, ['-a', '-l'], {
    timeoutMs: PS_TIMEOUT_MS, maxOutputChars: 1024 * 1024, priority: true, exitCloseGraceMs: 200, killedCloseGraceMs: 200,
  });
  return result.exitCode === 0 ? parseMsysPs(result.stdout) : null;
}

/**
 * Windows の一覧と、相手を開く口（koffi）。使えなければ null。
 *   now()      今の時刻（createdAt と同じ時計。FILETIME）
 *   list()     Promise<[{ pid, ppid }]>。読めなければ null
 *   open(pid)  { createdAt, exited(), kill(), close() }。開けなければ null
 */
export function createWinProcesses({ load = () => require('koffi'), platform = process.platform, arch = process.arch } = {}) {
  // PROCESSENTRY32W の並びは 64 ビットのもの
  if (platform !== 'win32' || !['x64', 'arm64'].includes(arch)) return null;
  try {
    const k32 = load().load('kernel32.dll');
    const CreateToolhelp32Snapshot = k32.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32 flags, uint32 pid)');
    const Process32FirstW = k32.func('int __stdcall Process32FirstW(intptr_t snapshot, void* entry)');
    const Process32NextW = k32.func('int __stdcall Process32NextW(intptr_t snapshot, void* entry)');
    const OpenProcess = k32.func('intptr_t __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
    const GetProcessTimes = k32.func('int __stdcall GetProcessTimes(intptr_t process, void* creation, void* exit, void* kernel, void* user)');
    const TerminateProcess = k32.func('int __stdcall TerminateProcess(intptr_t process, uint32 code)');
    const CloseHandle = k32.func('int __stdcall CloseHandle(intptr_t handle)');
    const GetExitCodeProcess = k32.func('int __stdcall GetExitCodeProcess(intptr_t process, void* code)');
    const GetSystemTimePreciseAsFileTime = k32.func('void __stdcall GetSystemTimePreciseAsFileTime(void* time)');
    const PROCESS_TERMINATE = 0x1, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TH32CS_SNAPPROCESS = 0x2;
    const STILL_ACTIVE = 259;
    const ENTRY_SIZE = 568;
    // 写しを作る呼び出しだけは 30ms ほど掛かる（プロセス 1000 個の PC）ので、主スレッドの外で呼ぶ
    const takeSnapshot = () => new Promise((resolve, reject) => {
      CreateToolhelp32Snapshot.async(TH32CS_SNAPPROCESS, 0, (error, handle) => (error ? reject(error) : resolve(handle)));
    });
    return {
      now() {
        const time = Buffer.alloc(8);
        GetSystemTimePreciseAsFileTime(time);
        return time.readBigUInt64LE(0);
      },
      async list() {
        const snapshot = await takeSnapshot();
        if (Number(snapshot) === -1) return null;
        try {
          const entry = Buffer.alloc(ENTRY_SIZE);
          entry.writeUInt32LE(ENTRY_SIZE, 0);
          const rows = [];
          for (let ok = Process32FirstW(snapshot, entry); ok; ok = Process32NextW(snapshot, entry)) {
            rows.push({ pid: entry.readUInt32LE(8), ppid: entry.readUInt32LE(32) });
          }
          return rows.length ? rows : null;
        } finally { CloseHandle(snapshot); }
      },
      open(pid) {
        const handle = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if (!handle) return null;
        const times = [0, 1, 2, 3].map(() => Buffer.alloc(8));
        if (!GetProcessTimes(handle, ...times)) { CloseHandle(handle); return null; }
        return {
          createdAt: times[0].readBigUInt64LE(0),
          exited: () => {
            const code = Buffer.alloc(4);
            return Boolean(GetExitCodeProcess(handle, code)) && code.readUInt32LE(0) !== STILL_ACTIVE;
          },
          kill: () => Boolean(TerminateProcess(handle, 1)),
          close: () => { CloseHandle(handle); },
        };
      },
    };
  } catch { return null; }
}

let cached;
const winProcesses = () => (cached === undefined ? (cached = createWinProcesses()) : cached);

/**
 * rootPid と、そこから辿れるプロセスを落とす。返り値:
 *   'killed'       根を落とした
 *   'gone'         根はもう居ない（終わった・PID が別のプロセスに使い回された）。呼び出し側は taskkill にも戻さない
 *   'unavailable'  一覧が読めない・koffi が使えないなどで、根を落とせていない。呼び出し側は taskkill に戻す
 * spawnedAt は根が起きたと分かった時刻（api.now() の時計）。根は、相手を集め終わるまで落とさない。
 */
export async function killShellTree({ rootPid, spawnedAt = null, readPs, api = winProcesses(), self = { pid: process.pid, ppid: process.ppid } }) {
  if (!api) return 'unavailable';
  if (!Number.isInteger(rootPid) || rootPid <= 4 || rootPid === self.pid || rootPid === self.ppid) return 'gone';
  // 根は最初の await の前に開き、終わりまで持つ。一覧を待つ間にシェルが終わっても、PID は別のプロセスに使い回されない
  const root = api.open(rootPid);
  if (!root) return 'gone';
  // 起きたと分かった時刻より後に作られたものは、もう使い回された後の別のプロセス
  if (spawnedAt !== null && root.createdAt > spawnedAt) { root.close(); return 'gone'; }
  const held = new Map([[rootPid, root]]);  // pid → 開いたプロセス（victim）
  const msysPids = new Set();  // 相手の MSYS の pid（落とした後の回でも、子とグループを辿る）
  let spared = new Set();
  let rootKilled = false;
  const outcome = () => (rootKilled ? 'killed' : root.exited() ? 'gone' : 'unavailable');
  // pid の相手を開いて、after 以降に作られていれば victim に足す
  const take = (pid, after) => {
    if (!Number.isInteger(pid) || pid <= 4 || held.has(pid) || spared.has(pid)) return;
    const proc = api.open(pid);
    if (!proc) return;
    if (proc.createdAt < after) { proc.close(); return; }
    held.set(pid, proc);
  };
  try {
    let dealt = 0;  // 落とす番が済んだ数
    for (let round = 0; round < MAX_ROUNDS; round++) {
      // MSYS の表を先に読み、後から取る Windows の一覧と作成時刻で確かめる
      const msys = await readPs();
      if (!msys && round === 0) return outcome();
      const table = await api.list();
      if (!table) return outcome();
      spared = new Set([self.pid, self.ppid, ...ancestorsOf(table, self.pid)]);
      if (spared.has(rootPid)) return 'gone';
      const children = new Map();
      for (const p of table) if (!children.has(p.ppid)) children.set(p.ppid, [p.pid]); else children.get(p.ppid).push(p.pid);
      // Map は挿入順に回り、回している途中で足した分も回る（親が子より先に並ぶ）。新しい相手が出なくなるまで
      for (let size = -1; size !== held.size + msysPids.size;) {
        size = held.size + msysPids.size;
        for (const [pid, proc] of held) {
          for (const child of children.get(pid) ?? []) take(child, proc.createdAt);
        }
        for (const row of msys ?? []) {
          if (held.has(row.winpid)) msysPids.add(row.pid);
          // ppid が 1 は、親が先に終わって init に付け替わった印。そのときもプロセスグループは残る
          else if ((row.ppid > 1 && msysPids.has(row.ppid)) || msysPids.has(row.pgid)) take(row.winpid, root.createdAt);
        }
      }
      const found = [...held.values()].slice(dealt);
      if (!found.length) break;
      dealt = held.size;
      // 親から先に落とす（落とす途中で、次の子を起こさせない）
      for (const proc of found) {
        const killed = proc.kill();
        if (proc === root) rootKilled = killed;
      }
    }
    return outcome();
  } finally {
    for (const proc of held.values()) proc.close();
  }
}

/**
 * このシェルの止め方（run() の treeKill）。MSYS のシェルでなければ null（呼び出し側は taskkill）。
 *   now()                 子が起きたと分かった時刻に使う、今の時刻（プロセスの作成時刻と同じ時計）。koffi が使えなければ null
 *   kill(pid, spawnedAt)  Promise<'killed' | 'gone' | 'unavailable'>（killShellTree の返り値）
 */
export function shellTreeKill(shellFile, { platform = process.platform } = {}) {
  if (platform !== 'win32') return null;
  const ps = msysPsFor(shellFile);
  if (!ps) return null;
  return {
    now: () => winProcesses()?.now() ?? null,
    async kill(rootPid, spawnedAt) {
      let timer;
      const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('unavailable'), KILL_TIMEOUT_MS); });
      try {
        return await Promise.race([killShellTree({ rootPid, spawnedAt, readPs: () => readMsysPs(ps) }), deadline]);
      } catch { return 'unavailable'; } finally { clearTimeout(timer); }
    },
  };
}
