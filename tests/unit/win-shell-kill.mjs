import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runHostShell } from '../../core/host-shell.mjs';
import { run } from '../../core/process.mjs';
import { createWinProcesses, killShellTree, msysPsFor, parseMsysPs } from '../../core/win-shell-kill.mjs';
import { systemTool } from '../../core/win-system.mjs';

export const name = 'win-shell-kill';
export const title = 'Windows のシェルの停止・時間切れ: Git Bash の切れた親子関係の先まで残さない';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bashPath = () => [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']
  .filter(Boolean).find((file) => fs.existsSync(file));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function sleepProcesses() {
  const script = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; '
    + 'Get-CimInstance Win32_Process -Filter "Name=\'sleep.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = spawnSync(systemTool('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  if (result.error || result.status !== 0) throw new Error(`sleep の一覧を取れない: ${result.error?.message ?? result.stderr}`);
  const rows = JSON.parse(String(result.stdout).trim() || '[]');
  return Array.isArray(rows) ? rows : [rows];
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

const readPids = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\s+/).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0) : []);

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

// 一覧と相手を開く口を作り物にして、何を落として何を残すかを確かめる（どの OS でも走る）
async function selection(t) {
  const created = { 800: 1, 900: 2, 1000: 3, 2000: 100, 2100: 101, 2200: 103, 2300: 104, 2400: 120, 3000: 50, 4000: 200, 5000: 10 };
  const table = [[800, 4], [900, 800], [1000, 900], [2000, 1000], [2100, 2000], [2200, 999], [2300, 2200], [3000, 2000], [4000, 1], [5000, 1]]
    .map(([pid, ppid]) => ({ pid, ppid }));
  const rows = [[10, 1, 10, 2100], [12, 1, 10, 2200], [13, 1, 10, 5000], [14, 1, 10, 800], [20, 1, 20, 4000]]
    .map(([pid, ppid, pgid, winpid]) => ({ pid, ppid, pgid, winpid }));
  const killed = [];
  const events = [];
  const gone = new Set();   // 自然に終わった pid（開いたハンドルは残っている）
  let opened = 0, closed = 0, lists = 0;
  const api = {
    // 2 回目の一覧には、落とす直前に起きた子が増えている
    list: () => (++lists === 1 ? table : [...table, { pid: 2400, ppid: 2100 }]),
    open: (pid) => {
      events.push(`open ${pid}`);
      if (created[pid] === undefined) return null;
      opened++;
      return {
        createdAt: BigInt(created[pid]), exited: () => gone.has(pid),
        kill: () => { if (gone.has(pid)) return false; killed.push(pid); return true; }, close: () => { closed++; },
      };
    },
  };
  const self = { pid: 1000, ppid: 900 };
  const readPs = async () => { events.push('ps'); return rows; };
  // 根（2000）を起こしたと分かった時刻は、根の作成時刻（100）以後
  const stop = (extra = {}) => {
    killed.length = 0; events.length = 0; gone.clear(); lists = 0;
    return killShellTree({ rootPid: 2000, spawnedAt: 100n, readPs, api, self, ...extra });
  };
  const all = '2000,2100,2200,2300,2400';
  const ok = await stop();
  t.ok('根・子・親が先に終わった MSYS の処理・その子・落とす直前に起きた子を、親から先に落とす', ok === 'killed' && killed.join() === all, `${ok} ${killed.join()}`);
  t.ok('親より古いもの・根より古いもの・無関係なグループ・自分と祖先は残し、開いたものは全部閉じる', opened === closed && ![3000, 4000, 5000, 800, 900, 1000].some((pid) => killed.includes(pid)), JSON.stringify({ opened, closed, killed }));
  t.ok('根は、MSYS の一覧を読むより先に開く', events[0] === 'open 2000' && events[1] === 'ps', events.slice(0, 3).join());
  const reused = await stop({ spawnedAt: 99n });
  t.ok('根の作成時刻が起こした時刻より後（PID の使い回し）なら、誰も落とさない', reused === 'gone' && killed.length === 0 && opened === closed, `${reused} ${killed.join()}`);
  const missing = await stop({ rootPid: 7777 });
  t.ok('根がもう無ければ、誰も落とさない', missing === 'gone' && killed.length === 0, `${missing} ${killed.join()}`);
  const unread = await stop({ readPs: async () => null });
  t.ok('MSYS の一覧が読めなければ、何も落とさず taskkill に戻す', unread === 'unavailable' && killed.length === 0 && opened === closed, `${unread} ${killed.join()}`);
  const noKoffi = await stop({ api: null });
  t.ok('koffi が使えなければ taskkill に戻す', noKoffi === 'unavailable', noKoffi);
  const exitedMidway = await stop({ readPs: async () => { gone.add(2000); return rows; } });
  t.ok('途中で根が自然に終わっても、子はたどって落とし、taskkill には戻さない', exitedMidway === 'gone' && killed.join() === '2100,2200,2300,2400', `${exitedMidway} ${killed.join()}`);
  const exitedUnread = await stop({ readPs: async () => { gone.add(2000); return null; } });
  t.ok('根が終わっていれば、一覧が読めなくても taskkill に戻さない', exitedUnread === 'gone' && killed.length === 0, exitedUnread);
  t.ok('koffi が読めなければ口は作らない', createWinProcesses({ load: () => { throw new Error('no koffi'); }, platform: 'win32', arch: 'x64' }) === null);
  const parsed = parseMsysPs('      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n    23555       1   23553      74840  ?        197609 11:00:00 /usr/bin/sleep\nS   23556   23553   23553      74841  ?        197609 11:00:00 /usr/bin/cat\n');
  t.ok('ps の出力（行頭の状態の文字あり・なし）を読み、違う出力は読めなかったことにする',
    parsed?.length === 2 && parsed[1].pid === 23556 && parsed[1].winpid === 74841 && parseMsysPs('bad output') === null, JSON.stringify(parsed));
  const exists = (file) => /^C:[\\/]Git[\\/]usr[\\/]bin[\\/](ps\.exe|msys-2\.0\.dll)$/.test(file);
  t.ok('Git Bash だけが MSYS の一覧を読む（PowerShell・cmd は読まない）',
    msysPsFor('C:/Git/bin/bash.exe', { exists }) !== null && msysPsFor('C:/Git/usr/bin/bash.exe', { exists }) !== null
    && msysPsFor('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', { exists }) === null && msysPsFor('C:/Windows/System32/cmd.exe', { exists }) === null);
}

export default async function (t) {
  await selection(t);
  if (process.platform !== 'win32') { t.skip('以降は Windows 専用'); return; }
  const bash = bashPath();
  if (!bash) { t.skip('Git Bash が無い'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-win-shell-kill-'));
  const markers = [];   // 失敗したときも、起こした sleep は必ず片付ける
  const pidFiles = [];
  let marks = 0;
  const marker = (seconds = 60) => { const m = `${seconds}.${process.pid}${String(++marks).padStart(3, '0')}`; markers.push(m); return m; };
  const shellPath = (file) => `"${file.replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
  // 子孫まで作る node（自分の pid と子の pid を書いて、しばらく残る）
  const parentScript = path.join(dir, 'parent.cjs');
  fs.writeFileSync(parentScript, [
    'const fs = require("node:fs");',
    'const { spawn } = require("node:child_process");',
    'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });',
    'fs.writeFileSync(process.argv[2], `${process.pid} ${child.pid}`);',
    'setTimeout(() => {}, 60000);',
    '',
  ].join('\n'));
  const pidFile = (label) => { const file = path.join(dir, `${label}.pid`); pidFiles.push(file); return file; };
  const shapes = [
    ['plain', (m) => `sleep ${m}`],
    ['after-command', (m) => `true; sleep ${m}; echo x`],
    ['pipeline', (m) => `sleep ${m} | cat; echo x`],
    ['substitution', (m) => `X=$(sleep ${m}); echo x`],
    ['redirect', (m) => `cd /c; sleep ${m} 2>/dev/null; echo x`],
    ['nested', (m) => `true; (true; "$BASH" -c 'true; sleep ${m} | cat; echo y'); echo x`],
    // 裏に起こして親が先に終わった形（Git Bash の親子関係も切れる。プロセスグループで辿る）
    ['orphan', (m) => `(sleep ${m} </dev/null >/dev/null 2>&1 &); sleep ${m}; echo x`],
  ];
  try {
    // 停止・時間切れの対象ではない、別のシェル。最後まで残っていなければならない
    // （試験の全体が重い PC で数分かかっても、自然には終わらない長さにする）
    const bystanderMarker = marker(900);
    const bystanderStop = new AbortController();
    const bystander = runHostShell({
      command: `true; sleep ${bystanderMarker} | cat; echo x`, cwd: dir, timeoutMs: 900_000, signal: bystanderStop.signal,
      env: { ...process.env, PLEIAD_SHELL: bash },
    });

    for (const [label, makeCommand] of shapes) {
      const probe = async (mode) => {
        const m = marker();
        const result = await probeShell({ command: makeCommand(m), mode, bash, cwd: dir });
        const left = findSleepPids(m);
        stopPids(left);
        return { result, left };
      };
      const [stopped, timedOut] = await Promise.all([probe('stop'), probe('timeout')]);
      t.ok(`Git Bash (${label}): 停止で sleep が残らない`, stopped.left.length === 0, JSON.stringify({ left: stopped.left, result: stopped.result }));
      t.ok(`Git Bash (${label}): 時間切れで sleep が残らない`, timedOut.left.length === 0, JSON.stringify({ left: timedOut.left, result: timedOut.result }));
    }

    const probeNode = async (mode) => {
      const file = pidFile(`node-${mode}`);
      const command = `true; ${shellPath(process.execPath)} ${shellPath(parentScript)} ${shellPath(file)} | cat; echo x`;
      const result = await probeShell({ command, mode, bash, cwd: dir });
      const pids = readPids(file);
      const left = pids.filter(alive);
      stopPids(left);
      return { result, left, pids };
    };
    const [nodeStopped, nodeTimedOut] = await Promise.all([probeNode('stop'), probeNode('timeout')]);
    t.ok('Git Bash から起きた node とその子も、停止で残らない', nodeStopped.pids.length === 2 && nodeStopped.left.length === 0, JSON.stringify(nodeStopped));
    t.ok('Git Bash から起きた node とその子も、時間切れで残らない', nodeTimedOut.pids.length === 2 && nodeTimedOut.left.length === 0, JSON.stringify(nodeTimedOut));

    t.ok('停止していない別のシェルの処理は止めない', findSleepPids(bystanderMarker).length === 1);
    bystanderStop.abort();
    await bystander;

    // taskkill に戻すかどうかを、起こした子で確かめる（子は 8 秒で自然に終わる。それより早く返れば taskkill が走った）
    const viaRun = async (createdAt, readPs) => {
      const seen = { spawnedAt: null, killed: 0 };
      const api = {
        list: async () => [],
        open: () => ({ createdAt, exited: () => false, kill: () => { seen.killed++; return true; }, close: () => {} }),
      };
      const result = await run(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], {
        killTree: true, timeoutMs: 800,
        treeKill: { now: () => 100n, kill: (rootPid, spawnedAt) => { seen.spawnedAt = spawnedAt; return killShellTree({ rootPid, spawnedAt, readPs, api }); } },
      });
      return { ...seen, spawnedAt: String(seen.spawnedAt), durationMs: result.durationMs };
    };
    const [otherProcess, unreadable] = await Promise.all([viaRun(101n, async () => []), viaRun(100n, async () => null)]);
    t.ok('根が別のプロセスなら、taskkill にも戻さない', otherProcess.spawnedAt === '100' && otherProcess.killed === 0 && otherProcess.durationMs > 6000, JSON.stringify(otherProcess));
    t.ok('一覧が読めなければ、今までどおり taskkill に戻す', unreadable.killed === 0 && unreadable.durationMs < 6000, JSON.stringify(unreadable));

    const fallbackMarker = marker();
    const fallbackStop = new AbortController();
    const falling = run(bash, ['-c', `sleep ${fallbackMarker}`], {
      killTree: true, treeKill: { now: () => null, kill: async () => 'unavailable' }, signal: fallbackStop.signal, killedCloseGraceMs: 500, timeoutMs: 60_000,
    });
    let spawned = [];
    for (let i = 0; i < 20 && !spawned.length; i++) { await sleep(200); spawned = findSleepPids(fallbackMarker); }
    fallbackStop.abort();
    const fallback = await falling;
    await sleep(700);
    const fallbackLeft = findSleepPids(fallbackMarker);
    t.ok('辿る停止が使えなければ、今までの taskkill で sleep まで止まる', spawned.length === 1 && fallback.stopped && fallbackLeft.length === 0,
      JSON.stringify({ spawned, left: fallbackLeft, result: fallback }));

    // 普通に終わったシェルが残した裏プロセスは止めない。起こしたホストの node が終わった後も残る
    const hostScript = path.join(dir, 'host.mjs');
    fs.writeFileSync(hostScript, [
      `import { runHostShell } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'core/host-shell.mjs')).href)};`,
      'import fs from "node:fs";',
      'const [command, cwd, shell, resultFile] = process.argv.slice(2);',
      'const env = { ...process.env, PLEIAD_SHELL: shell };',
      // 起動専用プロセスが起きてから走らせる（最初の 1 回は、起きる前なので呼び出し元で起こす）
      'await runHostShell({ command: "exit 0", cwd, timeoutMs: 10000, env });',
      'await new Promise((resolve) => setTimeout(resolve, 1500));',
      'const result = await runHostShell({ command, cwd, timeoutMs: 30000, env });',
      'fs.writeFileSync(resultFile, JSON.stringify({ exitCode: result.exitCode }));',
      'process.exit(0);',
      '',
    ].join('\n'));
    for (const [label, workers] of [['既定', undefined], ['PLEIAD_SPAWN_WORKERS=0', '0']]) {
      const m = marker();
      const file = pidFile(`bg-${workers ?? 'default'}`);
      const resultFile = path.join(dir, `bg-${workers ?? 'default'}.json`);
      const command = `sleep ${m} </dev/null >/dev/null 2>&1 & `
        + `${shellPath(process.execPath)} ${shellPath(parentScript)} ${shellPath(file)} </dev/null >/dev/null 2>&1 & sleep 1.5; echo x`;
      const env = { ...process.env };
      delete env.PLEIAD_SPAWN_WORKERS;
      if (workers !== undefined) env.PLEIAD_SPAWN_WORKERS = workers;
      const host = spawnSync(process.execPath, [hostScript, command, dir, bash, resultFile], { env, stdio: 'ignore', windowsHide: true, timeout: 40_000 });
      await sleep(1500);
      const result = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : null;
      const sleeps = findSleepPids(m);
      const nodes = readPids(file);
      const left = nodes.filter(alive);
      stopPids([...sleeps, ...left]);
      t.ok(`ホストの終了後も、裏に残した sleep と node は残る（${label}）`,
        host.status === 0 && result?.exitCode === 0 && sleeps.length === 1 && nodes.length === 2 && left.length === 2,
        JSON.stringify({ status: host.status, result, sleeps, nodes, left }));
    }
  } finally {
    for (const file of pidFiles) stopPids(readPids(file).filter(alive));
    for (const m of markers) stopPids(findSleepPids(m));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
