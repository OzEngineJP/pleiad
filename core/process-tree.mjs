// プロセスの木（一覧・子孫・祖先・木ごと落とす）。どのバックエンドにも属さない中立の部品。
// agy の裏へ回ったコマンドを止める口（core/backends/antigravity-background.mjs）・ACP の CLI（core/backends/acp-client.mjs）・
// OpenCode のサーバー（core/backends/opencode-server.mjs）が使う。
import { run as runProcess } from "./process.mjs";
import { systemTool } from "./win-system.mjs";
import { redactCommandLine } from "./redact.mjs";

/** pid の子孫（自分は含まない）。親より先に子を並べない（幅優先） */
export function descendantsOf(list, pid) {
  const out = [];
  const seen = new Set([pid]);
  for (let i = -1; i < out.length; i++) {
    const parent = i < 0 ? pid : out[i];
    for (const p of list) if (p.ppid === parent && !seen.has(p.pid)) { seen.add(p.pid); out.push(p.pid); }
  }
  return out;
}

const run = async (file, args) => {
  const result = await runProcess(file, args, { windowsHide: true, maxOutputChars: 16 * 1024 * 1024, timeoutMs: 30_000 });
  if (result.startError) throw Object.assign(new Error(result.startError), { code: result.startCode ?? "SPAWN" });
  if (result.exitCode !== 0) throw Object.assign(new Error(`${file} exited ${result.exitCode}`), { code: result.exitCode ?? "EXIT", stderr: result.stderr });
  return result.stdout;
};

/**
 * プロセスの一覧 [{ pid, ppid, command }]。**parent（整数）を渡すと、どの OS でも parent の直下の子だけ**。省くと全部。
 * Windows は Win32_Process を parent で絞り、ほかは ps -A の全部から ppid で絞る。
 * 全部の一覧は、POSIX で子孫を辿って落とす killTree が自分で取る（呼び出し側は parent で絞った一覧を渡して、全部を落とす先に使わない）
 */
export async function listProcesses({ parent, platform = process.platform, exec = run } = {}) {
  if (platform === "win32") {
    const filter = Number.isInteger(parent) ? ` -Filter 'ParentProcessId=${parent}'` : "";
    const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
      + `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process${filter} | Select-Object ProcessId,ParentProcessId,CommandLine)`;
    const raw = JSON.parse(String(await exec(systemTool("powershell"), ["-NoProfile", "-NonInteractive", "-Command", script])).trim() || "[]");
    return (Array.isArray(raw) ? raw : [raw]).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, command: p.CommandLine ?? "" }));
  }
  const out = String(await exec("ps", ["-A", "-o", "pid=,ppid=,args="]));
  const all = out.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line)).filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
  return Number.isInteger(parent) ? all.filter((p) => p.ppid === parent) : all;
}

/** pid のプロセスがまだあるか（権限が無くて触れないものも、あるとみなす） */
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err?.code === "EPERM"; } };

const shellName = (command) => {
  const text = String(command ?? "").trim();
  const token = text.startsWith('"') ? /^"([^"]+)"/.exec(text)?.[1] : /^\S+/.exec(text)?.[0];
  const base = String(token ?? "").split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, "");
  return ["sh", "bash", "zsh", "dash", "fish", "cmd", "powershell", "pwsh"].includes(base);
};

/**
 * rootPid とその子孫にシェルのプロセスが起きているか。失敗・rootPid 不明は null（分からない。無いと断言しない）。
 * POSIX は 1 回の一覧から辿る。Windows は直下の子ごとに Win32_Process を絞って辿る
 */
export async function processTreeHasShell(rootPid, { platform = process.platform, exec = run } = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return null;
  try {
    if (platform !== "win32") {
      const all = await listProcesses({ platform, exec });
      const ids = new Set([rootPid, ...descendantsOf(all, rootPid)]);
      for (const p of all) if (ids.has(p.pid) && shellName(p.command)) return true;
      return false;
    }
    const seen = new Set([rootPid]);
    const queue = [rootPid];
    while (queue.length) {
      const rows = await listProcesses({ parent: queue.shift(), platform, exec });
      for (const p of rows) {
        if (seen.has(p.pid)) continue;
        if (shellName(p.command)) return true;
        seen.add(p.pid);
        queue.push(p.pid);
      }
    }
    return false;
  } catch { return null; }
}

/** from の祖先（自分は含まない）。親が一覧に無いところで止まる */
export function ancestorsOf(list, from) {
  const parentOf = new Map(list.map((p) => [p.pid, p.ppid]));
  const out = [];
  for (let pid = parentOf.get(from); Number.isInteger(pid) && pid > 0 && !out.includes(pid) && out.length < 1024; pid = parentOf.get(pid)) out.push(pid);
  return out;
}

/**
 * pid のプロセスを木ごと落とす。Windows は taskkill /T /F、ほかは子孫を辿って SIGKILL。
 * **落とさないもの**: pid が 1 以下（init・システム）・この process（self.pid）・その親（self.ppid）は、落とさずに例外にする。
 * POSIX は全部の一覧（list を省くと取り直す。parent で絞った一覧では子孫が足りない）から、この process の祖先も例外にする
 * （試験が「シェルの子」とみなした一覧で、init・runner・CI のエージェントまで SIGKILL した。2026-10-14）。
 * taskkill /T は子を落とした後で根を落とす。子が終わると自分も終わるシェル（cmd /c・powershell -Command）は、taskkill が根に届く前に
 * 終わりかけて、「実行中のタスクのインスタンスがありません」「実行しようとした操作はサポートされていません」で失敗が返る。
 * 根が（少し待って）消えれば落ちているので、失敗にしない
 */
export async function killTree(pid, list, { platform = process.platform, exec = run, isAlive = alive, graceMs = 2000, self = { pid: process.pid, ppid: process.ppid } } = {}) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === self.pid || pid === self.ppid) throw new Error(`refusing to kill pid ${pid}`);
  if (platform === "win32") {
    try {
      await exec(systemTool("taskkill"), ["/PID", String(pid), "/T", "/F"]);
    } catch (err) {
      for (const end = Date.now() + graceMs; isAlive(pid);) {
        if (Date.now() >= end) throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    return;
  }
  const all = list ?? await listProcesses({ platform, exec });
  const spared = new Set([self.pid, self.ppid, ...ancestorsOf(all, self.pid)]);
  if (spared.has(pid)) throw new Error(`refusing to kill pid ${pid}`);
  const victims = [pid, ...descendantsOf(all, pid)].filter((target) => target > 1 && !spared.has(target));
  let killed = 0;
  for (const target of victims) { try { process.kill(target, "SIGKILL"); killed++; } catch {} }
  if (!killed) throw new Error(`no process to kill (${pid})`);
}


// ---- 強制終了の直前の診断（issue #203）。上の killTree とは分け、OS の一覧を読むだけ
// 診断の取得が止まるプロセスの強制終了を遅らせないための上限。コマンドの待ちではなく、記録のための読み取りを諦める期限
export const PROCESS_TREE_PROBE_MS = 3000;
// 写しを取り終えた後（強制終了は始まっている）に、読み取りが出力を終えるまで待つ上限。強制終了を遅らせないので、写しの取得の締め切りより長くてよい。
// 取り終えた後の JSON の組み立てが重い PC で、取れた写しを捨てて空の行にしないため
export const PROCESS_TREE_DRAIN_MS = 10_000;
// holder.log は行-oriented なので、木が大きいときは先頭だけにする
export const PROCESS_TREE_LOG_ROWS = 100;

function treeRows(processes, rootPid) {
  const byParent = new Map();
  for (const p of processes) if (!byParent.has(p.ppid)) byParent.set(p.ppid, [p]); else byParent.get(p.ppid).push(p);
  const out = [], queue = [rootPid], seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const row = processes.find(p => p.pid === pid);
    if (row) out.push(row);
    for (const child of byParent.get(pid) ?? []) queue.push(child.pid);
  }
  return out;
}

const CAPTURED_MARK = '__PLEIAD_TREE_CAPTURED__';

/**
 * rootPid とその子孫の写し。失敗しても投げず error に入れる（診断が強制終了を妨げない）。
 * onCaptured は、OS の写しを取り終えたことが分かった時点（JSON の組み立て・親プロセスの終了を待たない）に 1 回呼ぶ。
 * 強制終了はその合図で始められる。POSIX の ps は出力を始めた時点で写しを取り終えている
 */
export async function processTreeSnapshot(rootPid, { platform = process.platform, onCaptured = null } = {}) {
  const at = new Date().toISOString();
  if (!Number.isInteger(rootPid) || rootPid <= 0) return { at, rootPid: rootPid ?? null, processes: [], error: 'no-pid' };
  const abort = new AbortController();
  let deadline = null;
  try {
    let rows, captured = false, seen = '';
    // 締め切りは 2 段: 写しを取り終えるまで PROCESS_TREE_PROBE_MS（強制終了を遅らせる上限）、取り終えた後は出力を終えるまで PROCESS_TREE_DRAIN_MS
    deadline = setTimeout(() => abort.abort(), PROCESS_TREE_PROBE_MS);
    const markCaptured = () => {
      if (captured) return;
      captured = true;
      clearTimeout(deadline);
      deadline = setTimeout(() => abort.abort(), PROCESS_TREE_DRAIN_MS);
      onCaptured?.();
    };
    const captureNotice = (stream, piece) => {
      if (stream !== 'stdout' || captured) return;
      seen += piece;
      if (platform === 'win32' ? seen.includes(CAPTURED_MARK) : seen.trim().length > 0) markCaptured();
    };
    if (platform === 'win32') {
      // 1 回の問い合わせ（必要な列だけ）で一覧を取り、取れた時点で合図を出してから JSON にする。
      // 強制終了は合図で始まるので、JSON の組み立てと powershell の終了を待たない（木ごとに問い合わせる形は、実測で 3 秒を超えた）
      const script = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; '
        + '$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate,KernelModeTime,UserModeTime; '
        + `Write-Output '${CAPTURED_MARK}'; `
        + "$all | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{n='StartedAt';e={$_.CreationDate.ToUniversalTime().ToString('o')}},@{n='CpuMs';e={[int64](($_.KernelModeTime+$_.UserModeTime)/10000)}} | ConvertTo-Json -Compress";
      const result = await runProcess(systemTool('powershell'), ['-NoProfile','-NonInteractive','-Command',script], { signal: abort.signal, maxOutputChars: 1024 * 1024, onOutput: captureNotice });
      markCaptured();
      if (result.exitCode !== 0) throw new Error(result.stderr?.trim() || `exit ${result.exitCode}`);
      const json = result.stdout.replace(CAPTURED_MARK, '').trim() || '[]';
      rows = (Array.isArray(JSON.parse(json)) ? JSON.parse(json) : [JSON.parse(json)]).filter(Boolean)
        .map(p => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), name: String(p.Name ?? ''), startedAt: p.StartedAt ?? null, cpuMs: Number.isFinite(p.CpuMs) ? p.CpuMs : null, commandLine: String(p.CommandLine ?? '') }));
    } else {
      const result = await runProcess('ps', ['-eo','pid=,ppid=,comm=,lstart=,cputime=,args=','-ww'], { signal: abort.signal, maxOutputChars: 1024 * 1024, onOutput: captureNotice });
      markCaptured();
      if (result.exitCode !== 0) throw new Error(result.stderr?.trim() || `exit ${result.exitCode}`);
      rows = result.stdout.split('\n').map(line => {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 10) return null;
        const [pid, ppid, name, wday, month, day, time, year, cpu, ...rest] = parts;
        const started = Date.parse(`${wday} ${month} ${day} ${time} ${year}`);
        const m = String(cpu).match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
        const cpuMs = m ? Math.round(((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3]) * 60 + Number(m[4])) * 1000) : null;
        return { pid: Number(pid), ppid: Number(ppid), name, startedAt: Number.isFinite(started) ? new Date(started).toISOString() : null, cpuMs, commandLine: rest.join(' ') };
      }).filter(Boolean);
    }
    const tree = treeRows(rows, rootPid).map(p => ({ ...p, commandLine: redactCommandLine(p.commandLine ?? '', 300) ?? '' }));
    const cut = tree.length > PROCESS_TREE_LOG_ROWS;
    return { at, rootPid, processes: cut ? tree.slice(0, PROCESS_TREE_LOG_ROWS) : tree, ...(cut ? { truncated: tree.length - PROCESS_TREE_LOG_ROWS } : {}) };
  } catch (error) { return { at, rootPid, processes: [], error: String(error?.message ?? error) }; }
  finally { clearTimeout(deadline); }
}
