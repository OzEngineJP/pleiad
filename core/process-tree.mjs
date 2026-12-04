// プロセスの木の診断用の写し。強制終了の直前に、止める対象が何だったかを holder.log に残すために使う。
// 秘密を含みうるコマンドラインは redactForPeer で伏せて切り詰める。プロセスの起動・終了の仕組みは作らず、OS の一覧を読むだけ。
import { run } from './process.mjs';
import { redactForPeer } from './redact.mjs';
import { systemTool } from './win-system.mjs';

// 診断の取得が止まるプロセスの強制終了を遅らせないための上限。これ自体はコマンドの待ちではなく、記録のための読み取りを諦める期限
export const PROCESS_TREE_PROBE_MS = 3000;
// holder.log は行-oriented なので、木が大きいときは先頭だけにする（通常のエージェントの木は数件）
export const PROCESS_TREE_LOG_ROWS = 100;

const asArray = value => Array.isArray(value) ? value : value ? [value] : [];

function descendants(processes, rootPid) {
  const children = new Map();
  for (const p of processes) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const out = [], queue = [rootPid], seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const row = processes.find(p => p.pid === pid);
    if (row) out.push(row);
    for (const child of children.get(pid) ?? []) queue.push(child.pid);
  }
  return out;
}

const parseCpu = text => {
  const m = String(text ?? '').match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const [, d = '0', h = '0', min, sec] = m;
  return Math.round(((Number(d) * 24 + Number(h)) * 3600 + Number(min) * 60 + Number(sec)) * 1000);
};

function parsePs(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    const [pid, ppid, name, wday, month, day, time, year, cpu, ...rest] = parts;
    const startedAt = Date.parse(`${wday} ${month} ${day} ${time} ${year}`);
    out.push({ pid: Number(pid), ppid: Number(ppid), name,
      startedAt: Number.isFinite(startedAt) ? new Date(startedAt).toISOString() : null,
      cpuMs: parseCpu(cpu), commandLine: rest.join(' ') });
  }
  return out.filter(p => Number.isInteger(p.pid) && Number.isInteger(p.ppid));
}

/**
 * rootPid とその子孫の写しを取る。返り値は JSON 1 行で holder.log に書ける形。
 * 失敗しても投げず error に入れる（診断が強制終了を妨げない）。
 */
export async function processTreeSnapshot(rootPid, { platform = process.platform, runImpl = run } = {}) {
  const at = new Date().toISOString();
  if (!Number.isInteger(rootPid) || rootPid <= 0) return { at, rootPid: rootPid ?? null, processes: [], error: 'no-pid' };
  let result;
  if (platform === 'win32') {
    const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,'
      + '@{n=\'StartedAt\';e={$_.CreationDate.ToUniversalTime().ToString(\'o\')}},'
      + '@{n=\'CpuMs\';e={[int64](($_.KernelModeTime+$_.UserModeTime)/10000)}} | ConvertTo-Json -Compress';
    result = await runImpl(systemTool('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: PROCESS_TREE_PROBE_MS, maxOutputChars: 1024 * 1024 })
      .catch(error => ({ startError: String(error?.message ?? error) }));
    if (!result || result.exitCode !== 0) return { at, rootPid, processes: [], error: result?.startError ?? result?.stderr?.trim() ?? `exit ${result?.exitCode ?? 'unknown'}` };
    let rows = [];
    try { rows = asArray(JSON.parse(result.stdout)); } catch { return { at, rootPid, processes: [], error: 'unreadable' }; }
    const processes = rows.map(p => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), name: String(p.Name ?? ''),
      startedAt: typeof p.StartedAt === 'string' ? p.StartedAt : null, cpuMs: Number.isFinite(p.CpuMs) ? p.CpuMs : null,
      commandLine: String(p.CommandLine ?? '') }));
    return finish(at, rootPid, processes);
  }
  result = await runImpl('ps', ['-eo', 'pid=,ppid=,comm=,lstart=,cputime=,args=', '-ww'], { timeoutMs: PROCESS_TREE_PROBE_MS, maxOutputChars: 1024 * 1024 })
    .catch(error => ({ startError: String(error?.message ?? error) }));
  if (!result || result.exitCode !== 0) return { at, rootPid, processes: [], error: result?.startError ?? result?.stderr?.trim() ?? `exit ${result?.exitCode ?? 'unknown'}` };
  return finish(at, rootPid, parsePs(result.stdout));
}

function finish(at, rootPid, processes) {
  const tree = descendants(processes, rootPid).map(p => ({ ...p, commandLine: redactForPeer(p.commandLine ?? '', 300) ?? '' }));
  const cut = tree.length > PROCESS_TREE_LOG_ROWS;
  return { at, rootPid, processes: cut ? tree.slice(0, PROCESS_TREE_LOG_ROWS) : tree, ...(cut ? { truncated: tree.length - PROCESS_TREE_LOG_ROWS } : {}) };
}
