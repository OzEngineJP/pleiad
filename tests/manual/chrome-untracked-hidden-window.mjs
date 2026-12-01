// 本物の Windows の Chrome での確かめ（手元で明示的に流す。CI・npm test には入れない。macOS・Linux では何もせず終わる）。ADR 0386。
//
//   「記録の無い隠した窓が前面を取ったとき、人がプロフィールを開こうとしたと見て、見える窓を開く」を、本物の Chrome で通す。
//   A. 記録の無い隠した窓 → 見える窓が開き、画面に収まる（画面の外に開いたら画面の中へ動かす）。隠した窓は隠したまま
//   B. 実験: 隠した窓が last-active のとき、chrome.exe --new-window の新しい窓がどこに置かれるか（--window-position・--window-size は効くか）
//   C. 同じプロフィールに見える窓があれば開かない（利用者の見える窓を救済しない）
//   D. 人の入力が無ければ開かない（エージェントの操作）／あれば開く（対照）
//   E. 起動の掃除（sweepUntracked + cleanOrphans）が、記録の無い隠した窓だけを閉じる
//   F. 見える Chrome の窓が他に無いとき、隠した窓からずらして置かれた窓（画面の外）を、補正が画面の中へ動かす（実機の再現）
//
// 使い方:  node tests/manual/chrome-untracked-hidden-window.mjs     （数十秒〜 2 分。Chrome の窓が画面に何度か出る。前面を取る）
//          重い試験なので、他の重い作業と重ねないよう  node D:/dev/pleiad/temporary/locks/with-lock.mjs -- node tests/manual/chrome-untracked-hidden-window.mjs
// 前提:    Windows 11、Chrome（chrome.exe）、koffi（npm install 済み）。
// 安全:    利用者の Chrome（ふだんのプロフィール・データ）の窓とプロセスには触らない。
//          - 専用の User Data（一時フォルダー）の Chrome を 1 つだけ起こす。起こす chrome.exe には必ず --user-data-dir=<専用> を付ける（付いていない依頼は付け足す）。
//          - 層（desktop/chrome-os）に渡す win32 の表は、その Chrome のプロセスの窓だけを見せる（topLevelWindows・windowInfo）。
//            窓を変える操作（前面・表示・位置・スタイル・WM_CLOSE）は、そのプロセスの窓以外には届かない（届こうとしたら止めて、数える。0 であることを最後に確かめる）。
//          - キー入力・マウス入力は送らない（sendInput は止める）。
//          - 「人の入力の直後か」は、層が読む lastInputAgeMs だけを差し替える（本物の入力の時刻は読まない・変えない）。
// 修正前の確かめ: CHROME_OS_DIR=<修正前の desktop/chrome-os を置いたフォルダー> を付けると、その層で流す（A・D2・E・F を含む 12 項目が落ちる。2026-12-01 の実測）。
// 終了コード: 0 = 通過、1 = 失敗、2 = 前提が無い（試せなかった）。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? '  OK ' : ' FAIL'}  ${name}${ok ? '' : ` — ${detail}`}`); if (!ok) failures.push(name); };
const note = text => console.log(`  ..   ${text}`);
async function until(fn, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

if (process.platform !== 'win32') { console.log('skip: Windows only'); process.exit(2); }
const chromePath = ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].map(k => process.env[k] && path.join(process.env[k], 'Google', 'Chrome', 'Application', 'chrome.exe')).find(p => p && fs.existsSync(p));
if (!chromePath) { console.log('skip: chrome.exe not found'); process.exit(2); }
const { loadWin32 } = require('../../desktop/computer/win32.cjs');
const { withPerMonitorDpi } = require('../../desktop/computer/service.cjs');
const { createChromeOs } = require(process.env.CHROME_OS_DIR ? path.join(path.resolve(process.env.CHROME_OS_DIR), 'index.cjs') : '../../desktop/chrome-os/index.cjs');
const base = loadWin32();
if (!base) { console.log('skip: koffi (Win32) is not available'); process.exit(2); }
const dpi = withPerMonitorDpi(base);

// 専用の User Data。層は「既定の User Data」（LOCALAPPDATA\Google\Chrome\User Data）の Local State からプロフィール名を引くので、
// 層に見せる LOCALAPPDATA だけをここへ向ける（Chrome のプロセスの環境は変えない）。フォルダー名は本物と同じ「User Data」にする（AUMID が同じ形になる）
const fakeLocal = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-it-'));
const userDataDir = path.join(fakeLocal, 'Google', 'Chrome', 'User Data');
fs.mkdirSync(userDataDir, { recursive: true });
const layerEnv = { ...process.env, LOCALAPPDATA: fakeLocal };

// ---- 専用の Chrome の窓だけを見せる win32 の表 ------------------------------------------------------
let ownPid = 0;
const blocked = [];
const OWN_ONLY = new Set(['showWindow', 'setForeground', 'bringToTop', 'postMessage', 'setExStyle', 'setWindowPos', 'setTopmost', 'setLayeredAlpha', 'activate']);
const NEVER = new Set(['sendInput', 'imeClose']);
const ownCache = new Map();
const own = hwnd => {
  const hit = ownCache.get(hwnd), t = Date.now();
  if (hit && t - hit.t < 1000) return hit.v;
  let v = false;
  try { v = dpi.windowInfo(hwnd).pid === ownPid; } catch { v = false; }
  ownCache.set(hwnd, { t, v });
  if (ownCache.size > 4000) ownCache.clear();
  return v;
};
let inputAgeMs = 500;   // 層が読む「最後の人の入力から何 ms か」（差し替え）。本物の時刻は読まない
const scoped = new Proxy(dpi, {
  get(target, key) {
    if (key === 'lastInputAgeMs') return () => inputAgeMs;
    const value = target[key];
    if (typeof value !== 'function') return value;
    if (key === 'topLevelWindows') return () => value().filter(own);   // 窓の一覧は専用の Chrome の窓だけ（読み取りは、前面の窓の分類に要るので、ほかの関数は任意の窓で通す）
    if (NEVER.has(key)) return () => { blocked.push(String(key)); throw new Error(`blocked: ${String(key)}`); };
    if (OWN_ONLY.has(key)) return (hwnd, ...rest) => { if (!own(hwnd)) { blocked.push(`${String(key)}(${hwnd})`); throw new Error(`blocked: ${String(key)} on a window that is not the throwaway Chrome's`); } return value(hwnd, ...rest); };
    return value;
  },
});

// ---- 専用の chrome.exe だけを起こす spawn ------------------------------------------------------------
const spawns = [];
function guardedSpawn(file, args, options) {
  if (path.basename(String(file)).toLowerCase() !== 'chrome.exe') throw new Error(`refusing to start ${file}`);
  const rest = args.filter(a => !/^--user-data-dir=/.test(a));
  const full = [`--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check', ...rest];
  spawns.push(full);
  return spawn(file, full, options);
}
const spawnChrome = args => { const child = guardedSpawn(chromePath, args, { detached: true, stdio: 'ignore' }); child.unref(); return child; };

const logs = [];
const makeLayer = (tag, extra = {}) => createChromeOs({ platform: 'win32', win32: scoped, env: layerEnv, log: line => logs.push(`${tag}: ${line}`), pointToDip: p => p, appHwnd: () => 0, spawn: guardedSpawn, ...extra });

// ---- 窓の見方（層とは別に書く。層の判定をそのまま写さない） -------------------------------------------
const TOOLWINDOW = 0x80, LAYERED = 0x80000, TRANSPARENT = 0x20, APPWINDOW = 0x40000, MASK = TOOLWINDOW | LAYERED | TRANSPARENT;
const hiddenForm = info => (info.exStyle & MASK) === MASK && (info.exStyle & APPWINDOW) === 0;
const widthOf = rect => rect.right - rect.left, heightOf = rect => rect.bottom - rect.top;
const fmt = rect => (rect ? `${rect.left},${rect.top} ${widthOf(rect)}x${heightOf(rect)}` : 'none');
const monitorList = () => dpi.monitors();
function visibleRatio(rect) {
  const area = widthOf(rect) * heightOf(rect);
  if (area <= 0) return 0;
  let seen = 0;
  for (const m of monitorList()) {
    const w = Math.min(rect.right, m.x + m.width) - Math.max(rect.left, m.x);
    const h = Math.min(rect.bottom, m.y + m.height) - Math.max(rect.top, m.y);
    if (w > 0 && h > 0) seen += w * h;
  }
  return seen / area;
}
const anywhereOnScreen = rect => visibleRatio(rect) > 0;
const fitsOnScreen = rect => visibleRatio(rect) >= 0.5;
function chromeWindows() {
  const out = [];
  for (const hwnd of scoped.topLevelWindows()) {
    let info;
    try { info = scoped.windowInfo(hwnd); } catch { continue; }
    if (info.className !== 'Chrome_WidgetWin_1') continue;
    let owner = 0, aumid = null;
    try { owner = scoped.ownerOf(hwnd); } catch { /* 閉じた窓 */ }
    try { aumid = scoped.windowAumid?.(hwnd) ?? null; } catch { /* 読めない */ }
    out.push({ hwnd, info, owner, aumid });
  }
  return out;
}
/** 利用者が見る窓の形: 見えている・最小化でない・隠した形でない・持ち主が無い・TOOLWINDOW でない・普通の大きさ */
const userShaped = w => w.info.visible && !w.info.iconic && !hiddenForm(w.info) && w.owner === 0 && (w.info.exStyle & TOOLWINDOW) === 0
  && !!w.info.rect && widthOf(w.info.rect) >= 300 && heightOf(w.info.rect) >= 200;
const hiddenWindows = () => chromeWindows().filter(w => w.info.visible && hiddenForm(w.info) && w.info.rect && !anywhereOnScreen(w.info.rect) && w.owner === 0);
const infoOf = hwnd => { try { return scoped.windowInfo(hwnd); } catch { return null; } };
const gone = hwnd => { try { return !scoped.isWindow(hwnd); } catch { return true; } };

/** 前面を取る 1 手（層の bring と同じ手順。専用の Chrome の窓にだけ効く） */
function foregroundOnce(hwnd) {
  if (scoped.windowInfo(hwnd).iconic) scoped.showWindow(hwnd, 9);
  scoped.setForeground(hwnd);
  if (scoped.foreground() === hwnd) return true;
  const front = scoped.foreground();
  const frontThread = front ? scoped.windowThread(front) : 0;
  const me = scoped.currentThread();
  const attached = frontThread && frontThread !== me ? scoped.attachThreadInput(me, frontThread, true) : false;
  try { scoped.bringToTop(hwnd); scoped.setForeground(hwnd); } finally { if (attached) scoped.attachThreadInput(me, frontThread, false); }
  return scoped.foreground() === hwnd;
}
/** 前面を取る。別のアプリ（利用者の操作）に前面を取られていたら、少し待って何度か取り直す。取れなければ false（環境の都合。呼び出し側が理由を出す） */
async function forceForeground(hwnd) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (foregroundOnce(hwnd)) return true;
    await sleep(250);
  }
  return false;
}
const closeWindow = hwnd => scoped.postMessage(hwnd, 0x0010);   // WM_CLOSE

/** 層の流れで隠した窓を作る（launchWindow → findWindowByNonce → conceal。本番と同じ道）。{ hwnd, aumid } を返す */
async function makeHiddenWindow(layer, profileDir) {
  const found = layer.locateBrowser({ product: 'chrome' });
  if (!found) throw new Error('locateBrowser failed');
  const nonce = crypto.randomBytes(8).toString('hex');
  const launched = layer.launchWindow({ browser: found, profileDir, url: `data:text/html,<title>${nonce}</title>`, nonce, userDataDir, position: layer.hiddenSpot(), size: { width: 800, height: 600 } });
  if (!launched?.ok) throw new Error(`launchWindow failed: ${JSON.stringify(launched)}`);
  const hit = await until(() => chromeWindows().find(w => w.info.title.includes(nonce)), 20000, 150);
  if (!hit) throw new Error(`the window for ${profileDir} did not appear`);
  const ref = await until(() => layer.findWindowByNonce(nonce), 5000, 150);
  if (!ref || !layer.conceal(ref, { profile: profileDir, userDataDir })) throw new Error('conceal failed');
  await sleep(300);
  const after = chromeWindows().find(w => w.hwnd === hit.hwnd);
  return { hwnd: hit.hwnd, aumid: after?.aumid ?? hit.aumid, ref };
}

// ---- 窓の位置を測る（開いた直後の位置・落ち着いた位置） ------------------------------------------------
/** known に無い、利用者が見る形の窓が出るのを待ち、出た直後の外形と、settleMs 後の外形を返す */
async function waitForNewWindow(known, { aumid = null, ms = 15000, settleMs = 2500 } = {}) {
  let first = null;
  const hit = await until(() => {
    const w = chromeWindows().find(x => !known.has(x.hwnd) && userShaped(x) && (!aumid || x.aumid === aumid));
    if (w && !first) first = { ...w.info.rect, at: Date.now() };
    return w;
  }, ms, 40);
  if (!hit) return null;
  await sleep(settleMs);
  const final = infoOf(hit.hwnd)?.rect ?? null;
  return { hwnd: hit.hwnd, first, final };
}

// ---- Chrome の起こし方・閉じ方 --------------------------------------------------------------------
async function cdpClient(url) {
  const ws = new WebSocket(url);
  let next = 0; const waiting = new Map();
  ws.on('message', data => { const m = JSON.parse(data.toString()); if (m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, cmd: (method, params = {}) => new Promise(done => { const id = ++next; waiting.set(id, done); ws.send(JSON.stringify({ id, method, params })); }), close: () => ws.close() };
}

let observer = null;
let others0 = null;
/** 専用の Chrome 以外の Chrome の窓（利用者の窓）の見た目の写し。最後に見比べる（情報だけ。窓を触っていないことの本体は blocked の 0 件） */
function othersSnapshot() {
  const out = [];
  let handles = [];
  try { handles = dpi.topLevelWindows(); } catch { return out; }
  for (const hwnd of handles) {
    let info;
    try { info = dpi.windowInfo(hwnd); } catch { continue; }
    if (info.className !== 'Chrome_WidgetWin_1' || info.pid === ownPid) continue;
    let exe = '';
    try { exe = path.basename(String(dpi.processPath(info.pid) ?? '')).toLowerCase(); } catch { continue; }
    if (exe !== 'chrome.exe') continue;
    out.push({ hwnd, exStyle: info.exStyle, visible: info.visible, iconic: info.iconic, rect: info.rect });
  }
  return out.sort((a, b) => a.hwnd - b.hwnd);
}

const layers = [];
const keep = layer => { layers.push(layer); return layer; };

try {
  // 0. 専用の Chrome を起こす（Default プロフィールに見える窓 U が 1 つ）
  const first = spawnChrome(['--remote-debugging-port=0', '--new-window', 'about:blank']);
  ownPid = first.pid;
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const started = await until(() => fs.existsSync(portFile) && chromeWindows().some(userShaped), 30000, 150);
  if (!started) { console.log('skip: Chrome did not start (or its window is not owned by the process this script started)'); process.exit(2); }
  const [port, browserPath] = fs.readFileSync(portFile, 'utf8').split('\n');
  observer = await cdpClient(`ws://127.0.0.1:${port.trim()}${browserPath.trim()}`);
  others0 = JSON.stringify(othersSnapshot());
  const U = chromeWindows().find(userShaped);
  const monitors = monitorList();
  note(`専用の Chrome pid=${ownPid}。モニター: ${monitors.map(m => `${m.x},${m.y} ${m.width}x${m.height}${m.primary ? '(主)' : ''}`).join(' / ')}`);
  note(`利用者役の窓 U: ${fmt(U.info.rect)} aumid=${U.aumid}`);
  check('前提: 専用の Chrome の窓 U は画面に収まっている', fitsOnScreen(U.info.rect), fmt(U.info.rect));
  // 隠した窓のプロフィール（Profile 1）を、Local State に書かせる（層が AUMID からフォルダー名を引くのに使う）
  const L1 = keep(makeLayer('L1'));
  const H1 = await makeHiddenWindow(L1, 'Profile 1');
  const hInfo = infoOf(H1.hwnd);
  note(`隠した窓 H1（Profile 1）: ${fmt(hInfo?.rect)} aumid=${H1.aumid}`);
  check('前提: H1 は隠した形（画面の外・透明・TOOLWINDOW）', Boolean(hInfo) && hiddenForm(hInfo) && !anywhereOnScreen(hInfo.rect) && scoped.layeredAlpha?.(H1.hwnd) === 0, JSON.stringify({ rect: hInfo?.rect, ex: hInfo?.exStyle?.toString(16), alpha: scoped.layeredAlpha?.(H1.hwnd) }));
  check('前提: H1 と U は別のプロフィール（AUMID が違う）', Boolean(H1.aumid) && H1.aumid !== U.aumid, `${H1.aumid} / ${U.aumid}`);
  const infoReady = await until(() => { try { return Boolean(JSON.parse(fs.readFileSync(path.join(userDataDir, 'Local State'), 'utf8'))?.profile?.info_cache?.['Profile 1']); } catch { return false; } }, 40000, 500);
  check('前提: Local State に Profile 1 が書かれた（層がフォルダー名を引ける）', Boolean(infoReady));
  L1.stopGuard();   // ここで層を捨てる。H1 は「記録の無い隠した窓」になる（更新の再起動で記録が落ちた窓と同じ）

  // A. 記録の無い隠した窓が前面を取る → 見える窓が開く
  console.log('\nA. 記録の無い隠した窓が前面を取る');
  inputAgeMs = 500;
  const L2 = keep(makeLayer('L2'));
  L2.watchUntracked?.();
  check('A: U を前面にできた', await forceForeground(U.hwnd));
  L2.guardTick();
  const knownA = new Set(chromeWindows().map(w => w.hwnd));
  const spawnsA = spawns.length;
  check('A: H1 を前面にできた（Chrome が、そのプロフィールの最後の窓を前に出したのと同じ）', await forceForeground(H1.hwnd));
  L2.guardTick();
  const V = await waitForNewWindow(knownA, { aumid: H1.aumid, ms: 20000, settleMs: 3000 });
  check('A: 同じプロフィールの見える窓が開いた', Boolean(V), `spawns=${JSON.stringify(spawns.slice(spawnsA))}`);
  if (V) {
    note(`A: 開いた直後 ${fmt(V.first)} → 落ち着いた位置 ${fmt(V.final)}`);
    check('A: 開いた窓は画面に収まっている（この回は、Chrome が見える窓 U を基準に置いた。画面の外に置かれる場合は F）', Boolean(V.final) && fitsOnScreen(V.final), fmt(V.final));
  }
  check('A: 見える窓を開く chrome.exe に --profile-directory=Profile 1 --new-window が付いた', spawns.slice(spawnsA).some(a => a.includes('--profile-directory=Profile 1') && a.includes('--new-window')), JSON.stringify(spawns.slice(spawnsA)));
  const hAfter = infoOf(H1.hwnd);
  check('A: 隠した窓は隠したまま（見える形に戻していない）', Boolean(hAfter) && hiddenForm(hAfter) && !anywhereOnScreen(hAfter.rect), JSON.stringify({ rect: hAfter?.rect, ex: hAfter?.exStyle?.toString(16) }));
  note(`A: 層のログ ${logs.filter(l => l.startsWith('L2:') && /(untracked|opened|placement)/.test(l)).map(l => l.slice(4)).join(' | ')}`);
  check('A: 記録の無い窓を取り込んだ（untracked）', logs.some(l => l.startsWith('L2:') && /reason=untracked/.test(l)));
  L2.stopGuard();

  // B. 実験: 隠した窓が last-active のとき、chrome.exe --new-window の窓はどこに出るか
  console.log('\nB. 実験（層は動かさず、chrome.exe を直接起こして Chrome 自身の置き場所を見る）');
  if (V) { closeWindow(V.hwnd); await until(() => gone(V.hwnd), 10000, 150); }
  const experiment = async (label, args) => {
    await forceForeground(H1.hwnd);   // 隠した窓を last-active にする
    await sleep(400);
    const known = new Set(chromeWindows().map(w => w.hwnd));
    spawnChrome(['--profile-directory=Profile 1', '--new-window', ...args, 'about:blank']);
    const w = await waitForNewWindow(known, { aumid: H1.aumid, ms: 15000, settleMs: 2000 });
    if (!w) { note(`B ${label}: 窓が出なかった`); return null; }
    note(`B ${label}: 開いた直後 ${fmt(w.first)} → 落ち着いた位置 ${fmt(w.final)}（画面に見える割合 ${Math.round(visibleRatio(w.final) * 100)}%。隠した窓 H1 は ${fmt(infoOf(H1.hwnd)?.rect)}）`);
    closeWindow(w.hwnd);
    await until(() => gone(w.hwnd), 10000, 150);
    return w;
  };
  const b1 = await experiment('B1 付けない', []);
  const b2 = await experiment('B2 --window-position=300,200 --window-size=900,600', ['--window-position=300,200', '--window-size=900,600']);
  if (b2?.final) {
    const asked = Math.abs(b2.final.left - 300) <= 40 && Math.abs(b2.final.top - 200) <= 40;
    note(`B2: Chrome は --window-position を ${asked ? '守った' : '守らなかった'}（頼んだ 300,200 → ${b2.final.left},${b2.final.top}）`);
  }
  note(`B1 の置き場所: ${b1?.final ? (fitsOnScreen(b1.final) ? '画面に収まった（この PC・この配置では、補正は要らなかった）' : '画面から外れた（補正が要る）') : '不明'}`);

  // C. 同じプロフィールに見える窓があれば、開かない
  console.log('\nC. 同じプロフィールに見える窓がある → 開かない（利用者の見える窓を救済しない）');
  inputAgeMs = 500;
  const L6 = keep(makeLayer('L6'));
  const H2 = await makeHiddenWindow(L6, 'Default');   // U と同じプロフィール
  L6.stopGuard();
  check('C: 前提: H2 は U と同じプロフィール', H2.aumid === U.aumid, `${H2.aumid} / ${U.aumid}`);
  const L3 = keep(makeLayer('L3'));
  L3.watchUntracked?.();
  check('C: U を前面にできた', await forceForeground(U.hwnd));
  L3.guardTick();
  const spawnsC = spawns.length;
  check('C: H2 を前面にできた', await forceForeground(H2.hwnd));
  L3.guardTick();
  const returnedC = await until(() => scoped.foreground() === U.hwnd, 4000, 100);
  check('C: 前面は見える窓 U に戻った', Boolean(returnedC), `foreground=${scoped.foreground()} U=${U.hwnd} H2=${H2.hwnd}`);
  await sleep(1000);   // 新しい窓が出るなら出る時間（出ないことの確かめ）
  check('C: 新しい窓を開いていない', spawns.length === spawnsC, JSON.stringify(spawns.slice(spawnsC)));
  check('C: 理由は has-visible', logs.some(l => l.startsWith('L3:') && /reason=has-visible/.test(l)));
  L3.stopGuard();

  // D. 人の入力が無ければ開かない／あれば開く
  console.log('\nD. 人の入力の直後だけ開く');
  const L4 = keep(makeLayer('L4'));
  L4.watchUntracked?.();
  inputAgeMs = 60_000;   // 人の入力から 1 分（エージェントの操作）
  check('D1: U を前面にできた', await forceForeground(U.hwnd));
  L4.guardTick();
  const spawnsD = spawns.length;
  check('D1: H1 を前面にできた', await forceForeground(H1.hwnd));
  L4.guardTick();
  const returnedD = await until(() => scoped.foreground() === U.hwnd, 4000, 100);
  check('D1: 前面は U に戻った', Boolean(returnedD), `foreground=${scoped.foreground()} U=${U.hwnd} H1=${H1.hwnd}`);
  await sleep(1000);   // 新しい窓が出るなら出る時間（出ないことの確かめ）
  check('D1: 人の入力が無いときは、新しい窓を開かない', spawns.length === spawnsD, JSON.stringify(spawns.slice(spawnsD)));
  check('D1: 理由は no-human-input', logs.some(l => l.startsWith('L4:') && /reason=no-human-input/.test(l)));
  inputAgeMs = 500;   // 人の入力の直後（対照）
  check('D2: U を前面にできた', await forceForeground(U.hwnd));
  L4.guardTick();
  const knownD = new Set(chromeWindows().map(w => w.hwnd));
  check('D2: H1 を前面にできた', await forceForeground(H1.hwnd));
  L4.guardTick();
  const V2 = await waitForNewWindow(knownD, { aumid: H1.aumid, ms: 20000, settleMs: 3000 });
  check('D2: 人の入力の直後は、見える窓を開く', Boolean(V2));
  if (V2) { check('D2: 開いた窓は画面に収まっている', Boolean(V2.final) && fitsOnScreen(V2.final), fmt(V2.final)); closeWindow(V2.hwnd); await until(() => gone(V2.hwnd), 10000, 150); }
  L4.stopGuard();

  // E. 起動の掃除
  console.log('\nE. 起動の掃除（sweepUntracked + cleanOrphans）');
  await forceForeground(U.hwnd);
  const hiddenBefore = hiddenWindows().map(w => w.hwnd);
  check('E: 前提: 記録の無い隠した窓が 2 枚ある（H1・H2）', hiddenBefore.length === 2 && hiddenBefore.includes(H1.hwnd) && hiddenBefore.includes(H2.hwnd), JSON.stringify(hiddenBefore));
  const L5 = keep(makeLayer('L5', { cleanOrphans: true }));
  const swept = L5.sweepUntracked?.();
  note(`E: sweepUntracked → ${JSON.stringify(swept)}`);
  check('E: 数えた（found=2 adopted=2）', swept?.found === 2 && swept?.adopted === 2, JSON.stringify(swept));
  const closed = await until(() => { L5.guardTick(); return gone(H1.hwnd) && gone(H2.hwnd); }, 20000, 200);
  check('E: 隠した 2 枚は閉じた', Boolean(closed), JSON.stringify({ h1: !gone(H1.hwnd), h2: !gone(H2.hwnd) }));
  check('E: 利用者役の窓 U は残っている（隠した形でない窓には触らない）', !gone(U.hwnd) && Boolean(infoOf(U.hwnd)?.visible) && fitsOnScreen(infoOf(U.hwnd).rect));
  check('E: 掃除の記録が残った（sweep untracked found=2 adopted=2 action=close）', logs.some(l => l.startsWith('L5:') && /sweep untracked found=2 adopted=2 action=close/.test(l)));
  L5.stopGuard();

  // F. 見える Chrome の窓が他に無いとき（隠した窓が last-active）に開く窓は、Chrome が隠した窓からずらして置く → 画面の外へ出る。補正で画面の中へ動かす
  console.log('\nF. 隠した窓が last-active のまま開く窓（実機の再現）。補正が画面の中へ動かす');
  inputAgeMs = 500;
  const L7 = keep(makeLayer('L7'));
  const H3 = await makeHiddenWindow(L7, 'Profile 1');
  L7.stopGuard();
  const L8 = keep(makeLayer('L8'));
  L8.watchUntracked?.();
  check('F: U を前面にできた', await forceForeground(U.hwnd));
  L8.guardTick();
  const knownF = new Set(chromeWindows().map(w => w.hwnd));
  check('F: H3 を前面にできた', await forceForeground(H3.hwnd));
  L8.guardTick();       // 見える窓を開く chrome.exe を起こす（起こすのは同期。窓が出るのは数百 ms 後）
  closeWindow(U.hwnd);  // 窓が出る前に見える窓を閉じる（見える Chrome の窓が他に無い状態。Chrome は隠した窓があるので終わらない）
  const V3 = await waitForNewWindow(knownF, { aumid: H3.aumid, ms: 20000, settleMs: 4000 });
  check('F: 同じプロフィールの見える窓が開いた', Boolean(V3));
  if (V3) {
    const firstOff = !fitsOnScreen(V3.first);
    note(`F: 開いた直後 ${fmt(V3.first)}（画面に見える割合 ${Math.round(visibleRatio(V3.first) * 100)}%）→ 落ち着いた位置 ${fmt(V3.final)}（${Math.round(visibleRatio(V3.final) * 100)}%）。隠した窓 H3 は ${fmt(infoOf(H3.hwnd)?.rect)}`);
    note(`F: Chrome の置き場所は ${firstOff ? '画面の外（補正が要る）だった' : '画面の中だった（この回は補正が要らなかった）'}`);
    check('F: 落ち着いた窓は画面に収まっている', Boolean(V3.final) && fitsOnScreen(V3.final), fmt(V3.final));
    if (firstOff) check('F: 画面の外に開いた窓を、補正が画面の中へ動かした', logs.some(l => l.startsWith('L8:') && /placement the new window was off screen, so it was moved onto a screen/.test(l)), logs.filter(l => l.startsWith('L8:')).slice(-6).join(' | '));
  }
  check('F: 隠した窓 H3 は隠したまま', Boolean(infoOf(H3.hwnd)) && hiddenForm(infoOf(H3.hwnd)) && !anywhereOnScreen(infoOf(H3.hwnd).rect));
  note(`F: 層のログ ${logs.filter(l => l.startsWith('L8:') && /(untracked|opened|placement)/.test(l)).map(l => l.slice(4)).join(' | ')}`);
  L8.stopGuard();

  // 最後: 専用の Chrome 以外には、何も届いていない
  console.log('\nまとめ');
  check('専用の Chrome 以外の窓に変える操作を 1 度も出していない', blocked.length === 0, JSON.stringify(blocked));
  check('起こした chrome.exe は全て専用の User Data（--user-data-dir）つき', spawns.length > 0 && spawns.every(a => a[0] === `--user-data-dir=${userDataDir}`));
  const others1 = JSON.stringify(othersSnapshot());
  if (others0 === others1) note('利用者の Chrome の窓の写し（位置・スタイル・見え方）は、始める前と同じ');
  else note('利用者の Chrome の窓の写しが、始める前と違う（利用者が窓を動かした・開閉した可能性。この script は届かない。blocked が 0 件であることが本体の確かめ）');
} catch (error) {
  failures.push(`error: ${error?.message ?? error}`);
  console.log(`error: ${error?.stack ?? error}`);
} finally {
  for (const layer of layers) { try { layer.stopGuard(); } catch { /* 止まっている */ } }
  try { await observer?.cmd('Browser.close'); } catch { /* 閉じている */ }
  observer?.close();
  await sleep(2000);
  try { fs.rmSync(fakeLocal, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* Chrome がまだ握っている */ }
  if (failures.length) { console.log('--- spawns'); for (const a of spawns.slice(-12)) console.log(a.join(' ')); console.log('--- logs'); for (const line of logs.slice(-60)) console.log(line); }
}
console.log(failures.length ? `\n失敗 ${failures.length} 件` : '\n全て通過');
process.exit(failures.length ? 1 : 0);
