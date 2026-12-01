#!/usr/bin/env node
// 重い処理（全部の試験・性能の計測・ビルドなど）を PC 全体で数を絞って流すための鍵。
// 子が何人も同時に試験を流しても PC が極端に重くならないように、tests/run.mjs が全部を流すときに自動で取る（tests/lib/heavy-lock-gate.mjs）。
// 関数（import）と CLI の両方。決まりは、これまで temporary/locks/with-lock.mjs が使っていたものと同じ
// （古い道具と新しい道具が同時に動いても、互いの鍵を正しく見る。tests/unit/heavy-lock.mjs が、古い道具の写しと突き合わせて確かめる）。
//
// 使い方: node scripts/heavy-lock.mjs [--exclusive] [--wait-min 120] [--slots 3] -- <コマンド>
//   - ふつう（共有）: 枠（既定 3 つ）のどれかが空けば走る。全部の試験・Playwright の機能の試験・ビルドなど。
//   - --exclusive（独占）: 枠を全部取ってから走る。性能の計測のように、ほかの重い処理と重ねると結果が狂うもの。
//     コマンドに compare:web・compare-react-perf・migration-perf・cpuprofile を含めば、付けなくても独占になる。
//     独占が待っている間は、新しい共有の処理は始まらない（走っている分が終わるのを待つ）。独占が終わってから 10 分（--cooldown-min）は、
//     共有の待ちがあれば次の独占を始めない（独占が続いて共有が走れなくなるのを防ぐ）。
//   - 持ち主のプロセスが居なくなった鍵は捨てる。待ちが --wait-min（共有 120 分・独占 240 分）を超えたら、記録を残して走らせる。
//   - 取った・外した時刻は history.log に残る（計測の結果に負荷が重なったかを後で照らせるように）。
//   - 起こした子には環境変数 PLEIAD_HEAVY_LOCK_HELD=1 を渡す。tests/run.mjs はこれがあれば鍵を取らない（二重に取って、独占と止まり合わないように）。
//   - --poll-ms N: 待つ間の確かめの間隔（試験用。既定は共有 3000・独占 200）。
//
// 鍵の置き場: 作業場所（worktree）をまたいで 1 つ。`git rev-parse --git-common-dir` から主の作業場所を求め、その temporary/locks。
//   環境変数 PLEIAD_LOCK_DIR があれば、そこ。道具のファイルの位置では決めない（worktree ごとに分かれてしまうため）。
// 枠: <name>.lock（1 つ目）・<name>-2.lock・<name>-3.lock。独占の「欲しい」の印は <name>.exclusive、共有の待ちの名簿は <name>.waiting/<pid>.json。
//   どの枠・印の中にも owner.json（pid・command・cwd・startedAt・exclusive。枠には slot も）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 鍵を持つ道具が子へ渡す印。tests/run.mjs はこれがあれば鍵を取らない */
export const HELD_ENV = 'PLEIAD_HEAVY_LOCK_HELD';
/** 鍵の置き場の上書き */
export const LOCK_DIR_ENV = 'PLEIAD_LOCK_DIR';
/** 枠の数の上書き（既定 3） */
export const SLOTS_ENV = 'PLEIAD_LOCK_SLOTS';
export const DEFAULT_SLOTS = 3;
export const DEFAULT_NAME = 'heavy';
/** 性能の計測のように、ほかの重い処理と重ねると結果が狂うコマンド。独占として扱う（取るときも、ほかの持ち主を見るときも） */
export const PERF_RE = /compare:web|compare-react-perf|migration-perf|cpuprofile/i;

const here = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------------------------------------------------
// 鍵の置き場

function gitCommonDir(cwd) {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const out = r.status === 0 ? String(r.stdout ?? '').trim() : '';
  return out || null;
}

/**
 * 鍵の置き場。PLEIAD_LOCK_DIR があればそれ。無ければ、git の共通の .git（主の作業場所にある）の親の temporary/locks。
 * どの worktree から呼んでも同じ場所になる（`git rev-parse --git-common-dir` は worktree でも主の .git を返す）。
 * cwd は git を走らせる場所（既定はこの道具のあるリポジトリ。呼び出し元の作業フォルダーが別のリポジトリでも、この道具のリポジトリで決まる）。
 * git が使えないとき（ZIP で展開したソースなど）だけ、この道具のある作業ツリーの temporary/locks。
 */
export function resolveLockDir({ env = process.env, cwd = here, exec = gitCommonDir } = {}) {
  const override = env[LOCK_DIR_ENV];
  if (override) return path.resolve(override);
  const common = exec(cwd);
  if (common) {
    const abs = path.resolve(cwd, common);   // 主の作業場所の中では相対（.git・../.git）で返ることがある
    return path.basename(abs) === '.git' ? path.join(path.dirname(abs), 'temporary', 'locks') : path.join(abs, 'pleiad-locks');
  }
  return path.join(here, '..', 'temporary', 'locks');
}

/** 枠の数。環境変数 PLEIAD_LOCK_SLOTS（1 以上の整数）か既定の 3 */
export function slotsFromEnv(env = process.env) {
  const n = Number(env[SLOTS_ENV]);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_SLOTS;
}

// ---------------------------------------------------------------------------------------------------------------------
// 鍵の本体（古い道具と同じ決まり）

const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readOwner = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch { return null; } };
const ageMs = (dir) => { try { return Date.now() - fs.statSync(dir).mtimeMs; } catch { return 0; } };
const isExclusiveOwner = (o) => !!o && (o.exclusive === true || PERF_RE.test(o.command || ''));
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 1 つの鍵の取り手（1 プロセスが 1 つ作る）。枠・独占の印・名簿・history.log の置き場は dir の中で、名前は古い道具と同じ。
 * exclusive は、枠を全部取る（性能の計測）か。command は owner.json に残す名前（PERF_RE に当たる語を含めると、ほかの道具から独占に見える）。
 */
export function createHeavyLock({ dir = resolveLockDir(), name = DEFAULT_NAME, slots = DEFAULT_SLOTS, command = '', exclusive = false, cooldownMs = 10 * 60_000, pid = process.pid, cwd = process.cwd() } = {}) {
  const SLOTS = Number.isInteger(slots) && slots >= 1 ? slots : DEFAULT_SLOTS;
  fs.mkdirSync(dir, { recursive: true });
  const slotDir = (i) => path.join(dir, i === 1 ? `${name}.lock` : `${name}-${i}.lock`);
  const wantedDir = path.join(dir, `${name}.exclusive`);
  const waitingDir = path.join(dir, `${name}.waiting`);
  const lastExclusiveFile = path.join(dir, `${name}.last-exclusive`);
  const historyFile = path.join(dir, 'history.log');
  const log = (msg) => { try { fs.appendFileSync(historyFile, `${new Date().toISOString()} ${name} pid=${pid} ${msg}\n`); } catch { /* 記録できなくても鍵は動く */ } };

  const held = new Set();
  let wanted = false;
  let ranExclusive = false;

  // 持ち主が居なくなった鍵を捨てる。owner.json の無い鍵は 30 秒たったら捨てる（書きかけのまま落ちたもの）
  function clearStale(d) {
    if (!fs.existsSync(d)) return;
    const o = readOwner(d);
    if (o ? !alive(o.pid) : ageMs(d) > 30_000) {
      fs.rmSync(d, { recursive: true, force: true });
      log(`stale ${path.basename(d)} from pid=${o?.pid ?? '?'} removed`);
    }
  }

  function tryMkdir(d, extra = {}) {
    try { fs.mkdirSync(d); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    fs.writeFileSync(path.join(d, 'owner.json'), JSON.stringify({
      pid, command, cwd, startedAt: new Date().toISOString(), exclusive, ...extra,
    }));
    return true;
  }

  // 性能の計測（独占）が待っているか、走っているか
  function exclusiveBusy() {
    const w = readOwner(wantedDir);
    if (w && alive(w.pid) && w.pid !== pid) return true;
    for (let i = 1; i <= SLOTS; i++) {
      const o = readOwner(slotDir(i));
      if (o && o.pid !== pid && alive(o.pid) && isExclusiveOwner(o)) return true;
    }
    return false;
  }

  function tryShared() {
    for (let i = 1; i <= SLOTS; i++) clearStale(slotDir(i));
    clearStale(wantedDir);
    if (exclusiveBusy()) return false;
    for (let i = 1; i <= SLOTS; i++) if (tryMkdir(slotDir(i), { slot: i })) { held.add(i); return true; }
    return false;
  }

  // 共有の待ちの名簿。待っている間だけ waitingDir/<pid>.json を置く
  function markWaiting(on) {
    const f = path.join(waitingDir, `${pid}.json`);
    try {
      if (on) { fs.mkdirSync(waitingDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ pid, command })); }
      else fs.rmSync(f, { force: true });
    } catch { /* 名簿に書けなくても待てる */ }
  }
  function sharedWaiters() {
    let n = 0;
    try {
      for (const f of fs.readdirSync(waitingDir)) {
        const p = Number(f.replace(/\.json$/, ''));
        if (alive(p)) n++; else fs.rmSync(path.join(waitingDir, f), { force: true });
      }
    } catch { /* 名簿が無い */ }
    return n;
  }
  function inCooldown() {
    let last = 0;
    try { last = Number(fs.readFileSync(lastExclusiveFile, 'utf8')) || 0; } catch { /* 無ければ 0 */ }
    return Date.now() - last < cooldownMs && sharedWaiters() > 0;
  }

  function tryExclusive() {
    clearStale(wantedDir);
    if (!wanted) {
      if (inCooldown()) return false;            // 直前の独占の後、共有の待ちを先に流す
      if (!tryMkdir(wantedDir)) return false;    // ほかの独占が先に待っている
      wanted = true;
      log(`exclusive wanted cmd=${command.slice(0, 200)}`);
    }
    for (let i = 1; i <= SLOTS; i++) {
      if (held.has(i)) continue;
      clearStale(slotDir(i));
      if (tryMkdir(slotDir(i), { slot: i })) held.add(i);
    }
    return held.size === SLOTS;
  }

  /** 取ったものを外す（何度呼んでもよい）。自分の pid の鍵だけを外す */
  function release() {
    for (const i of held) {
      const o = readOwner(slotDir(i));
      if (o?.pid === pid) fs.rmSync(slotDir(i), { recursive: true, force: true });
    }
    if (held.size) log(`released slots=${[...held].join(',')}`);
    held.clear();
    if (wanted) {
      const o = readOwner(wantedDir);
      if (o?.pid === pid) fs.rmSync(wantedDir, { recursive: true, force: true });
      wanted = false;
      if (ranExclusive) try { fs.writeFileSync(lastExclusiveFile, String(Date.now())); } catch { /* 次の独占の間隔が効かないだけ */ }
    }
    markWaiting(false);
  }

  /** 今の持ち主の一覧（待ちの表示用） */
  function holders() {
    const out = [];
    for (let i = 1; i <= SLOTS; i++) {
      const o = readOwner(slotDir(i));
      if (o) out.push(`slot${i}: pid=${o.pid} ${String(o.command || '').slice(0, 80)}`);
    }
    const w = readOwner(wantedDir);
    if (w) out.push(`exclusive waiting: pid=${w.pid} ${String(w.command || '').slice(0, 80)}`);
    return out.join(' | ') || '(none)';
  }

  return {
    dir, name, slots: SLOTS, exclusive, pid, command, cwd, log, release, holders, markWaiting,
    tryShared, tryExclusive,
    /** 取れるか 1 回だけ試す */
    tryAcquire: () => (exclusive ? tryExclusive() : tryShared()),
    heldSlots: () => [...held],
    markRanExclusive: () => { ranExclusive = true; },
  };
}

/**
 * 鍵を取る（取れるまで待つ）。{ ok, lock, waitedMs, release } を返す。ok が false のときは、待ちが waitMin を超えたので鍵なしで走ってよい（記録は残る。古い道具と同じ）。
 * 待つ間、60 秒ごとに `[with-lock] waiting (shared): slot1: pid=… <コマンド> (waited 3 min)` を note へ出す（古い道具の表示に、待った分数を足した形）。
 * release は何度呼んでもよい。プロセスが終わるとき（process.exit・例外を含む）と、SIGINT・SIGTERM・SIGBREAK でも自動で外す
 * （signals: false なら信号は呼び出し側が扱う。ほかに信号の取り手がいれば、その取り手に任せて自分は終わらせない）。
 * 外せなかったとき（kill -9・taskkill /F）は、持ち主の pid が居なくなるので、次の取り手が捨てる。
 */
export async function acquireHeavyLock({ waitMin, pollMs, note = (m) => console.error(m), sleep = defaultSleep, signals = true, autoRelease = true, ...options } = {}) {
  const lock = createHeavyLock(options);
  const limitMin = waitMin ?? (lock.exclusive ? 240 : 120);
  const poll = pollMs ?? (lock.exclusive ? 200 : 3000);
  const mode = lock.exclusive ? 'exclusive' : 'shared';
  const started = Date.now();
  const sigs = ['SIGINT', 'SIGTERM', 'SIGBREAK'];
  const onExit = () => lock.release();
  const onSignal = (sig) => () => { if (process.listenerCount(sig) <= 1) process.exit(130); };
  const handlers = signals ? sigs.map((s) => [s, onSignal(s)]) : [];
  if (autoRelease) process.on('exit', onExit);
  for (const [s, h] of handlers) process.on(s, h);
  let released = false;
  const release = () => {
    lock.release();
    if (released) return;
    released = true;
    process.off('exit', onExit);
    for (const [s, h] of handlers) process.off(s, h);
  };

  let lastNote = 0;
  let ok = false;
  try {
    if (!lock.exclusive) lock.markWaiting(true);
    while (!(ok = lock.tryAcquire())) {
      if ((Date.now() - started) / 60_000 > limitMin) {
        lock.log(`waited ${limitMin} min, running with slots=${lock.heldSlots().join(',') || 'none'}: ${lock.command.slice(0, 200)}`);
        break;
      }
      if (Date.now() - lastNote > 60_000) {
        note(`[with-lock] waiting (${mode}): ${lock.holders()} (waited ${Math.floor((Date.now() - started) / 60_000)} min)`);
        lastNote = Date.now();
      }
      await sleep(poll);
    }
    lock.markWaiting(false);
    if (ok && lock.exclusive) lock.markRanExclusive();
    if (ok) lock.log(`acquired ${mode} slots=${lock.heldSlots().join(',')} cwd=${lock.cwd} cmd=${lock.command.slice(0, 200)}`);
  } catch (e) {
    release();
    throw e;
  }
  return { ok, lock, waitedMs: Date.now() - started, release };
}

// ---------------------------------------------------------------------------------------------------------------------
// ほかの道具のために

/** 今、共有の待ちの名簿にいる pid（性能の計測の前の「PC が静か」の判定が、待っているだけの試験を負荷に数えないため）。読むだけで、何も消さない */
export function waitingPids({ dir = resolveLockDir(), name = DEFAULT_NAME } = {}) {
  const out = new Set();
  try {
    for (const f of fs.readdirSync(path.join(dir, `${name}.waiting`))) {
      const p = Number(f.replace(/\.json$/, ''));
      if (Number.isInteger(p) && alive(p)) out.add(p);
    }
  } catch { /* 名簿が無い */ }
  return out;
}

/** プロセス表: Map<pid, ppid>。読めなければ null */
export function readProcessTable({ platform = process.platform } = {}) {
  const run = platform === 'win32'
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1}' -f $_.ProcessId, $_.ParentProcessId }"], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
    : spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 30_000 });
  if (run.status !== 0 || typeof run.stdout !== 'string') return null;
  const table = new Map();
  for (const line of run.stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)[,\s]+(\d+)\s*$/.exec(line);
    if (m) table.set(Number(m[1]), Number(m[2]));
  }
  return table.size ? table : null;
}

/**
 * この（pid の）プロセスの祖先が、枠を持っているか。持っていれば、その持ち主（{ slot, pid, command … }）を返す。無ければ null。
 * 環境変数 PLEIAD_HEAVY_LOCK_HELD を渡さない古い道具（temporary/locks/with-lock.mjs）に巻かれた `npm test` の中の run.mjs が、
 * もう 1 つ枠を取りに行って止まり合わないための保険。枠の持ち主（生きているもの）が無ければ、プロセス表は読まない。
 */
export function heldByAncestor({ dir = resolveLockDir(), name = DEFAULT_NAME, slots = DEFAULT_SLOTS, pid = process.pid, table = readProcessTable } = {}) {
  const owners = [];
  for (let i = 1; i <= slots; i++) {
    const o = readOwner(path.join(dir, i === 1 ? `${name}.lock` : `${name}-${i}.lock`));
    if (o && o.pid !== pid && alive(o.pid)) owners.push({ ...o, slot: o.slot ?? i });
  }
  if (!owners.length) return null;
  const parentOf = typeof table === 'function' ? table() : table;
  if (!parentOf) return null;
  const chain = new Set();
  for (let p = parentOf.get(pid); Number.isInteger(p) && p > 1 && !chain.has(p) && chain.size < 1024; p = parentOf.get(p)) chain.add(p);
  return owners.find((o) => chain.has(o.pid)) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI

async function cli(argv) {
  const sep = argv.indexOf('--');
  const opts = sep < 0 ? argv : argv.slice(0, sep);
  const command = sep < 0 ? '' : argv.slice(sep + 1).join(' ');
  const has = (k) => opts.includes(k);
  const opt = (k, d) => { const i = opts.indexOf(k); return i >= 0 ? opts[i + 1] : d; };
  if (!command) {
    console.error('usage: heavy-lock.mjs [--exclusive] [--wait-min 120] [--slots 3] -- <command>');
    return 2;
  }
  const exclusive = has('--exclusive') || PERF_RE.test(command);
  const slots = Number(opt('--slots', slotsFromEnv()));
  const waitMin = Number(opt('--wait-min', exclusive ? '240' : '120'));
  const pollMs = opt('--poll-ms') === undefined ? undefined : Number(opt('--poll-ms'));
  const held = await acquireHeavyLock({
    name: opt('--name', DEFAULT_NAME), slots, command, exclusive, waitMin, pollMs,
    cooldownMs: Number(opt('--cooldown-min', '10')) * 60_000,
    signals: false, autoRelease: false,
  });

  return await new Promise((resolve) => {
    const child = spawn(command, { stdio: 'inherit', shell: true, env: { ...process.env, [HELD_ENV]: '1' } });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { child.kill(); held.release(); process.exit(130); });
    child.on('exit', (code, signal) => { held.release(); resolve(code ?? (signal ? 1 : 0)); });
    child.on('error', (e) => { console.error(e); held.release(); resolve(1); });
  });
}

const isMain = (() => {
  try {
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    return !!process.argv[1] && norm(fs.realpathSync(process.argv[1])) === norm(fs.realpathSync(fileURLToPath(import.meta.url)));
  } catch { return false; }
})();
if (isMain) process.exit(await cli(process.argv.slice(2)));
