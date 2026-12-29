// 「古い内部名の版が入っている PC に、新しい内部名の版を入れる」を、試験用の 2 つの appId で本物のインストーラーを走らせて確かめる（Issue #134・PR-7w）。
//   node scripts/zero-downtime/forward/run.mjs [--work temporary/forward] [--skip-build] [--only 1,2,5]
// 確かめること（docs/desktop-releases.md）: 古い版が片付き、アンインストールの項目が 1 つだけ残り、データには触れず、
// 入れ先・全員用・ショートカット・タスクバーの固定が引き継がれる。古い版のアンインストーラーが失敗したら入れない。
//   1 自分のみ・既定の入れ先（ショートカットと固定が新しい exe を指す） / 2 自分のみ・選んだ入れ先（引き継ぐ） / 3 全ユーザー（管理者のときだけ）
//   4 古い版のアンインストーラーが失敗（入れず、終了コード 3） / 5 アンインストーラーが無い（入れず、終了コード 3） / 6 レジストリだけ残っている
//   7 利用者が消していたショートカットは作り直さない / 8 旧い名前のショートカットは外す / 9 古い版が無い PC・新 → 新の更新は変わらない
//   10 /D= の指定は引き継ぎより優先 / 11 対照（引き継ぎの無い新しい版は 2 つ並ぶ）
//   12 旧い exe が起動中のまま入れる（旧いアンインストーラーが止めて入れ替わる、または止められず終了コード 3 で旧版が使えるまま残る。どちらでもデータは無傷）
//   13 展開の後に新しい版の exe が無い（展開し直して直る） / 14 展開し直しても exe が無い（終了コード 4 で止まり、インストール済みの登録・ショートカットを作らない）
// 触るのは試験用の appId・入れ先・データ・固定のフォルダーだけ（config.mjs の assertForwardIsolated が、本物の Pleiad と重ならないことを毎回確かめる）。署名の秘密は要らない。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cleanEnv, ps, repoRoot } from '../stage1-7/lib.mjs';
import { NEW, OLD, SHORTCUT, SHORTCUT_LEGACY, TEST, assertForwardIsolated, work as workDir } from './config.mjs';
import { VARIANTS, buildVariant } from './build-installers.mjs';

if (process.platform !== 'win32') { console.log('skip: Windows only'); process.exit(0); }
const argValue = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const work = argValue('--work') ? path.resolve(repoRoot, argValue('--work')) : workDir();
const only = argValue('--only') ? new Set(argValue('--only').split(',')) : null;
const guids = assertForwardIsolated();

const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const elevated = ps('([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)').out === 'True';

const results = [];
const check = (scenario, name, ok, detail = '') => {
  results.push({ scenario, name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${scenario}] ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
};

// ---- 試験用の名前のものだけを触るための安全弁 ----
const isTestPath = p => /zdforward/i.test(p);
function removeTestPath(p) {
  if (!isTestPath(p)) throw new Error(`refusing to touch a non-test path: ${p}`);
  fs.rmSync(p, { recursive: true, force: true });
}
const exists = p => fs.existsSync(p);

// ---- シェルのフォルダー（OneDrive のリダイレクトなどで違う場所になることがあるので、実際の値を取る） ----
const folder = name => ps(`[Environment]::GetFolderPath('${name}')`).out;
const FOLDERS = { desktop: folder('Desktop'), menu: folder('Programs'), commonDesktop: folder('CommonDesktopDirectory'), commonMenu: folder('CommonPrograms') };
const links = (names, user = true) => names.map(n => [path.join(user ? FOLDERS.desktop : FOLDERS.commonDesktop, `${n}.lnk`), path.join(user ? FOLDERS.menu : FOLDERS.commonMenu, `${n}.lnk`)]).flat();
const ALL_LINKS = [...links([SHORTCUT, SHORTCUT_LEGACY]), ...links([SHORTCUT, SHORTCUT_LEGACY], false)];
const desktopLink = (name = SHORTCUT, user = true) => path.join(user ? FOLDERS.desktop : FOLDERS.commonDesktop, `${name}.lnk`);
const menuLink = (name = SHORTCUT, user = true) => path.join(user ? FOLDERS.menu : FOLDERS.commonMenu, `${name}.lnk`);

// ---- ショートカット（WScript.Shell）----
const q = s => s.replace(/'/g, "''");
const linkTarget = lnk => ps(`(New-Object -ComObject WScript.Shell).CreateShortcut('${q(lnk)}').TargetPath`).out;
function makeLink(lnk, target) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  const r = ps(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${q(lnk)}'); $s.TargetPath = '${q(target)}'; $s.WorkingDirectory = '${q(path.dirname(target))}'; $s.Save()`);
  if (r.status !== 0 || !exists(lnk)) throw new Error(`could not create the shortcut ${lnk}: ${r.err}`);
}
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// ---- レジストリ（PowerShell。ルートは HKCU / HKLM） ----
const regHas = (root, sub) => ps(`Test-Path -LiteralPath '${root}:\\${sub}'`).out === 'True';
const regRead = (root, sub, name) => ps(`(Get-ItemProperty -LiteralPath '${root}:\\${sub}' -ErrorAction SilentlyContinue).'${name}'`).out;
const hasKeys = (app, root) => ({ install: regHas(root, `Software\\${app.guid}`), uninstall: regHas(root, `${UNINSTALL}\\${app.guid}`) });
const anyKeys = app => ['HKCU', 'HKLM'].some(root => Object.values(hasKeys(app, root)).some(Boolean));
function uninstallEntries() {
  const found = [];
  for (const root of ['HKCU', 'HKLM']) {
    const r = ps(`Get-ChildItem -LiteralPath '${root}:\\${UNINSTALL}' | ForEach-Object { $_.PSChildName + '|' + (Get-ItemProperty -LiteralPath $_.PSPath).DisplayName }`);
    for (const line of r.out.split(/\r?\n/).filter(Boolean)) {
      const [name, display = ''] = line.split('|');
      if (Object.values(guids).includes(name.toLowerCase()) || display.startsWith('ZdForward')) found.push(`${root}:${name}`);
    }
  }
  return found.sort();
}
const entry = (root, app) => `${root}:${app.guid}`;

// ---- データ（アンインストーラーが消してはいけないもの） ----
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function seedData() {
  const files = [
    path.join(TEST.data, 'sessions', 'a.json'), path.join(TEST.runtime, 'runtime.json'), path.join(TEST.userData, 'Local State'), TEST.config,
    ...[...NEW.roaming, ...OLD.roaming].map(d => path.join(d, 'sentinel.txt')),
  ];
  const snapshot = {};
  for (const f of files) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `test data ${path.basename(f)} ${crypto.randomUUID()}\n`);
    snapshot[f] = sha(f);
  }
  return snapshot;
}
const dataIntact = snapshot => {
  const lost = Object.entries(snapshot).filter(([f, h]) => !exists(f) || sha(f) !== h).map(([f]) => f);
  return { ok: lost.length === 0, detail: lost.join(', ') };
};

// ---- インストール ----
const installers = {};
// update: true は、本番の更新（electron-updater の quitAndInstall）と同じ引数 `--updated /S --force-run`（/currentuser・/allusers・/D= は付けない。前回の入れ方を引き継ぐ）
function install(variant, { mode = 'currentuser', dir, update = false, timeout = 240000 } = {}) {
  const args = update ? ['--updated', '/S', '--force-run'] : ['/S', ...(mode ? [`/${mode}`] : [])];
  if (dir) args.push(`/D=${dir}`);   // /D は最後・引用符なし（NSIS の決まり）
  const r = spawnSync(installers[variant], args, { timeout, env: cleanEnv(), stdio: 'ignore' });
  return r.status;
}

/** 0 以外の終了コードで終わるだけの実行ファイル（旧版のアンインストーラーが失敗する場面の差し替え用）。.NET Framework の csc で作る（Windows に付いている） */
function buildStubExe(file, source) {
  const windir = process.env.SystemRoot || 'C:\\Windows';
  const csc = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const sourceFile = `${file}.cs`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(sourceFile, `${source}\n`);
  const r = spawnSync(csc, ['/nologo', `/out:${file}`, sourceFile], { stdio: 'inherit' });
  if (r.status !== 0 || !fs.existsSync(file)) throw new Error('could not build the stub executable');
  return file;
}
function failingExe(file, code) {
  return buildStubExe(file, `class P { static int Main() { return ${code}; } }`);
}
/** 起動したまま居続ける実行ファイル（旧い Ply.exe が起動中の場面の差し替え用）。10 分たてば自分で終わる */
function sleepingExe(file) {
  return buildStubExe(file, 'class P { static void Main() { System.Threading.Thread.Sleep(600000); } }');
}
/** 試験用の旧い exe の名前（ZdForwardOld）のプロセスだけを止める。本物の Pleiad・Ply とは名前が違う */
function killOldStub() {
  if (!/^zdforward/i.test(OLD.productName)) throw new Error('refusing to stop a process that is not a test stub');
  ps(`Get-Process -Name '${OLD.productName}' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue`);
}
const stubCount = () => ps(`@(Get-Process -Name '${OLD.productName}' -ErrorAction SilentlyContinue).Count`).out;
const stubRunning = () => stubCount() !== '0';
const sleepMs = ms => spawnSync('powershell', ['-NoProfile', '-Command', `Start-Sleep -Milliseconds ${ms}`], { stdio: 'ignore' });

function reset() {
  killOldStub();   // 起動中の試験用の旧い exe は、ファイルを消す前に止める（掴まれたままだと消せない）
  for (const app of [OLD, NEW]) {
    for (const root of ['HKCU', 'HKLM']) {
      for (const sub of [`Software\\${app.guid}`, `${UNINSTALL}\\${app.guid}`]) {
        if (!sub.includes(app.guid)) throw new Error('guard');
        ps(`Remove-Item -LiteralPath '${root}:\\${sub}' -Recurse -Force -ErrorAction SilentlyContinue`);
      }
    }
    for (const p of [app.perUserDir, app.perMachineDir, ...app.roaming]) removeTestPath(p);
  }
  for (const p of ALL_LINKS) removeTestPath(p);
  removeTestPath(path.dirname(TEST.chosenDir));
  removeTestPath(path.dirname(TEST.explicitDir));
  removeTestPath(TEST.home);   // 固定のフォルダー（TEST.pinDir）もこの中
}

/** 古い版が入った PC を作る（データ・タスクバーの固定の代わりのショートカットも置く）。固定は 2 つ: 古い exe を指すものと、無関係のもの */
function setupOld({ variant = 'old', mode = 'currentuser', dir } = {}) {
  const snapshot = seedData();
  const rc = install(variant, { mode, dir });
  const oldDir = dir ?? (mode === 'allusers' ? OLD.perMachineDir : OLD.perUserDir);
  const pins = { old: path.join(TEST.pinDir, 'old-app.lnk'), decoy: path.join(TEST.pinDir, 'decoy.lnk') };
  makeLink(pins.old, path.join(oldDir, OLD.exe));
  makeLink(pins.decoy, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'));
  return { snapshot, rc, oldDir, pins };
}


/** 引き継いだ後の共通の検査 */
function checkMigrated(s, { root, newDir, oldDir, snapshot, rc, user = true, pins }) {
  check(s, '新しい版のインストーラーが成功（終了コード 0）', rc === 0, `rc=${rc}`);
  check(s, '古い版の入れ先が消えた', !exists(oldDir) || (same(oldDir, newDir) && !exists(path.join(oldDir, OLD.exe))), oldDir);
  check(s, '古い GUID のレジストリ（HKCU・HKLM の Software と Uninstall）が全部消えた', !anyKeys(OLD));
  check(s, '新しい版が入った（実行ファイルとレジストリ）', exists(path.join(newDir, NEW.exe)) && hasKeys(NEW, root).install && hasKeys(NEW, root).uninstall);
  check(s, '新しい版の入れ先は期待どおり', same(regRead(root, `Software\\${NEW.guid}`, 'InstallLocation'), newDir), regRead(root, `Software\\${NEW.guid}`, 'InstallLocation'));
  const entries = uninstallEntries();
  check(s, 'アンインストールの項目が 1 つだけ（新しい版）', entries.length === 1 && entries[0] === entry(root, NEW), entries.join(', '));
  const d = dataIntact(snapshot);
  check(s, 'データ（データ置き場・実行場所・userData・設定・Roaming）に触れていない', d.ok, d.detail);
  const desk = desktopLink(SHORTCUT, user);
  const menu = menuLink(SHORTCUT, user);
  check(s, 'デスクトップのショートカットが新しい exe を指す', exists(desk) && same(linkTarget(desk), path.join(newDir, NEW.exe)), exists(desk) ? linkTarget(desk) : 'missing');
  check(s, 'スタートメニューのショートカットが新しい exe を指す', exists(menu) && same(linkTarget(menu), path.join(newDir, NEW.exe)), exists(menu) ? linkTarget(menu) : 'missing');
  if (pins) {
    check(s, 'タスクバーの固定（古い exe を指していたもの）が新しい exe を指す', same(linkTarget(pins.old), path.join(newDir, NEW.exe)), linkTarget(pins.old));
    check(s, '無関係の固定は変わらない', linkTarget(pins.decoy).toLowerCase().endsWith('whoami.exe'), linkTarget(pins.decoy));
  }
}

const scenarios = {
  '1': () => {
    const s = '1 自分のみ・既定の入れ先';
    const o = setupOld();
    check(s, '古い版が入った（前提。ショートカットも）', o.rc === 0 && exists(path.join(OLD.perUserDir, OLD.exe)) && hasKeys(OLD, 'HKCU').uninstall && exists(desktopLink()) && exists(menuLink()), `rc=${o.rc}`);
    check(s, '古い版のショートカットは古い exe を指す（前提）', same(linkTarget(desktopLink()), path.join(OLD.perUserDir, OLD.exe)));
    const rc = install('new', { update: true });
    checkMigrated(s, { root: 'HKCU', newDir: NEW.perUserDir, oldDir: OLD.perUserDir, snapshot: o.snapshot, rc, pins: o.pins });
  },
  '2': () => {
    const s = '2 自分のみ・選んだ入れ先';
    const o = setupOld({ dir: TEST.chosenDir });
    check(s, '古い版が選んだ入れ先に入った（前提）', o.rc === 0 && exists(path.join(TEST.chosenDir, OLD.exe)) && same(regRead('HKCU', `Software\\${OLD.guid}`, 'InstallLocation'), TEST.chosenDir), `rc=${o.rc}`);
    const rc = install('new', { update: true });
    checkMigrated(s, { root: 'HKCU', newDir: TEST.chosenDir, oldDir: TEST.chosenDir, snapshot: o.snapshot, rc, pins: o.pins });
    check(s, '選んだ入れ先に古い版のファイルが残っていない', !exists(path.join(TEST.chosenDir, OLD.exe)) && !exists(path.join(TEST.chosenDir, OLD.uninstaller)));
    check(s, '既定の新しい入れ先は作られていない', !exists(NEW.perUserDir));
  },
  '3': () => {
    const s = '3 全ユーザー';
    if (!elevated) { console.log(`skip [${s}]: 管理者で走っていない（UAC の画面が出るので手元では走らせない。CI の runner は管理者）`); return; }
    const o = setupOld({ mode: 'allusers' });
    check(s, '古い版が全ユーザー向けに入った（前提）', o.rc === 0 && exists(path.join(OLD.perMachineDir, OLD.exe)) && hasKeys(OLD, 'HKLM').uninstall && !hasKeys(OLD, 'HKCU').uninstall, `rc=${o.rc}`);
    const rc = install('new', { update: true });
    checkMigrated(s, { root: 'HKLM', newDir: NEW.perMachineDir, oldDir: OLD.perMachineDir, snapshot: o.snapshot, rc, user: false, pins: o.pins });
    check(s, '自分のみの新しい版は作られていない（全ユーザーが引き継がれた）', !hasKeys(NEW, 'HKCU').install && !exists(NEW.perUserDir));
    // 全ユーザーの古い版に、画面ありの初回インストールの引数（/S だけ。/allusers も /currentuser も付けない）で上げる
    reset();
    const o2 = setupOld({ mode: 'allusers' });
    install('new', { update: false, mode: null });
    check(`${s}（引数なしの /S）`, '新しい版が全ユーザー向けに入り、古い版が消えた', !anyKeys(OLD) && hasKeys(NEW, 'HKLM').uninstall && uninstallEntries().length === 1, uninstallEntries().join(', '));
    check(`${s}（引数なしの /S）`, 'データに触れていない', dataIntact(o2.snapshot).ok, dataIntact(o2.snapshot).detail);
  },
  '4': () => {
    const s = '4 古い版のアンインストーラーが失敗する';
    const o = setupOld();
    fs.copyFileSync(failingExe(path.join(work, 'failing', 'fail.exe'), 5), path.join(OLD.perUserDir, OLD.uninstaller));
    const rc = install('new', { update: true, timeout: 120000 });
    check(s, '入れずに、終了コード 3 で止まる', rc === 3, `rc=${rc}`);
    check(s, '新しい版は入っていない（2 つ並ばない）', !exists(NEW.perUserDir) && !anyKeys(NEW));
    check(s, '古い版はそのまま（入れ先もレジストリも）', exists(path.join(OLD.perUserDir, OLD.exe)) && hasKeys(OLD, 'HKCU').uninstall);
    check(s, '固定は古い exe のまま（付け替えていない）', same(linkTarget(o.pins.old), path.join(OLD.perUserDir, OLD.exe)));
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '5': () => {
    const s = '5 古い版のアンインストーラーが無い（入れ先は残っている）';
    const o = setupOld();
    fs.rmSync(path.join(OLD.perUserDir, OLD.uninstaller), { force: true });
    const rc = install('new', { update: true, timeout: 120000 });
    check(s, '入れずに、終了コード 3 で止まる', rc === 3, `rc=${rc}`);
    check(s, '新しい版は入っていない', !exists(NEW.perUserDir) && !anyKeys(NEW));
    check(s, '古い版はそのまま', exists(path.join(OLD.perUserDir, OLD.exe)) && hasKeys(OLD, 'HKCU').uninstall);
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '6': () => {
    const s = '6 レジストリだけ残っている（入れ先は無い）';
    const o = setupOld();
    removeTestPath(OLD.perUserDir);
    check(s, '入れ先だけ消した（前提）', !exists(OLD.perUserDir) && hasKeys(OLD, 'HKCU').uninstall);
    const rc = install('new', { update: true });
    checkMigrated(s, { root: 'HKCU', newDir: NEW.perUserDir, oldDir: OLD.perUserDir, snapshot: o.snapshot, rc });
  },
  '7': () => {
    const s = '7 利用者が消していたデスクトップのショートカットは作り直さない';
    const o = setupOld();
    fs.rmSync(desktopLink(), { force: true });
    const rc = install('new', { update: true });
    check(s, '新しい版のインストーラーが成功', rc === 0 && hasKeys(NEW, 'HKCU').uninstall, `rc=${rc}`);
    check(s, 'デスクトップのショートカットは作られていない', !exists(desktopLink()));
    check(s, 'スタートメニューのショートカットは新しい exe を指す', exists(menuLink()) && same(linkTarget(menuLink()), path.join(NEW.perUserDir, NEW.exe)));
    check(s, '古い GUID は全部消えた・項目は 1 つ', !anyKeys(OLD) && uninstallEntries().length === 1);
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '8': () => {
    const s = '8 旧い名前のショートカット（今の名前と違う）は外す';
    const o = setupOld({ variant: 'oldrename' });
    check(s, '旧い名前のショートカットがある（前提）', exists(desktopLink(SHORTCUT_LEGACY)) && exists(menuLink(SHORTCUT_LEGACY)) && !exists(desktopLink(SHORTCUT)));
    const rc = install('new', { update: true });
    check(s, '新しい版のインストーラーが成功', rc === 0 && hasKeys(NEW, 'HKCU').uninstall, `rc=${rc}`);
    check(s, '旧い名前のショートカットが無い', !exists(desktopLink(SHORTCUT_LEGACY)) && !exists(menuLink(SHORTCUT_LEGACY)));
    check(s, '新しい名前のショートカットが新しい exe を指す', exists(desktopLink(SHORTCUT)) && same(linkTarget(desktopLink(SHORTCUT)), path.join(NEW.perUserDir, NEW.exe)) && exists(menuLink(SHORTCUT)));
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '9': () => {
    const s = '9 古い版が無い PC・新 → 新の更新';
    const snapshot = seedData();
    const rc1 = install('new');
    check(s, '古い版が無い PC に新しい版が入った', rc1 === 0 && exists(path.join(NEW.perUserDir, NEW.exe)) && hasKeys(NEW, 'HKCU').uninstall, `rc=${rc1}`);
    const marker = path.join(NEW.perUserDir, 'resources', 'update-marker.txt');
    fs.writeFileSync(marker, 'left by the first install\n');
    makeLink(menuLink(), path.join(NEW.perUserDir, 'removed copy', NEW.exe));
    fs.rmSync(desktopLink(), { force: true });
    const rc2 = install('new', { update: true });
    check(s, '本番の更新と同じ引数（--updated /S --force-run）で入れ直して成功', rc2 === 0 && exists(path.join(NEW.perUserDir, NEW.exe)), `rc=${rc2}`);
    check(s, 'スタートメニューのリンク先が今の exe に直った', same(linkTarget(menuLink()), path.join(NEW.perUserDir, NEW.exe)));
    check(s, '消したデスクトップのショートカットは作り直さない', !exists(desktopLink()));
    check(s, '前の版のアンインストーラーが走り、入れ先が入れ直された（目印が消えた）', !exists(marker));
    const entries = uninstallEntries();
    check(s, 'アンインストールの項目は 1 つ（新しい版）', entries.length === 1 && entries[0] === entry('HKCU', NEW), entries.join(', '));
    check(s, '古い GUID のレジストリは作られない', !anyKeys(OLD));
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '10': () => {
    const s = '10 /D= の指定は引き継ぎより優先';
    const o = setupOld({ dir: TEST.chosenDir });
    const rc = install('new', { update: true, dir: TEST.explicitDir });
    check(s, '新しい版が /D= の場所に入った', rc === 0 && exists(path.join(TEST.explicitDir, NEW.exe)) && same(regRead('HKCU', `Software\\${NEW.guid}`, 'InstallLocation'), TEST.explicitDir), `rc=${rc}`);
    check(s, '古い版は消えた（入れ先もレジストリも）', !anyKeys(OLD) && !exists(path.join(TEST.chosenDir, OLD.exe)));
    check(s, 'アンインストールの項目は 1 つ', uninstallEntries().length === 1);
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '11': () => {
    const s = '11 対照（引き継ぎの無い新しい版は 2 つ並ぶ）';
    const o = setupOld();
    const rc = install('control', { update: true });
    const entries = uninstallEntries();
    check(s, '引き継ぎが無い新しい版では、古い版が残って 2 つ並ぶ（この試験が引き継ぎの有無を見分けられる）', rc === 0 && entries.length === 2, `rc=${rc} entries=${entries.join(', ')}`);
    check(s, '固定は付け替わらない（古い exe のまま）', same(linkTarget(o.pins.old), path.join(OLD.perUserDir, OLD.exe)));
  },
  '12': () => {
    const s = '12 旧い exe が起動中のまま新しい版を入れる';
    const o = setupOld();
    const oldExe = path.join(OLD.perUserDir, OLD.exe);
    // 入れた旧い exe を、居続ける試験用のものに差し替えて起動する（掴まれたファイルは消せないので、止めなければ入れ替えられない）
    fs.copyFileSync(sleepingExe(path.join(work, 'sleeping', 'sleep.exe')), oldExe);
    // 2 つ起動する: Electron は本体・GPU・描画の複数のプロセスで動く。electron-builder の NSIS は「入れ先の下のプロセス」を
    // PowerShell で数える（(…).Count -gt 0）が、Windows PowerShell 5.1 では 1 件だけだと Count が空になり、止めるべきプロセスが無いと見なして止めない（試験で確かめた）。実物に合わせて 2 つにする
    for (let n = 0; n < 2; n++) spawn(oldExe, [], { detached: true, stdio: 'ignore', env: cleanEnv() }).unref();
    let up = false;
    for (let i = 0; i < 20 && !up; i++) { up = stubCount() === '2'; if (!up) sleepMs(500); }
    check(s, '旧い exe が起動中（前提。2 プロセス）', up);
    const rc = install('new', { update: true, timeout: 240000 });
    const replaced = rc === 0;
    const blocked = rc === 3;
    check(s, '入れ替わる（終了コード 0）か、止められず終了コード 3 で止まる（どちらかになる）', replaced || blocked, `rc=${rc}`);
    console.log(`info [${s}] 結果: ${replaced ? '(a) 旧い exe を止めて入れ替わった' : blocked ? '(b) 止められず終了コード 3 で止まった' : `想定外 rc=${rc}`}`);
    if (replaced) {
      checkMigrated(s, { root: 'HKCU', newDir: NEW.perUserDir, oldDir: OLD.perUserDir, snapshot: o.snapshot, rc });
      let count = stubCount();
      for (let i = 0; i < 10 && count !== '0'; i++) { sleepMs(500); count = stubCount(); }
      check(s, '(a) 旧い exe のプロセスは終わっている', count === '0', `count=${count} ${ps(`Get-Process -Name '${OLD.productName}' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.Path) responding=$($_.Responding) exited=$($_.HasExited)" }`).out}`);
    } else if (blocked) {
      check(s, '(b) 新しい版は入っていない（2 つ並ばない）', !exists(NEW.perUserDir) && !anyKeys(NEW));
      check(s, '(b) 旧い版は使えるまま残っている（入れ先・アンインストーラー・レジストリ）', exists(oldExe) && exists(path.join(OLD.perUserDir, OLD.uninstaller)) && hasKeys(OLD, 'HKCU').uninstall && hasKeys(OLD, 'HKCU').install);
      check(s, '(b) 旧いショートカットは古い exe を指したまま', same(linkTarget(desktopLink()), oldExe));
      check(s, '(b) 固定は古い exe のまま', same(linkTarget(o.pins.old), oldExe));
    }
    // どちらでも、データ（データ置き場・実行場所・userData・設定・Roaming）は無傷
    const d = dataIntact(o.snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '13': () => {
    const s = '13 展開の後に新しい版の exe が無い（展開し直して直る）';
    const snapshot = seedData();
    const rc = install('missingexe', { update: true });
    check(s, '展開し直してインストールが成功（終了コード 0）', rc === 0, `rc=${rc}`);
    check(s, '本体の exe とペイロードがある', exists(path.join(NEW.perUserDir, NEW.exe)) && exists(path.join(NEW.perUserDir, 'resources', 'note.txt')));
    check(s, 'インストール済みの登録は 1 つだけ', hasKeys(NEW, 'HKCU').install && hasKeys(NEW, 'HKCU').uninstall && uninstallEntries().length === 1, uninstallEntries().join(', '));
    check(s, 'ショートカットは新しい exe を指す', exists(desktopLink()) && same(linkTarget(desktopLink()), path.join(NEW.perUserDir, NEW.exe)) && exists(menuLink()) && same(linkTarget(menuLink()), path.join(NEW.perUserDir, NEW.exe)));
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '14': () => {
    const s = '14 展開し直しても新しい版の exe が無い';
    const snapshot = seedData();
    const rc = install('missingexefail', { update: true, timeout: 120000 });
    check(s, '入れずに、終了コード 4 で止まる', rc === 4, `rc=${rc}`);
    check(s, '本体の exe は無いまま', !exists(path.join(NEW.perUserDir, NEW.exe)));
    check(s, 'インストール済みの登録を作らない（Software・Uninstall の両方）', !anyKeys(NEW) && uninstallEntries().length === 0, uninstallEntries().join(', '));
    check(s, 'アンインストーラーとショートカットを作らない', !exists(path.join(NEW.perUserDir, NEW.uninstaller)) && !exists(desktopLink()) && !exists(menuLink()));
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
};

// ---- 実行 ----
try {
  console.log(`isolated: old ${guids.old} / new ${guids.new}  elevated=${elevated}`);
  reset();
  if (!process.argv.includes('--skip-build')) for (const name of Object.keys(VARIANTS)) installers[name] = buildVariant(name, work);
  else for (const [name, { app }] of Object.entries(VARIANTS)) installers[name] = path.join(work, name, 'out', `${app.productName}-${app.version}.exe`);
  for (const [id, fn] of Object.entries(scenarios)) {
    if (only && !only.has(id)) continue;
    reset();
    fn();
  }
} finally {
  try { reset(); } catch (error) { console.error(`cleanup failed: ${error.message}`); }
}
fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
