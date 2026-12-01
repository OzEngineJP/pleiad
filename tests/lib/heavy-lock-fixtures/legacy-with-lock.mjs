// 試験用: 2026-11-30 版の temporary/locks/with-lock.mjs（枠が 3 つ。リポジトリに入る前の鍵の道具）の写し。
// tests/unit/heavy-lock.mjs が、scripts/heavy-lock.mjs（新）と同時に動かして、互いの鍵を正しく見られるかを確かめるための物。
// 決まり（枠の名前・独占の印・名簿・owner.json・history.log・待ちの表示）を変えたら、この写しとの突き合わせが落ちる。
// 重い処理を PC 全体で数を絞って流すための鍵（2026-11-30 版: 枠が 3 つ）。
//
// 使い方: node D:/dev/pleiad/temporary/locks/with-lock.mjs [--exclusive] [--wait-min 120] [--slots 3] -- <コマンド>
//   - ふつう（共有）: 枠（既定 3 つ）のどれかが空けば走る。全部の試験・Playwright の機能の試験・ビルドなど。
//   - --exclusive（独占）: 枠を全部取ってから走る。性能の計測のように、ほかの重い処理と重ねると結果が狂うもの。
//     コマンドに compare:web・compare-react-perf・migration-perf・cpuprofile を含めば、付けなくても独占になる。
//     独占が待っている間は、新しい共有の処理は始まらない（走っている分が終わるのを待つ）。
//   - 持ち主のプロセスが居なくなった鍵は捨てる。待ちが --wait-min（共有 120 分・独占 240 分）を超えたら、記録を残して走らせる。
//   - 取った・外した時刻は history.log に残る（計測の結果に負荷が重なったかを後で照らせるように）。
//   - --rebalance: 旧版（枠 1 つ）で heavy.lock を取って走っている共有の処理を、空いた枠へ移す見張り（コマンドは要らない）。
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 置き場だけ、PLEIAD_LOCK_DIR（試験用の一時ディレクトリ）に差し替えた。ほかは原本のまま
const here = path.resolve(process.env.PLEIAD_LOCK_DIR);
const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const opts = sep < 0 ? argv : argv.slice(0, sep);
const command = sep < 0 ? '' : argv.slice(sep + 1).join(' ');
const has = (k) => opts.includes(k);
const opt = (k, d) => { const i = opts.indexOf(k); return i >= 0 ? opts[i + 1] : d; };
const name = opt('--name', 'heavy');
const SLOTS = Math.max(1, Number(opt('--slots', process.env.PLEIAD_LOCK_SLOTS || '3')));
const PERF_RE = /compare:web|compare-react-perf|migration-perf|cpuprofile/i;
const exclusive = has('--exclusive') || PERF_RE.test(command);
const waitMin = Number(opt('--wait-min', exclusive ? '240' : '120'));

const slotDir = (i) => path.join(here, i === 1 ? `${name}.lock` : `${name}-${i}.lock`);
const wantedDir = path.join(here, `${name}.exclusive`);
// 独占が続いて共有が走れなくなるのを防ぐ: 独占が終わってから COOLDOWN の間は、共有の待ちがあれば次の独占を始めない
const waitingDir = path.join(here, `${name}.waiting`);
const lastExclusiveFile = path.join(here, `${name}.last-exclusive`);
const COOLDOWN_MS = Number(opt('--cooldown-min', '10')) * 60000;
const historyFile = path.join(here, 'history.log');
const log = (msg) => fs.appendFileSync(historyFile, `${new Date().toISOString()} ${name} pid=${process.pid} ${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readOwner = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')); } catch { return null; } };
const ageMs = (dir) => { try { return Date.now() - fs.statSync(dir).mtimeMs; } catch { return 0; } };
const isExclusiveOwner = (o) => !!o && (o.exclusive === true || PERF_RE.test(o.command || ''));

// 持ち主が居なくなった鍵を捨てる。owner.json の無い鍵は 30 秒たったら捨てる（書きかけのまま落ちたもの）
function clearStale(dir) {
  if (!fs.existsSync(dir)) return;
  const o = readOwner(dir);
  if (o ? !alive(o.pid) : ageMs(dir) > 30000) {
    fs.rmSync(dir, { recursive: true, force: true });
    log(`stale ${path.basename(dir)} from pid=${o?.pid ?? '?'} removed`);
  }
}

function tryMkdir(dir, extra = {}) {
  try { fs.mkdirSync(dir); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({
    pid: process.pid, command, cwd: process.cwd(), startedAt: new Date().toISOString(), exclusive, ...extra,
  }));
  return true;
}

// 性能の計測（独占）が待っているか、走っているか
function exclusiveBusy() {
  const w = readOwner(wantedDir);
  if (w && alive(w.pid) && w.pid !== process.pid) return true;
  for (let i = 1; i <= SLOTS; i++) {
    const o = readOwner(slotDir(i));
    if (o && o.pid !== process.pid && alive(o.pid) && isExclusiveOwner(o)) return true;
  }
  return false;
}

const held = new Set();
let wanted = false;

function tryShared() {
  for (let i = 1; i <= SLOTS; i++) clearStale(slotDir(i));
  clearStale(wantedDir);
  if (exclusiveBusy()) return false;
  for (let i = 1; i <= SLOTS; i++) if (tryMkdir(slotDir(i), { slot: i })) { held.add(i); return true; }
  return false;
}

// 共有の待ちの名簿。待っている間だけ waitingDir/<pid>.json を置く
function markWaiting(on) {
  const f = path.join(waitingDir, `${process.pid}.json`);
  try {
    if (on) { fs.mkdirSync(waitingDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ pid: process.pid, command })); }
    else fs.rmSync(f, { force: true });
  } catch {}
}
function sharedWaiters() {
  let n = 0;
  try {
    for (const f of fs.readdirSync(waitingDir)) {
      const pid = Number(f.replace(/\.json$/, ''));
      if (alive(pid)) n++; else fs.rmSync(path.join(waitingDir, f), { force: true });
    }
  } catch {}
  return n;
}
function inCooldown() {
  let last = 0;
  try { last = Number(fs.readFileSync(lastExclusiveFile, 'utf8')) || 0; } catch {}
  return Date.now() - last < COOLDOWN_MS && sharedWaiters() > 0;
}

function tryExclusive() {
  clearStale(wantedDir);
  if (!wanted) {
    if (inCooldown()) return false; // 直前の独占の後、共有の待ちを先に流す
    if (!tryMkdir(wantedDir)) return false; // ほかの独占が先に待っている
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

function release() {
  for (const i of held) {
    const o = readOwner(slotDir(i));
    if (o?.pid === process.pid) fs.rmSync(slotDir(i), { recursive: true, force: true });
  }
  if (held.size) log(`released slots=${[...held].join(',')}`);
  held.clear();
  if (wanted) {
    const o = readOwner(wantedDir);
    if (o?.pid === process.pid) fs.rmSync(wantedDir, { recursive: true, force: true });
    wanted = false;
    if (ranExclusive) try { fs.writeFileSync(lastExclusiveFile, String(Date.now())); } catch {}
  }
  markWaiting(false);
}
let ranExclusive = false;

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

// 旧版（枠 1 つ）で heavy.lock を取った共有の処理を、空いた枠へ移す。旧版は自分の pid の鍵しか外さないので、
// 移した鍵は、その処理が終わった後に clearStale が捨てる。独占が待っている間は移さない（枠を空けて渡すため）。
function rebalanceTick() {
  for (let i = 2; i <= SLOTS; i++) clearStale(slotDir(i));
  clearStale(wantedDir);
  const w = readOwner(wantedDir);
  if (w && alive(w.pid)) return;
  const first = slotDir(1);
  const o = readOwner(first);
  if (!o || !alive(o.pid) || isExclusiveOwner(o) || o.slot) return; // 新版の持ち主（slot あり）と性能の計測は動かさない
  for (let i = 2; i <= SLOTS; i++) {
    const d = slotDir(i);
    if (fs.existsSync(d)) continue;
    try {
      fs.renameSync(first, d);
      log(`moved old-protocol holder pid=${o.pid} from slot 1 to slot ${i}: ${String(o.command || '').slice(0, 120)}`);
    } catch (e) {
      log(`move failed ${e.code}`);
    }
    return;
  }
}

if (has('--rebalance')) {
  log(`rebalancer started slots=${SLOTS}`);
  setInterval(rebalanceTick, 2000);
} else {
  if (!command) {
    console.error('usage: with-lock.mjs [--exclusive] [--wait-min 120] [--slots 3] -- <command>');
    process.exit(2);
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { release(); process.exit(130); });

  const started = Date.now();
  let lastNote = 0;
  let ok = false;
  if (!exclusive) markWaiting(true);
  while (!(ok = exclusive ? tryExclusive() : tryShared())) {
    if ((Date.now() - started) / 60000 > waitMin) {
      log(`waited ${waitMin} min, running with slots=${[...held].join(',') || 'none'}: ${command.slice(0, 200)}`);
      break;
    }
    if (Date.now() - lastNote > 60000) {
      console.error(`[with-lock] waiting (${exclusive ? 'exclusive' : 'shared'}): ${holders()}`);
      lastNote = Date.now();
    }
    await sleep(exclusive ? 200 : 3000);
  }
  markWaiting(false);
  if (ok && exclusive) ranExclusive = true;
  if (ok) log(`acquired ${exclusive ? 'exclusive' : 'shared'} slots=${[...held].join(',')} cwd=${process.cwd()} cmd=${command.slice(0, 200)}`);

  const child = spawn(command, { stdio: 'inherit', shell: true });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    process.removeAllListeners(sig);
    process.on(sig, () => { child.kill(); release(); process.exit(130); });
  }
  child.on('exit', (code, signal) => { release(); process.exit(code ?? (signal ? 1 : 0)); });
  child.on('error', (e) => { console.error(e); release(); process.exit(1); });
}
