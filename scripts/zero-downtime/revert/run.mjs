// 「新しい内部名の版が入っている PC に、古い内部名の版を入れる」を、試験用の 2 つの appId で本物のインストーラーを走らせて確かめる（Issue #134・PR-4w）。
//   node scripts/zero-downtime/revert/run.mjs [--work temporary/revert] [--skip-build] [--only 1,2,5]
// 確かめること（docs/desktop-releases.md「戻したとき」）: 新しい版が片付き、アンインストールの項目が 1 つだけ残り、データには触れない。
//   1 自分のみ・既定の入れ先 / 2 自分のみ・選んだ入れ先 / 3 全ユーザー（管理者のときだけ）
//   4 新しい版が無い PC（旧 → 旧は変わらない。本番の更新と同じ `--updated /S --force-run` で、前の版のアンインストーラーが走ることまで見る）
//   8 旧版のアンインストーラーが 0 以外を返す（旧 → 旧。テンプレートと同じく終了コード 2 で止まる）
//   5 新しい版のアンインストーラーが無い（失敗: 入れず、2 つ並べず、終了コード 3） / 6 レジストリだけ残っている / 7 対照（片付けの無い旧版は 2 つ並ぶ）
// 触るのは試験用の appId・入れ先・データだけ（config.mjs の assertRevertIsolated が、本物の Pleiad と重ならないことを毎回確かめる）。署名の秘密は要らない。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, ps, repoRoot } from '../stage1-7/lib.mjs';
import { NEW, OLD, TEST, assertRevertIsolated, work as workDir } from './config.mjs';
import { VARIANTS, buildVariant } from './build-installers.mjs';

if (process.platform !== 'win32') { console.log('skip: Windows only'); process.exit(0); }
const argValue = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const work = argValue('--work') ? path.resolve(repoRoot, argValue('--work')) : workDir();
const only = argValue('--only') ? new Set(argValue('--only').split(',')) : null;
const guids = assertRevertIsolated();

const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const elevated = ps('([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)').out === 'True';

const results = [];
const check = (scenario, name, ok, detail = '') => {
  results.push({ scenario, name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${scenario}] ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
};

// ---- 試験用の名前のものだけを触るための安全弁 ----
const isTestPath = p => /zdrevert/i.test(p);
function removeTestPath(p) {
  if (!isTestPath(p)) throw new Error(`refusing to touch a non-test path: ${p}`);
  fs.rmSync(p, { recursive: true, force: true });
}
const exists = p => fs.existsSync(p);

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
      if (Object.values(guids).includes(name.toLowerCase()) || display.startsWith('ZdRevert')) found.push(`${root}:${name}`);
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
// update: true は、本番の更新（electron-updater の quitAndInstall）と同じ引数 `--updated /S --force-run`（/currentuser・/allusers は付けない。前回の入れ方を引き継ぐ）
function install(variant, { mode = 'currentuser', dir, update = false, timeout = 240000 } = {}) {
  const args = update ? ['--updated', '/S', '--force-run'] : ['/S', `/${mode}`];
  if (dir) args.push(`/D=${dir}`);   // /D は最後・引用符なし（NSIS の決まり）
  const r = spawnSync(installers[variant], args, { timeout, env: cleanEnv(), stdio: 'ignore' });
  return r.status;
}

/** 0 以外の終了コードで終わるだけの実行ファイル（旧版のアンインストーラーが失敗する場面の差し替え用）。.NET Framework の csc で作る（Windows に付いている） */
function failingExe(file, code) {
  const windir = process.env.SystemRoot || 'C:\\Windows';
  const csc = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = `${file}.cs`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(source, `class P { static int Main() { return ${code}; } }\n`);
  const r = spawnSync(csc, ['/nologo', `/out:${file}`, source], { stdio: 'inherit' });
  if (r.status !== 0 || !fs.existsSync(file)) throw new Error('could not build the failing stub executable');
  return file;
}

function reset() {
  for (const app of [OLD, NEW]) {
    for (const root of ['HKCU', 'HKLM']) {
      for (const sub of [`Software\\${app.guid}`, `${UNINSTALL}\\${app.guid}`]) {
        if (!sub.includes(app.guid)) throw new Error('guard');
        ps(`Remove-Item -LiteralPath '${root}:\\${sub}' -Recurse -Force -ErrorAction SilentlyContinue`);
      }
    }
    for (const p of [app.perUserDir, app.perMachineDir, ...app.roaming, ...app.shortcuts]) removeTestPath(p);
  }
  removeTestPath(path.dirname(TEST.chosenDir));
  removeTestPath(TEST.home);
}

/** 新しい版が片付いた状態（入れ先・レジストリ・ショートカット以外）を確かめる共通の検査 */
function checkReverted(s, { root, dirOfNew, dirOfOld, snapshot, rc }) {
  check(s, '古い版のインストーラーが成功（終了コード 0）', rc === 0, `rc=${rc}`);
  check(s, '新しい版の入れ先が消えた', !exists(dirOfNew), dirOfNew);
  check(s, '新しい GUID のレジストリ（HKCU・HKLM の Software と Uninstall）が全部消えた', !anyKeys(NEW));
  check(s, '古い版が入った（実行ファイルとレジストリ）', exists(path.join(dirOfOld, OLD.exe)) && hasKeys(OLD, root).install && hasKeys(OLD, root).uninstall);
  const entries = uninstallEntries();
  check(s, 'アンインストールの項目が 1 つだけ（古い版）', entries.length === 1 && entries[0] === entry(root, OLD), entries.join(', '));
  const d = dataIntact(snapshot);
  check(s, 'データ（データ置き場・実行場所・userData・設定・Roaming）に触れていない', d.ok, d.detail);
}

const scenarios = {
  '1': () => {
    const s = '1 自分のみ・既定の入れ先';
    const snapshot = seedData();
    const rcNew = install('new');
    check(s, '新しい版が入った（前提）', rcNew === 0 && exists(path.join(NEW.perUserDir, NEW.exe)) && hasKeys(NEW, 'HKCU').uninstall, `rc=${rcNew}`);
    checkReverted(s, { root: 'HKCU', dirOfNew: NEW.perUserDir, dirOfOld: OLD.perUserDir, snapshot, rc: install('old') });
  },
  '2': () => {
    const s = '2 自分のみ・選んだ入れ先';
    const snapshot = seedData();
    const rcNew = install('new', { dir: TEST.chosenDir });
    check(s, '新しい版が選んだ入れ先に入った（前提）', rcNew === 0 && exists(path.join(TEST.chosenDir, NEW.exe)) && regRead('HKCU', `Software\\${NEW.guid}`, 'InstallLocation').toLowerCase() === TEST.chosenDir.toLowerCase(), `rc=${rcNew}`);
    checkReverted(s, { root: 'HKCU', dirOfNew: TEST.chosenDir, dirOfOld: OLD.perUserDir, snapshot, rc: install('old') });
  },
  '3': () => {
    const s = '3 全ユーザー';
    if (!elevated) { console.log(`skip [${s}]: 管理者で走っていない（UAC の画面が出るので手元では走らせない。CI の runner は管理者）`); return; }
    const snapshot = seedData();
    const rcNew = install('new', { mode: 'allusers' });
    check(s, '新しい版が全ユーザー向けに入った（前提）', rcNew === 0 && exists(path.join(NEW.perMachineDir, NEW.exe)) && hasKeys(NEW, 'HKLM').uninstall, `rc=${rcNew}`);
    checkReverted(s, { root: 'HKLM', dirOfNew: NEW.perMachineDir, dirOfOld: OLD.perMachineDir, snapshot, rc: install('old', { mode: 'allusers' }) });
    reset();
    const snapshot2 = seedData();
    const rcNew2 = install('new', { mode: 'allusers' });
    check(s, '新しい版が全ユーザー向けに入った（前提・2 回目）', rcNew2 === 0 && hasKeys(NEW, 'HKLM').uninstall, `rc=${rcNew2}`);
    checkReverted(`${s}（古い版は自分のみで入れる）`, { root: 'HKCU', dirOfNew: NEW.perMachineDir, dirOfOld: OLD.perUserDir, snapshot: snapshot2, rc: install('old', { mode: 'currentuser' }) });
  },
  '4': () => {
    const s = '4 新しい版が無い PC（旧 → 旧）';
    const snapshot = seedData();
    check(s, '古い版が入った', install('old') === 0 && exists(path.join(OLD.perUserDir, OLD.exe)));
    // 目印は入れ先の中に置く。前の版のアンインストーラーが走れば消える（走らなければ残るので、更新の経路を通ったことの証拠になる）
    const marker = path.join(OLD.perUserDir, 'resources', 'update-marker.txt');
    fs.writeFileSync(marker, 'left by the first install\n');
    const rc = install('old', { update: true });
    check(s, '本番の更新と同じ引数（--updated /S --force-run）で古い版を入れ直して成功', rc === 0 && exists(path.join(OLD.perUserDir, OLD.exe)), `rc=${rc}`);
    check(s, '前の版のアンインストーラーが走り、入れ先が入れ直された（目印が消えた）', !exists(marker));
    check(s, '新しい GUID のレジストリは作られない', !anyKeys(NEW));
    const entries = uninstallEntries();
    check(s, 'アンインストールの項目は 1 つ（古い版）', entries.length === 1 && entries[0] === entry('HKCU', OLD), entries.join(', '));
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '8': () => {
    const s = '8 旧版のアンインストーラーが失敗する（旧 → 旧）';
    const snapshot = seedData();
    check(s, '古い版が入った', install('old') === 0 && exists(path.join(OLD.perUserDir, OLD.exe)));
    const marker = path.join(OLD.perUserDir, 'resources', 'update-marker.txt');
    fs.writeFileSync(marker, 'left by the first install\n');
    // 旧版のアンインストーラーを、終了コード 5 で終わるだけの実行ファイルに差し替える
    fs.copyFileSync(failingExe(path.join(work, 'failing', 'fail.exe'), 5), path.join(OLD.perUserDir, OLD.uninstaller));
    const rc = install('old', { update: true, timeout: 90000 });
    check(s, 'テンプレートと同じく、終了コード 2 で止まる', rc === 2, `rc=${rc}`);
    check(s, '入れ直されていない（前の版の入れ先がそのまま。目印が残る）', exists(marker));
    check(s, '新しい GUID のレジストリは作られない', !anyKeys(NEW));
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '5': () => {
    const s = '5 新しい版のアンインストーラーが無い（失敗）';
    const snapshot = seedData();
    check(s, '新しい版が入った（前提）', install('new') === 0);
    fs.rmSync(path.join(NEW.perUserDir, NEW.uninstaller), { force: true });
    const rc = install('old');
    check(s, '片付けられず、古い版のインストーラーは終了コード 3 で止まった', rc === 3, `rc=${rc}`);
    check(s, '古い版は入っていない（2 つ並ばない）', !exists(OLD.perUserDir) && !anyKeys(OLD));
    check(s, '新しい版はそのまま（入れ先もレジストリも）', exists(path.join(NEW.perUserDir, NEW.exe)) && hasKeys(NEW, 'HKCU').uninstall);
    const d = dataIntact(snapshot);
    check(s, 'データに触れていない', d.ok, d.detail);
  },
  '6': () => {
    const s = '6 レジストリだけ残っている';
    const snapshot = seedData();
    check(s, '新しい版が入った（前提）', install('new') === 0);
    removeTestPath(NEW.perUserDir);
    check(s, '入れ先だけ消した（前提）', !exists(NEW.perUserDir) && hasKeys(NEW, 'HKCU').uninstall);
    checkReverted(s, { root: 'HKCU', dirOfNew: NEW.perUserDir, dirOfOld: OLD.perUserDir, snapshot, rc: install('old') });
  },
  '7': () => {
    const s = '7 対照（片付けの無い旧版は 2 つ並ぶ）';
    check(s, '新しい版が入った（前提）', install('new') === 0);
    const rc = install('control');
    const entries = uninstallEntries();
    check(s, '片付けが無い旧版では、新しい版が残って 2 つ並ぶ（この試験が片付けの有無を見分けられる）', rc === 0 && entries.length === 2, `rc=${rc} entries=${entries.join(', ')}`);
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
