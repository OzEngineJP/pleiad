import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import { setTimeout } from 'node:timers/promises';

const checkInterval = 15_000;
const waitLimit = 30 * 60_000;
const testProcess = /^(node(?:\.exe)?|playwright(?:-cli)?(?:\.exe)?|vitest(?:\.exe)?)$/i;
const browserProcess = /^(chrome[-_]headless(?:[-_]shell)?|headless_shell)(?:\.exe)?$/i;
// The worker has its own process. A wrapper may only be waiting for this run.
const lockWrapper = /(?:^|[ /\\"])with-lock\.mjs(?=$|[\s"])/i;
const testScript = /(?:^|[ /\\"])(tests[/\\](?:(?:run|e2e)\.mjs|(?:browser|desktop)[/\\][\w.-]+\.[cm]?js)|playwright(?:-core|-cli)?|vitest(?:\.mjs)?|compare-react-perf\.mjs)(?=$|[ /\\"])/i;
const viteBuild = /[/\\]vite[/\\]bin[/\\]vite\.js"?\s+build(?:\s|$)/i;

function heavyProcesses() {
  if (process.platform === 'win32') {
    // Filter in PowerShell so diagnostics never contain unrelated command lines.
    const script = `
      $ErrorActionPreference = 'Stop'
      $detected = foreach ($proc in Get-CimInstance Win32_Process -Property Name,ProcessId,CommandLine) {
        $name = $proc.Name
        $command = $proc.CommandLine
        if ($name -match '${testProcess.source}' -and $command -match '${lockWrapper.source}') { continue }
        if ($name -match '${browserProcess.source}' -or ($name -eq 'chrome.exe' -and $command -match '\\s--headless(?:[=\\s]|$)')) {
          $kind = $name
        } elseif ($name -match '${testProcess.source}' -and $command -match '${testScript.source}') {
          $kind = $Matches[1]
        } elseif ($name -match '${testProcess.source}' -and $command -match '${viteBuild.source}') {
          $kind = 'vite build'
        } else {
          continue
        }
        @{pid = $proc.ProcessId; name = $name; kind = $kind}
      }
      ConvertTo-Json -InputObject @($detected | Where-Object { $_ }) -Compress
    `;
    const processes = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true,
    }));
    return processes.filter(item => item.pid !== process.pid);
  }
  let output;
  try {
    output = execFileSync('ps', ['-eo', 'stat=,pid=,comm=,args='], { encoding: 'utf8' });
  } catch {
    throw new Error('Could not inspect running processes with ps');
  }
  return output.trim().split('\n').flatMap(line => {
    const match = line.match(/^\s*(\S+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) return [];
    const [, state, id, name, command] = match;
    const pid = Number(id);
    if (state.startsWith('Z') || pid === process.pid) return [];
    if (testProcess.test(name) && lockWrapper.test(command)) return [];
    const headless = browserProcess.test(name) || name === 'chrome' && /\s--headless(?:[=\s]|$)/.test(command);
    const kind = headless ? name : testProcess.test(name) && (command.match(testScript)?.[1] || (viteBuild.test(command) ? 'vite build' : null));
    return kind ? [{ pid, name, kind }] : [];
  });
}

function cpuTimes() {
  const times = cpus().map(cpu => cpu.times);
  return {
    idle: times.reduce((sum, time) => sum + time.idle, 0),
    total: times.reduce((sum, time) => sum + Object.values(time).reduce((a, b) => a + b, 0), 0),
  };
}

async function sample() {
  const processes = heavyProcesses();
  const start = cpuTimes();
  await setTimeout(500);
  const end = cpuTimes();
  return {
    at: new Date().toISOString(),
    cpuPercent: Math.round(100 * (1 - (end.idle - start.idle) / (end.total - start.total))),
    processes,
  };
}

export function monitorPerfLoad(record, { busySince } = {}) {
  return {
    async before(run) {
      const start = Date.now();
      for (;;) {
        const current = await sample();
        const now = Date.now();
        if (current.processes.length) busySince ??= start;
        else busySince = undefined;
        const waiting = busySince !== undefined && now - busySince < waitLimit;
        record({
          run, phase: waiting ? 'waiting' : 'before', ...current,
          waitedSeconds: Math.round((now - start) / 1000),
        });
        if (!waiting) return;
        await setTimeout(Math.min(checkInterval, waitLimit - (now - busySince)));
      }
    },
    async after(run) {
      const current = await sample();
      if (!current.processes.length) busySince = undefined;
      record({ run, phase: 'after', ...current });
    },
  };
}
