// Windows の更新の入れ替えの後、Pleiad が起動し直らないときのやり直し（Issue #1469）。
// インストーラーの中（build/installer.nsh のショートカット修復と StartApp）は試験用の exe に取り込んで動かし、外（保持役の core/holder/relaunch.mjs）も実際に動かす。
// 起こすのは全部の条件が揃ったときだけで、1 回だけ。プロセスの一覧・サーバーの応答・起動は身代わりを渡す（本物の Pleiad には触れない）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { armRelaunch, clearRelaunch, checkRelaunch, relaunchPending, relaunchMarkPath, watchRelaunch, RELAUNCH_DELAY_MS, RELAUNCH_EXPIRE_MS } from '../../core/holder/relaunch.mjs';
import { resolveMakensis } from '../../scripts/verify-nsis-extraction.mjs';
import { startHolder, tempDir, removeDir, sleep, waitFor } from '../lib/holder-harness.mjs';

export const name = 'windows-update-relaunch';
export const title = 'Windows の更新の後に起動し直らないとき: インストーラーは壊れたショートカットを直し、起動に失敗したら 1 回やり直して記録し、保持役は条件が全部揃ったときだけ 1 回起こす';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

/** 偽の入れ先（exe と resources/app/package.json）とデータ置き場 */
function scene({ installed = '2.0.0', target = '2.0.0', withExe = true } = {}) {
  const dir = tempDir();
  const dataDir = path.join(dir, 'data');
  const appDir = path.join(dir, 'install', 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ version: installed }));
  const exe = path.join(dir, 'install', 'Pleiad.exe');
  if (withExe) fs.writeFileSync(exe, '');
  const installer = path.join(dir, 'pending', 'Pleiad-2.0.0-win-x64.exe');
  const start = 1_000_000;
  const state = { now: start, processes: new Map([[4, 'System']]), server: false, launched: [], logs: [] };
  const deps = {
    dataDir, now: () => state.now,
    processes: async () => state.processes, serverRunning: async () => state.server,
    launch: async file => { state.launched.push(file); }, log: line => state.logs.push(line),
  };
  armRelaunch({ dataDir, exe, version: target, installer, now: start });
  return { dir, dataDir, exe, installer, start, state, deps, mark: relaunchMarkPath(dataDir), after: ms => { state.now = start + ms; } };
}

async function withScene(options, fn) {
  const s = scene(options);
  try { await fn(s); } finally { removeDir(s.dir); }
}

const DUE = RELAUNCH_DELAY_MS + 1000;

export default async function (t) {
  t.ok('待つ時間は 5 分以上（閉じてから起動まで約 2 分・遅い入れ替えで 4 分より長い）', RELAUNCH_DELAY_MS >= 5 * 60_000 && RELAUNCH_EXPIRE_MS > RELAUNCH_DELAY_MS);

  await withScene({}, async s => {
    s.after(DUE);
    const first = await checkRelaunch(s.deps);
    const second = await checkRelaunch(s.deps);
    t.ok('全部の条件が揃ったら、新しい実行ファイルを起こして記録を 1 行残す', first === 'launched' && s.state.launched[0] === s.exe && s.state.logs.length === 1 && s.state.logs[0].includes('2.0.0'));
    t.ok('起こすのは 1 回だけ（印は起こす前に消える）', second === 'none' && s.state.launched.length === 1 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.after(DUE);
    const results = await Promise.all([checkRelaunch(s.deps), checkRelaunch(s.deps)]);
    t.ok('確かめが重なっても 1 回しか起こさない', s.state.launched.length === 1 && results.filter(r => r === 'launched').length === 1);
  });

  await withScene({}, async s => {
    clearRelaunch(s.dataDir);
    s.after(DUE);
    t.ok('印が無い（更新の適用で閉じたのではない・新しい版がもう起きた）なら起こさない', await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.after(RELAUNCH_DELAY_MS - 1000);
    t.ok('一定の時間がたつまで起こさない', await checkRelaunch(s.deps) === 'wait' && s.state.launched.length === 0 && fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.state.processes = new Map([[10, 'pleiad-2.0.0-win-x64.exe']]);
    s.after(DUE);
    const during = await checkRelaunch(s.deps);
    s.state.processes = new Map();
    const afterwards = await checkRelaunch(s.deps);
    t.ok('インストーラーが動いている間は待ち、居なくなってから起こす', during === 'wait' && afterwards === 'launched' && s.state.launched.length === 1);
  });

  await withScene({}, async s => {
    s.state.processes = null;
    s.after(DUE);
    t.ok('プロセスの一覧が取れないときは起こさない', await checkRelaunch(s.deps) === 'wait' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.state.processes = new Map([[11, 'Pleiad.exe']]);
    s.after(DUE);
    const first = await checkRelaunch(s.deps);
    s.state.processes = new Map();
    t.ok('本体が動いていたら起こさない（その後に人が終えても起こさない）', first === 'drop' && await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.state.server = true;
    s.after(DUE);
    t.ok('サーバーが応答したら起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({ withExe: false }, async s => {
    s.after(DUE);
    t.ok('実行ファイルが無ければ起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && s.state.logs.length === 1);
  });

  await withScene({ installed: '1.9.0' }, async s => {
    s.after(DUE);
    t.ok('版が適用しようとした版と違えば起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && s.state.logs.length === 1);
  });

  await withScene({}, async s => {
    s.after(RELAUNCH_EXPIRE_MS + 1000);
    t.ok('古い印（スリープをまたいだ等）では起こさず、印を消す', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.deps.launch = async () => { s.state.launched.push('x'); throw new Error('ENOENT'); };
    s.after(DUE);
    t.ok('起こすのに失敗しても繰り返さない', await checkRelaunch(s.deps) === 'failed' && await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 1);
  });

  await withScene({}, async s => {
    fs.writeFileSync(s.mark, '{broken');
    s.after(DUE);
    t.ok('壊れた印では起こさず、印を消す', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    t.ok('印が生きている間だけ「待っている」', relaunchPending(s.dataDir, { now: s.start + DUE }) && !relaunchPending(s.dataDir, { now: s.start + RELAUNCH_EXPIRE_MS + 1000 }));
    s.after(DUE);
    const watch = watchRelaunch({ ...s.deps, pollMs: 10 });
    try {
      await waitFor(() => s.state.launched.length > 0, 8000, 'relaunch by watch');
      await sleep(150);
      t.ok('見張り: 時間がたてば自分で 1 回起こし、繰り返さない', s.state.launched.length === 1 && !relaunchPending(s.dataDir, { now: s.state.now }));
    } finally { watch.stop(); }
  });

  // ---- 保持役は、印を待っている間は idle で終わらない
  {
    let pending = true;
    let idled = 0;
    const h = await startHolder({ idleMs: 80, keepAlive: () => pending, onIdle: () => { idled++; } });
    try {
      await sleep(350);
      const held = idled === 0;
      pending = false;
      await waitFor(() => idled > 0, 8000, 'idle after the mark is gone').catch(() => {});
      t.ok('保持役: 印がある間は idle で終わらず、無くなれば終わる', held && idled > 0);
    } finally { await h.stop(); }
  }

  await shortcutRepairInInstaller(t);
  await startAppInInstaller(t);
}

// ---- インストーラーの中の起動: build/installer.nsh の StartApp をそのまま取り込んだ試験用の exe を組んで走らせる。
// 起こすのは身代わりの exe、記録の置き場は身代わりの製品名の %APPDATA%（本物の Pleiad には触れない）

/** 身代わりのアプリ: 起こされるたびに、隣の launched.txt へ引数を 1 行足す */
const FAKE_APP_NSI = `Unicode true
!include FileFunc.nsh
Name app
OutFile "app.exe"
SilentInstall silent
RequestExecutionLevel user
Section
  \${GetParameters} $0
  FileOpen $1 "$EXEDIR\\launched.txt" a
  FileSeek $1 0 END
  FileWrite $1 "launched [$0]$\\r$\\n"
  FileClose $1
SectionEnd
`;

/** StartApp を呼ぶだけの exe。昇格の有無（UAC_IsAdmin）だけは身代わりで、本物と同じく $0 を上書きする */
const probeNsi = ({ product, startApp, include, plugins }) => `Unicode true
!addplugindir /x86-unicode "${path.join(plugins, 'x86-unicode')}"
!addincludedir "${include}"
!include LogicLib.nsh
!include FileFunc.nsh
!include StdUtils.nsh
!define PRODUCT_NAME "${product}"
!define isUpdated "1 == 1"
!define UAC_IsAdmin '"" ProbeIsAdmin ""'
!macro _ProbeIsAdmin _a _b _t _f
  StrCpy $0 "clobbered"
  !insertmacro _== \${ELEVATED} 1 \`\${_t}\` \`\${_f}\`
!macroend
Name probe
OutFile "probe-\${ELEVATED}.exe"
SilentInstall silent
RequestExecutionLevel user
Var appExe
Var launchLink
Var installMode
${startApp}
Section
  ReadEnvStr $appExe PROBE_APP
  ReadEnvStr $launchLink PROBE_LINK
  ReadEnvStr $installMode PROBE_MODE
  CreateDirectory "$APPDATA\\\${PRODUCT_NAME}\\logs"
  \${if} $installMode == "all"
    SetShellVarContext all
  \${endIf}
  Call StartApp
  ; 呼んだ後の $APPDATA（全員用に戻ったか）・利用者の $APPDATA・デスクトップのシェルの有無
  StrCpy $1 $APPDATA
  SetShellVarContext current
  System::Call 'user32::GetShellWindow()p.r2'
  FileOpen $0 "$EXEDIR\\after.txt" w
  FileWriteUTF16LE /BOM $0 "$1$\\n$APPDATA$\\n$2"
  FileClose $0
SectionEnd
`;

let installerToolsPromise;

/** makensis と electron-builder の NSIS プラグイン（一度だけ用意する） */
async function installerTools() {
  installerToolsPromise ??= (async () => {
    const builder = createRequire(createRequire(import.meta.url).resolve('app-builder-lib/package.json'));
    return {
      builder,
      makensis: await resolveMakensis(),
      plugins: await builder('./out/toolsets/windows.js').getNsisPluginsPath(),
    };
  })();
  return installerToolsPromise;
}

async function prepareInstallerProbe(t, label) {
  const skip = why => { t.skip(`installer.nsh の ${label} を動かす確かめ: ${why}`); return null; };
  if (process.platform !== 'win32') return skip('Windows でだけ');
  // CI では makensis を用意した実行（test.yml の windows-installers）だけで走らせ、ほかの組は取得しに行かない
  if (process.env.CI && !process.env.ELECTRON_BUILDER_NSIS_DIR) return skip('makensis を用意していない実行');
  try {
    return await installerTools();
  } catch (error) {
    // CI でここまで来るのは道具を用意した実行だけ。用意に失敗したら、1 件も動かさずに合格にせず落とす
    if (process.env.CI) { t.ok(`${label} を動かす道具（makensis とプラグイン）を用意できる`, false, error.message); return null; }
    return skip(`makensis が無い（${error.message}）`);
  }
}

const START_APP_CASES = [
  { label: '最初の依頼が成功すれば 1 回だけ起動し、記録に retry が無い', link: 'app', launched: ['launched [--updated]'], result: /^(ok|fallback)$/, needsShell: true },
  { label: '最初の依頼が失敗したら 1 回だけ起動し直し、記録に retry=started', launched: ['launched [--updated]'], result: /^(error|timeout|not_found|einval|unsupported) retry=started$/ },
  { label: '本体の exe も無ければ起動せず、記録に retry=failed（全員用の入れ先でも記録は利用者の場所）', app: false, mode: 'all', launched: [], result: /^(error|timeout|not_found|einval|unsupported) retry=failed$/ },
  { label: '昇格していれば explorer.exe に渡して 1 回起動する（直接は起こさないので引数が付かない）', elevated: true, launched: ['launched []'], result: /^(error|timeout|not_found|einval|unsupported) retry=started$/, needsShell: true },
];

async function startAppInInstaller(t) {
  const tools = await prepareInstallerProbe(t, 'StartApp');
  if (!tools) return;
  const { builder, makensis, plugins } = tools;

  const startApp = /^[ \t]*Function StartApp$[\s\S]*?^[ \t]*FunctionEnd$/m.exec(read('build/installer.nsh'))?.[0];
  t.ok('build/installer.nsh から StartApp を取り出せる', !!startApp);
  if (!startApp) return;

  const dir = tempDir();
  const product = `pleiad-startapp-test-${path.basename(dir).slice(-6)}`;
  let appData;
  try {
    const compile = (file, source, ...args) => {
      fs.writeFileSync(path.join(dir, file), `\ufeff${source}`);
      execFileSync(makensis.path, ['-WX', '-V2', ...args, file], { cwd: dir, env: { ...process.env, ...makensis.env }, windowsHide: true });
    };
    compile('app.nsi', FAKE_APP_NSI);
    const source = probeNsi({ product, startApp, include: path.join(path.dirname(builder.resolve('./package.json')), 'templates', 'nsis', 'include'), plugins });
    for (const elevated of [0, 1]) compile('probe.nsi', source, `-DELEVATED=${elevated}`);

    for (const [index, c] of START_APP_CASES.entries()) {
      const caseDir = path.join(dir, `case ${index}`); // 空白を含むパスでも起こせること
      fs.mkdirSync(caseDir);
      const app = path.join(caseDir, 'app.exe');
      if (c.app !== false) fs.copyFileSync(path.join(dir, 'app.exe'), app);
      const probe = path.join(caseDir, 'probe.exe');
      fs.copyFileSync(path.join(dir, `probe-${c.elevated ? 1 : 0}.exe`), probe);
      execFileSync(probe, [], { env: { ...process.env, PROBE_APP: app, PROBE_LINK: c.link === 'app' ? app : path.join(caseDir, 'missing.lnk'), PROBE_MODE: c.mode ?? 'current' }, windowsHide: true, timeout: 60_000 });

      const [after, user, shellWindow] = fs.readFileSync(path.join(caseDir, 'after.txt'), 'utf16le').replace(/^\ufeff/, '').split('\n');
      appData = user;
      const logFile = path.join(appData, product, 'logs', 'updater.log');
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      fs.rmSync(logFile, { force: true });
      if (c.needsShell && shellWindow === '0') { skip(`デスクトップのシェルが無い実行なので「${c.label}」は見ない`); continue; }
      // 起動は非同期。期待の回数まで待ってから、余分に起きないことを少し見る
      const launched = () => { try { return fs.readFileSync(path.join(caseDir, 'launched.txt'), 'utf8').split('\r\n').filter(Boolean); } catch { return []; } };
      await waitFor(() => launched().length >= c.launched.length, 15_000, 'fake app launch').catch(() => {});
      await sleep(2000);

      const line = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z info \[installer\] start app: result=(.*)\n$/.exec(log);
      t.ok(`StartApp: ${c.label}`, launched().join('|') === c.launched.join('|') && c.result.test(line?.[1] ?? ''), JSON.stringify({ launched: launched(), log }));
      if (c.mode === 'all') t.ok('StartApp: 全員用の入れ先では、呼んだ後の $APPDATA が全員用の場所に戻る', after.toLowerCase() === process.env.ProgramData?.toLowerCase(), after);
    }
  } finally {
    if (appData) fs.rmSync(path.join(appData, product), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

// ---- 更新で残ったショートカットの修復: build/installer.nsh の修復関数をそのまま取り込んだ probe を動かす。
// ショートカットは一時フォルダーの中にだけ作る。本物のスタートメニュー・デスクトップ・Pleiad には触れない。
const shortcutProbeNsi = repairFunctions => `Unicode true
!include LogicLib.nsh
!include x64.nsh
Name shortcut-probe
OutFile "shortcut-probe.exe"
SilentInstall silent
RequestExecutionLevel user
Var appExe
Var newStartMenuLink
Var newDesktopLink
${repairFunctions}
Section
  ReadEnvStr $appExe PROBE_APP
  ReadEnvStr $INSTDIR PROBE_INSTDIR
  ReadEnvStr $newStartMenuLink PROBE_MENU
  ReadEnvStr $newDesktopLink PROBE_DESKTOP
  Call pleiadRepairShortcuts
SectionEnd
`;

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const psQuote = value => `'${value.replace(/'/g, "''")}'`;
function psRun(script) {
  return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', windowsHide: true, timeout: 10_000 }).trim().replace(/^\ufeff/, '');
}

function makeLink(lnk, target, { hotkey, description, workingDirectory = path.dirname(target) }) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  psRun(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnk)}); $s.TargetPath = ${psQuote(target)}; $s.WorkingDirectory = ${psQuote(workingDirectory)}; $s.Hotkey = ${psQuote(hotkey)}; $s.Description = ${psQuote(description)}; $s.Save()`);
  if (!fs.existsSync(lnk)) throw new Error(`could not create the test shortcut: ${lnk}`);
}

function linkInfo(lnk) {
  const out = psRun(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnk)}); [ordered]@{ target = $s.TargetPath; workingDirectory = $s.WorkingDirectory; hotkey = $s.Hotkey; description = $s.Description } | ConvertTo-Json -Compress`);
  return JSON.parse(out);
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const hotkeyKey = value => String(value ?? '').replace(/\s+/g, '').toLowerCase().split('+').sort().join('+');
const sameHotkey = (a, b) => hotkeyKey(a) === hotkeyKey(b);

async function shortcutRepairInInstaller(t) {
  const tools = await prepareInstallerProbe(t, 'ショートカット修復');
  if (!tools) return;
  const { makensis } = tools;

  const nsh = read('build/installer.nsh');
  const customInstall = /^!macro customInstall$([\s\S]*?)^!macroend$/m.exec(nsh)?.[1] ?? '';
  const repairCall = customInstall.indexOf('Call pleiadRepairShortcuts');
  const aumid = customInstall.indexOf('WinShell::SetLnkAUMI');
  t.ok('customInstall: 更新では AUMID を付け直す前にショートカット修復を呼ぶ', repairCall >= 0 && aumid > repairCall && /\$\{if\} \$\{isUpdated\}[\s\S]{0,160}Call pleiadRepairShortcuts/.test(customInstall));

  const repairOne = /^[ \t]*Function pleiadRepairOneShortcut$[\s\S]*?^[ \t]*FunctionEnd$/m.exec(nsh)?.[0];
  const repairAll = /^[ \t]*Function pleiadRepairShortcuts$[\s\S]*?^[ \t]*FunctionEnd$/m.exec(nsh)?.[0];
  t.ok('build/installer.nsh からショートカット修復の関数を取り出せる', !!repairOne && !!repairAll);
  if (!repairOne || !repairAll) return;

  // 一時フォルダーが 8.3 の短い名前（CI の RUNNER~1）で渡されても、.lnk から長い名前で返るリンク先と比べられるようにそろえる
  const dir = fs.realpathSync.native(tempDir());
  try {
    fs.writeFileSync(path.join(dir, 'shortcut-probe.nsi'), `\ufeff${shortcutProbeNsi(`${repairOne}\n${repairAll}`)}`);
    execFileSync(makensis.path, ['-WX', '-V2', 'shortcut-probe.nsi'], { cwd: dir, env: { ...process.env, ...makensis.env }, windowsHide: true });

    const caseDir = path.join(dir, 'shortcut case');
    fs.mkdirSync(caseDir);
    const app = path.join(caseDir, 'app.exe');
    fs.writeFileSync(app, '');
    const probe = path.join(dir, 'shortcut-probe.exe');
    const runProbe = ({ probeApp = app, ...env }) => execFileSync(probe, [], { env: { ...process.env, PROBE_APP: probeApp, PROBE_INSTDIR: path.dirname(probeApp), ...env }, windowsHide: true, timeout: 20_000 });

    // スタートメニュー側は消えた写しを指し、デスクトップ側は正しい exe を指す
    const wrongTarget = path.join(caseDir, 'removed copy', 'Pleiad.exe');
    const menu = path.join(caseDir, 'start menu', 'Pleiad.lnk');
    const desktop = path.join(caseDir, 'desktop', 'Pleiad.lnk');
    makeLink(menu, wrongTarget, { hotkey: 'CTRL+ALT+P', description: 'broken copy', workingDirectory: path.join(caseDir, 'removed work') });
    makeLink(desktop, app, { hotkey: 'CTRL+ALT+Q', description: 'keep me' });
    const desktopBefore = { bytes: fs.readFileSync(desktop), mtimeNs: fs.statSync(desktop, { bigint: true }).mtimeNs, info: linkInfo(desktop) };

    runProbe({ PROBE_MENU: menu, PROBE_DESKTOP: desktop });
    const menuInfo = linkInfo(menu);
    const desktopInfo = linkInfo(desktop);
    t.ok('リンク先が違うショートカットは今の exe とそのフォルダーを指すよう直り、ショートカット キーと説明を残す',
      samePath(menuInfo.target, app) && samePath(menuInfo.workingDirectory, path.dirname(app)) && sameHotkey(menuInfo.hotkey, 'CTRL+ALT+P') && menuInfo.description === 'broken copy', JSON.stringify(menuInfo));
    t.ok('リンク先が合っているショートカットは書き直さない（内容・更新時刻・ショートカット キー・説明が同じ）',
      fs.readFileSync(desktop).equals(desktopBefore.bytes) && fs.statSync(desktop, { bigint: true }).mtimeNs === desktopBefore.mtimeNs
      && sameHotkey(desktopInfo.hotkey, desktopBefore.info.hotkey) && desktopInfo.description === desktopBefore.info.description,
      JSON.stringify({ before: desktopBefore.info, after: desktopInfo }));

    // 読めない .lnk は起動できる側に直し、無い .lnk は作らない
    const corrupt = path.join(caseDir, 'corrupt', 'Pleiad.lnk');
    fs.mkdirSync(path.dirname(corrupt), { recursive: true });
    fs.writeFileSync(corrupt, 'not a shortcut');
    const absent = path.join(caseDir, 'absent', 'Pleiad.lnk');
    runProbe({ PROBE_MENU: corrupt, PROBE_DESKTOP: absent });
    let corruptInfo = null;
    let corruptError = '';
    try { corruptInfo = linkInfo(corrupt); } catch (error) { corruptError = error.message; }
    t.ok('リンク先を読めないショートカットは起動できる側（今の exe とそのフォルダー）に直す', !!corruptInfo && samePath(corruptInfo.target, app) && samePath(corruptInfo.workingDirectory, caseDir), corruptError || JSON.stringify(corruptInfo));
    t.ok('ショートカットが無い場所には作らない', !fs.existsSync(absent));

    // 全員用の入れ先では、32 ビットのインストーラーが読む "Program Files (x86)" の綴りも同じリンク先として扱う（対象の exe は作らず、文字列の差だけを見る）
    const programFiles64 = process.env.ProgramFiles;
    const programFiles32 = process.env['ProgramFiles(x86)'];
    t.ok('Program Files の 2 つの綴りを試せる', !!programFiles64 && !!programFiles32);
    if (programFiles64 && programFiles32) {
      const machineApp = path.join(programFiles64, 'PleiadShortcutProbe', 'Pleiad.exe');
      const machineTarget = path.join(programFiles32, 'PleiadShortcutProbe', 'Pleiad.exe');
      const machine = path.join(caseDir, 'machine', 'Pleiad.lnk');
      makeLink(machine, machineTarget, { hotkey: 'CTRL+ALT+M', description: 'machine' });
      const machineBefore = { bytes: fs.readFileSync(machine), mtimeNs: fs.statSync(machine, { bigint: true }).mtimeNs };
      runProbe({ probeApp: machineApp, PROBE_MENU: machine, PROBE_DESKTOP: absent });
      t.ok('Program Files (x86) の綴りで読める合っているショートカットは書き直さない',
        fs.readFileSync(machine).equals(machineBefore.bytes) && fs.statSync(machine, { bigint: true }).mtimeNs === machineBefore.mtimeNs);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
