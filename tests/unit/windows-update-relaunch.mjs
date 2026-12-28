// Windows の更新の入れ替えの後、Pleiad が起動し直らないときのやり直し（Issue #1469）。
// インストーラーの中（build/installer.nsh の StartApp）は試験用の exe に取り込んで動かし、外（保持役の core/holder/relaunch.mjs）も実際に動かす。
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
export const title = 'Windows の更新の後に起動し直らないとき: インストーラーは起動に失敗したら 1 回やり直して記録し、保持役は条件が全部揃ったときだけ 1 回起こす';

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

const START_APP_CASES = [
  { label: '最初の依頼が成功すれば 1 回だけ起動し、記録に retry が無い', link: 'app', launched: ['launched [--updated]'], result: /^(ok|fallback)$/, needsShell: true },
  { label: '最初の依頼が失敗したら 1 回だけ起動し直し、記録に retry=started', launched: ['launched [--updated]'], result: /^(error|timeout|not_found|einval|unsupported) retry=started$/ },
  { label: '本体の exe も無ければ起動せず、記録に retry=failed（全員用の入れ先でも記録は利用者の場所）', app: false, mode: 'all', launched: [], result: /^(error|timeout|not_found|einval|unsupported) retry=failed$/ },
  { label: '昇格していれば explorer.exe に渡して 1 回起動する（直接は起こさないので引数が付かない）', elevated: true, launched: ['launched []'], result: /^(error|timeout|not_found|einval|unsupported) retry=started$/, needsShell: true },
];

async function startAppInInstaller(t) {
  const skip = why => t.skip(`installer.nsh の StartApp を動かす確かめ: ${why}`);
  if (process.platform !== 'win32') return skip('Windows でだけ');
  // CI では makensis を用意した実行（test.yml の windows-installers）だけで走らせ、ほかの組は取得しに行かない
  if (process.env.CI && !process.env.ELECTRON_BUILDER_NSIS_DIR) return skip('makensis を用意していない実行');
  const builder = createRequire(createRequire(import.meta.url).resolve('app-builder-lib/package.json'));
  let makensis, plugins;
  try {
    makensis = await resolveMakensis();
    plugins = await builder('./out/toolsets/windows.js').getNsisPluginsPath();
  } catch (error) {
    // CI でここまで来るのは道具を用意した実行だけ。用意に失敗したら、1 件も動かさずに合格にせず落とす
    if (process.env.CI) return t.ok('StartApp を動かす道具（makensis とプラグイン）を用意できる', false, error.message);
    return skip(`makensis が無い（${error.message}）`);
  }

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
