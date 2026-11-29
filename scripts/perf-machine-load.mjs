import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import { setTimeout } from 'node:timers/promises';

const checkInterval = 15_000;
const waitLimit = 30 * 60_000;
const testProcess = /^(node(?:\.exe)?|playwright(?:-cli)?(?:\.exe)?|vitest(?:\.exe)?)$/i;
const browserProcess = /^(chrome[-_]headless(?:[-_]shell)?|headless_shell)(?:\.exe)?$/i;
const testScript = /(?:^|[ /\\"])(tests[/\\](?:(?:run|e2e)\.mjs|(?:browser|desktop)[/\\][\w.-]+\.[cm]?js)|playwright(?:-core|-cli)?|vitest(?:\.mjs)?|compare-react-perf\.mjs)(?=$|[ /\\"])/i;
const viteBuild = /[/\\]vite[/\\]bin[/\\]vite\.js"?\s+build(?:\s|$)/i;

function processList() {
  if (process.platform === 'win32') {
    const script = "Get-CimInstance Win32_Process | Select-Object Name,ProcessId,CommandLine | ConvertTo-Json -Compress";
    const processes = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    }));
    return processes.map(({ Name, ProcessId, CommandLine }) => [ProcessId, Name, CommandLine ?? '']);
  }
  const output = execFileSync('ps', ['-eo', 'stat=,pid=,comm=,args='], { encoding: 'utf8' });
  return output.trim().split('\n').flatMap(line => {
    const match = line.match(/^\s*(\S+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!match) return [];
    const [, state, pid, name, command] = match;
    return state.startsWith('Z') ? [] : [[Number(pid), name, command]];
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
  const processes = processList().flatMap(([pid, name, command]) => {
    if (pid === process.pid) return [];
    const headless = browserProcess.test(name) || /^chrome(?:\.exe)?$/i.test(name) && /\s--headless(?:[=\s]|$)/.test(command);
    const kind = headless ? name : testProcess.test(name) && (command.match(testScript)?.[1] || (viteBuild.test(command) ? 'vite build' : null));
    // Command lines can contain secrets. Persist only the matched program name.
    return kind ? [{ pid, name, kind }] : [];
  });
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
