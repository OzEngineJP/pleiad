import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPortChromeOs, unsupportedChromeOs } from '../../core/chrome/os.mjs';

const require = createRequire(import.meta.url);
const { createWin32ChromeOs, WM_CLOSE, WS_EX_TRANSPARENT, WS_EX_TOOLWINDOW, WS_EX_APPWINDOW, WS_EX_LAYERED } = require('../../desktop/chrome-os/win32.cjs');
const { createMacChromeOs } = require('../../desktop/chrome-os/mac.cjs');
const { createChromeOs, attachChromeOs } = require('../../desktop/chrome-os/index.cjs');

export const name = 'chrome-os';
export const title = 'Chrome への接続の OS の層（Windows）: 確認の窓の見つけ方・前面化・返す・閉じる・使えない OS、エージェントの窓（ブラウザーの場所・chrome.exe の起こし方・窓の見つけ方・隠す／戻す・前面の見張り。偽の Win32 の表と偽の spawn。本物の窓には触らない）';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CODE = 'C:\\Users\\x\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe';
const NOTEPAD = 'C:\\Windows\\System32\\notepad.exe';
const EXPLORER = 'C:\\Windows\\explorer.exe';

/**
 * 状態を持つ偽の Win32 の表。物理画素 = 150%（dpi 144）の画面。
 * inputAgeMs: 最後の人の入力からの経過（GetLastInputInfo の代役）。null は「分からない」（既定。古い層・取れないとき）
 */
function fakeWin32({ directForeground = true } = {}) {
  const calls = [];
  const windows = new Map();
  const exes = new Map([[10, CHROME], [11, CHROME], [20, CODE], [30, NOTEPAD], [40, EDGE], [50, EXPLORER]]);
  const w = {
    calls, windows,
    inputAgeMs: null,
    lastInputAgeMs: () => w.inputAgeMs,
    fg: 0,
    attached: false,
    directForeground,
    add(hwnd, props) {
      windows.set(hwnd, { hwnd, pid: 10, title: '', className: 'Chrome_WidgetWin_1', visible: true, iconic: false, cloaked: false, owner: 0, dpi: 144, thread: hwnd,
        rect: { left: 0, top: 0, right: 1040, bottom: 531 }, exStyle: 0, hung: false, aumid: null, ...props });
      return hwnd;
    },
    topLevelWindows: () => [...windows.keys()],
    windowInfo(hwnd) { const x = windows.get(hwnd); if (!x) throw new Error('no window'); return { ...x }; },
    processPath: pid => exes.get(pid) ?? null,
    windowAumid: hwnd => windows.get(hwnd)?.aumid ?? null,
    dpiForWindow: hwnd => windows.get(hwnd)?.dpi ?? 96,
    ownerOf: hwnd => windows.get(hwnd)?.owner ?? 0,
    foreground: () => w.fg,
    setForeground(hwnd) { calls.push(['setForeground', hwnd, w.attached]); if (w.directForeground || w.attached) { w.fg = hwnd; return true; } return false; },
    showWindow(hwnd, cmd) { calls.push(['showWindow', hwnd, cmd]); if (cmd === 9) windows.get(hwnd).iconic = false; if (cmd === 0) windows.get(hwnd).visible = false; if (cmd === 8 || cmd === 4) windows.get(hwnd).visible = true; return true; },
    isWindow: hwnd => windows.has(hwnd),
    setExStyle(hwnd, value) { calls.push(['setExStyle', hwnd, value]); windows.get(hwnd).exStyle = value >>> 0; return true; },
    setWindowPos(hwnd, x, y, cx, cy, flags) {
      calls.push(['setWindowPos', hwnd, x, y, cx, cy, flags]);
      const wnd = windows.get(hwnd), width = wnd.rect.right - wnd.rect.left, height = wnd.rect.bottom - wnd.rect.top;
      const left = flags & 0x2 ? wnd.rect.left : x, top = flags & 0x2 ? wnd.rect.top : y;
      const nw = flags & 0x1 ? width : cx, nh = flags & 0x1 ? height : cy;
      wnd.rect = { left, top, right: left + nw, bottom: top + nh };
      return true;
    },
    setLayeredAlpha(hwnd, alpha) { calls.push(['setLayeredAlpha', hwnd, alpha]); windows.get(hwnd).alpha = alpha; return true; },
    /** GetLayeredWindowAttributes の代役（透明度。layered でない・取れない窓は null） */
    layeredAlpha: hwnd => { const alpha = windows.get(hwnd)?.alpha; return typeof alpha === 'number' ? alpha : null; },
    displays: [{ handle: 1, x: 0, y: 0, width: 2560, height: 1440, primary: true, dpi: 144 }, { handle: 2, x: 2560, y: 0, width: 1920, height: 1080, primary: false, dpi: 96 }],
    monitors: () => w.displays.map(d => ({ ...d })),
    listenerPid: port => (port === 9222 ? 10 : null),   // つないだ Chrome（pid 10）がポート 9222 を待ち受けている
    registry: {},
    registryString: (hive, subkey, name) => w.registry[`${hive}|${subkey}|${name}`] ?? null,
    bringToTop(hwnd) { calls.push(['bringToTop', hwnd]); return true; },
    windowThread: hwnd => windows.get(hwnd)?.thread ?? 0,
    currentThread: () => 1,
    attachThreadInput(from, to, on) { calls.push(['attachThreadInput', from, to, on]); w.attached = on; return true; },
    postMessage(hwnd, msg, wp, lp) { calls.push(['postMessage', hwnd, msg, wp, lp]); return true; },
    setTopmost(hwnd, on) { calls.push(['setTopmost', hwnd, on]); windows.get(hwnd).topmost = on; return true; },
  };
  return w;
}

/** 実機の確認の窓の形（694×354 物理画素・dpi 144・ブラウザーの窓が持ち主・題は日本語） */
const DIALOG = { title: 'リモート デバッグを許可しますか？', rect: { left: 100, top: 100, right: 794, bottom: 454 }, owner: 900 };
const callNames = w => w.calls.map(c => c[0]).join();

export default async function (t) {
  // ===== findPermissionDialog =====
  {
    const w = fakeWin32();
    w.add(900, { title: 'ふつうの Chrome の窓', rect: { left: 0, top: 0, right: 3840, bottom: 2160 } });
    w.add(901, { title: 'Pleiad', pid: 20, rect: { left: 0, top: 0, right: 1000, bottom: 600 } });   // Electron のアプリ（同じクラス）
    w.add(902, { title: 'メモ帳', className: 'Notepad', pid: 30 });
    const os = createWin32ChromeOs({ win32: w });
    const snap = os.snapshotWindows();
    t.ok('snapshotWindows は chrome.exe・msedge.exe のブラウザーの窓だけ（Electron のアプリ・ほかのクラスは入らない）', JSON.stringify(snap) === JSON.stringify(['900']), JSON.stringify(snap));
    t.ok('新しい窓が無ければ null', os.findPermissionDialog({ since: snap }) === null);

    w.add(910, DIALOG);
    const hit = os.findPermissionDialog({ since: snap });
    t.ok('写しに無い・小さい・ブラウザーの窓の確認（題が既知）を返す', hit?.id === '910', JSON.stringify(hit));

    t.ok('写しに入っている窓は返さない（since で除く）', os.findPermissionDialog({ since: [...snap, '910'] }) === null);
    w.add(911, { title: 'ふつうの新しい Chrome の窓', rect: { left: 0, top: 0, right: 3000, bottom: 1800 } });
    w.add(912, { title: 'リモート デバッグを許可しますか？', pid: 20, rect: DIALOG.rect, owner: 900 });
    w.add(913, { title: 'リモート デバッグを許可しますか？', ...{ rect: DIALOG.rect, owner: 900 }, visible: false });
    w.add(914, { title: 'リモート デバッグを許可しますか？', ...{ rect: DIALOG.rect, owner: 900 }, iconic: true });
    const again = os.findPermissionDialog({ since: [...snap, '910'] });
    t.ok('大きな新しい窓・ほかの実行ファイルの窓・見えない窓・最小化の窓は返さない', again === null, JSON.stringify(again));

    // 外形は DIP で見る: 150% で 1500×1000 物理画素 = 1000×667 DIP は小さい、1600 物理画素 = 1067 DIP は大きい
    const d2 = fakeWin32(); const os2 = createWin32ChromeOs({ win32: d2 });
    d2.add(920, { ...DIALOG, rect: { left: 0, top: 0, right: 1500, bottom: 1000 } });
    t.ok('外形は DIP で比べる（150% で 1500×1000 物理画素 = 1000×667 DIP は確認の大きさに入る）', os2.findPermissionDialog({ since: [] })?.id === '920');
    d2.windows.get(920).rect = { left: 0, top: 0, right: 1600, bottom: 1000 };
    t.ok('1600 物理画素（約 1067 DIP）は大きすぎる', os2.findPermissionDialog({ since: [] }) === null);

    // 題が知らない言語でも、ブラウザーの窓が持ち主の窓が 1 つだけなら確認とみなす。持ち主が無い・複数あるときは返さない
    const d3 = fakeWin32(); const os3 = createWin32ChromeOs({ win32: d3 });
    d3.add(930, { ...DIALOG, title: 'Autoriser le débogage à distance ?' });
    t.ok('題が未知の言語でも、持ち主のある新しい小さな窓が 1 つなら確認', os3.findPermissionDialog({ since: [] })?.id === '930');
    d3.add(931, { ...DIALOG, title: 'Autre chose' });
    t.ok('題が未知で候補が 2 つなら返さない（取り違えて閉じない）', os3.findPermissionDialog({ since: [] }) === null);
    const d4 = fakeWin32(); const os4 = createWin32ChromeOs({ win32: d4 });
    d4.add(940, { ...DIALOG, title: 'Un petit popup', owner: 0 });
    t.ok('題が未知で持ち主も無い小さな窓（利用者のポップアップ）は返さない', os4.findPermissionDialog({ since: [] }) === null);
    d4.add(941, { ...DIALOG, title: 'Remote debugging prompt', owner: 0 });
    t.ok('英語の題（remote debugging）は題で見つける', os4.findPermissionDialog({ since: [] })?.id === '941');

    // 別の User Data の Chrome（同じ chrome.exe・同じクラス）が同時に動いていても、ポートの持ち主の窓だけを見る。
    // pid 10 = 利用者の Chrome、pid 11 = 確かめ専用の Chrome（ポート 9222 を待ち受ける）
    const d5 = fakeWin32(); const os5 = createWin32ChromeOs({ win32: d5 });
    d5.listenerPid = port => (port === 9222 ? 11 : null);
    d5.add(950, { ...DIALOG, pid: 10 });
    t.ok('ポートの持ち主でない Chrome の確認の窓（題が一致していても）は返さない', os5.findPermissionDialog({ since: [], port: 9222 }) === null);
    d5.add(951, { ...DIALOG, pid: 11 });
    t.ok('ポートの持ち主の Chrome の窓だけを返す', os5.findPermissionDialog({ since: [], port: 9222 })?.id === '951');
    t.ok('port が無ければ今までどおり絞らない（先に見つかる題が一致の窓）', os5.findPermissionDialog({ since: [] })?.id === '950');
    t.ok('持ち主が分からないポート（待ち受けが無い）は絞らない', os5.findPermissionDialog({ since: [], port: 9333 })?.id === '950');
    d5.listenerPid = () => { throw new Error('iphlpapi'); };
    t.ok('持ち主を引けなくても投げない（絞らない）', os5.findPermissionDialog({ since: [], port: 9222 })?.id === '950');
    t.ok('不正な port（文字列・範囲外）は無視する', os5.findPermissionDialog({ since: [], port: '9222' })?.id === '950' && os5.findPermissionDialog({ since: [], port: 70000 })?.id === '950');
    const d6 = fakeWin32(); const os6 = createWin32ChromeOs({ win32: d6 });
    d6.add(960, { ...DIALOG, pid: 10 });
    t.ok('listenerPid の無い表（古い層）でも動く', os6.findPermissionDialog({ since: [], port: 9222 })?.id === '960');
  }

  // ===== raise =====
  {
    const w = fakeWin32({ directForeground: true });
    w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30, thread: 77 });
    w.add(910, DIALOG);
    w.fg = 1;
    const os = createWin32ChromeOs({ win32: w });
    const ref = os.findPermissionDialog({ since: [] });
    const r = os.raise(ref);
    t.ok('SetForegroundWindow で前面が変われば direct。AttachThreadInput は使わない', r.ok && r.method === 'direct' && w.fg === 910 && !callNames(w).includes('attachThreadInput'), callNames(w));

    const a = fakeWin32({ directForeground: false });
    a.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30, thread: 77 });
    a.add(910, DIALOG);
    a.fg = 1;
    const osA = createWin32ChromeOs({ win32: a });
    const refA = osA.findPermissionDialog({ since: [] });
    const rA = osA.raise(refA);
    const order = a.calls.map(c => c[0] === 'attachThreadInput' ? `attach(${c[3]})` : c[0]).join();
    t.ok('前面が変わらなければ AttachThreadInput(自分, 前面のスレッド, true) → BringWindowToTop → SetForegroundWindow → AttachThreadInput(…, false) の順で attach',
      rA.ok && rA.method === 'attach' && a.fg === 910 && order === 'setForeground,attach(true),bringToTop,setForeground,attach(false)', order);
    t.ok('attach の相手は前面の窓のスレッド', a.calls.find(c => c[0] === 'attachThreadInput')?.slice(1, 3).join() === '1,77');

    const f = fakeWin32({ directForeground: false });
    f.add(910, DIALOG); f.fg = 910;   // 前面が自分と同じスレッド: attach できない（同じなら attach しない）
    f.add(2, { title: 'x', thread: 1, pid: 30, className: 'Notepad' });
    f.fg = 2;
    f.attachThreadInput = () => false;
    f.setForeground = () => false;
    const osF = createWin32ChromeOs({ win32: f });
    t.ok('どの手でも前面にならなければ failed（投げない）', osF.raise(osF.findPermissionDialog({ since: [] })).method === 'failed');

    const m = fakeWin32();
    m.add(910, { ...DIALOG, iconic: true });
    const osM = createWin32ChromeOs({ win32: m });
    // 最小化の窓は findPermissionDialog が返さないので、前面の窓として出た ref（最小化）を raise する
    m.fg = 910;
    const fg = osM.foreground();
    m.fg = 0;
    osM.raise({ id: fg.id });
    t.ok('最小化の窓は SW_RESTORE（9）で戻してから前面にする', m.calls[0].join() === 'showWindow,910,9' && m.fg === 910, JSON.stringify(m.calls));
    t.ok('知らない ref には何もしない', osM.raise({ id: '12345' }).method === 'unknown' && osM.raise(null).ok === false && osM.raise({ id: 5 }).ok === false);
  }

  // ===== yieldForeground =====
  {
    const w = fakeWin32({ directForeground: true });
    w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30, thread: 77 });
    w.add(910, DIALOG);
    w.fg = 1;
    const os = createWin32ChromeOs({ win32: w });
    const notes = os.foreground();
    const dialog = os.findPermissionDialog({ since: [] });
    t.ok('確認が前面でなければ何もしない', os.yieldForeground(dialog, { to: notes }) === false && w.calls.length === 0);
    w.fg = 910;
    t.ok('確認が前面なら、直前の前面（foreground() で出した ref）へ raise と同じ手順で返す', os.yieldForeground(dialog, { to: notes }) === true && w.fg === 1, JSON.stringify(w.calls));
    t.ok('知らない to には返さない', os.yieldForeground(dialog, { to: { id: '999' } }) === false);
  }

  // ===== foreground =====
  {
    const w = fakeWin32();
    w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30 });
    w.add(2, { title: 'Chrome', pid: 10 });
    const os = createWin32ChromeOs({ win32: w });
    w.fg = 1;
    t.ok('foreground() はブラウザーの窓かを添える（メモ帳は false）', JSON.stringify(os.foreground()) === JSON.stringify({ id: '1', browser: false }));
    w.fg = 2;
    t.ok('ブラウザーの窓は browser: true', os.foreground()?.browser === true);
    w.fg = 0;
    t.ok('前面が無ければ null', os.foreground() === null);
  }

  // ===== close =====
  {
    const w = fakeWin32();
    w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30 });
    w.add(910, DIALOG);
    w.fg = 1;
    const os = createWin32ChromeOs({ win32: w });
    const user = os.foreground();
    t.ok('foreground() で出した ref（利用者の窓）には PostMessageW を呼ばない', os.close(user) === false && !callNames(w).includes('postMessage'));
    t.ok('出していない ref には呼ばない', os.close({ id: '910' }) === false && os.close({ id: '777' }) === false && os.close(null) === false);
    const dialog = os.findPermissionDialog({ since: [] });
    t.ok('確認の ref には WM_CLOSE（0x0010）', os.close(dialog) === true && w.calls.at(-1).join() === `postMessage,910,${WM_CLOSE},0,0` && WM_CLOSE === 0x0010, JSON.stringify(w.calls.at(-1)));
    // 確認の窓が前面の窓として出し直されても、閉じてよい印は落ちない
    w.fg = 910;
    os.foreground();
    t.ok('確認が前面の窓として ref を出し直されても閉じられる', os.close(dialog) === true);
    // 窓のハンドルが別のアプリに再利用されたら閉じない
    w.windows.get(910).pid = 30; w.windows.get(910).className = 'Notepad';
    const before = w.calls.length;
    t.ok('同じハンドルが別のアプリの窓になっていたら閉じない', os.close(dialog) === false && w.calls.length === before);
  }

  // ===== index.cjs: 使えない OS・parentPort の往復 =====
  {
    for (const [platform, win32, reason, expect] of [['darwin', null, 'native', 'native'], ['linux', {}, 'native', 'platform'], ['win32', null, 'native', 'native'], ['win32', null, 'platform', 'platform']]) {
      const os = createChromeOs({ platform, win32, reason });
      const caps = os.capabilities();
      t.ok(`${platform}${win32 ? '' : '（ネイティブ層なし）'} → supported: false / ${expect}、どの口も null・false で投げない`,
        caps.supported === false && caps.reason === expect && os.snapshotWindows() === null && os.findPermissionDialog({ since: [] }) === null
        && os.allowPermission({ id: '1' }) === false && os.enableRemoteDebugging({}).ok === false
        && os.raise({ id: '1' }).ok === false && os.yieldForeground({ id: '1' }, {}) === false && os.foreground() === null && os.close({ id: '1' }) === false
        && os.locateBrowser({}) === null && os.launchWindow({}).ok === false && os.findWindowByNonce('a') === null && os.findWindowByBounds({}) === null
        && os.hiddenSpot() === null && os.conceal({ id: '1' }) === false && os.reveal({ id: '1' }) === false && os.release({ id: '1' }) === false && os.reconceal() === 0);
    }
    const win = createChromeOs({ platform: 'win32', win32: fakeWin32() });
    const features = win.capabilities().features;
    t.ok('Windows と win32 の表があれば supported（機能は dialog・raise・launch・conceal・watch・bounds）', win.capabilities().supported === true
      && ['dialog', 'raise', 'launch', 'conceal', 'watch', 'bounds'].every(name => features[name] === true), JSON.stringify(features));
  }
  {
    // core の parentPortChromeOs ⇄ main の attachChromeOs ⇄ 偽の Win32
    const w = fakeWin32();
    w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30 });
    w.fg = 1;
    const toWorker = [], toPort = [];
    const worker = { on: (type, fn) => toWorker.push(fn), postMessage: m => queueMicrotask(() => toPort.forEach(fn => fn({ data: m }))) };
    const port = { on: (type, fn) => toPort.push(fn), postMessage: m => queueMicrotask(() => toWorker.forEach(fn => fn(m))) };
    const logs = [];
    const core = parentPortChromeOs(port, { timeoutMs: 200, readyWaitMs: 200 });
    t.ok('main の層が付く前は pending（supported: false）', core.capabilities().supported === false && core.capabilities().reason === 'pending');
    attachChromeOs(worker, { chromeOs: createChromeOs({ platform: 'win32', win32: w }), log: l => logs.push(l) });
    const caps = await core.ready();
    t.ok('chrome-os-ready を受けて supported になる', caps.supported === true && core.capabilities().features.raise === true);
    w.add(910, DIALOG);
    const dialog = await core.findPermissionDialog({ since: (await core.snapshotWindows()).filter(id => id !== '910') });
    t.ok('依頼と応答が往復する（snapshotWindows・findPermissionDialog）', dialog?.id === '910', JSON.stringify(dialog));
    const fg = await core.foreground();
    t.ok('foreground の往復', fg?.id === '1' && fg.browser === false);
    t.ok('raise の往復（ref を JSON で渡す）', (await core.raise(dialog)).method === 'direct' && w.fg === 910);
    t.ok('yieldForeground の往復', await core.yieldForeground(dialog, { to: fg }) === true && w.fg === 1);
    t.ok('close の往復', await core.close(dialog) === true && w.calls.at(-1)[0] === 'postMessage');
    // 知らない action は断る（口の外のものは呼ばない）
    const raw = [];
    toPort.push(m => raw.push(m.data));
    worker.postMessage = m => queueMicrotask(() => toPort.forEach(fn => fn({ data: m })));
    toWorker.forEach(fn => fn({ type: 'chrome-os', id: 'x1', action: 'minimizeAll', args: {} }));
    toWorker.forEach(fn => fn({ type: 'chrome-os', id: 'x2', action: '__proto__', args: {} }));
    await new Promise(r => setTimeout(r, 20));
    t.ok('知らない action は ok: false で断る', raw.filter(m => m.type === 'chrome-os-result').every(m => m.ok === false) && raw.filter(m => m.type === 'chrome-os-result').length === 2, JSON.stringify(raw));
  }
  {
    // 使えない層・port が無い・main が答えない
    const none = parentPortChromeOs(null);
    t.ok('port が無い（Electron でない）→ no-desktop の口で、どの口も null・false', none.capabilities().supported === false && none.capabilities().reason === 'no-desktop' && await none.snapshotWindows() === null && await none.close({ id: '1' }) === false);
    const sent = [];
    const silent = parentPortChromeOs({ on() {}, postMessage: m => sent.push(m) }, { readyWaitMs: 20, timeoutMs: 20 });
    const caps = await silent.ready();
    t.ok('main が chrome-os-ready を返さなければ、待った後に supported: false（no-desktop）', caps.supported === false && caps.reason === 'no-desktop');
    t.ok('起動時に chrome-os-ready-request を送る', sent[0]?.type === 'chrome-os-ready-request');
    const uns = unsupportedChromeOs('platform');
    t.ok('unsupportedChromeOs はテスト・ほかの OS の既定（supported: false）', uns.capabilities().supported === false && (await uns.ready()).reason === 'platform');
    // ready の後に main が unsupported を返した → 呼び出しは送らず fallback
    const posts = [];
    let handler;
    const port2 = { on: (type, fn) => { handler = fn; }, postMessage: m => posts.push(m) };
    const core2 = parentPortChromeOs(port2);
    handler({ data: { type: 'chrome-os-ready', supported: false, reason: 'platform' } });
    t.ok('unsupported を受けたら、依頼を main へ送らず null・false を返す', await core2.findPermissionDialog({ since: [] }) === null && posts.every(m => m.type !== 'chrome-os'));
  }
  {
    // ready が重なる（更新の先で、main の起動時の ready と core の chrome-os-ready-request への返事が重なって届く）
    const posts = [];
    let handler;
    const port = { on: (type, fn) => { if (type === 'message') handler = fn; }, postMessage: m => posts.push(m) };
    const core = parentPortChromeOs(port, { timeoutMs: 2000, readyWaitMs: 200 });
    const say = data => handler({ data });
    const ready = epoch => say({ type: 'chrome-os-ready', supported: true, features: { dialog: true, raise: true }, ...(epoch ? { epoch } : {}) });
    const requestIdOf = () => posts.filter(m => m.type === 'chrome-os').at(-1).id;
    let fired = 0;
    core.onReady(() => { fired++; });
    ready('main-1');
    const inFlight = core.snapshotWindows();
    const id1 = requestIdOf();
    ready('main-1');
    t.ok('同じ main の ready が重なっても、処理中の呼び出しを失敗にしない（答えが返る）。層は入れ替わっていない', (say({ type: 'chrome-os-result', id: id1, ok: true, result: ['5'] }), JSON.stringify(await inFlight) === '["5"]') && core.generation() === 0 && core.capabilities().supported === true);
    t.ok('重なった ready でも onReady は呼ぶ（聞き手は引き継ぎ直せる）', fired === 2);
    const second = core.snapshotWindows();
    const id2 = requestIdOf();
    ready();
    t.ok('epoch の無い ready も、処理中の呼び出しを失敗にしない', (say({ type: 'chrome-os-result', id: id2, ok: true, result: ['6'] }), JSON.stringify(await second) === '["6"]') && core.generation() === 0);
    const third = core.adoptAgent('fake:hw1');
    ready('main-2');
    t.ok('main が替わった（epoch が違う）ready では、処理中の呼び出しを失敗（null）で返し、層の世代が進む', await third === null && core.generation() === 1 && core.capabilities().supported === true);
    // 失敗にした呼び出しへの遅い答えは無視する（落ちない）
    say({ type: 'chrome-os-result', id: requestIdOf(), ok: true, result: { id: 'late' } });
    const fourth = core.snapshotWindows();
    ready('main-2');
    say({ type: 'chrome-os-result', id: requestIdOf(), ok: true, result: [] });
    t.ok('替わった後の main の重なった ready は、また失敗にしない', JSON.stringify(await fourth) === '[]' && core.generation() === 1);
  }
  {
    // 切れる（付け直す口）: 世代が進む
    const handlers = { message: [], connect: [], disconnect: [] };
    const port = { resumable: true, on: (type, fn) => handlers[type]?.push(fn), postMessage: () => true };
    const core = parentPortChromeOs(port, { timeoutMs: 2000, readyWaitMs: 200 });
    handlers.message.forEach(fn => fn({ data: { type: 'chrome-os-ready', supported: true, features: { dialog: true }, epoch: 'main-1' } }));
    handlers.disconnect.forEach(fn => fn());
    t.ok('main との縁が切れたら、層の世代が進む（pending に戻る）', core.generation() === 1 && core.capabilities().reason === 'pending');
  }
  {
    // main の側: 起動時の ready と chrome-os-ready-request への返事は同じ epoch。別の attach（main の入れ替わり）は別の epoch
    const readyOf = () => {
      const sent = [];
      const handlers = [];
      attachChromeOs({ on: (type, fn) => handlers.push(fn), postMessage: m => sent.push(m) }, { chromeOs: createChromeOs({ platform: 'win32', win32: fakeWin32() }), log: () => {} });
      handlers.forEach(fn => fn({ type: 'chrome-os-ready-request' }));
      return sent.filter(m => m.type === 'chrome-os-ready');
    };
    const [first, reply] = readyOf();
    const [other] = readyOf();
    t.ok('main の chrome-os-ready は epoch を持つ。起動時と chrome-os-ready-request への返事は同じ epoch', typeof first.epoch === 'string' && first.epoch.length >= 8 && reply.epoch === first.epoch, JSON.stringify([first, reply]));
    t.ok('別の main（入れ替わった attach）は別の epoch', other.epoch !== first.epoch);
  }

  // ===== エージェントの窓: ブラウザーの場所・chrome.exe の起こし方 =====
  const NONCE = '0123456789abcdef';
  const NONCE_URL = `data:text/html,<title>PLY-${NONCE}</title>`;
  const APP_PATHS = 'Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe';
  const ENV = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' };
  const fakeSpawn = () => {
    const spawned = [];
    const spawn = (exe, args, options) => { spawned.push({ exe, args, options }); return { on() {}, unref() {}, pid: 77 }; };
    return { spawned, spawn };
  };
  {
    const w = fakeWin32();
    const present = new Set();
    const { spawned, spawn } = fakeSpawn();
    const os = createWin32ChromeOs({ win32: w, env: ENV, exists: p => present.has(p), spawn });
    const exeOf = browser => { os.launchWindow({ browser, profileDir: 'Default', url: NONCE_URL, nonce: NONCE }); return spawned.at(-1)?.exe; };
    t.ok('どこにも無ければ locateBrowser は null', os.locateBrowser({}) === null && os.locateBrowser({ product: 'firefox' }) === null);
    const hklm = 'D:\\Chrome\\hklm\\chrome.exe', hkcu = 'D:\\Chrome\\hkcu\\chrome.exe';
    w.registry[`HKLM|${APP_PATHS}|`] = hklm; present.add(hklm);
    t.ok('レジストリの App Paths（HKLM）の chrome.exe を見つける', exeOf(os.locateBrowser({})) === hklm);
    w.registry[`HKCU|${APP_PATHS}|`] = `"${hkcu}"`; present.add(hkcu);
    t.ok('HKCU を HKLM より先に見る（引用符つきの値も読む）', exeOf(os.locateBrowser({})) === hkcu);
    present.delete(hkcu);
    t.ok('ファイルが無い候補は飛ばして、次の候補を使う', exeOf(os.locateBrowser({})) === hklm);
    w.registry[`HKCU|${APP_PATHS}|`] = 'C:\\Windows\\System32\\notepad.exe'; present.add('C:\\Windows\\System32\\notepad.exe');
    delete w.registry[`HKLM|${APP_PATHS}|`];
    t.ok('chrome.exe でない実行ファイルは使わない（レジストリが書き換えられていても）', os.locateBrowser({}) === null);
    delete w.registry[`HKCU|${APP_PATHS}|`];
    const fallback = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
    present.add(fallback); present.add('C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe');
    t.ok('レジストリに無ければ既定の 3 か所（Program Files → Program Files (x86) → LOCALAPPDATA の順）', exeOf(os.locateBrowser({})) === fallback);
    const browser = os.locateBrowser({});
    t.ok('locateBrowser は実行ファイルのパスを渡さず、層が出した id だけを返す', typeof browser.id === 'string' && browser.product === 'chrome' && !JSON.stringify(browser).includes('chrome.exe'));
  }
  {
    const w = fakeWin32();
    const { spawned, spawn } = fakeSpawn();
    const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const os = createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === exe, spawn });
    const browser = os.locateBrowser({});
    const base = { browser, profileDir: 'Profile 1', url: NONCE_URL, nonce: NONCE };
    const result = os.launchWindow({ ...base, userDataDir: 'C:\\Users\\x\\dev\\pleiad-chrome-test', position: { x: 5480, y: 0 }, size: { width: 1100, height: 720 } });
    const call = spawned.at(-1);
    t.ok('chrome.exe を --user-data-dir・--profile-directory・--new-window・--window-position・--window-size・URL の順の引数で起こす', result.ok === true && call.exe === exe
      && JSON.stringify(call.args) === JSON.stringify(['--user-data-dir=C:\\Users\\x\\dev\\pleiad-chrome-test', '--profile-directory=Profile 1', '--new-window', '--window-position=5480,0', '--window-size=1100,720', NONCE_URL]), JSON.stringify(call));
    t.ok('切り離して起こす（detached・stdio なし）', call.options.detached === true && call.options.stdio === 'ignore');
    os.launchWindow(base);
    t.ok('userDataDir が無ければ --user-data-dir を付けない（既定の User Data）', spawned.at(-1).args.every(a => !a.startsWith('--user-data-dir')) && spawned.at(-1).args.includes('--profile-directory=Profile 1'));
    const before = spawned.length;
    const rejects = [
      ['層が出していない browser', { ...base, browser: { id: 'b999' } }], ['browser の id でないもの', { ...base, browser: { id: 'C:\\Windows\\notepad.exe' } }],
      ['親の道を含むプロフィール', { ...base, profileDir: '..\\Default' }], ['ハイフンで始まるプロフィール（引数の注入）', { ...base, profileDir: '--evil' }], ['空のプロフィール', { ...base, profileDir: '' }],
      ['短い nonce', { ...base, nonce: 'abc' }], ['nonce を含まない URL', { ...base, url: 'data:text/html,<title>x</title>' }], ['data: でない URL', { ...base, url: `https://example.com/${NONCE}` }],
      ['相対の userDataDir', { ...base, userDataDir: 'relative\\dir' }], ['改行を含む userDataDir', { ...base, userDataDir: 'C:\\a\nb' }],
    ];
    const failed = rejects.filter(([, args]) => os.launchWindow(args).ok !== false).map(([name]) => name);
    t.ok('入力が不正なら chrome.exe を起こさない', failed.length === 0 && spawned.length === before, failed.join());
    const throwing = createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === exe, spawn: () => { throw new Error('spawn EACCES'); } });
    t.ok('起こせなくても投げず ok: false', throwing.launchWindow({ ...base, browser: throwing.locateBrowser({}) }).ok === false);
  }

  // ===== エージェントの窓: 窓の見つけ方（題の nonce・外形） =====
  {
    const w = fakeWin32();
    w.add(500, { title: `PLY-${NONCE} - Google Chrome`, rect: { left: 0, top: 0, right: 1650, bottom: 1080 } });
    w.add(501, { title: `PLY-${NONCE} - Pleiad`, pid: 20 });                          // Electron のアプリ（同じクラス）
    w.add(502, { title: `PLY-fedcba9876543210 - Google Chrome` });
    const os = createWin32ChromeOs({ win32: w });
    t.ok('findWindowByNonce は題に nonce を持つブラウザーの窓（Electron のアプリの窓・別の nonce の窓は除く）', os.findWindowByNonce(NONCE)?.id === '500');
    t.ok('nonce が無い・形が違うときは null', os.findWindowByNonce('0000000000000000') === null && os.findWindowByNonce('PLY') === null && os.findWindowByNonce(null) === null);
    // 外形（DIP）: 150% で 486×447 物理画素 = 324×298 DIP の popup が左上に出た
    const b = fakeWin32();
    b.add(600, { title: 'about:blank - Google Chrome', rect: { left: 0, top: 0, right: 486, bottom: 447 } });
    const ob = createWin32ChromeOs({ win32: b });
    const popup = ob.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } });
    t.ok('findWindowByBounds は外形（DIP。150% の物理画素を換算）が合う窓を返す', popup?.id === '600');
    t.ok('すでにエージェントの窓として出した窓は、もう返さない', ob.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } }) === null);
    b.add(601, { title: 'a', rect: { left: 0, top: 0, right: 486, bottom: 447 } });
    b.add(602, { title: 'b', rect: { left: 3, top: 3, right: 489, bottom: 450 } });
    t.ok('合う窓が 2 つあれば曖昧なので null', ob.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } }) === null);
    b.windows.get(601).visible = false; b.windows.get(602).iconic = true;
    t.ok('見えない窓・最小化の窓は候補にしない', ob.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } }) === null);
    b.windows.get(601).visible = true;
    t.ok('許容は 16 DIP（外れていれば見つけない）', ob.findWindowByBounds({ port: 9222, bounds: { left: 100, top: 100, width: 324, height: 298 } }) === null && ob.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } })?.id === '601');
    t.ok('bounds が数でなければ null', ob.findWindowByBounds({ port: 9222, bounds: { left: 'a' } }) === null && ob.findWindowByBounds({}) === null);
  }

  // ===== エージェントの窓: 隠す・戻す・置き直し・解放 =====
  const WS_NOREDIRECTION = 0x200000;
  const winWith = () => {
    const w = fakeWin32();
    w.add(500, { title: `PLY-${NONCE} - Google Chrome`, exStyle: WS_NOREDIRECTION, rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
    w.add(700, { title: 'メモ帳', className: 'Notepad', pid: 30, rect: { left: 2600, top: 100, right: 3400, bottom: 700 } });
    w.fg = 700;
    return w;
  };
  {
    const w = winWith();
    const intervals = [], cleared = [];
    const timers = { setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval: id => cleared.push(id) };
    const os = createWin32ChromeOs({ win32: w, timers, guardMs: 150 });
    const ref = os.findWindowByNonce(NONCE);
    t.ok('hiddenSpot は仮想デスクトップ（全モニター）の右の外', JSON.stringify(os.hiddenSpot()) === JSON.stringify({ x: 5480, y: 0 }), JSON.stringify(os.hiddenSpot()));
    t.ok('conceal は true を返す', os.conceal(ref) === true);
    const win = w.windows.get(500);
    t.ok('窓を仮想デスクトップの右の外へ動かす（大きさは変えない）', win.rect.left === 5480 && win.rect.top === 0 && win.rect.right - win.rect.left === 1600 && win.rect.bottom - win.rect.top === 1080, JSON.stringify(win.rect));
    t.ok('WS_EX_TOOLWINDOW・WS_EX_LAYERED・WS_EX_TRANSPARENT を付け、WS_EX_APPWINDOW は外す（元のスタイルは残す）',
      (win.exStyle & WS_EX_TOOLWINDOW) && (win.exStyle & WS_EX_LAYERED) && (win.exStyle & WS_EX_TRANSPARENT) && !(win.exStyle & WS_EX_APPWINDOW) && (win.exStyle & WS_NOREDIRECTION), win.exStyle.toString(16));
    t.ok('透明度は 0', win.alpha === 0);
    const showCmds = w.calls.filter(c => c[0] === 'showWindow' && c[1] === 500).map(c => c[2]);
    t.ok('タスクバーの札を替えるため、隠して出し直す（SW_HIDE → SW_SHOWNA）。最小化（SW_MINIMIZE）はしない', showCmds.join() === '0,8', showCmds.join());
    t.ok('どの SetWindowPos も SWP_NOACTIVATE を付ける・前面は取らない', w.calls.filter(c => c[0] === 'setWindowPos').every(c => c[6] & 0x10) && !w.calls.some(c => c[0] === 'setForeground'));
    const callsBefore = w.calls.length;
    t.ok('もう一度かけても、スタイルが同じなら隠して出し直さない（置き直しだけ）', os.conceal(ref) === true && w.calls.slice(callsBefore).every(c => c[0] !== 'showWindow' && c[0] !== 'setExStyle'));

    // 層が出した agent の ref 以外には何もしない
    const fg = os.foreground();
    const dialogW = fakeWin32(); dialogW.add(910, DIALOG); const dialogOs = createWin32ChromeOs({ win32: dialogW });
    const dialog = dialogOs.findPermissionDialog({ since: [] });
    const n = w.calls.length;
    t.ok('前面の窓の ref・確認の窓の ref・知らない ref は conceal も reveal もしない', os.conceal(fg) === false && os.reveal(fg) === false && dialogOs.conceal(dialog) === false && os.conceal({ id: '12345' }) === false && os.conceal(null) === false
      && w.calls.length === n && dialogW.calls.length === 0);

    // 前面の見張り
    t.ok('隠している間は見張りが 1 つ動く（150 ms ごと）', intervals.length === 1 && intervals[0].ms === 150);
    w.fg = 700; os.guardTick();
    w.fg = 500;
    os.guardTick();
    t.ok('隠した窓が前面を取ったら、直前の前面（メモ帳）へすぐ返す', w.fg === 700, String(w.fg));
    w.windows.get(700).iconic = true; w.fg = 500; os.guardTick();
    t.ok('直前の前面が最小化されていたら、勝手に戻さない', w.fg === 500 && !w.calls.some(c => c[0] === 'showWindow' && c[1] === 700 && c[2] === 9));
    w.windows.get(700).iconic = false; w.fg = 700; os.guardTick();

    // 戻す
    const near = os.foreground();   // 前面の窓（メモ帳。2 つ目のモニター）
    const beforeReveal = w.calls.length;
    t.ok('reveal は true を返す', os.reveal(ref, { near }) === true);
    t.ok('元のスタイルに戻す（付けた 3 つを外し、元からあるものは残す）・透明度 255', w.windows.get(500).exStyle === WS_NOREDIRECTION && w.windows.get(500).alpha === 255, w.windows.get(500).exStyle.toString(16));
    const r = w.windows.get(500).rect;
    t.ok('near のあるモニター（2 つ目: x 2560〜4480）の中へ戻す・前には出さない', r.left >= 2560 && r.right <= 4480 && r.top >= 0 && !w.calls.slice(beforeReveal).some(c => c[0] === 'setForeground') && w.fg === 700, JSON.stringify(r));
    w.fg = 500; os.guardTick();
    t.ok('戻した窓は見張らない（引き継いで前面にあってよい）', w.fg === 500);
    const afterReveal = w.calls.length;
    t.ok('戻した窓を release したあとは、conceal も reveal もしない', os.release(ref) === true && os.conceal(ref) === false && os.reveal(ref) === false && w.calls.length === afterReveal);
    t.ok('release は窓には触らない・知らない ref には false', os.release(ref) === false);
    os.guardTick();
    t.ok('隠している窓が無くなれば見張りを止める', cleared.length >= 1, JSON.stringify(cleared));
  }
  {
    // 画面の構成が変わったときの置き直し・閉じた窓
    const w = winWith();
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    const ref = os.findWindowByNonce(NONCE);
    os.conceal(ref);
    w.displays = [{ handle: 1, x: 0, y: 0, width: 1920, height: 1080, primary: true, dpi: 96 }];   // 2 つ目のモニターを外した
    w.windows.get(500).rect = { left: 400, top: 300, right: 2000, bottom: 1380 };                  // Windows が画面の中へ寄せた
    t.ok('reconceal は隠している窓を置き直す（新しい右の外へ）', os.reconceal() === 1 && w.windows.get(500).rect.left === 2920 && w.windows.get(500).rect.top === 0, JSON.stringify(w.windows.get(500).rect));
    t.ok('置き直しても透明度 0 のまま', w.windows.get(500).alpha === 0 && (w.windows.get(500).exStyle & WS_EX_TOOLWINDOW) !== 0);
    w.windows.delete(500);
    t.ok('窓が閉じていたら置き直さず、記録も捨てる（投げない）', os.reconceal() === 0 && os.conceal(ref) === false);
    const w2 = winWith();
    const none = createWin32ChromeOs({ win32: { ...w2, monitors: () => [] } });
    t.ok('モニターの一覧が取れないときの右の外は固定の位置', none.hiddenSpot().x === 20000);
  }
  {
    // 見張り: 隠している窓を Chrome が後から画面の中へ動かした（最大化で開いた窓が通常に戻ると、保存していた位置へ動く。透明のまま）。1 秒に 1 回の確認で隠し直す
    let clock = 10_000;
    const w = winWith();
    w.add(501, { title: `PLY-${NONCE.replace(/0/g, '1')} - Google Chrome`, rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
    const logs = [];
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} }, now: () => clock, log: line => logs.push(line) });
    const ref = os.findWindowByNonce(NONCE), shown = os.findWindowByNonce(NONCE.replace(/0/g, '1'));
    os.conceal(ref); os.conceal(shown); os.reveal(shown);   // 501 は引き継ぎで見せている窓
    const shownWin = () => w.windows.get(501);
    const shownBefore = JSON.stringify(shownWin());
    let n = w.calls.length;
    clock += 1000; os.guardTick();
    t.ok('隠した窓が画面の外にあれば、確認しても何もしない', w.calls.slice(n).every(c => c[0] !== 'setWindowPos' && c[0] !== 'setLayeredAlpha'), JSON.stringify(w.calls.slice(n)));
    w.windows.get(500).rect = { left: 35, top: 35, right: 1882, bottom: 1729 };
    clock += 300; os.guardTick();
    t.ok('前の確認から 1 秒より前なら、まだ見ない', w.windows.get(500).rect.left === 35);
    clock += 700; os.guardTick();
    t.ok('隠している窓が画面の中へ動かされていたら、画面の外へ隠し直す（透明のまま）', w.windows.get(500).rect.left === 5480 && w.windows.get(500).rect.top === 0 && w.windows.get(500).alpha === 0
      && logs.some(line => line.includes('concealed again')), JSON.stringify(w.windows.get(500)));
    t.ok('引き継ぎで見せている窓には触らない', JSON.stringify(shownWin()) === shownBefore && shownWin().alpha === 255, JSON.stringify(shownWin()));
    w.windows.get(500).exStyle = (w.windows.get(500).exStyle | WS_EX_APPWINDOW) >>> 0;   // Chrome がスタイルを戻した
    clock += 1000; os.guardTick();
    t.ok('隠している窓のスタイルが外れていたら、付け直す', (w.windows.get(500).exStyle & WS_EX_APPWINDOW) === 0 && (w.windows.get(500).exStyle & WS_EX_TOOLWINDOW) !== 0);
    os.closeAgent(ref);
    w.windows.get(500).rect = { left: 35, top: 35, right: 1882, bottom: 1729 };
    n = w.calls.length;
    clock += 1000; os.guardTick();
    t.ok('閉じる依頼を出した窓は、動かし直さない', w.windows.get(500).rect.left === 35 && !w.calls.slice(n).some(c => c[0] === 'setWindowPos'));
  }
  {
    // 層が出した ref を MAX_REFS で押し出さない（隠している窓の ref が、前面の窓の記録で消えない）
    const w = winWith();
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    const ref = os.findWindowByNonce(NONCE);
    os.conceal(ref);
    for (let i = 0; i < 300; i += 1) { w.add(1000 + i, { title: `x${i}`, pid: 30, className: 'Notepad' }); w.fg = 1000 + i; os.foreground(); }
    t.ok('前面の窓の記録が溢れても、隠している窓の ref は残る', os.reveal(ref) === true);
  }

  {
    // 前面の見張り: まだ隠していない新しい窓（popup）が先に前面を取り、見張りがそれを見た後に隠した → その窓の直前の前面（利用者の窓）へ返す
    // （直前の前面を「今の前面」と覚えると、隠した窓自身を直前と取り違えて返せなかった。実機: 2026-10-07）
    const w = winWith();
    w.add(501, { title: 'about:blank - Google Chrome', rect: { left: 0, top: 0, right: 486, bottom: 447 } });   // popup（150%: 324×298 DIP）
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    os.conceal(os.findWindowByNonce(NONCE));
    w.fg = 700; os.guardTick();
    w.fg = 501; os.guardTick();   // popup が前面を取った。まだ隠していないので見張りは何もしない
    t.ok('隠していない窓が前面を取っただけでは、見張りは返さない', w.fg === 501);
    const popup = os.findWindowByBounds({ port: 9222, bounds: { left: 0, top: 0, width: 324, height: 298 } });
    t.ok('popup の窓を隠すと、その窓が前面なら直前の前面（メモ帳）へすぐ返す（次の周期を待たない）', os.conceal(popup) === true && w.fg === 700, String(w.fg));
    // 見張りが前面を取った窓を一度も見ないまま隠した場合も、その窓が前面になる前の前面（最後に見た前面）へ返す
    w.add(502, { title: 'about:blank - Google Chrome', rect: { left: 10, top: 10, right: 496, bottom: 457 } });
    w.fg = 502;
    const second = os.findWindowByBounds({ port: 9222, bounds: { left: 7, top: 7, width: 324, height: 298 } });
    t.ok('見張りが前面の移り変わりを見る前に隠した窓も、直前の前面へ返す', os.conceal(second) === true && w.fg === 700, String(w.fg));
    // 直前の前面が隠した窓なら、その前までさかのぼる
    w.fg = 500; os.guardTick();   // 隠した窓同士の移り変わり（700 → 500）
    t.ok('隠した窓が前面を取れば返す（さかのぼる先は隠していない窓）', w.fg === 700);
  }

  {
    // 隠した窓が持ち主の窓（翻訳の確認・権限の確認などの吹き出し）も隠す。実機で、翻訳の確認が画面に出て前面を取った（2026-10-07）
    const w = winWith();
    w.add(520, { title: 'このページを翻訳しますか？', owner: 500, rect: { left: 300, top: 150, right: 900, bottom: 400 } });   // 持ち主 = 隠す窓
    w.add(521, { title: 'ほかの Chrome の吹き出し', owner: 700, rect: { left: 400, top: 150, right: 900, bottom: 400 } });   // 持ち主が隠す窓でない
    w.add(522, { title: 'IME', className: 'IME', owner: 500 });                                                          // ブラウザーの窓でない
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    os.conceal(os.findWindowByNonce(NONCE));
    const bubble = w.windows.get(520);
    t.ok('持ち主が隠した窓のブラウザーの窓（吹き出し）も、隠した直後の見張りで隠す（画面の外・透明・タスクバーから外す）', bubble.rect.left === 5480 && bubble.alpha === 0 && (bubble.exStyle & WS_EX_TOOLWINDOW) && (bubble.exStyle & WS_EX_LAYERED) && (bubble.exStyle & WS_EX_TRANSPARENT), JSON.stringify(bubble.rect));
    t.ok('持ち主が隠した窓でない窓・ブラウザーの窓でない窓は触らない', w.windows.get(521).rect.left === 400 && w.windows.get(521).alpha === undefined && w.windows.get(522).alpha === undefined);
    w.add(523, { title: '権限の確認', owner: 500, rect: { left: 350, top: 200, right: 800, bottom: 400 } });
    os.guardTick();
    t.ok('後から出た吹き出しも、次の周期で隠す', w.windows.get(523).rect.left === 5480 && w.windows.get(523).alpha === 0);
    w.displays = [{ handle: 1, x: 0, y: 0, width: 1920, height: 1080, primary: true, dpi: 96 }];
    t.ok('置き直し（reconceal）は吹き出しの窓も対象（親の窓と合わせて 3 つ）', os.reconceal() === 3 && w.windows.get(520).rect.left === 2920);
  }

  // ===== 見直しの修正（第 6 段）: 引き継ぎで窓を戻すとき、隠していた吹き出し（持ち主つきの窓）も見える形に戻す。Pleiad 自身の窓を引ける =====
  {
    const w = winWith();
    w.add(520, { title: 'このページを翻訳しますか？', owner: 500, rect: { left: 300, top: 150, right: 900, bottom: 400 } });   // 持ち主 = 隠す窓
    w.add(521, { title: 'ほかの Chrome の吹き出し', owner: 700, rect: { left: 400, top: 150, right: 900, bottom: 400 } });   // 持ち主が隠す窓でない
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} }, appHwnd: () => 700 });
    const ref = os.findWindowByNonce(NONCE);
    os.conceal(ref);
    t.ok('前提: 吹き出しは隠れている', w.windows.get(520).alpha === 0 && w.windows.get(520).rect.left === 5480);
    const app = os.appWindow();
    t.ok('appWindow は Pleiad の窓の ref（層が覚えた窓。知らない値には何もしない）', app?.id === '700' && os.raise({ id: '999' }).method === 'unknown');
    t.ok('reveal の near に appWindow を渡せる（その窓のあるモニターの中へ戻す）', os.reveal(ref, { near: app }) === true && w.windows.get(500).rect.left >= 2560);
    const bubble = w.windows.get(520);
    t.ok('隠していた吹き出しも見える形に戻す（不透明・タスクバー・マウスを受ける）。画面の中へ', bubble.alpha === 255 && !(bubble.exStyle & WS_EX_TOOLWINDOW) && !(bubble.exStyle & WS_EX_TRANSPARENT) && bubble.rect.left < 5480, JSON.stringify(bubble.rect));
    t.ok('持ち主が隠す窓でない窓は触らない', w.windows.get(521).alpha === undefined && w.windows.get(521).rect.left === 400);
    os.guardTick();
    t.ok('見えている間は、見張りが吹き出しをまた隠さない', bubble.alpha === 255 && bubble.rect.left < 5480);
    t.ok('戻すと、親の窓と一緒に吹き出しもまた隠す', os.conceal(ref) === true && (os.guardTick(), bubble.alpha === 0 && bubble.rect.left === 5480));
    os.stopGuard();
    const none = createWin32ChromeOs({ win32: winWith(), timers: { setInterval: () => 1, clearInterval: () => {} } });
    t.ok('appHwnd が無ければ appWindow は null', none.appWindow() === null);
    const gone = createWin32ChromeOs({ win32: winWith(), timers: { setInterval: () => 1, clearInterval: () => {} }, appHwnd: () => 424242 });
    t.ok('窓がもう無ければ appWindow は null（投げない）', gone.appWindow() === null);
    const bad = createWin32ChromeOs({ win32: winWith(), timers: { setInterval: () => 1, clearInterval: () => {} }, appHwnd: () => { throw new Error('boom'); } });
    t.ok('appHwnd が投げても appWindow は null', bad.appWindow() === null);
  }


  // ===== 見直しの修正: 外形で窓を探すときの絞り込み（つないだ Chrome のプロセス・開く前の写し・許容） =====
  {
    const BOUNDS = { left: 0, top: 0, width: 324, height: 298 };
    const RECT = { left: 0, top: 0, right: 486, bottom: 447 };   // 150%: 324×298 DIP
    const make = () => {
      const w = fakeWin32();
      w.add(600, { title: 'つないだ Chrome の窓', pid: 10, rect: RECT });
      w.add(601, { title: '別の Chrome（別の User Data）の窓', pid: 11, rect: RECT });
      w.add(602, { title: 'Edge の窓', pid: 40, rect: RECT });
      return { w, os: createWin32ChromeOs({ win32: w }) };
    };
    {
      const { os } = make();
      t.ok('port が無ければ採用しない（つないだ Chrome のプロセスが分からない。取り違えて隠さない）', os.findWindowByBounds({ bounds: BOUNDS }) === null);
    }
    {
      const { os } = make();
      t.ok('port の持ち主が分からなければ（待ち受けが無い）採用しない', os.findWindowByBounds({ bounds: BOUNDS, port: 9333 }) === null);
    }
    {
      const { w, os } = make();
      w.listenerPid = () => { throw new Error('iphlpapi'); };
      t.ok('持ち主の引きが失敗しても投げず、採用しない', os.findWindowByBounds({ bounds: BOUNDS, port: 9222 }) === null);
    }
    {
      const { os } = make();
      const hit = os.findWindowByBounds({ bounds: BOUNDS, port: 9222 });
      t.ok('つないだ Chrome のプロセスの窓だけを見る（別の chrome.exe・Edge の窓が同じ外形でも、曖昧にならず選ばない）', hit?.id === '600', JSON.stringify(hit));
    }
    {
      const { os } = make();
      t.ok('呼び出しの前の写し（since）に入っている窓は選ばない', os.findWindowByBounds({ bounds: BOUNDS, port: 9222, since: ['600'] }) === null);
      t.ok('写しに別の窓の印があっても、ほかの窓は選べる', os.findWindowByBounds({ bounds: BOUNDS, port: 9222, since: ['601', '602'] })?.id === '600');
    }
    {
      const { w, os } = make();
      w.windows.get(600).rect = { left: 15, top: 15, right: 501, bottom: 462 };   // 10 DIP ずれた
      t.ok('許容を狭めると（tolerance 2）、少しずれた窓は選ばない', os.findWindowByBounds({ bounds: BOUNDS, port: 9222, tolerance: 2 }) === null);
      t.ok('許容の既定は 16 DIP（同じずれでも選ぶ）。16 を超える値は 16 に丸める', os.findWindowByBounds({ bounds: BOUNDS, port: 9222, tolerance: 500 })?.id === '600');
    }
    {
      // 確認の窓は、エージェントの窓にしない（題や外形が偶然合っても、隠す・見張る対象にならない）
      const w = fakeWin32();
      const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
      w.add(910, { ...DIALOG, title: `リモート デバッグを許可しますか？ PLY-${NONCE}` });
      const dialog = os.findPermissionDialog({ since: [] });
      t.ok('前提: 確認の窓が見つかる', dialog?.id === '910');
      t.ok('確認の窓は、題に nonce があっても findWindowByNonce で返さない・conceal もしない', os.findWindowByNonce(NONCE) === null && os.conceal(dialog) === false && !w.calls.some(c => c[0] === 'setWindowPos' || c[0] === 'setExStyle'));
      const rect = w.windows.get(910).rect;
      const scale = 96 / 144;
      t.ok('確認の窓は、外形で合っても findWindowByBounds で返さない', os.findWindowByBounds({ port: 9222, bounds: { left: rect.left * scale, top: rect.top * scale, width: (rect.right - rect.left) * scale, height: (rect.bottom - rect.top) * scale } }) === null);
      t.ok('確認の窓は、そのまま閉じられる', os.close(dialog) === true && w.calls.some(c => c[0] === 'postMessage' && c[1] === 910 && c[2] === WM_CLOSE));
    }
  }

  // ===== 見直しの修正: 隠した窓の持ち主の吹き出しを隠すとき、確認の窓は隠さない =====
  {
    const w = winWith();
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    os.conceal(os.findWindowByNonce(NONCE));
    // 隠した窓が持ち主になった確認の窓（題が既知）
    w.add(530, { ...DIALOG, owner: 500 });
    os.guardTick();
    const dialogWin = w.windows.get(530);
    t.ok('持ち主が隠した窓でも、確認の窓（題が既知で小さい）は隠さない（利用者が見て、Pleiad が閉じる）', dialogWin.alpha === undefined && dialogWin.rect.left === 100 && !(dialogWin.exStyle & WS_EX_TOOLWINDOW));
    // 題が未知の言語の確認の窓: 層が確認として出していれば、隠さない
    w.add(531, { ...DIALOG, title: 'Autoriser le débogage à distance ?', owner: 500 });
    const ref = os.findPermissionDialog({ since: ['500', '700', '530'] });
    t.ok('前提: 題が未知の確認の窓も、層が確認の窓として出す', ref?.id === '531', JSON.stringify(ref));
    os.guardTick();
    t.ok('層が確認の窓として出した窓は、題が未知でも隠さない', w.windows.get(531).alpha === undefined && w.windows.get(531).rect.left === 100);
    t.ok('確認の窓の ref は、そのまま閉じられる', os.close(ref) === true && w.calls.some(c => c[0] === 'postMessage' && c[1] === 531 && c[2] === WM_CLOSE));
    // ふつうの吹き出し（翻訳）は今までどおり隠す
    w.add(532, { title: 'このページを翻訳しますか？', owner: 500, rect: { left: 300, top: 150, right: 900, bottom: 400 } });
    os.guardTick();
    t.ok('ふつうの吹き出し（確認でない）は、今までどおり隠す', w.windows.get(532).alpha === 0 && w.windows.get(532).rect.left === 5480);
  }

  // ===== 見直しの修正: 見張りの周期は、投げても止まらない =====
  {
    const w = winWith();
    const intervals = [], logs = [];
    const os = createWin32ChromeOs({ win32: w, log: line => logs.push(line), timers: { setInterval: (fn, ms) => { intervals.push(fn); return intervals.length; }, clearInterval: () => {} } });
    os.conceal(os.findWindowByNonce(NONCE));
    w.add(520, { title: '翻訳の確認', owner: 500, rect: { left: 300, top: 150, right: 900, bottom: 400 } });
    const processPath = w.processPath;
    w.processPath = pid => { if (w.boom) throw new Error('boom'); return processPath(pid); };
    w.boom = true;
    let threw = null;
    try { intervals[0](); } catch (error) { threw = error; }
    t.ok('setInterval から直に呼ばれる見張りは、中で投げても外へ出さない（ログに残す）', threw === null && logs.some(line => line.includes('guard failed')), String(threw?.message));
    w.boom = false;
    intervals[0]();
    t.ok('投げた次の周期も動く（見張りは止まらず、吹き出しを隠せる）', w.windows.get(520).alpha === 0);
  }

  // ===== 見直しの修正: reveal は、隠していない窓には何もしない =====
  {
    const w = winWith();
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    const ref = os.findWindowByNonce(NONCE);   // 見つけただけで隠していない
    const before = JSON.stringify(w.windows.get(500)), n = w.calls.length;
    t.ok('隠していない窓に reveal しても何もしない（元のスタイルを 0 扱いで壊さない）', os.reveal(ref) === false && w.calls.length === n && JSON.stringify(w.windows.get(500)) === before);
    os.conceal(ref);
    t.ok('隠した窓には、今までどおり reveal できる', os.reveal(ref) === true && w.windows.get(500).exStyle === 0x200000 && w.windows.get(500).alpha === 255);
    t.ok('戻した後にもう一度 reveal しても何もしない', (() => { const m = w.calls.length; return os.reveal(ref) === false && w.calls.length === m; })());
  }

  // ===== 見直しの修正: エージェントの窓を閉じる（closeAgent）・隠している窓を全部片付ける（closeAllAgents） =====
  {
    let clock = 1000;
    const noTimers = () => { const cleared = []; return { cleared, timers: { setInterval: () => 1, clearInterval: id => cleared.push(id) } }; };
    const closes = w => w.calls.filter(c => c[0] === 'postMessage' && c[2] === WM_CLOSE).map(c => c[1]);
    {
      const w = winWith();
      const { timers } = noTimers();
      const logs = [];
      const os = createWin32ChromeOs({ win32: w, timers, now: () => clock, log: line => logs.push(line) });
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref);
      t.ok('closeAgent は隠した窓へ WM_CLOSE を出して true（エージェント専用の窓は、残すより閉じる）', os.closeAgent(ref) === true && closes(w).join() === '500');
      t.ok('依頼を出した窓は、窓が無くなるまで隠したまま・記録も残す（見張りが続ける）', w.windows.get(500).alpha === 0 && os.reveal(ref) === true && os.conceal(ref) === true);
      os.closeAgent(ref);
      clock += 1000; os.guardTick();
      t.ok('依頼の後 3 秒より前なら、まだ戻さない', w.windows.get(500).alpha === 0);
      clock += 2500; os.guardTick();
      t.ok('依頼を出したのに残っている窓（離れる確認など）は、3 秒後に見える形へ戻して記録を手放す（見えない窓のまま残さない）',
        w.windows.get(500).alpha === 255 && (w.windows.get(500).exStyle & WS_EX_TRANSPARENT) === 0 && os.conceal(ref) === false && logs.some(line => line.includes('close did not finish')), JSON.stringify(w.windows.get(500)));
    }
    {
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers, now: () => clock });
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref);
      os.closeAgent(ref);
      w.windows.delete(500);   // 閉じた
      os.guardTick();
      t.ok('依頼で窓が閉じれば、見張りが記録を捨てる（戻さない）', os.reveal(ref) === false && os.conceal(ref) === false);
    }
    {
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref);
      w.windows.delete(500);   // Chrome が落ちて窓はもう無い
      t.ok('窓がもう無ければ WM_CLOSE は出さず、記録を捨てて true', os.closeAgent(ref) === true && closes(w).length === 0 && os.conceal(ref) === false);
    }
    {
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref);
      w.postMessage = () => false;
      t.ok('閉じる依頼が出せなければ false を返し、見える形へ戻す（元のスタイル・透明度 255）。記録も手放す',
        os.closeAgent(ref) === false && w.windows.get(500).alpha === 255 && w.windows.get(500).exStyle === 0x200000 && os.conceal(ref) === false, JSON.stringify(w.windows.get(500)));
    }
    {
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref);
      w.postMessage = () => { throw new Error('access denied'); };
      t.ok('postMessage が投げても投げず、見える形へ戻す', os.closeAgent(ref) === false && w.windows.get(500).alpha === 255);
    }
    {
      // conceal が途中で投げても（隠しかけの窓）、閉じられる・戻せる
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const ref = os.findWindowByNonce(NONCE);
      const setAlpha = w.setLayeredAlpha;
      w.setLayeredAlpha = () => { throw new Error('layered'); };
      t.ok('conceal が途中で失敗したら false', os.conceal(ref) === false);
      w.setLayeredAlpha = setAlpha;
      t.ok('途中まで隠した窓も、closeAgent で閉じられる（隠しかけの窓を誰にも戻せなくしない）', os.closeAgent(ref) === true && closes(w).join() === '500');
    }
    {
      // 隠していない窓（見つけただけ・戻した窓）と、層が出していない ref は閉じない
      const w = winWith();
      const os = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const found = os.findWindowByNonce(NONCE);
      t.ok('隠していない窓は閉じない（記録だけ捨てる）', os.closeAgent(found) === false && closes(w).length === 0 && os.conceal(found) === false);
      const fg = os.foreground();
      const dialogW = fakeWin32(); dialogW.add(910, DIALOG); const dialogOs = createWin32ChromeOs({ win32: dialogW });
      const dialog = dialogOs.findPermissionDialog({ since: [] });
      t.ok('前面の窓の ref・確認の窓の ref・知らない ref・null は閉じない', os.closeAgent(fg) === false && dialogOs.closeAgent(dialog) === false && os.closeAgent({ id: '12345' }) === false && os.closeAgent(null) === false
        && closes(w).length === 0 && closes(dialogW).length === 0);
    }
    {
      // closeAllAgents: 隠している窓だけ。戻した窓（引き継いだ窓）には触らない
      const w = winWith();
      w.add(501, { title: `PLY-${NONCE.replace(/0/g, '1')} - Google Chrome`, rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
      w.add(502, { title: `PLY-${NONCE.replace(/0/g, '2')} - Google Chrome`, rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
      const { timers, cleared } = noTimers();
      const os = createWin32ChromeOs({ win32: w, timers });
      const r500 = os.findWindowByNonce(NONCE), r501 = os.findWindowByNonce(NONCE.replace(/0/g, '1')), r502 = os.findWindowByNonce(NONCE.replace(/0/g, '2'));
      os.conceal(r500); os.conceal(r501); os.conceal(r502);
      os.reveal(r502);   // 利用者が引き継いだ窓
      const count = os.closeAllAgents();
      t.ok('closeAllAgents は隠している窓を全部閉じる（引き継いだ窓・前面の窓・確認の窓には触らない）', count === 2 && closes(w).sort().join() === '500,501', JSON.stringify(closes(w)));
      t.ok('見張りを止める', cleared.length >= 1);
      t.ok('閉じられない窓があれば、それだけ見える形へ戻す（見えない窓を残さない）', (() => {
        const v = winWith();
        const o = createWin32ChromeOs({ win32: v, timers: noTimers().timers });
        const r = o.findWindowByNonce(NONCE);
        o.conceal(r);
        v.postMessage = () => false;
        return o.closeAllAgents() === 0 && v.windows.get(500).alpha === 255;
      })());
      t.ok('隠している窓が無ければ何もせず 0', createWin32ChromeOs({ win32: winWith() }).closeAllAgents() === 0);
    }
    {
      // exportAgent / adoptAgent: main の入れ替わりを越えて隠した窓を渡す。窓は閉じない・戻さない
      const w = winWith();
      const old = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const ref = old.findWindowByNonce(NONCE);
      t.ok('隠していない窓には印を出さない', old.exportAgent(ref) === null);
      old.conceal(ref);
      const token = old.exportAgent(ref);
      t.ok('隠した窓の印は "<hwnd>:<元のスタイル>:<pid>"。窓は閉じない・戻さない', /^500:\d+:10$/.test(token) && closes(w).length === 0 && w.windows.get(500).alpha === 0, String(token));
      const next = createWin32ChromeOs({ win32: w, timers: noTimers().timers });
      const again = next.adoptAgent(token);
      t.ok('新しい層が印から記録を作り直す（隠したまま・元のスタイルも引き継ぐ）', again?.id === '500' && w.windows.get(500).alpha === 0 && next.reveal(again) === true && w.windows.get(500).alpha === 255 && w.windows.get(500).exStyle === 0x200000, JSON.stringify(w.windows.get(500)));
      t.ok('壊れた印・知らない窓・窓の無い印は null（窓には触らない）', next.adoptAgent('x') === null && next.adoptAgent('500') === null && next.adoptAgent('999:0') === null && next.adoptAgent(null) === null && next.adoptAgent('0:0:10') === null && next.adoptAgent('500:0') === null);
      {
        // 人が操作中の窓（引き継ぎ中）を新しい層が引き継ぐ: 見える形のまま。隠した窓として見張らず、戻すときの conceal で隠せる
        const w2 = winWith();
        const o1 = createWin32ChromeOs({ win32: w2, timers: noTimers().timers });
        const r1 = o1.findWindowByNonce(NONCE);
        o1.conceal(r1);
        const tok = o1.exportAgent(r1);
        o1.reveal(r1);
        const visible = { ...w2.windows.get(500) };
        const o2 = createWin32ChromeOs({ win32: w2, timers: noTimers().timers });
        const shown = o2.adoptAgent(tok, { revealed: true });
        t.ok('見せている窓の印は、隠さずに引き継ぐ（人の窓を画面の外へ戻さない。隠した窓ではないので exportAgent は null）',
          shown?.id === '500' && w2.windows.get(500).alpha === visible.alpha && w2.windows.get(500).exStyle === visible.exStyle && o2.exportAgent(shown) === null && o2.reveal(shown) === false);
        t.ok('引き継いだ見せている窓は、戻すときの conceal で隠せる', o2.conceal(shown) === true && w2.windows.get(500).alpha === 0 && /^500:\d+:10$/.test(o2.exportAgent(shown)));
      }
      {
        // 窓のハンドルが使い回された・隠した姿でなくなった窓は引き継がない（ユーザーの窓に触らない）
        const hidden = () => {
          const w3 = winWith();
          const o = createWin32ChromeOs({ win32: w3, timers: noTimers().timers });
          const r = o.findWindowByNonce(NONCE);
          o.conceal(r);
          return { w3, tok: o.exportAgent(r) };
        };
        const adopt = (w3, tok, opts) => createWin32ChromeOs({ win32: w3, timers: noTimers().timers }).adoptAgent(tok, opts);
        {
          const { w3, tok } = hidden();
          t.ok('同じ窓なら引き継ぐ（対照）', adopt(w3, tok)?.id === '500');
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).pid = 11;   // 同じ hwnd が別の Chrome（pid 11）の窓に使い回された
          t.ok('別のプロセスの窓に使い回されたハンドルは引き継がない', adopt(w3, tok) === null);
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).exStyle = 0;   // ユーザーの普通の窓（隠した姿でない）
          t.ok('隠した姿（スタイル）でない窓は引き継がない', adopt(w3, tok) === null);
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).exStyle = (w3.windows.get(500).exStyle | WS_EX_APPWINDOW) >>> 0;
          t.ok('タスクバーに出ている（APPWINDOW）窓は引き継がない', adopt(w3, tok) === null);
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).rect = { left: 100, top: 100, right: 1140, bottom: 631 };   // 画面の中へ戻っている（スタイルは隠した姿のまま）
          t.ok('見せている窓として引き継ぐ分には、位置とスタイルは問わない（pid は見る）', adopt(w3, tok, { revealed: true })?.id === '500' && w3.windows.get(500).rect.left === 100);
          w3.windows.get(500).pid = 11;
          t.ok('見せている窓でも、別のプロセスの窓は引き継がない', adopt(w3, tok, { revealed: true }) === null);
        }
        {
          // 最大化で開いた窓が通常に戻り、隠した後に画面の中へ動いた（Chrome が保存していた位置へ。透明・素通しのまま）。位置でなくスタイルで隠した窓と見て、引き継いで隠し直す
          const { w3, tok } = hidden();
          w3.windows.get(500).rect = { left: 35, top: 35, right: 1882, bottom: 1729 };
          const logs = [];
          const got = createWin32ChromeOs({ win32: w3, timers: noTimers().timers, log: line => logs.push(line) }).adoptAgent(tok);
          const win = w3.windows.get(500);
          t.ok('画面の中にあっても、隠した姿（スタイル）のままの窓は引き継ぎ、画面の外へ隠し直す（透明のまま）', got?.id === '500' && win.rect.left === 5480 && win.rect.top === 0 && win.alpha === 0
            && (win.exStyle & WS_EX_TRANSPARENT) !== 0 && logs.some(line => line.includes('concealed again')), JSON.stringify({ win, logs }));
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).rect = { left: 35, top: 35, right: 1882, bottom: 1729 };
          w3.windows.get(500).owner = 900;   // 持ち主のある窓（吹き出し）に使い回された
          t.ok('画面の中にある、持ち主のある窓は引き継がない（窓には触らない）', adopt(w3, tok) === null && w3.windows.get(500).rect.left === 35);
        }
        {
          const { w3, tok } = hidden();
          w3.windows.get(500).rect = { left: 35, top: 35, right: 1882, bottom: 1729 };
          w3.windows.get(500).exStyle = WS_NOREDIRECTION;   // 画面の中の、隠した姿でない窓（利用者の窓）
          t.ok('画面の中の、隠した姿（スタイル）でない窓は引き継がない（窓には触らない）', adopt(w3, tok) === null && w3.windows.get(500).rect.left === 35 && w3.windows.get(500).exStyle === WS_NOREDIRECTION);
        }
      }
      const dialogW = fakeWin32(); dialogW.add(910, DIALOG);
      const dialogOs = createWin32ChromeOs({ win32: dialogW });
      const dialogRef = dialogOs.findPermissionDialog({ since: [] });
      t.ok('確認の窓の印は引き継がない', dialogRef?.id === '910' && dialogOs.adoptAgent('910:0:10') === null);
      const unsupported = createChromeOs({ platform: 'linux' });
      t.ok('使えない OS の exportAgent・adoptAgent は null', unsupported.exportAgent({ id: '1' }) === null && unsupported.adoptAgent('1:0:1') === null);
    }
    {
      const unsupported = createChromeOs({ platform: 'linux' });
      t.ok('使えない OS の closeAgent・closeAllAgents は何もしない', unsupported.closeAgent({ id: '1' }) === false && unsupported.closeAllAgents() === 0);
    }
  }

  // ===== 引き継ぎの往復（第 6 段）: 隠す → 戻して前に出す（見張りは返さない）→ 隠し直す（また見張る）=====
  {
    const w = winWith();
    const os = createWin32ChromeOs({ win32: w, timers: { setInterval: () => 1, clearInterval: () => {} } });
    const ref = os.findWindowByNonce(NONCE);
    os.conceal(ref);
    const pleiad = os.foreground();   // 押された直後の前面（メモ帳の代わり）
    w.fg = 700;
    t.ok('引き継ぐ: 戻す → 前に出す（直接の SetForegroundWindow が通れば direct）', os.reveal(ref, { near: pleiad }) === true && os.raise(ref).ok === true && w.fg === 500 && w.windows.get(500).alpha === 255);
    os.guardTick(); os.guardTick();
    t.ok('見えている間は見張りが前面を返さない（引き継いだ窓が前面のまま）', w.fg === 500, String(w.fg));
    w.fg = 700; os.guardTick(); w.fg = 500; os.guardTick();
    t.ok('人が窓を行き来しても返さない', w.fg === 500);
    w.fg = 700; os.guardTick();   // 人が Pleiad に戻った（「Claude に戻す」を押す）
    t.ok('戻す: 隠し直せる（スタイルを取り直しても元の状態に戻る）', os.conceal(ref) === true && w.windows.get(500).alpha === 0 && (w.windows.get(500).exStyle & WS_EX_TOOLWINDOW) !== 0 && w.windows.get(500).rect.left >= 5480);
    w.fg = 500; os.guardTick();
    t.ok('隠し直したあとは、また見張る（隠した窓が前面を取ったら返す）', w.fg === 700, String(w.fg));
    os.reveal(ref);
    t.ok('もう一度戻すと元のスタイル（APPWINDOW でなく元の拡張スタイル）へ戻る', w.windows.get(500).exStyle === WS_NOREDIRECTION && w.windows.get(500).alpha === 255, w.windows.get(500).exStyle.toString(16));
    os.stopGuard();
  }

  // ===== 往復（core ⇄ main ⇄ 偽の Win32）: エージェントの窓の口 =====
  {
    const w = winWith();
    const { spawned, spawn } = fakeSpawn();
    const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const toWorker = [], toPort = [];
    const worker = { on: (type, fn) => toWorker.push(fn), postMessage: m => queueMicrotask(() => toPort.forEach(fn => fn({ data: m }))) };
    const port = { on: (type, fn) => toPort.push(fn), postMessage: m => queueMicrotask(() => toWorker.forEach(fn => fn(m))) };
    const core = parentPortChromeOs(port, { timeoutMs: 500, readyWaitMs: 500 });
    attachChromeOs(worker, { chromeOs: createChromeOs({ platform: 'win32', win32: w, env: ENV, exists: p => p === exe, spawn, timers: { setInterval: () => 1, clearInterval: () => {} } }) });
    await core.ready();
    const browser = await core.locateBrowser({ product: 'chrome' });
    t.ok('locateBrowser の往復', browser?.product === 'chrome' && typeof browser.id === 'string');
    t.ok('appWindow の往復（Pleiad の窓の手がかりが無ければ null）', await core.appWindow() === null);
    const launched = await core.launchWindow({ browser, profileDir: 'Default', url: NONCE_URL, nonce: NONCE, userDataDir: 'C:\\t\\ud', position: { x: 1, y: 2 }, size: { width: 3, height: 4 } });
    t.ok('launchWindow の往復（引数が chrome.exe の引数になる）', launched.ok === true && spawned.at(-1).args.includes('--user-data-dir=C:\\t\\ud') && spawned.at(-1).args.includes('--window-position=1,2'));
    const ref = await core.findWindowByNonce(NONCE);
    t.ok('findWindowByNonce の往復', ref?.id === '500');
    t.ok('hiddenSpot・conceal の往復', (await core.hiddenSpot()).x === 5480 && await core.conceal(ref) === true && w.windows.get(500).alpha === 0);
    t.ok('reveal・release の往復', await core.reveal(ref, { near: null }) === true && w.windows.get(500).alpha === 255 && await core.release(ref) === true);
    t.ok('findWindowByBounds の往復（合う窓が無ければ null）', await core.findWindowByBounds({ bounds: { left: 1, top: 1, width: 1, height: 1 } }) === null);
    const again = await core.findWindowByNonce(NONCE);
    await core.conceal(again);
    t.ok('closeAgent の往復（WM_CLOSE が出る）', await core.closeAgent(again) === true && w.calls.some(c => c[0] === 'postMessage' && c[1] === 500 && c[2] === WM_CLOSE));
    w.add(650, { title: 'popup', pid: 10, rect: { left: 0, top: 0, right: 486, bottom: 447 } });
    const popupBounds = { left: 0, top: 0, width: 324, height: 298 };
    t.ok('findWindowByBounds の往復（port・since・tolerance が層へ届く）', await core.findWindowByBounds({ bounds: popupBounds, port: 9222, since: ['650'], tolerance: 2 }) === null
      && await core.findWindowByBounds({ bounds: popupBounds, tolerance: 2 }) === null && (await core.findWindowByBounds({ bounds: popupBounds, port: 9222, since: [], tolerance: 2 }))?.id === '650');
  }
  // ===== 第 9 段: 窓の矩形と前面の見張り =====
  {
    const w = fakeWin32();
    w.add(800, { title: `PLY-${NONCE} - Google Chrome`, rect: { left: 300, top: 150, right: 1800, bottom: 1050 } });
    let tick, stopped = false;
    const os = createWin32ChromeOs({ win32: w,
      pointToDip: point => point.x < 2560 ? { x: point.x / 1.5, y: point.y / 1.5 }
        : { x: 2560 / 1.5 + point.x - 2560, y: point.y },
      timers: { setInterval(fn) { tick = fn; return 1; }, clearInterval() { stopped = true; } },
    });
    const ref = os.findWindowByNonce(NONCE);
    const first = os.bounds(ref);
    t.ok('物理矩形と GetDpiForWindow から主モニターの DIP を返す', first.x === 200 && first.y === 100 && first.width === 1000 && first.height === 600, JSON.stringify(first));
    w.windows.get(800).rect = { left: 2760, top: 100, right: 3560, bottom: 700 };
    w.windows.get(800).dpi = 96;
    const second = os.bounds(ref);
    t.ok('倍率の違う副モニターでは物理座標の原点を保って DIP へ直す', Math.abs(second.x - (2560 / 1.5 + 200)) < .001 && second.y === 100 && second.width === 800 && second.height === 600, JSON.stringify(second));
    const events = [];
    w.fg = 800;
    const unwatch = os.watch({ refs: [ref] }, event => events.push(event));
    w.fg = 801; tick();
    t.ok('前面の変化を対象の ref と null で知らせる', events.length === 2 && events[0].ref.id === '800' && events[1].ref === null, JSON.stringify(events));
    unwatch();
    t.ok('見張りを解除できる', stopped);
    w.windows.get(800).iconic = true;
    t.ok('最小化した窓の矩形は返さない', os.bounds(ref) === null);
    w.windows.delete(800);
    t.ok('閉じた窓・知らない ref の矩形は返さない', os.bounds(ref) === null && os.bounds({ id: 'unknown' }) === null);
  }

  // ===== 人がプロフィールを開こうとしたとき: 隠した窓が前面を取ったら、そのプロフィールの見える窓を開く =====
  {
    const EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const setup = ({ profile = 'Default', aumid = 'Chrome', others = [], hideAumid = false, readFile = undefined } = {}) => {
      let clock = 1_000_000_000;
      const w = fakeWin32();
      w.add(500, { title: `PLY-${NONCE} - Google Chrome`, aumid: hideAumid ? null : aumid, rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
      for (const other of others) w.add(other.hwnd, { pid: 10, ...other });
      w.fg = others[0]?.hwnd ?? 700;
      const spawned = [];
      const spawn = (exe, args) => { spawned.push({ exe, args }); return { on() {}, unref() {} }; };
      const logs = [];
      const os = createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === EXE, spawn, now: () => clock, log: line => logs.push(line), ...(readFile ? { readFile } : {}) });
      const browser = os.locateBrowser({});
      const ref = os.findWindowByNonce(NONCE);
      os.conceal(ref, { profile });
      return { w, os, ref, browser, spawned, logs, clock: () => clock, setClock: value => { clock = value; }, advance: ms => { clock += ms; } };
    };
    const USER_WINDOW = { hwnd: 700, title: 'メモ帳', className: 'Notepad', pid: 30, aumid: null };
    const OTHER_PROFILE = { hwnd: 701, title: 'ふつうの Chrome の窓', aumid: 'Chrome.UserData.Profile1' };
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick();   // 人が Chrome の窓（プロフィールの選択画面・別のプロフィールの窓）に居る
      r.w.fg = 500; r.os.guardTick();   // Chrome がこのプロフィールの最後の窓（隠した窓）を前に出した
      const call = r.spawned[0];
      t.ok('隠した窓が前面を取り、そのプロフィールの見える窓が無ければ、chrome.exe --profile-directory --new-window で見える窓を開く',
        r.spawned.length === 1 && call.exe === EXE && JSON.stringify(call.args) === JSON.stringify(['--profile-directory=Default', '--new-window']), JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      t.ok('隠した窓は隠したまま（戻さない・閉じない）・プロフィール以外の窓には触らない', r.w.windows.get(500).alpha === 0 && (r.w.windows.get(500).exStyle & WS_EX_TOOLWINDOW) !== 0
        && r.w.windows.get(701).alpha === undefined && r.logs.some(line => line.endsWith('reason=opened')));
      r.advance(1000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('同じプロフィールで続けて前面を取っても、短い間は窓を重ねて開かない', r.spawned.length === 1);
      r.os.stopGuard();
    }
    {
      const localState = JSON.stringify({ profile: { info_cache: { 'Default': {}, 'Profile 1': {}, 'Profile 2': {} } } });
      const bubble = { hwnd: 704, title: '', className: 'Chrome_WidgetWin_1', pid: 10, aumid: null, exStyle: WS_EX_TOOLWINDOW };
      const r = setup({ profile: null, aumid: 'Chrome.UserData.Profile2', hideAumid: true, others: [USER_WINDOW, OTHER_PROFILE, { hwnd: 702, title: 'Default の見える窓', aumid: 'Chrome' }, bubble], readFile: file => {
        t.ok('照合は既定の Chrome User Data 内の Local State を読む', file.endsWith('Google\\Chrome\\User Data\\Local State'));
        return localState;
      } });
      r.advance(5000);
      r.w.fg = 702; r.os.guardTick();                 // 見えている Default の Chrome 窓
      r.w.fg = 704; r.os.guardTick();                 // WS_EX_TOOLWINDOW だけのプロフィール吹き出し
      r.w.windows.get(500).aumid = 'Chrome.UserData.Profile2'; // 前面判定時に null だった AUMID が後から読める
      r.w.fg = 500; r.os.guardTick();                 // 隠した Profile 2 の窓
      t.ok('見える窓→吹き出し→隠した窓の順で、記録に無いプロフィールを一意の Local State AUMID 照合から開く',
        r.spawned.length === 1 && r.spawned[0].args.includes('--profile-directory=Profile 2') && r.logs.some(line => line.endsWith('reason=opened')),
        JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      r.os.stopGuard();
    }
    for (const [label, infoCache] of [
      ['一致するフォルダーが 0 件', { Default: {}, 'Profile 1': {} }],
      ['AUMID が同じになるフォルダーが複数', { Default: {}, 'Profile 2': {}, 'Profile-2': {} }],
    ]) {
      const localState = JSON.stringify({ profile: { info_cache: infoCache } });
      const r = setup({ profile: null, aumid: 'Chrome.UserData.Profile2', others: [USER_WINDOW, OTHER_PROFILE], readFile: () => localState });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok(`${label}なら開かず、理由コードを記録する`, r.spawned.length === 0 && r.logs.some(line => line.endsWith('reason=no-profile-dir')),
        JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE, { hwnd: 702, title: 'Default の見える窓', aumid: 'Chrome' }] });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('そのプロフィールの見える窓が既にあれば、窓を開かない（前面を返すだけ）', r.spawned.length === 0 && r.w.fg === 701, JSON.stringify(r.spawned));
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();   // 隠した直後（2 秒以内）
      t.ok('隠した直後（開きかけの窓・window.open の popup）は、エージェントの操作とみなして窓を開かない', r.spawned.length === 0);
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
      r.w.add(501, { title: `PLY-${NONCE.replace(/0/g, '1')} - Google Chrome`, aumid: 'Chrome', rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
      const second = r.os.findWindowByNonce(NONCE.replace(/0/g, '1'));
      r.os.conceal(second, { profile: 'Default' });
      r.advance(5000);
      r.w.fg = 700; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();   // エージェントの隠した窓 500 が前面（ほかのアプリから）
      r.w.fg = 501; r.os.guardTick();                                  // 隠した窓から隠した窓へ
      t.ok('直前に前面だったのが同じ Chrome の隠した窓なら、エージェントが窓を切り替えたとみなして開かない', r.spawned.length === 0);
      r.os.stopGuard();
    }
    {
      const r = setup({ profile: 'Default', others: [USER_WINDOW, OTHER_PROFILE], hideAumid: true });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('プロフィール（AUMID）が分からないときは、重ねて開かない（今までどおり前面を返すだけ）', r.spawned.length === 0 && r.w.fg === 701);
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
      r.os.conceal(r.ref, { profile: 'Default', userDataDir: 'C:\\dev\\pleiad-chrome-test' });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('確かめ専用の User Data のときは、見える窓にも同じ --user-data-dir を渡す（利用者の既定の Chrome に開かない）',
        r.spawned.length === 1 && r.spawned[0].args[0] === '--user-data-dir=C:\\dev\\pleiad-chrome-test' && r.spawned[0].args.includes('--profile-directory=Default'), JSON.stringify(r.spawned));
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE, { hwnd: 703, title: 'Default の最小化した窓', aumid: 'Chrome', iconic: true }] });
      r.advance(5000);
      r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('同じプロフィールでも最小化した窓しか無ければ、見える窓を開く（最小化は前に出ない）', r.spawned.length === 1);
      r.os.stopGuard();
    }
    {
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
      r.advance(5000);
      r.w.fg = 700; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();   // ほかのアプリ（メモ帳）から隠した窓へ
      t.ok('直前の前面が Chrome の見える窓でなければ（ほかのアプリから移った）、見分けられないので開かない', r.spawned.length === 0);
      r.os.stopGuard();
    }

    // ===== 人の入力の直後か: エージェントの操作を人と取り違えて、頼まれない見える窓を開かない =====
    const run = (label, fn) => { try { fn(); } catch (error) { t.ok(`${label}（例外で止まった）`, false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | ')); } };
    const SHELL_TRAY = { hwnd: 800, title: '', className: 'Shell_TrayWnd', pid: 50, aumid: null };
    for (const [label, inputAgeMs, expectOpen] of [
      ['入力の 0.4 秒後（人がプロフィールを選んだ）', 400, true],
      ['入力がちょうど基準の内（2.9 秒後）', 2900, true],
      ['入力が分からない（取れない層）は、今までどおり開く', null, true],
      ['最後の入力から 20 秒（人は操作していない。エージェントの操作）', 20_000, false],
      ['最後の入力から 3.5 秒（基準の外）', 3500, false],
    ]) {
      run(label, () => {
        const r = setup({ others: [USER_WINDOW, OTHER_PROFILE] });
        r.advance(5000);
        r.w.inputAgeMs = inputAgeMs;
        r.w.fg = 701; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
        t.ok(`隠した窓が前面を取っても、${label}: ${expectOpen ? '見える窓を開く' : '開かず、前面を返す'}`,
          expectOpen ? r.spawned.length === 1 : (r.spawned.length === 0 && r.w.fg === 701 && r.logs.some(line => line.endsWith('reason=no-human-input'))),
          JSON.stringify({ spawned: r.spawned, fg: r.w.fg, logs: r.logs }));
        r.os.stopGuard();
      });
    }
    // ===== 追跡していない隠した窓: 更新の再起動で記録が落ちた窓が前面を取ったときも、救済する =====
    const HIDDEN_EX = (WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT) >>> 0;
    const hiddenWin = (hwnd, extra = {}) => ({ hwnd, title: '前の起動で残った隠した窓', aumid: 'Chrome', exStyle: HIDDEN_EX, alpha: 0, rect: { left: 5480, top: 0, right: 6520, bottom: 531 }, ...extra });
    const LOCAL_STATE = JSON.stringify({ profile: { info_cache: { Default: {}, 'Profile 1': {}, 'Profile 2': {} } } });
    const fakeTimers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
    const DAY = 24 * 60 * 60 * 1000;
    const setupU = ({ hidden = [hiddenWin(600)], others = [USER_WINDOW, OTHER_PROFILE], watch = true, ...deps } = {}) => {
      let clock = 1_000_000_000;
      const w = fakeWin32();
      for (const other of others) w.add(other.hwnd, { pid: 10, ...other });
      for (const win of hidden) w.add(win.hwnd, { pid: 10, ...win });
      w.fg = 700;
      const spawned = [], logs = [];
      const spawn = (exe, args) => { spawned.push({ exe, args }); return { on() {}, unref() {} }; };
      const make = () => createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === EXE, spawn, now: () => clock, log: line => logs.push(line), timers: fakeTimers, readFile: () => LOCAL_STATE, ...deps });
      const os = make();
      if (watch) os.watchUntracked();
      const touchNames = new Set(['setWindowPos', 'setExStyle', 'setLayeredAlpha', 'showWindow', 'setForeground', 'bringToTop', 'postMessage']);
      const touched = hwnd => w.calls.filter(call => touchNames.has(call[0]) && call[1] === hwnd);
      const closes = () => w.calls.filter(call => call[0] === 'postMessage' && call[2] === WM_CLOSE).map(call => call[1]);
      return { w, os, make, spawned, logs, touched, closes, advance: ms => { clock += ms; }, tick: (fg, target = os) => { w.fg = fg; target.guardTick(); } };
    };
    /** 層に記録のある（隠した）エージェントの窓を 1 枚足す */
    const track = (r, hwnd = 500) => {
      r.w.add(hwnd, { title: `PLY-${NONCE} - Google Chrome`, aumid: 'Chrome', rect: { left: 100, top: 100, right: 1700, bottom: 1180 } });
      const ref = r.os.findWindowByNonce(NONCE);
      r.os.conceal(ref, { profile: 'Default' });
      return ref;
    };
    run('追跡していない隠した窓が前面を取る', () => {
      const r = setupU();
      r.advance(5000); r.w.inputAgeMs = 400;
      r.tick(701); r.tick(600);
      t.ok('記録に無い隠した窓が前面を取っても、そのプロフィールの見える窓を開く（Chrome がプロフィールの選択で前に出した）',
        r.spawned.length === 1 && r.spawned[0].exe === EXE && JSON.stringify(r.spawned[0].args) === JSON.stringify(['--profile-directory=Default', '--new-window']), JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      t.ok('隠した窓にも利用者の窓にも触らない（動かさない・見える形に戻さない・閉じない）、理由コードは untracked → opened',
        r.touched(600).length === 0 && r.touched(700).length === 0 && r.touched(701).length === 0
        && r.logs.some(line => line.endsWith('reason=untracked')) && r.logs.some(line => line.endsWith('reason=opened')), JSON.stringify({ calls: r.w.calls, logs: r.logs }));
      t.ok('その窓は記録に取り込む（印を出せる。元のスタイルは 0 とみなす）', r.os.exportAgent({ id: '600' }) === '600:0:10');
      r.tick(701); r.tick(600);
      t.ok('取り込んだ後は、同じプロフィールの続けての前面取りで窓を重ねて開かない', r.spawned.length === 1);
    });
    run('追跡していない隠した窓で、見える窓が既にある', () => {
      const r = setupU({ others: [USER_WINDOW, OTHER_PROFILE, { hwnd: 702, title: 'Default の見える窓', aumid: 'Chrome' }] });
      r.advance(5000); r.w.inputAgeMs = 400;
      r.tick(701); r.tick(600);
      t.ok('そのプロフィールの見える窓が既にあれば開かず、前面を直前の窓へ返す（今までの見張りと同じ）', r.spawned.length === 0 && r.w.fg === 701 && r.logs.some(line => line.endsWith('reason=has-visible')), JSON.stringify({ spawned: r.spawned, fg: r.w.fg, logs: r.logs }));
    });
    run('更新の再起動で記録が落ちた窓', () => {
      const r = setupU({ hidden: [], watch: false });
      track(r);
      r.w.add(700, { title: 'メモ帳', className: 'Notepad', pid: 30, aumid: null });
      const second = r.make();   // 新しい main（記録は空。印の引き継ぎ adoptAgent は通らなかった）
      second.watchUntracked();
      r.advance(5000); r.w.inputAgeMs = 400;
      r.tick(701, second); r.tick(500, second);
      t.ok('旧 main が隠した窓を新しい main が引き継げなくても、前面を取ったら見える窓を開く（31 枚の窓が残った 11-30 の更新の再現）',
        r.spawned.length === 1 && JSON.stringify(r.spawned[0].args) === JSON.stringify(['--profile-directory=Default', '--new-window']), JSON.stringify({ spawned: r.spawned, logs: r.logs }));
    });
    run('タスクバーから開く', () => {
      for (const [label, age, pid, expectOpen] of [
        ['入力の直後', 300, 50, true], ['入力が分からない', null, 50, false], ['入力から 10 秒', 10_000, 50, false], ['エクスプローラーでないプロセスの同名の窓', 300, 30, false]]) {
        const r = setupU({ others: [USER_WINDOW, OTHER_PROFILE, { ...SHELL_TRAY, pid }] });
        r.advance(5000); r.w.inputAgeMs = age;
        r.tick(800); r.tick(600);
        t.ok(`タスクバー（Shell_TrayWnd）から隠した窓へ移ったとき、${label}: ${expectOpen ? '見える窓を開く' : '開かない'}`,
          r.spawned.length === (expectOpen ? 1 : 0), JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      }
      const r = setup({ others: [USER_WINDOW, OTHER_PROFILE, SHELL_TRAY] });
      r.advance(5000); r.w.inputAgeMs = 300;
      r.w.fg = 800; r.os.guardTick(); r.w.fg = 500; r.os.guardTick();
      t.ok('記録のある隠した窓でも、タスクバーから入力の直後に前面を取れば見える窓を開く', r.spawned.length === 1, JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      r.os.stopGuard();
    });
    run('エージェントの操作の取り違え（追跡していない窓）', () => {
      const r = setupU();
      r.advance(5000); r.w.inputAgeMs = 20_000;
      r.tick(701); r.tick(600);
      t.ok('人が操作していない間に前面を取った追跡していない窓は、開かず前面を返す', r.spawned.length === 0 && r.w.fg === 701 && r.logs.some(line => line.endsWith('reason=no-human-input')), JSON.stringify({ spawned: r.spawned, fg: r.w.fg, logs: r.logs }));
    });
    run('利用者の見える窓・隠した窓に似た窓は救済しない', () => {
      for (const [label, extra] of [
        ['画面の中にある（スタイルだけ同じ）', { rect: { left: 100, top: 100, right: 1140, bottom: 631 } }],
        ['TOOLWINDOW だけ（プロフィールの吹き出し）', { exStyle: WS_EX_TOOLWINDOW, alpha: undefined }],
        ['透明でない（透明度 255）', { alpha: 255 }],
        ['APPWINDOW が付いている', { exStyle: (HIDDEN_EX | WS_EX_APPWINDOW) >>> 0 }],
        ['持ち主のある窓（吹き出し）', { owner: 701 }],
        ['最小化している', { iconic: true }],
        ['Chrome でないアプリ（メモ帳）', { className: 'Notepad', pid: 30 }],
        ['同じクラスの Electron のアプリ', { pid: 20 }],
        ['プロセスの実行ファイルが分からない', { pid: 99 }],
      ]) {
        const r = setupU({ hidden: [hiddenWin(600, extra)] });
        r.advance(5000); r.w.inputAgeMs = 400;
        r.tick(701); r.tick(600);
        t.ok(`${label}窓は、前面を取っても記録に取り込まず・窓を開かず・触らない`,
          r.os.exportAgent({ id: '600' }) === null && r.spawned.length === 0 && r.touched(600).length === 0 && !r.logs.some(line => line.endsWith('reason=untracked')), JSON.stringify({ spawned: r.spawned, calls: r.w.calls, logs: r.logs }));
      }
      const r = setupU({ hidden: [] });
      r.advance(5000); r.w.inputAgeMs = 400;
      r.tick(701); r.tick(700); r.tick(701);
      t.ok('利用者の見える窓（Chrome）・ほかのアプリが前面になっても、何も取り込まず・開かず・触らない', r.os.exportAgent({ id: '701' }) === null && r.spawned.length === 0 && r.w.calls.length === 0, JSON.stringify(r.w.calls));
      const unknownAlpha = setupU({ hidden: [hiddenWin(600, { alpha: undefined })] });
      unknownAlpha.advance(5000); unknownAlpha.w.inputAgeMs = 400;
      unknownAlpha.tick(701); unknownAlpha.tick(600);
      t.ok('透明度が取れない窓（layered の値が無い）は、スタイル・位置・持ち主だけで隠した窓と判断する', unknownAlpha.spawned.length === 1);
      const plain = setupU({ hidden: [hiddenWin(600)], watch: false });
      plain.advance(5000); plain.w.inputAgeMs = 400;
      plain.tick(701); plain.tick(600);
      t.ok('watchUntracked を呼ばない層（追跡のない従来の動き）は、追跡していない窓に何もしない', plain.spawned.length === 0 && plain.touched(600).length === 0);
    });
    run('起動時の掃除（sweepUntracked）', () => {
      const orphans = [600, 601, 602].map(hwnd => hiddenWin(hwnd));
      const keep = setupU({ hidden: orphans, watch: false, cleanOrphans: false });
      const tracked = track(keep);
      const outKeep = keep.os.sweepUntracked();
      keep.tick(700); keep.tick(700);
      t.ok('掃除しない設定（開発版・cleanOrphans 無し）は、数えて取り込むだけ。窓は閉じない・戻さない',
        outKeep?.found === 3 && outKeep.adopted === 3 && outKeep.closing === false && keep.closes().length === 0
        && [600, 601, 602].every(hwnd => keep.touched(hwnd).length === 0) && keep.logs.some(line => /sweep untracked found=3 adopted=3 action=keep/.test(line)), JSON.stringify({ outKeep, logs: keep.logs }));
      t.ok('記録のある窓・利用者の窓は数えない（追跡している窓 1 枚と利用者の窓 2 枚は対象外）', tracked && keep.touched(700).length === 0 && keep.touched(701).length === 0);
      const second = keep.os.sweepUntracked();
      t.ok('もう一度掃除しても、取り込み済みの窓は数えない', second?.found === 0);

      const many = [600, 601, 602, 603, 604, 605].map(hwnd => hiddenWin(hwnd));
      const clean = setupU({ hidden: many, watch: false, cleanOrphans: true });
      track(clean);
      const out = clean.os.sweepUntracked();
      t.ok('掃除する設定（配布版）は、数えて閉じる対象にする。数と処置を 1 行で記録する', out?.found === 6 && out.closing === true && clean.logs.some(line => /sweep untracked found=6 adopted=6 action=close/.test(line)), JSON.stringify({ out, logs: clean.logs }));
      clean.tick(700);
      t.ok('閉じる依頼（WM_CLOSE）は 1 回の見張りで 4 枚まで（31 枚を一度に閉じない）', clean.closes().length === 4 && clean.closes().every(hwnd => hwnd >= 600), JSON.stringify(clean.closes()));
      clean.tick(700);
      t.ok('次の見張りで残りを閉じる。追跡している窓・利用者の窓には依頼しない', JSON.stringify([...clean.closes()].sort()) === JSON.stringify([600, 601, 602, 603, 604, 605]) && !clean.closes().includes(500) && !clean.closes().includes(700) && !clean.closes().includes(701), JSON.stringify(clean.closes()));
      for (const hwnd of [600, 601, 602, 603, 604, 605]) clean.w.windows.delete(hwnd);
      clean.tick(700);
      t.ok('閉じた窓の記録は見張りが捨てる', clean.os.exportAgent({ id: '600' }) === null);

      const stuck = setupU({ hidden: [hiddenWin(600)], watch: false, cleanOrphans: true });
      stuck.os.sweepUntracked();
      stuck.tick(700);
      stuck.advance(3500);
      stuck.tick(700);
      t.ok('閉じる依頼を出しても残った掃除の窓は、見える形に戻さず（人の前に出さず）隠したまま記録を捨てる',
        stuck.w.windows.get(600).alpha === 0 && !stuck.touched(600).some(call => call[0] === 'setLayeredAlpha') && stuck.os.exportAgent({ id: '600' }) === null
        && stuck.logs.some(line => line.includes('left hidden')), JSON.stringify({ calls: stuck.touched(600), logs: stuck.logs }));

      const none = setupU({ hidden: [], watch: false, cleanOrphans: true });
      t.ok('隠した窓が 1 枚も無ければ何もしない（数は 0・窓にも触らない）', none.os.sweepUntracked()?.found === 0 && none.w.calls.length === 0);
    });
    run('取り込んだ窓の 24 時間の掃除', () => {
      const clean = setupU({ cleanOrphans: true });
      clean.advance(5000); clean.w.inputAgeMs = 400;
      clean.tick(701); clean.tick(600);
      clean.advance(DAY - 10_000);
      clean.tick(700);
      t.ok('24 時間に届かない間は閉じない', clean.closes().length === 0);
      clean.advance(20_000);
      clean.tick(700);
      t.ok('24 時間使われていない取り込んだ窓（サーバーが知らない窓）は、層が自分で閉じる（配布版）', clean.closes().length === 1 && clean.closes()[0] === 600, JSON.stringify(clean.closes()));

      const keep = setupU({ cleanOrphans: false });
      keep.advance(5000); keep.w.inputAgeMs = 400;
      keep.tick(701); keep.tick(600);
      keep.advance(2 * DAY);
      keep.tick(700);
      t.ok('掃除しない設定では、2 日経っても閉じない', keep.closes().length === 0);

      const claimed = setupU({ cleanOrphans: true });
      claimed.advance(5000); claimed.w.inputAgeMs = 400;
      claimed.tick(701); claimed.tick(600);
      const adopted = claimed.os.adoptAgent('600:0:10');
      claimed.advance(2 * DAY);
      claimed.tick(700);
      t.ok('サーバーが印から取り込み直した窓（adoptAgent）は、サーバーの 24 時間の掃除に任せ、層は閉じない', adopted?.id === '600' && claimed.closes().length === 0, JSON.stringify(claimed.closes()));

      const quitKeep = setupU({ cleanOrphans: false });
      quitKeep.advance(5000); quitKeep.w.inputAgeMs = 400;
      quitKeep.tick(701); quitKeep.tick(600);
      quitKeep.os.closeAllAgents();
      t.ok('終了のときも、掃除しない設定では取り込んだ窓を閉じない', quitKeep.closes().length === 0);
      const quitClean = setupU({ cleanOrphans: true });
      quitClean.advance(5000); quitClean.w.inputAgeMs = 400;
      quitClean.tick(701); quitClean.tick(600);
      quitClean.os.closeAllAgents();
      t.ok('終了のとき、掃除する設定では取り込んだ窓も閉じる（見えない窓を誰にも戻せないまま残さない）', quitClean.closes().length === 1, JSON.stringify(quitClean.closes()));
    });
    // ===== 開いた見える窓の置き場所: Chrome は新しい窓を最後にアクティブだった窓（隠した窓）の位置からずらして置く =====
    // 実機（2026-12-01）: 隠した窓は x=2780,y=-1440。--new-window で開いた見える窓は x=2084,y=-1420 に出て、上のモニターの右の端から 29 画素しか見えなかった
    const NEW_WIN = { hwnd: 900, title: '新しい Chrome の窓', aumid: 'Chrome', rect: { left: 4380, top: 100, right: 5420, bottom: 631 } };   // 隠した窓の位置（5480）からずれて、2 枚目のモニター（右端 4480）に 100 画素だけかかる
    const within = (rect, d) => rect.left >= d.x && rect.top >= d.y && rect.right <= d.x + d.width && rect.bottom <= d.y + d.height;
    const placedCalls = (r, hwnd = 900) => r.w.calls.filter(call => call[0] === 'setWindowPos' && call[1] === hwnd);
    /** 人がプロフィールを開こうとして、記録に無い隠した窓が前面を取り、見える窓を 1 枚開いたところまで（spawn は偽。窓は足さない） */
    const rescued = (deps = {}) => {
      const r = setupU(deps);
      r.advance(5000); r.w.inputAgeMs = 400;
      r.tick(701); r.tick(600);
      return r;
    };
    run('開いた見える窓が画面の外に出たら、画面の中へ動かす', () => {
      const r = rescued();
      t.ok('（前提）隠した窓が前面を取り、見える窓を開いた', r.spawned.length === 1, JSON.stringify({ spawned: r.spawned, logs: r.logs }));
      r.w.add(900, { pid: 10, ...NEW_WIN });
      r.advance(300); r.tick(900);
      t.ok('出て間もない窓は動かさない（Chrome が置き直すかもしれない）', placedCalls(r).length === 0, JSON.stringify(r.w.calls));
      r.advance(800); r.tick(900);
      const moved = placedCalls(r), rect = r.w.windows.get(900).rect;
      t.ok('少し経っても画面の外（100 画素しか見えない）なら、主のモニターの中へ動かす（大きさは変えない・前面は取らない・順序は動かさない）',
        moved.length === 1 && within(rect, r.w.displays[0]) && rect.right - rect.left === 1040 && rect.bottom - rect.top === 531
        && (moved[0][6] & 0x10) !== 0 && (moved[0][6] & 0x4) !== 0 && (moved[0][6] & 0x2) === 0, JSON.stringify({ moved, rect }));
      t.ok('動かしたのは新しい窓だけ（隠した窓・利用者の窓には触らない）、結果をログに残す',
        r.touched(600).length === 0 && r.touched(700).length === 0 && r.touched(701).length === 0 && r.logs.some(line => /placement .* moved onto a screen/.test(line)), JSON.stringify(r.logs));
      r.advance(1000); r.tick(900);
      t.ok('動かしたら見張りを終える（もう触らない）', placedCalls(r).length === 1);
    });
    run('実機の配置（上のモニターの右の端）', () => {
      const r = rescued();
      r.w.displays = [{ handle: 1, x: 0, y: 0, width: 1920, height: 1080, primary: true, dpi: 96 }, { handle: 2, x: -447, y: -1440, width: 2560, height: 1440, primary: false, dpi: 96 }];
      r.w.add(900, { pid: 10, ...NEW_WIN, rect: { left: 2084, top: -1420, right: 3124, bottom: -889 } });   // 上のモニターの右の端から 29 画素だけかかる
      r.advance(300); r.tick(900); r.advance(800); r.tick(900);
      t.ok('上のモニターの端に 29 画素だけかかった窓も、主のモニターの中へ動かす', placedCalls(r).length === 1 && within(r.w.windows.get(900).rect, r.w.displays[0]), JSON.stringify(r.w.windows.get(900).rect));
    });
    run('置き先はマウスのあるモニター', () => {
      const r = rescued();
      r.w.cursor = () => ({ x: 3000, y: 500 });   // 2 枚目のモニター（2560〜4480）
      r.w.add(900, { pid: 10, ...NEW_WIN });
      r.advance(300); r.tick(900); r.advance(800); r.tick(900);
      t.ok('マウスが 2 枚目のモニターにあれば、そこへ動かす（人が今見ているところ）', placedCalls(r).length === 1 && within(r.w.windows.get(900).rect, r.w.displays[1]), JSON.stringify(r.w.windows.get(900).rect));
      const bad = rescued();
      bad.w.cursor = () => { throw new Error('GetCursorPos'); };
      bad.w.add(900, { pid: 10, ...NEW_WIN });
      bad.advance(300); bad.tick(900); bad.advance(800); bad.tick(900);
      t.ok('マウスの位置が取れなくても投げず、主のモニターへ動かす', placedCalls(bad).length === 1 && within(bad.w.windows.get(900).rect, bad.w.displays[0]));
    });
    run('画面に収まっている窓・触ってはいけない窓には何もしない', () => {
      const cases = [
        ['画面に収まっている新しい窓', { rect: { left: 100, top: 100, right: 1140, bottom: 631 } }, 'on a screen'],
        ['面積の半分以上が画面に入っている窓（端に寄っている）', { rect: { left: 1900, top: 100, right: 2940, bottom: 631 } }, 'on a screen'],
        ['別のプロフィールの窓', { aumid: 'Chrome.UserData.Profile1' }, null],
        ['隠した形の窓（エージェントの popup）', { exStyle: HIDDEN_EX, alpha: 0 }, null],
        ['持ち主のある窓（吹き出し・ダイアログ）', { owner: 701 }, null],
        ['TOOLWINDOW の窓', { exStyle: WS_EX_TOOLWINDOW }, null],
        ['小さな窓（popup・ツールチップ）', { rect: { left: 4380, top: 100, right: 4580, bottom: 200 } }, null],
        ['最小化している窓', { iconic: true }, null],
        ['Chrome でないアプリの窓', { className: 'Notepad', pid: 30 }, null],
        ['Pleiad（Electron）の窓', { pid: 20 }, null],
      ];
      for (const [label, extra, logged] of cases) {
        const r = rescued();
        r.w.add(900, { pid: 10, ...NEW_WIN, ...extra });
        r.advance(300); r.tick(900); r.advance(800); r.tick(900);
        t.ok(`${label}は動かさない`, placedCalls(r).length === 0 && (!logged || r.logs.some(line => line.includes(logged))), JSON.stringify({ calls: r.w.calls, logs: r.logs }));
      }
      const r = rescued();
      r.w.add(900, { pid: 10, ...NEW_WIN, title: 'PLY-fedcba9876543210 - Google Chrome' });
      r.os.findWindowByNonce('fedcba9876543210');   // エージェントが開いた窓（まだ隠していない。画面の外に置かれている）
      r.advance(300); r.tick(900); r.advance(800); r.tick(900);
      t.ok('層が記録しているエージェントの窓は動かさない', placedCalls(r).length === 0 && r.touched(900).length === 0, JSON.stringify(r.w.calls));
    });
    run('見張りの前からあった窓・Chrome が自分で置き直した窓・開く前の窓', () => {
      const r = rescued({ others: [USER_WINDOW, OTHER_PROFILE, { hwnd: 702, title: '前からある画面の外の窓', aumid: 'Chrome', rect: { left: 4380, top: 100, right: 5420, bottom: 631 } }] });
      r.advance(300); r.tick(702); r.advance(800); r.tick(702);
      t.ok('見える窓を開く前からあった窓は、画面の外でも動かさない（利用者の窓・隠し損ねた窓。新しい窓だけを見る）', placedCalls(r, 702).length === 0, JSON.stringify(r.w.calls));

      const self = rescued();
      self.w.add(900, { pid: 10, ...NEW_WIN });
      self.advance(300); self.tick(900);
      self.w.windows.get(900).rect = { left: 300, top: 200, right: 1340, bottom: 731 };   // Chrome が自分で画面の中へ置き直した
      self.advance(800); self.tick(900);
      t.ok('出てから間に Chrome が画面の中へ置き直した窓は動かさない', placedCalls(self).length === 0 && self.logs.some(line => /placement .* on a screen/.test(line)), JSON.stringify(self.logs));

      const late = rescued();
      late.advance(13_000); late.tick(700);
      late.w.add(900, { pid: 10, ...NEW_WIN });
      late.advance(300); late.tick(900); late.advance(800); late.tick(900);
      t.ok('見張りの時間（12 秒）が過ぎたあとに出た窓は動かさず、窓が出なかったことをログに残す', placedCalls(late).length === 0 && late.logs.some(line => /placement no new window appeared/.test(line)), JSON.stringify(late.logs));

      const plain = setupU();
      plain.w.add(900, { pid: 10, ...NEW_WIN });
      plain.advance(300); plain.tick(900); plain.advance(800); plain.tick(900);
      t.ok('層が見える窓を開いていないとき（利用者や Pleiad のほかの操作で出た窓）は、画面の外でも動かさない', placedCalls(plain).length === 0 && plain.w.calls.length === 0, JSON.stringify(plain.w.calls));

      const stopped = rescued();
      stopped.os.stopGuard();
      stopped.w.add(900, { pid: 10, ...NEW_WIN });
      stopped.advance(300); stopped.os.guardTick(); stopped.advance(800); stopped.os.guardTick();
      t.ok('見張りを止めたら、見張りの状態も捨てる（止めたあとに出た窓は動かさない）', placedCalls(stopped).length === 0);
    });
    run('モニターより大きい窓は、モニターの 9 割までに収めて動かす・モニターの一覧が取れないとき', () => {
      const big = rescued();
      big.w.add(900, { pid: 10, ...NEW_WIN, rect: { left: 4000, top: 0, right: 7000, bottom: 1700 } });
      big.advance(300); big.tick(900); big.advance(800); big.tick(900);
      const rect = big.w.windows.get(900).rect;
      t.ok('3000×1700 の窓は、主のモニター（2560×1440）の 9 割（2304×1296）に収めて中へ置く', placedCalls(big).length === 1 && rect.right - rect.left === 2304 && rect.bottom - rect.top === 1296 && within(rect, big.w.displays[0]), JSON.stringify(rect));

      const blind = rescued();
      blind.w.monitors = () => { throw new Error('EnumDisplayMonitors'); };
      blind.w.add(900, { pid: 10, ...NEW_WIN, rect: { left: 20_000, top: 0, right: 21_040, bottom: 531 } });   // モニターが分からないときの隠す位置（x=20000）
      blind.advance(300); blind.tick(900); blind.advance(800); blind.tick(900);
      t.ok('モニターの一覧が取れないときは、投げず動かさない（置き先が分からない）', placedCalls(blind).length === 0 && blind.logs.some(line => /placement .* could not be moved/.test(line)), JSON.stringify(blind.logs));

      const failed = rescued();
      failed.w.setWindowPos = (hwnd, ...rest) => { failed.w.calls.push(['setWindowPos', hwnd, ...rest]); return false; };
      failed.w.add(900, { pid: 10, ...NEW_WIN });
      failed.advance(300); failed.tick(900); failed.advance(800); failed.tick(900);
      t.ok('SetWindowPos が失敗しても投げず、動かせなかったことをログに残す', failed.logs.some(line => /placement .* could not be moved/.test(line)), JSON.stringify(failed.logs));
    });
    run('タスクバーから開いたとき・URL を新しい窓で開いたときも同じ補正を行う', () => {
      const bar = setupU({ others: [USER_WINDOW, OTHER_PROFILE, SHELL_TRAY] });
      bar.advance(5000); bar.w.inputAgeMs = 300;
      bar.tick(800); bar.tick(600);
      bar.w.add(900, { pid: 10, ...NEW_WIN });
      bar.advance(300); bar.tick(900); bar.advance(800); bar.tick(900);
      t.ok('タスクバーから開いて隠した窓が前面を取ったときの見える窓も、画面の外なら中へ動かす', bar.spawned.length === 1 && placedCalls(bar).length === 1 && within(bar.w.windows.get(900).rect, bar.w.displays[0]), JSON.stringify({ spawned: bar.spawned, logs: bar.logs }));

      const url = setupU({ hidden: [], watch: false, others: [USER_WINDOW] });
      track(url);
      url.w.registry['HKCU|Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice|ProgId'] = 'ChromeHTML';
      const out = url.os.raiseVisibleBrowser({ url: 'https://example.com/' });
      t.ok('（前提）見える窓が無く URL があれば、新しい見える窓を開く', out.opened === true && url.spawned.length === 1, JSON.stringify({ out, spawned: url.spawned }));
      url.w.add(900, { pid: 10, ...NEW_WIN });
      url.advance(300); url.tick(900); url.advance(800); url.tick(900);
      t.ok('URL を開いた新しい見える窓も、画面の外なら中へ動かす', placedCalls(url).length === 1 && within(url.w.windows.get(900).rect, url.w.displays[0]), JSON.stringify(url.logs));
    });
    run('index.cjs が conceal・adoptAgent にプロフィールと User Data を渡す・起動時に追跡を始める', () => {
      const calls = [];
      const fake = {
        capabilities: () => ({ supported: true, features: {} }),
        conceal: (ref, options) => { calls.push(['conceal', ref, options]); return true; },
        adoptAgent: (token, options) => { calls.push(['adoptAgent', token, options]); return { id: '9' }; },
        watchUntracked: () => { calls.push(['watchUntracked']); },
        sweepUntracked: () => { calls.push(['sweepUntracked']); return { found: 2, adopted: 2, closing: false }; },
      };
      const sent = [], handlers = [];
      attachChromeOs({ on: (type, fn) => handlers.push(fn), postMessage: message => sent.push(message) }, { chromeOs: fake, log: () => {} });
      const ask = (action, args) => { handlers.forEach(fn => fn({ type: 'chrome-os', id: `q-${sent.length}`, action, args })); return sent.at(-1); };
      t.ok('main の層が付いたら、追跡していない隠した窓の見張りを始める（watchUntracked を 1 回呼ぶ）', calls.filter(call => call[0] === 'watchUntracked').length === 1);
      ask('conceal', { ref: { id: '5' }, profile: 'Profile 2', userDataDir: 'C:\\temp\\ud' });
      ask('adoptAgent', { token: '5:0:10', revealed: true, profile: 'Profile 1', userDataDir: 'C:\\temp\\ud2' });
      ask('adoptAgent', { token: '6:0:10' });
      t.ok('conceal の依頼のプロフィールと userDataDir を層へ渡す（落とすと、再起動の後に見える窓を開けない）',
        JSON.stringify(calls.find(call => call[0] === 'conceal')?.[2]) === JSON.stringify({ profile: 'Profile 2', userDataDir: 'C:\\temp\\ud' }), JSON.stringify(calls));
      const adoptCalls = calls.filter(call => call[0] === 'adoptAgent');
      t.ok('adoptAgent の依頼のプロフィールと userDataDir も層へ渡す（無ければ null）', JSON.stringify(adoptCalls[0][2]) === JSON.stringify({ revealed: true, profile: 'Profile 1', userDataDir: 'C:\\temp\\ud2' })
        && JSON.stringify(adoptCalls[1][2]) === JSON.stringify({ revealed: false, profile: null, userDataDir: null }), JSON.stringify(adoptCalls));
      const reply = ask('sweepUntracked', {});
      t.ok('sweepUntracked の依頼を層へ届けて結果を返す', reply.type === 'chrome-os-result' && reply.ok === true && reply.result?.found === 2, JSON.stringify(reply));
      const none = createChromeOs({ platform: 'linux' });
      t.ok('使えない層は sweepUntracked に null、watchUntracked は何もしない', none.sweepUntracked() === null && none.watchUntracked() === undefined);
    });
  }

  // ===== macOS の層（mac.cjs）と index.cjs の darwin 選択・非同期の往復 =====
  {
    const calls = [];
    const windows = [
      { id: 'ax-500-1', pid: 500, exe: 'Google Chrome', title: 'Google', x: 100, y: 100, width: 800, height: 800, minimized: false, visible: true, allowButtons: ['Allow'] },
    ];
    let dialogEntry = {
      id: 'ax-500-2',
      pid: 500,
      exe: 'Google Chrome',
      title: 'Allow remote debugging?',
      x: 200,
      y: 200,
      width: 420,
      height: 180,
      minimized: false,
      visible: true,
      hasDialogText: true,
      allowButtons: ['Allow'],
      method: 'ax-press',
    };
    let pressedButtons = [];
    let frontApp = { pid: 99, bundleId: 'com.apple.TextEdit', name: 'TextEdit' };
    let enableStepCount = 0;
    const helper = {
      async call(op, args = {}) {
        calls.push({ op, args });
        switch (op) {
          case 'chromeWindows': return { windows: [...windows], ownerPid: args.port === 9222 ? 500 : null, trusted: true };
          case 'chromeFindDialog': {
            if (!dialogEntry || (args.since ?? []).includes(dialogEntry.id)) return { dialog: null };
            if (args.port && args.port !== 9222) return { dialog: null };
            if (!dialogEntry.hasDialogText || (dialogEntry.allowButtons?.length ?? 0) !== 1) return { dialog: null };
            return { dialog: { ...dialogEntry } };
          }
          case 'chromeAllowDialog': {
            // 確認の窓（args.id）1 つの部分木だけを調べ、他の窓（windows）の Allow ボタンは絶対に触らない
            if (!dialogEntry || args.id !== dialogEntry.id) return { ok: false, reason: 'unknown-window' };
            if (!dialogEntry.hasDialogText) return { ok: false, reason: 'not-dialog', hasDialogText: false };
            const count = dialogEntry.allowButtons?.length ?? 0;
            if (count === 0) return { ok: false, reason: 'no-button', allowCount: 0 };
            if (count > 1) return { ok: false, reason: 'ambiguous', allowCount: count };
            pressedButtons.push({ windowId: dialogEntry.id, button: dialogEntry.allowButtons[0], method: dialogEntry.method ?? 'ax-press' });
            return { ok: true, button: dialogEntry.allowButtons[0], method: dialogEntry.method ?? 'ax-press', hasDialogText: true, allowCount: 1 };
          }
          case 'chromeEnableStep': {
            enableStepCount += 1;
            if (enableStepCount === 1) return { state: 'navigated-bg', title: 'PLY-ENABLE' };
            return { state: 'toggled', checked: true, title: 'Inspect with Chrome Developer Tools' };
          }
          case 'chromeRaise': {
            frontApp = { pid: 500, bundleId: 'com.google.Chrome', name: 'Google Chrome' };
            return { ok: true, method: 'direct' };
          }
          case 'chromeClose': {
            const idx = windows.findIndex(w => w.id === args.id);
            if (idx >= 0) windows.splice(idx, 1);
            return { ok: true };
          }
          case 'chromeMoveWindow': {
            const hit = windows.find(w => w.id === args.id);
            if (!hit) return { ok: false };
            if (typeof args.x === 'number') hit.x = args.x;
            if (typeof args.y === 'number') hit.y = args.y;
            return { ok: true, x: hit.x, y: hit.y, width: hit.width, height: hit.height, minimized: false };
          }
          case 'chromeDisplays': return { displays: [{ id: 1, x: 0, y: 0, width: 1440, height: 900, isMain: true }] };
          case 'foreground': return { app: frontApp };
          case 'activate': {
            frontApp = { pid: args.pid, bundleId: 'com.apple.TextEdit', name: 'TextEdit' };
            return { activated: true };
          }
          default: return {};
        }
      },
    };
    const chromeAppBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const spawned = [];
    let portAlive = false;
    const macOs = createChromeOs({
      platform: 'darwin',
      helper,
      env: { HOME: '/Users/alice', AGENT_HOST_CHROME_USER_DATA: path.resolve('/tmp/ply-mac-ud') },
      exists: p => p === chromeAppBin,
      readFile: () => '9222\n/devtools/browser/11111111-2222-3333-4444-555555555555\n',
      probePort: async () => portAlive,
      sleep: async () => {},
      spawn: (exe, args) => {
        spawned.push({ exe, args });
        const urlArg = args.find(a => a.startsWith('data:text/html,')) ?? '';
        const m = urlArg.match(/<title>([^<]+)<\/title>/);
        if (m) {
          windows.push({ id: `ax-500-${windows.length + 10}`, pid: 500, exe: 'Google Chrome', title: m[1], x: 120, y: 120, width: 800, height: 800, minimized: false, visible: true });
        }
        if (m && m[1].startsWith('PLY-ENABLE-')) portAlive = true;
        return { on() {}, unref() {} };
      },
    });
    const caps = macOs.capabilities();
    t.ok('darwin + helper があれば supported: true（dialog・allow・enable・raise・launch が true）',
      caps.supported === true && caps.features.dialog === true && caps.features.allow === true
      && caps.features.enable === true && caps.features.raise === true && caps.features.launch === true,
      JSON.stringify(caps));

    // IPC 往復（attachChromeOs が Promise の戻り値を解決して返す）
    const toWorker = [], toPort = [];
    const worker = { on: (type, fn) => toWorker.push(fn), postMessage: m => queueMicrotask(() => toPort.forEach(fn => fn({ data: m }))) };
    const port = { on: (type, fn) => toPort.push(fn), postMessage: m => queueMicrotask(() => toWorker.forEach(fn => fn(m))) };
    const core = parentPortChromeOs(port, { timeoutMs: 500, readyWaitMs: 500 });
    attachChromeOs(worker, { chromeOs: macOs });
    const readyCaps = await core.ready();
    t.ok('darwin の attachChromeOs から allow・enable の features が届く', readyCaps.features.allow === true && readyCaps.features.enable === true);

    const snap = await core.snapshotWindows();
    t.ok('mac.cjs: snapshotWindows が非同期の helper 経由で窓の id を返す', Array.isArray(snap) && snap.includes('ax-500-1'));
    const dlg = await core.findPermissionDialog({ since: snap, port: 9222 });
    t.ok('mac.cjs: findPermissionDialog が確認の窓を返す（port 一致）', dlg?.id === 'ax-500-2');
    t.ok('mac.cjs: allowPermission は確認として出した ref 以外には何もしない',
      await core.allowPermission({ id: 'ax-500-1' }) === false && await core.allowPermission({ id: 'unknown' }) === false && await core.allowPermission(null) === false);
    t.ok('mac.cjs: allowPermission が確認の ref の Allow を押す（method: ax-press）',
      await core.allowPermission(dlg) === true && pressedButtons.length === 1 && pressedButtons[0].windowId === 'ax-500-2');

    // 確認の窓の中に許可のボタンが 2 つあれば押さない（ambiguous）
    pressedButtons = [];
    dialogEntry.allowButtons = ['Allow', 'Allow'];
    t.ok('mac.cjs: 確認の窓の中に許可のボタンが 2 つあれば押さない',
      await core.allowPermission(dlg) === false && pressedButtons.length === 0);

    // 確認の窓の中に許可ボタンが 0 個で、確認の窓の外（別の窓 ax-500-1 の通知・カメラ確認など）にだけ許可ボタンがあるときは押さない
    dialogEntry.allowButtons = [];
    t.ok('mac.cjs: 確認の窓の外の許可のボタンは押さない（no-button、ax-press-app / ax-press-sibling も拒否）',
      await core.allowPermission(dlg) === false && pressedButtons.length === 0);
    dialogEntry.allowButtons = ['Allow'];
    dialogEntry.method = 'ax-press-sibling';
    t.ok('mac.cjs: 確認の窓の中で押した method（ax-press / ax-confirm）以外は失敗にする',
      await core.allowPermission(dlg) === false);
    dialogEntry.method = 'ax-press';

    t.ok('mac.cjs: close も確認の ref だけに効く', await core.close({ id: 'ax-500-1' }) === false && await core.close(dlg) === true);

    const browser = await core.locateBrowser({ product: 'chrome' });
    t.ok('mac.cjs: locateBrowser が /Applications/Google Chrome.app の実行ファイルを見つける', browser?.product === 'chrome' && typeof browser.id === 'string');

    // enableRemoteDebugging: まだオフのときは新しい窓を開き、トグルをオンにして窓を閉じる
    const beforeWinCount = windows.length;
    const enabled = await core.enableRemoteDebugging({ browser, profileDir: 'Default' });
    t.ok('mac.cjs: enableRemoteDebugging が新しい窓を開き、トグルをオンにして、その窓を閉じる（既存の窓は残る）',
      enabled?.ok === true && spawned.length === 1 && windows.length === beforeWinCount
      && calls.some(c => c.op === 'chromeEnableStep') && calls.some(c => c.op === 'chromeClose'),
      JSON.stringify({ enabled, spawnedCount: spawned.length, winCount: windows.length }));

    // enableRemoteDebugging: すでにオンなら窓を開かずにすぐ ok
    const spawnCountBefore = spawned.length;
    const enabledAgain = await core.enableRemoteDebugging({ browser, profileDir: 'Default' });
    t.ok('mac.cjs: すでに DevToolsActivePort が生きていれば何も開かずに ok', enabledAgain?.ok === true && spawned.length === spawnCountBefore);

    // エージェントの窓の起動と nonce 検出
    const nonce = 'abcdef0123456789';
    const launched = await core.launchWindow({ browser, profileDir: 'Default', url: `data:text/html,<title>PLY-${nonce}</title>`, nonce });
    t.ok('mac.cjs: launchWindow が --new-window で起動する', launched?.ok === true);
    const agentRef = await core.findWindowByNonce(nonce);
    t.ok('mac.cjs: findWindowByNonce が題の nonce で窓を見つける', typeof agentRef?.id === 'string');
    const fgBefore = await core.foreground();
    t.ok('mac.cjs: foreground が前面アプリを返す', fgBefore?.browser === false);
    const raised = await core.raise(agentRef);
    t.ok('mac.cjs: raise で窓を前に出し、yieldForeground で元の前面へ戻せる',
      raised?.ok === true && await core.yieldForeground(agentRef, { to: fgBefore }) === true);
    t.ok('mac.cjs: closeAgent でエージェントの窓を閉じる', await core.closeAgent(agentRef) === true);
  }
  {
    // ===== mac.cjs: トグルを入れても DevToolsActivePort の待ち受けが始まらないときは ok にしない（active-port-timeout）=====
    // steps は chromeEnableStep が順に返す答え（最後は使い回す）。liveAfterToggle なら、トグルが入った後にだけ待ち受けが始まる
    const makeMac = (steps, { liveAfterToggle = false } = {}) => {
      const windows = [];
      const calls = [];
      let stepCalls = 0;
      let portLive = false;
      const helper = {
        async call(op, args = {}) {
          calls.push({ op, args });
          switch (op) {
            case 'chromeWindows': return { windows: windows.map(w => ({ ...w })), trusted: true };
            case 'chromeEnableStep': {
              const step = steps[Math.min(stepCalls++, steps.length - 1)];
              if (liveAfterToggle && (step?.state === 'toggled' || step?.state === 'already-on')) portLive = true;
              return step;
            }
            case 'chromeClose': return { ok: true };
            case 'foreground': return { app: { pid: 99, bundleId: 'com.apple.TextEdit', name: 'TextEdit' } };
            case 'activate': return { activated: true };
            default: return {};
          }
        },
      };
      const macOs = createMacChromeOs({
        helper,
        env: { HOME: '/Users/alice', AGENT_HOST_CHROME_USER_DATA: '/tmp/ply-mac-ud-x' },
        exists: p => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        readFile: () => {
          if (!portLive) throw new Error('ENOENT');   // DevToolsActivePort は書かれない
          return '9222\n/devtools/browser/11111111-2222-3333-4444-555555555555\n';
        },
        probePort: async () => portLive,
        sleep: async () => {},
        timing: { portWaitMs: 60, pollMs: 1 },
        spawn: (exe, args) => {
          const m = (args.find(a => a.startsWith('data:text/html,')) ?? '').match(/<title>([^<]+)<\/title>/);
          if (m) windows.push({ id: 'ax-700-1', pid: 700, exe: 'Google Chrome', title: m[1], x: 0, y: 0, width: 800, height: 800, minimized: false, visible: true });
          return { on() {}, unref() {} };
        },
      });
      return { macOs, calls };
    };
    {
      const { macOs, calls } = makeMac([{ state: 'toggled', checked: true, title: 'Inspect with Chrome Developer Tools' }]);
      const res = await macOs.enableRemoteDebugging({ profileDir: 'Default' });
      t.ok('mac.cjs: トグルを入れても待ち受けが始まらなければ active-port-timeout（ok ではない。窓は閉じる）',
        res.ok === false && res.reason === 'active-port-timeout' && calls.some(c => c.op === 'chromeClose'), JSON.stringify(res));
      t.ok('mac.cjs: 記録に step ごとの時刻・実際の間隔・helper の応答とポートを待った記録が残る',
        Array.isArray(res.diag?.steps) && res.diag.steps.length >= 1
        && typeof res.diag.steps[0].at === 'string' && typeof res.diag.steps[0].gapMs === 'number'
        && res.diag.steps[0].step?.state === 'toggled' && res.diag.portWait?.listening === false && res.diag.portWait?.ms >= 0,
        JSON.stringify(res.diag));
    }
    {
      const { macOs } = makeMac([{ state: 'already-on', checked: true, title: 'Inspect with Chrome Developer Tools' }]);
      const res = await macOs.enableRemoteDebugging({ profileDir: 'Default' });
      t.ok('mac.cjs: already-on でも待ち受けが始まらなければ active-port-timeout', res.ok === false && res.reason === 'active-port-timeout', JSON.stringify(res));
    }
    {
      const { macOs } = makeMac(
        [{ state: 'toggled', checked: true, title: 'Inspect', axEnable: { requested: false, reason: 'accepted', count: 1 } }],
        { liveAfterToggle: true },
      );
      const res = await macOs.enableRemoteDebugging({ profileDir: 'Default' });
      t.ok('mac.cjs: 待ち受けが始まれば ok で、記録に helper の AX 要求の結果が残る',
        res.ok === true && res.diag?.portWait?.listening === true && res.diag?.steps?.[0]?.step?.axEnable?.reason === 'accepted',
        JSON.stringify(res.diag));
    }
  }
  // ===== Chrome の確認を押す・トグルを入れる。UI Automation（PowerShell）は偽の uia で置き換える =====
  {
    const w = fakeWin32();
    w.add(900, { title: 'ふつうの Chrome の窓', rect: { left: 0, top: 0, right: 3840, bottom: 2160 } });
    const asked = [];
    let answer = { ok: true };
    const os = createWin32ChromeOs({ win32: w, uia: async request => { asked.push(request); return answer; } });
    const features = os.capabilities().features;
    t.ok('Windows の層の features に allow・enable がある', features.allow === true && features.enable === true, JSON.stringify(features));
    const snap = os.snapshotWindows();
    w.add(910, DIALOG);
    const ref = os.findPermissionDialog({ since: snap });
    t.ok('確認として出した ref の allowPermission は、その窓へ uia の allow を頼む', await os.allowPermission(ref) === true && asked.length === 1 && asked[0].op === 'allow' && asked[0].hwnd === 910, JSON.stringify(asked));
    t.ok('確認として出していない ref（ふつうの窓）には何もしない', await os.allowPermission({ id: '900' }) === false && await os.allowPermission({ id: 'nope' }) === false && asked.length === 1);
    answer = { ok: false, reason: 'no-button' };
    t.ok('uia が押せなければ false（人が押す案内に戻る）', await os.allowPermission(ref) === false);
    answer = { ok: true };
    w.windows.get(910).pid = 20;
    t.ok('確認の窓がブラウザーの実行ファイルでなくなっていたら押さない', await os.allowPermission(ref) === false && asked.length === 2);
    w.windows.delete(910);
    t.ok('閉じた確認の窓は押さない', await os.allowPermission(ref) === false && asked.length === 2);
  }
  {
    // トグル: 題に nonce を持つ窓を画面の外に開き、隠し、透明・素通しのまま画面の中の一番上へ置いて uia の enable を頼み、閉じる
    const make = ({ others = true, opens = true, answers = {} } = {}) => {
      const w = fakeWin32();
      if (others) w.add(900, { title: 'ふつうの Chrome の窓', rect: { left: 0, top: 0, right: 2000, bottom: 1200 } });
      w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30 });
      w.fg = 1;
      const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      const spawned = [];
      const spawn = (file, args) => {
        spawned.push(args);
        const title = /<title>([a-f0-9]+)<\/title>/.exec(args.at(-1))?.[1] ?? '';
        // 起動中の Chrome に渡した新しい窓は、--window-position を無視して画面の中に開き、前面を取る（実機）
        // opens: 数なら、その回目の頼みで初めて開く（起動していない Chrome は、起動のときの URL を開かないことがある）
        if (opens === true || opens === spawned.length) { w.add(950, { title, rect: { left: 100, top: 100, right: 1300, bottom: 1000 } }); w.fg = 950; }
        return { on() {}, unref() {}, pid: 77 };
      };
      let clock = 0;
      const seen = [];
      const os = createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === exe, spawn, now: () => (clock += 1000), sleep: async () => {},
        timers: { setInterval: () => 1, clearInterval: () => {} },
        uia: async request => { const wnd = w.windows.get(request.hwnd); seen.push({ request, rect: { ...wnd.rect }, alpha: wnd.alpha, exStyle: wnd.exStyle, fg: w.fg, topmost: wnd.topmost === true }); return answers[request.op] ?? { ok: true }; } });
      return { w, os, spawned, seen };
    };
    {
      const { w, os, spawned, seen } = make();
      const browser = os.locateBrowser({});
      const result = await os.enableRemoteDebugging({ browser, profileDir: 'Profile 1' });
      t.ok('enableRemoteDebugging は ok', result.ok === true, JSON.stringify(result));
      const args = spawned[0] ?? [];
      t.ok('chrome.exe を --profile-directory・--new-window と、題が nonce の data: のページで起こす（chrome:// は渡さない）', args.includes('--profile-directory=Profile 1') && args.includes('--new-window') && /^data:text\/html,<title>[a-f0-9]{24}<\/title>$/.test(args.at(-1)) && !args.some(a => a.startsWith('chrome://')), JSON.stringify(args));
      const [nav, toggle] = seen;
      t.ok('uia は navigate（その窓・chrome://inspect/#remote-debugging・題の nonce）→ toggle の順', seen.length === 2 && nav.request.op === 'navigate' && nav.request.hwnd === 950 && nav.request.url === 'chrome://inspect/#remote-debugging'
        && /^[a-f0-9]{24}$/.test(nav.request.nonce) && toggle.request.op === 'toggle' && toggle.request.hwnd === 950, JSON.stringify(seen.map(x => x.request)));
      t.ok('uia の間、窓は透明（alpha 0）・素通し・タスクバーの外で、画面の中（主モニターの左上）にある', [nav, toggle].every(one => one.alpha === 0 && (one.exStyle & WS_EX_LAYERED) && (one.exStyle & WS_EX_TRANSPARENT) && (one.exStyle & WS_EX_TOOLWINDOW) && !(one.exStyle & WS_EX_APPWINDOW)
        && one.rect.left === 40 && one.rect.top === 40), JSON.stringify(nav));
      t.ok('uia の間は最前面（前面に戻した窓が上に重なっても覆われない）。終わったら外す', nav.topmost === true && toggle.topmost === true && w.windows.get(950).topmost === false);
      t.ok('ページを開く間だけ、その窓が前面（Chrome はアドレス欄の Enter を前面の窓でしか受けない）', nav.fg === 950, String(nav.fg));
      t.ok('開いたら、トグルの前に起こす前の前面（メモ帳）へ返す', toggle.fg === 1 && w.fg === 1, `${toggle.fg} ${w.fg}`);
      t.ok('同じ Chrome にほかの窓があれば、入れた後で窓を閉じる（WM_CLOSE）', w.calls.some(c => c[0] === 'postMessage' && c[1] === 950 && c[2] === WM_CLOSE));
      t.ok('利用者の窓（900）には触らない', !w.calls.some(c => c[1] === 900 && ['setWindowPos', 'setExStyle', 'setLayeredAlpha', 'postMessage'].includes(c[0])));
    }
    {
      const { w, os, seen } = make({ others: false });
      const result = await os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      t.ok('ほかに Chrome の窓が無い（この窓で Chrome を起動した）なら、閉じずに見える形へ戻す（閉じると Chrome ごと終わる）', result.ok === true && seen.length === 2
        && !w.calls.some(c => c[0] === 'postMessage' && c[1] === 950) && w.windows.get(950).alpha === 255, JSON.stringify(w.windows.get(950)));
    }
    {
      const { w, os } = make({ answers: { toggle: { ok: false, reason: 'no-switch' } } });
      const result = await os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      t.ok('トグルが見つからなければ ok: false と理由。窓は閉じ、前面はメモ帳のまま', result.ok === false && result.reason === 'no-switch' && w.calls.some(c => c[0] === 'postMessage' && c[1] === 950 && c[2] === WM_CLOSE) && w.fg === 1, JSON.stringify(result));
    }
    {
      const { w, os, seen } = make({ answers: { navigate: { ok: false, reason: 'not-navigated' } } });
      const result = await os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      t.ok('ページが開かなければ toggle は呼ばず not-navigated。前面はメモ帳へ返す', result.ok === false && result.reason === 'not-navigated' && seen.length === 1 && w.fg === 1, JSON.stringify(result));
    }
    {
      const { os, seen, spawned } = make({ opens: false });
      const result = await os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      t.ok('頼み直しても窓が見つからなければ no-window（uia は呼ばない。頼むのは 2 回まで）', result.ok === false && result.reason === 'no-window' && seen.length === 0 && spawned.length === 2, JSON.stringify(result));
    }
    {
      // 起動していない Chrome: 1 回目の頼みでは Pleiad の窓が開かず、起動した Chrome に頼み直すと開く
      const { w, os, seen, spawned } = make({ others: false, opens: 2 });
      const result = await os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      t.ok('1 回目で窓が開かなければ、同じ題の URL でもう一度頼み、開いた窓でトグルを入れる', result.ok === true && spawned.length === 2 && spawned[0].at(-1) === spawned[1].at(-1) && seen.length === 2, JSON.stringify({ result, n: spawned.length }));
      t.ok('この窓で Chrome を起動したので、閉じずに見える形へ戻す', !w.calls.some(c => c[0] === 'postMessage' && c[1] === 950));
    }
    {
      const { os, seen, spawned } = make();
      const result = await os.enableRemoteDebugging({ browser: { id: 'nope' }, profileDir: 'Default' });
      t.ok('層が出していないブラウザーでは起こさない', result.ok === false && spawned.length === 0 && seen.length === 0, JSON.stringify(result));
    }
  }
  {
    // main の attachChromeOs は、押す・入れるの結果を待ってから返す
    const sent = [];
    const handlers = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const chromeOs = { ...createChromeOs({ platform: 'linux' }), allowPermission: async () => { await gate; return true; } };
    attachChromeOs({ on: (type, fn) => handlers.push(fn), postMessage: m => sent.push(m) }, { chromeOs, log: () => {} });
    handlers.forEach(fn => fn({ type: 'chrome-os', id: 'a1', action: 'allowPermission', args: { ref: { id: '1' } } }));
    await new Promise(resolve => setImmediate(resolve));
    t.ok('押している間は返さない', !sent.some(m => m.type === 'chrome-os-result'));
    release();
    await new Promise(resolve => setImmediate(resolve));
    t.ok('押し終えたら chrome-os-result を返す', sent.some(m => m.type === 'chrome-os-result' && m.id === 'a1' && m.ok === true && m.result === true), JSON.stringify(sent));
    const unsupported = createChromeOs({ platform: 'linux' });
    t.ok('使えない OS の層は allow・enable が false', unsupported.capabilities().features.allow === false && unsupported.capabilities().features.enable === false);
  }

  // ===== raiseVisibleBrowser: 既定のブラウザーで開く直前に、見える Chrome の窓を前面にして last-active を戻す =====
  {
    const PROGID = 'HKCU|Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice|ProgId';
    const noTimers = { setInterval: () => 1, clearInterval: () => {} };
    // winWith(): 500 = エージェントの窓（nonce の題）・700 = 利用者の窓（メモ帳）。600・601 = 見えている Chrome の窓
    const setup = progid => {
      const w = winWith();
      w.add(600, { title: 'Chrome A' });
      w.add(601, { title: 'Chrome B' });
      if (progid !== null) w.registry[PROGID] = progid;
      return { w, os: createWin32ChromeOs({ win32: w, timers: noTimers }) };
    };
    {
      const { w, os } = setup('ChromeHTML');
      w.fg = 600;
      const n = w.calls.length;
      t.ok('隠している窓が無ければ何もしない（前面も動かさない）', os.raiseVisibleBrowser({}).reason === 'no-hidden' && w.fg === 600 && w.calls.length === n);
    }
    {
      const { w, os } = setup('MSEdgeHTM');
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('既定のブラウザーが Chrome でなければ何もしない', os.raiseVisibleBrowser({}).reason === 'browser' && !w.calls.some(c => c[0] === 'setForeground'));
    }
    {
      const { w, os } = setup(null);   // UserChoice が読めない
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('既定のブラウザーが読めなければ何もしない（無闇に窓を前に出さない）', os.raiseVisibleBrowser({}).reason === 'browser' && !w.calls.some(c => c[0] === 'setForeground'));
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.windows.delete(600); w.windows.delete(601);
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('見える Chrome の窓が無ければ何もしない（隠した窓自身は選ばない）', os.raiseVisibleBrowser({}).reason === 'no-visible' && !w.calls.some(c => c[0] === 'setForeground'));
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.windows.delete(600); w.windows.delete(601);
      w.add(602, { title: 'Edge の窓', pid: 40 });
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('Edge の窓は対象にしない（既定が Chrome なら chrome.exe の窓だけ）', os.raiseVisibleBrowser({}).reason === 'no-visible' && !w.calls.some(c => c[0] === 'setForeground'));
    }
    {
      const { w, os } = setup('ChromeHTML');
      os.conceal(os.findWindowByNonce(NONCE));
      // 前面の履歴（見張りが持つ「直前の前面」の鎖）: 700 → 600 → 601 → 700。最後に使った見える Chrome の窓は 601
      w.fg = 600; os.guardTick();
      w.fg = 601; os.guardTick();
      w.fg = 700; os.guardTick();
      const r = os.raiseVisibleBrowser({});
      t.ok('最後に使われていた見える Chrome の窓を前面にする', r.ok === true && w.fg === 601, JSON.stringify(r));
      os.guardTick();
      t.ok('意図した前面化を見張りは取り戻さない（隠した窓でない窓が前面なら返さない）', w.fg === 601);
      w.fg = 500; os.guardTick();
      t.ok('その後に隠した窓が前面を取れば、見張りは直前の前面（601）へ返す', w.fg === 601, String(w.fg));
    }
    {
      const { w, os } = setup('ChromeHTML');
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('履歴が無ければ、見える窓の列挙（Z 順）の先頭を前面にする', os.raiseVisibleBrowser({}).ok === true && w.fg === 600);
    }
    // 隠し損ねた窓: 隠す位置に開いたタブの窓を Chrome がモニターの端へ寄せ、上の 29 画素だけがモニターにかかる（実機: 801×800、2026-11-10）。
    // 隠していない・スタイルも付いていないので、画面の外の窓を見分けないと「見える窓」として前に出し、URL はその窓に開く
    const STRAY = { title: 'GitHub - Google Chrome', rect: { left: 2531, top: -771, right: 3332, bottom: 29 } };
    {
      const { w, os } = setup('ChromeHTML');
      w.add(650, STRAY);
      os.conceal(os.findWindowByNonce(NONCE));
      // 前面の履歴: 700 → 650（隠し損ねた窓）→ 601。いちばん新しい Chrome の窓は 650
      w.fg = 601; os.guardTick();
      w.fg = 650; os.guardTick();
      w.fg = 700; os.guardTick();
      const r = os.raiseVisibleBrowser({});
      t.ok('前面の履歴で新しくても、画面の外の窓（中心がどのモニターにも無い）は前に出さず、画面の上の窓を出す', r.ok === true && w.fg === 601 && !w.calls.some(c => c[0] === 'setForeground' && c[1] === 650), JSON.stringify(r));
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.windows.delete(600); w.windows.delete(601);
      w.add(650, STRAY);
      w.add(600, { title: 'Chrome A' });
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('窓の列挙（Z 順）の先頭でも、画面の外の窓は飛ばす', os.raiseVisibleBrowser({}).ok === true && w.fg === 600);
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.windows.get(601).iconic = true;
      w.windows.get(601).rect = { left: -32000, top: -32000, right: -31840, bottom: -31972 };
      w.windows.delete(600);
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('最小化の窓は、矩形が画面の外（-32000）でも対象', os.raiseVisibleBrowser({}).ok === true && w.fg === 601);
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.displays = [];
      w.windows.delete(600);
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('モニターの一覧が取れなければ、どこかにかかる窓は対象（今までどおり）', os.raiseVisibleBrowser({}).ok === true && w.fg === 601);
    }
    // 見える Chrome の窓が無いとき: URL を渡されたら、隠した窓のプロフィールの新しい見える窓に開く（そのままでは last-active の隠した窓に入る）
    {
      const EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      const open = ({ conceal = { profile: 'Default' }, url = 'https://example.com/x?y=1', stray = true } = {}) => {
        const w = winWith();
        if (stray) w.add(650, STRAY);
        w.registry[PROGID] = 'ChromeHTML';
        const spawned = [], logs = [];
        const spawn = (exe, args, options) => { spawned.push({ exe, args, options }); return { on() {}, unref() {} }; };
        const os = createWin32ChromeOs({ win32: w, timers: noTimers, env: ENV, exists: p => p === EXE, spawn, log: line => logs.push(line) });
        os.conceal(os.findWindowByNonce(NONCE), conceal);
        return { w, r: os.raiseVisibleBrowser({ url }), spawned, logs };
      };
      {
        const { w, r, spawned, logs } = open();
        t.ok('見える窓が無く URL があれば、chrome.exe --profile-directory --new-window <URL> で開き、opened を返す（前面は動かさない）',
          r.ok === true && r.opened === true && spawned.length === 1 && spawned[0].exe === EXE && w.fg === 700
          && JSON.stringify(spawned[0].args) === JSON.stringify(['--profile-directory=Default', '--new-window', 'https://example.com/x?y=1']), JSON.stringify({ r, spawned, logs }));
        t.ok('開いたことをログに残す（URL は残さない）', logs.some(line => /opened the URL in a new visible Chrome window/.test(line)) && !logs.some(line => line.includes('example.com')));
      }
      {
        const { r, spawned } = open({ url: null });
        t.ok('URL が無ければ（HTML のファイル）開かず no-visible', r.reason === 'no-visible' && spawned.length === 0);
      }
      {
        const { r, spawned } = open({ url: 'file:///C:/x.html' });
        t.ok('http・https でない URL は渡さない', r.reason === 'no-visible' && spawned.length === 0);
      }
      {
        const { r, spawned } = open({ url: 'https://example.com/a --evil' });
        t.ok('空白を含む URL は渡さない（引数の注入）', r.reason === 'no-visible' && spawned.length === 0);
      }
      {
        const { r, spawned } = open({ conceal: { profile: 'Default', userDataDir: 'C:\\t\\ud' } });
        t.ok('確かめ専用の User Data に隠しているなら開かない（既定の Chrome の last-active は動いていない）', r.reason === 'no-visible' && spawned.length === 0);
      }
      {
        const { r, spawned, logs } = open({ conceal: {} });
        t.ok('隠した窓のプロフィールが分からなければ開かない（ログに残す）', r.reason === 'no-visible' && spawned.length === 0 && logs.some(line => /profile of the hidden window is unknown/.test(line)));
      }
    }
    {
      const { w, os } = setup('ChromeHTML');
      w.windows.get(601).iconic = true;
      os.conceal(os.findWindowByNonce(NONCE));
      w.fg = 601; os.guardTick();
      w.fg = 700; os.guardTick();
      const r = os.raiseVisibleBrowser({});
      t.ok('最小化の窓も対象（出すときに SW_RESTORE で戻す）', r.ok === true && w.fg === 601 && w.calls.some(c => c.join() === 'showWindow,601,9'), JSON.stringify(r));
    }
    {
      const w = fakeWin32({ directForeground: false });
      w.add(500, { title: `PLY-${NONCE} - Google Chrome` });
      w.add(600, { title: 'Chrome A' });
      w.add(700, { title: 'メモ帳', className: 'Notepad', pid: 30 });
      w.fg = 700;
      w.registry[PROGID] = 'ChromeHTML';
      w.attachThreadInput = () => false;
      const os = createWin32ChromeOs({ win32: w, timers: noTimers });
      os.conceal(os.findWindowByNonce(NONCE));
      const r = os.raiseVisibleBrowser({});
      t.ok('前面ロックでどの窓も前に出せなければ reason: raise（呼び出し側はそのまま開く）', r.ok === false && r.reason === 'raise' && w.fg === 700, JSON.stringify(r));
    }
    {
      // enableRemoteDebugging のトグルを入れている間（ghost の窓が前面を持つ）は、前面に触らない
      const w = fakeWin32();
      w.add(600, { title: 'Chrome A' });
      w.add(1, { title: 'メモ帳', className: 'Notepad', pid: 30 });
      w.fg = 1;
      const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      const spawn = (file, args) => { const title = /<title>([a-f0-9]+)<\/title>/.exec(args.at(-1))?.[1] ?? ''; w.add(950, { title }); w.fg = 950; return { on() {}, unref() {}, pid: 77 }; };
      let release;
      const hold = new Promise(r => { release = r; });
      const os = createWin32ChromeOs({ win32: w, env: ENV, exists: p => p === exe, spawn, sleep: async () => {}, timers: noTimers, uia: async () => { await hold; return { ok: true }; } });
      const pending = os.enableRemoteDebugging({ browser: os.locateBrowser({}), profileDir: 'Default' });
      await new Promise(r => setTimeout(r, 20));   // 窓を見つけて隠す・uia の待ちに入るまで
      t.ok('トグルを入れている間（ghost）は何もしない', w.fg === 950 && os.raiseVisibleBrowser({}).reason === 'busy');
      release();
      await pending;
    }
    {
      // ProgId の形: Canary（ChromeSSHTM）・利用者ごとの導入（ChromeHTML.<接尾辞>）は Chrome。似た名前のほかのものは Chrome でない
      const judge = progid => { const { w, os } = setup(progid); os.conceal(os.findWindowByNonce(NONCE)); w.fg = 700; return os.raiseVisibleBrowser({}).ok; };
      t.ok('Chrome の ProgId（Beta・Dev・Canary・接尾辞つき）を Chrome と見る', ['ChromeBHTML', 'ChromeDHTML', 'ChromeSSHTM', 'ChromeHTML.ABCDEF123'].every(judge));
      t.ok('似た名前の ProgId（ChromePDF・ChromeHTMLX）は Chrome と見ない', !['ChromePDF', 'ChromeHTMLX'].some(judge));
    }
    {
      // 新しい Windows 11 の UserChoiceLatest を UserChoice より先に見る
      const { w, os } = setup('MSEdgeHTM');
      w.registry['HKCU|Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId|ProgId'] = 'ChromeHTML';
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('UserChoiceLatest の ProgId を先に見る', os.raiseVisibleBrowser({}).ok === true);
    }
    {
      // HTML のファイル（openPath）は .html の関連付けで見る。http は http の関連付け
      const { w, os } = setup('MSEdgeHTM');
      w.registry['HKCU|Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.html\\UserChoice|ProgId'] = 'ChromeHTML';
      w.registry['HKCU|Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice|ProgId'] = 'ChromeHTML';
      os.conceal(os.findWindowByNonce(NONCE));
      t.ok('HTML のファイルは .html の関連付け・http は http の関連付けで見る',
        os.raiseVisibleBrowser({ scheme: 'html' }).ok === true && os.raiseVisibleBrowser({ scheme: 'http' }).ok === true && os.raiseVisibleBrowser({ scheme: 'https' }).reason === 'browser');
    }
    {
      // 隠した窓が別の Chrome（別の User Data。pid 11）にあるなら、利用者の Chrome（pid 10）の last-active は動いていない。触らない
      const { w, os } = setup('ChromeHTML');
      w.windows.get(500).pid = 11;
      os.conceal(os.findWindowByNonce(NONCE));
      w.fg = 700;
      t.ok('隠した窓と別の Chrome の窓は前に出さない', os.raiseVisibleBrowser({}).reason === 'no-visible' && w.fg === 700);
      w.add(603, { title: '同じ Chrome（pid 11）の見える窓', pid: 11 });
      t.ok('隠した窓と同じ Chrome の見える窓は前に出す', os.raiseVisibleBrowser({}).ok === true && w.fg === 603);
    }
    {
      const unsupported = createChromeOs({ platform: 'linux' });
      const mac = createMacChromeOs({});
      t.ok('使えない OS・macOS の層の raiseVisibleBrowser は何もしない', unsupported.raiseVisibleBrowser({}).reason === 'unsupported' && mac.raiseVisibleBrowser({}).reason === 'unsupported');
    }
  }
  // #221: Chrome app-data denial is not an OFF toggle; retry reads the grant afresh.
  for (const code of ['EPERM', 'EACCES']) {
    let denied = true, helperCalls = 0, spawned = 0, probes = 0;
    const os = createMacChromeOs({
      helper: { call: async () => { helperCalls++; return {}; } },
      readFile: () => { if (denied) throw Object.assign(new Error('private path'), { code }); return '9222\n/devtools/browser/test'; },
      probePort: async () => { probes++; return true; },
      spawn: () => { spawned++; }, exists: () => true,
    });
    const result = await os.enableRemoteDebugging();
    t.ok(`mac: ${code} reports Chrome data permission without toggling or other permission prompts`,
      result.ok === false && result.reason === 'chrome-data-permission' && !helperCalls && !spawned && !probes && result.diag.steps.length === 0);
    denied = false;
    t.ok(`mac: ${code} grant is read again on retry`, (await os.enableRemoteDebugging()).ok === true && probes === 1 && !spawned);
  }
  {
    let denied = false, title, closed = 0;
    const os = createMacChromeOs({
      helper: { call: async op => {
        if (op === 'chromeWindows') return { windows: title ? [{ id: 'setup', title }] : [] };
        if (op === 'chromeEnableStep') { denied = true; title = 'Inspect'; return { state: 'toggled', checked: true }; }
        if (op === 'chromeClose') { closed++; return { ok: false, reason: 'setup-cleanup-failed' }; }
        return {};
      } },
      readFile: () => { if (denied) throw Object.assign(new Error('private path'), { code: 'EPERM' }); return ''; },
      exists: () => true,
      spawn: (_exe, args) => { title = args.at(-1).match(/<title>([^<]+)<\/title>/)[1]; return { on() {}, unref() {} }; },
      timing: { findSetupMs: 100, toggleMs: 100, pollMs: 1 },
    });
    const result = await os.enableRemoteDebugging();
    t.ok('mac: permission revoked while enabling keeps the data-permission reason and still attempts cleanup',
      result.reason === 'chrome-data-permission' && closed === 1);
  }
  // #221: permission failures use the shared TCC prompt/restart path.
  for (const permission of ['screen', 'accessibility']) {
    const { withPermissionPrompt } = require('../../desktop/computer/mac.cjs');
    let spawned = 0, stopped = 0, requests = 0, opened = 0, granted = false, cached = false;
    const helper = withPermissionPrompt({
      call: async (op, args) => {
        if (op === 'request') { requests++; return {}; }
        if (op === 'permissions' && args.require && !cached) throw Object.assign(new Error('permission'), { code: 'permission', permission });
        if (op === 'chromeWindows') return { windows: [] };
        return {};
      },
      stop: () => { stopped++; cached = granted; },
    }, { openExternal: () => { opened++; } });
    const os = createMacChromeOs({ helper,
      readFile: () => { throw new Error('missing'); }, exists: () => true,
      spawn: () => { spawned++; throw new Error('test launch'); },
    });
    const result = await os.enableRemoteDebugging();
    t.ok(`mac: ${permission} permission before launch`, result.reason === `${permission}-permission` && spawned === 0);
    t.ok(`mac: ${permission} requests OS permission and opens settings`, requests === 1 && opened === 1);
    granted = true;
    await os.enableRemoteDebugging();
    t.ok(`mac: ${permission} grant is refreshed without app restart`, stopped === 1 && spawned === 1);
  }
  {
    let spawned = 0, closed = 0, listening = false, gone = false;
    const os = createMacChromeOs({
      helper: { call: async op => {
        if (op === 'chromeClose') { closed++; return gone ? { ok: true, gone: true } : { ok: false, reason: 'accessibility-permission' }; }
        return { windows: [] };
      } },
      readFile: () => '9222\n/devtools/browser/test', probePort: async () => listening, exists: () => true,
      spawn: () => { spawned++; return { on() {}, unref() {} }; },
      timing: { findSetupMs: 1, pollMs: 1 },
    });
    t.ok('mac: discovery failure attempts cleanup and preserves its reason', (await os.enableRemoteDebugging()).reason === 'accessibility-permission' && closed === 1);
    t.ok('mac: unresolved cleanup prevents another window with original reason', (await os.enableRemoteDebugging()).reason === 'accessibility-permission' && spawned === 1);
    listening = true;
    t.ok('mac: pending cleanup retries without blocking an active port', (await os.enableRemoteDebugging()).ok === true && closed === 3);
    listening = false; gone = true;
    t.ok('mac: manually closed setup allows another attempt', (await os.enableRemoteDebugging()).reason === 'window-not-found' && spawned === 2);
  }
  {
    // A launch can surface after findSetupMs AND its cleanup have both completed.
    const old = ['288d21f0099a0158', '52048e41fa2ff091', 'd1f9167c3c181bf6', '0557c74ff1f53bc5']
      .map((nonce, i) => ({ id: `old-${i}`, title: `PLY-ENABLE-${nonce}${i % 2 ? " - Google Chrome - Test Profile" : ""}` }));
    const ordinary = ['Usual tab', 'PLY-ENABLE', 'PLY-ENABLE-1234', 'PLY-ENABLE-ABCDEF0123456789',
      'prefix PLY-ENABLE-0123456789abcdef', 'PLY-ENABLE-0123456789abcdef suffix', 'PLY-ENABLE-0123456789abcdef\n']
      .map((title, i) => ({ id: `user-${i}`, title }));
    const windows = [...old, ...ordinary];
    const closed = [], beforeLaunch = [];
    let spawned = 0, delayed, listening = false;
    const os = createMacChromeOs({
      helper: { call: async (op, args = {}) => {
        if (op === 'chromeWindows') return { windows: windows.map(w => ({ ...w })) };
        if (op === 'chromeClose') {
          closed.push(args);
          const idx = windows.findIndex(w => args.id ? w.id === args.id : w.title === args.marker);
          if (idx >= 0) windows.splice(idx, 1);
          return { ok: true, gone: idx < 0 };
        }
        if (op === 'chromeEnableStep') {
          windows.find(w => w.id === args.id).title = 'Inspect with Chrome Developer Tools';
          windows.push({ id: 'late-during-toggle', title: 'PLY-ENABLE-aaaaaaaaaaaaaaaa - Google Chrome - Test Profile' });
          listening = true;
          return { state: 'toggled', checked: true };
        }
        return {};
      } },
      readFile: () => '9222\n/devtools/browser/test', probePort: async () => listening, exists: () => true,
      spawn: (_exe, args) => {
        beforeLaunch.push(windows.map(w => w.id));
        const title = args.find(a => a.startsWith('data:text/html,')).match(/<title>([^<]+)<\/title>/)[1];
        const w = { id: `setup-${++spawned}`, title: `${title} - Google Chrome - Test Profile` };
        if (spawned === 1) delayed = w; else windows.push(w);
        return { on() {}, unref() {} };
      },
      timing: { findSetupMs: 5, pollMs: 1 },
    });
    t.ok('mac: initial late launch times out without a window', (await os.enableRemoteDebugging()).reason === 'window-not-found');
    t.ok('mac: sweeps all four old nonces before launching', old.every(w => closed.some(c => c.id === w.id && c.exactMarker === true)));
    windows.push(delayed);
    t.ok('mac: next enable succeeds after a launch appeared beyond the previous cleanup', (await os.enableRemoteDebugging()).ok === true);
    t.ok('mac: decorated titles pass only the nonce marker to cleanup', closed.filter(c => c.exactMarker).every(c => /^PLY-ENABLE-[a-f0-9]{16}$/.test(c.marker)));
    t.ok('mac: late previous window is closed before launching another', beforeLaunch[1].every(id => id.startsWith('user-')));
    t.ok('mac: final cleanup closes owned inspect and another late nonce',
      closed.some(c => c.id === 'setup-2' && !c.exactMarker) && closed.some(c => c.id === 'late-during-toggle' && c.exactMarker === true));
    t.ok('mac: marker prefix sweeps preserve every ordinary or near-matching window',
      JSON.stringify(windows) === JSON.stringify(ordinary) && !closed.some(c => c.id?.startsWith('user-')));
  }
  {
    const logs = [], windows = [];
    let listening = false, failClose = true, closed = 0, spawned = 0;
    const os = createMacChromeOs({
      helper: { call: async (op, args = {}) => {
        if (op === 'chromeWindows') return { windows: windows.map(w => ({ ...w })) };
        if (op === 'chromeClose') {
          closed++;
          if (failClose) return { ok: false, reason: 'accessibility-permission' };
          windows.length = 0;
          return { ok: true };
        }
        if (op === 'chromeEnableStep') {
          windows[0].title = 'Inspect';
          listening = true;
          return { state: 'toggled', checked: true };
        }
        return {};
      } },
      log: line => logs.push(line),
      readFile: () => '9222\n/devtools/browser/test', probePort: async () => listening, exists: () => true,
      spawn: (_exe, args) => {
        spawned++;
        windows.push({ id: 'owned', title: args.find(a => a.startsWith('data:text/html,')).match(/<title>([^<]+)<\/title>/)[1] });
        return { on() {}, unref() {} };
      },
    });
    const result = await os.enableRemoteDebugging();
    t.ok('mac: listening succeeds even if setup cleanup fails', result.ok === true && result.diag.portWait.listening && windows.length === 1);
    t.ok('mac: cleanup failure reason is logged', logs.some(s => s.includes('cleanup ok=false') && s.includes('accessibility-permission')));
    t.ok('mac: still-listening retry succeeds despite another cleanup failure', (await os.enableRemoteDebugging()).ok === true && closed === 2);
    failClose = false;
    t.ok('mac: pending owned inspect window is retried and closed with no new launch',
      (await os.enableRemoteDebugging()).ok === true && windows.length === 0 && spawned === 1 && closed === 3);
  }
  {
    const { startFakeChrome } = await import('../lib/fake-chrome.mjs');
    const chrome = await startFakeChrome({ permission: 'hold' });
    let helperCalls = 0, spawned = 0;
    const os = createMacChromeOs({
      helper: { call: async () => { helperCalls++; throw new Error('unexpected helper call'); } },
      spawn: () => { spawned++; throw new Error('unexpected launch'); },
    });
    try {
      const result = await os.enableRemoteDebugging({ userDataDir: chrome.dir });
      t.ok('mac: live TCP port passes while Chrome permission is held', result.ok === true);
      t.ok('mac: probing never upgrades or opens a Chrome confirmation', chrome.upgrades === 0 && chrome.dialogs().length === 0);
      t.ok('mac: live port never opens a setup window or asks for TCC', spawned === 0 && helperCalls === 0);
    } finally { await chrome.stop(); }
  }
  {
    const closedIds = [];
    const os = createMacChromeOs({
      helper: {
        call: async (op, args) => {
          if (op === 'chromeWindows') return { windows: [{ id: 'ax-10-1', title: 'PLY-0123456789abcdef - Google Chrome' }, { id: 'ax-10-2', title: 'User tab - Google Chrome' }] };
          if (op === 'foreground') return { app: { pid: 99, name: 'Pleiad', bundleId: 'jp.ply.desktop' } };
          if (op === 'chromeClose') { closedIds.push(args.id); return { ok: true }; }
          return null;
        },
      },
    });
    await os.foreground();
    const agentRef = await os.findWindowByNonce('0123456789abcdef');
    t.ok('mac: closeAllAgents closes tracked agent windows and leaves foreign windows untouched',
      agentRef?.id === 'ax-10-1' && os.closeAllAgents() === 1 && JSON.stringify(closedIds) === '["ax-10-1"]' && os.closeAllAgents() === 0);
  }

}
