import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { runHostShell } from '../../core/host-shell.mjs';
import { createWindowsJob } from '../../core/win-job.mjs';
import { systemTool } from '../../core/win-system.mjs';

export const name = 'win-shell-job-kill';
export const title = 'Windows のシェルの停止・時間切れ: Git Bash の切れた親子関係の先まで残さない';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bashPath = () => [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']
  .filter(Boolean).find((file) => fs.existsSync(file));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function sleepProcesses() {
  const script = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; '
    + 'Get-CimInstance Win32_Process -Filter "Name=\'sleep.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = spawnSync(systemTool('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (result.error || result.status !== 0) return [];
  try {
    const rows = JSON.parse(String(result.stdout).trim() || '[]');
    return Array.isArray(rows) ? rows : [rows];
  } catch { return []; }
}

function findSleepPids(marker) {
  const wanted = String(marker);
  return sleepProcesses()
    .filter((row) => String(row.CommandLine ?? '').split(/\s+/).some((token) => token === wanted))
    .map((row) => Number(row.ProcessId)).filter((pid) => Number.isInteger(pid) && pid > 0);
}

function stopPids(pids) {
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* 既に終わっている */ } }
}

async function probeShell({ command, mode, bash, cwd }) {
  const ac = new AbortController();
  const waitMs = mode === 'stop' ? 1800 : 1500;
  const running = runHostShell({
    command, cwd, timeoutMs: mode === 'timeout' ? waitMs : 20_000, signal: ac.signal,
    env: { ...process.env, PLEIAD_SHELL: bash },
  });
  if (mode === 'stop') {
    await sleep(waitMs);
    ac.abort();
  }
  const result = await running;
  await sleep(700);
  return result;
}

export default async function (t) {
  if (process.platform !== 'win32') { t.skip('Windows 専用'); return; }
  const bash = bashPath();
  if (!bash) { t.skip('Git Bash が無い'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-win-shell-job-'));
  const shapes = [
    ['plain', (marker) => `sleep ${marker}`],
    ['after-command', (marker) => `true; sleep ${marker}; echo x`],
    ['pipeline', (marker) => `sleep ${marker} | cat; echo x`],
    ['substitution', (marker) => `X=$(sleep ${marker}); echo x`],
    ['redirect', (marker) => `cd /c; sleep ${marker} 2>/dev/null; echo x`],
  ];
  try {
    let caseNo = 0;
    for (const [label, makeCommand] of shapes) {
      caseNo++;
      const stopMarker = `60.${process.pid}${caseNo}1`;
      const timeoutMarker = `60.${process.pid}${caseNo}2`;
      const probe = async (mode, marker) => {
        const result = await probeShell({ command: makeCommand(marker), mode, bash, cwd: dir });
        const left = findSleepPids(marker);
        stopPids(left);
        return { result, left };
      };
      const [stopped, timedOut] = await Promise.all([
        probe('stop', stopMarker),
        probe('timeout', timeoutMarker),
      ]);
      t.ok(`Git Bash (${label}): 停止で sleep が残らない`, stopped.left.length === 0, JSON.stringify({ left: stopped.left, result: stopped.result }));
      t.ok(`Git Bash (${label}): 時間切れで sleep が残らない`, timedOut.left.length === 0, JSON.stringify({ left: timedOut.left, result: timedOut.result }));
    }

    // 普通に終わったシェルが残した裏プロセスは、Job を閉じても止めない（今までの動作）
    const normalMarker = `60.${process.pid}99`;
    const normal = await runHostShell({
      command: `sleep ${normalMarker} </dev/null >/dev/null 2>&1 & echo x`,
      cwd: dir, timeoutMs: 10_000,
      env: { ...process.env, PLEIAD_SHELL: bash },
    });
    await sleep(700);
    const normalLeft = findSleepPids(normalMarker);
    stopPids(normalLeft);
    t.ok('普通に終わったシェルが残した裏プロセスは止めない', normal.exitCode === 0 && normalLeft.length > 0, JSON.stringify({ exitCode: normal.exitCode, left: normalLeft }));

    const parentScript = path.join(dir, 'parent.cjs');
    fs.writeFileSync(parentScript, [
      'const fs = require("node:fs");',
      'const { spawn } = require("node:child_process");',
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });',
      'fs.writeFileSync(process.argv[2], `${process.pid} ${child.pid}`);',
      'setInterval(() => {}, 1000);',
      '',
    ].join('\n'));
    const shellPath = (file) => `"${file.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
    const probeNode = async (mode, suffix) => {
      const pidFile = path.join(dir, `node-${suffix}.pid`);
      const command = `true; ${shellPath(process.execPath)} ${shellPath(parentScript)} ${shellPath(pidFile)} | cat; echo x`;
      const result = await probeShell({ command, mode, bash, cwd: dir });
      let pids = [];
      if (fs.existsSync(pidFile)) pids = fs.readFileSync(pidFile, 'utf8').trim().split(/\s+/).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0);
      const left = pids.filter(alive);
      stopPids(left);
      return { result, left, pids };
    };
    const [nodeStopped, nodeTimedOut] = await Promise.all([probeNode('stop', 'stop'), probeNode('timeout', 'timeout')]);
    t.ok('Git Bash から起きた node とその子も、停止で残らない', nodeStopped.pids.length === 2 && nodeStopped.left.length === 0, JSON.stringify(nodeStopped));
    t.ok('Git Bash から起きた node とその子も、時間切れで残らない', nodeTimedOut.pids.length === 2 && nodeTimedOut.left.length === 0, JSON.stringify(nodeTimedOut));
    t.ok('koffi を読めなければ Job を使わず戻せる', createWindowsJob({ load: () => { throw new Error('no koffi'); } }) === null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
