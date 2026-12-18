// 「古い内部名の版 → 新しい内部名の版」の試験用の NSIS インストーラー（署名なし）を作る。中身は小さな実行ファイルの写しだけ（Electron は入れない）。
//   node scripts/zero-downtime/forward/build-installers.mjs [--work temporary/forward]
// 作るもの（<work>/<名前>/<製品名>-<版>.exe）:
//   old        古い内部名の版を模す（appId test.pleiad.zdforwardold）。引き継ぎの処理は止める（どの GUID にも当たらない）
//   oldrename  old と同じで、ショートカットの名前だけ違う（旧い名前のショートカットの片付けを見る）
//   new        新しい内部名の版を模す（appId test.pleiad.zdforwardnew）。build/installer.nsh を、旧 GUID を old の GUID にして働かせる
//   control    new と同じ appId で、旧 GUID をどれにも当たらない値にしたもの。引き継ぎが無い版の動き（2 つ並ぶ）を見せる対照
//   missingexe      new と同じで、展開の直後に本体の exe を消す（展開し直して直ることを見る）
//   missingexefail  new と同じで、展開の直後と展開し直した後に本体の exe を消す（直らなければ入れずに止まることを見る）
// 本物の build/installer.nsh を include するので、本番の NSIS の処理をそのまま試せる。
// 試験のビルドだけに入れる !define（本物の installer.nsh・製品のビルドには入れない。tests/unit/windows-forward-installer.mjs が守る）:
//   PLEIAD_TEST_SILENT_DIALOG  エラーの窓に /SD IDOK を付ける（黙って入れる試験が窓で止まらない）
//   PLEIAD_TEST_PIN_DIR        タスクバーの固定のフォルダーを試験用の場所に差し替える（本物の User Pinned\TaskBar を触らない）
//   PLEIAD_TEST_DROP_APP_EXECUTABLE              展開の直後に本体の exe を消す
//   PLEIAD_TEST_DROP_APP_EXECUTABLE_AFTER_RETRY  展開し直した後にも本体の exe を消す
// 旧 GUID・新 GUID・旧 exe・旧入れ先の名前も、試験用の値に差し替える（本物の GUID に触れない）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, repoRoot } from '../stage1-7/lib.mjs';
import { NEW, NO_MATCH_GUID, OLD, SHORTCUT, SHORTCUT_LEGACY, TEST, assertForwardIsolated, work as workDir } from './config.mjs';

export const VARIANTS = {
  old: { app: OLD, newGuid: NO_MATCH_GUID, oldGuid: NO_MATCH_GUID, shortcut: SHORTCUT },
  oldrename: { app: OLD, newGuid: NO_MATCH_GUID, oldGuid: NO_MATCH_GUID, shortcut: SHORTCUT_LEGACY },
  new: { app: NEW, newGuid: NEW.guid, oldGuid: OLD.guid, shortcut: SHORTCUT },
  control: { app: NEW, newGuid: NEW.guid, oldGuid: NO_MATCH_GUID, shortcut: SHORTCUT },
  missingexe: { app: NEW, newGuid: NEW.guid, oldGuid: OLD.guid, shortcut: SHORTCUT, testDefines: ['PLEIAD_TEST_DROP_APP_EXECUTABLE'] },
  missingexefail: { app: NEW, newGuid: NEW.guid, oldGuid: OLD.guid, shortcut: SHORTCUT, testDefines: ['PLEIAD_TEST_DROP_APP_EXECUTABLE', 'PLEIAD_TEST_DROP_APP_EXECUTABLE_AFTER_RETRY'] },
};

const cli = path.join(repoRoot, 'node_modules', 'electron-builder', 'cli.js');
const installerNsh = path.join(repoRoot, 'build', 'installer.nsh');

function stubExe() {
  const candidate = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe');
  if (!fs.existsSync(candidate)) throw new Error(`stub executable not found: ${candidate}`);
  return candidate;
}

/** 1 種類を作る。出力のインストーラーのパスを返す */
export function buildVariant(name, work = workDir()) {
  const { app, newGuid, oldGuid, shortcut, testDefines = [] } = VARIANTS[name];
  const dir = path.join(work, name);
  const proj = path.join(dir, 'proj');
  const pre = path.join(dir, 'pre');
  const out = path.join(dir, 'out');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(pre, 'resources'), { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  fs.copyFileSync(stubExe(), path.join(pre, app.exe));
  fs.writeFileSync(path.join(pre, 'resources', 'note.txt'), `test payload for ${app.productName}\n`);
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: app.packageName, version: app.version, description: 'installer forward test', author: 'test' }, null, 2));
  const include = path.join(dir, 'installer-test.nsh');
  fs.writeFileSync(include, [
    `!define PLEIAD_NEW_GUID "${newGuid}"`,
    `!define PLEIAD_OLD_GUID "${oldGuid}"`,
    `!define PLEIAD_OLD_EXE "${OLD.exe}"`,
    `!define PLEIAD_OLD_DIRNAME "${OLD.productName}"`,
    `!define PLEIAD_TEST_PIN_DIR "${TEST.pinDir}"`,
    '!define PLEIAD_TEST_SILENT_DIALOG',
    ...testDefines.map(define => `!define ${define}`),
    `!include "${installerNsh}"`,
    '',
  ].join('\n'));
  const config = {
    appId: app.appId, productName: app.productName, artifactName: `${app.productName}-\${version}.\${ext}`,
    compression: 'store', npmRebuild: false, electronVersion: '44.5.1',
    directories: { output: out },
    win: { executableName: app.productName, target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, shortcutName: shortcut, include },
    publish: null,
  };
  const configFile = path.join(dir, 'builder.json');
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  // 署名はしない（証明書の変数が手元に入っていても外す。PR の CI にも署名の秘密は渡らない）
  const env = cleanEnv({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
  for (const key of Object.keys(env)) if (/^(WIN_)?CSC_(LINK|KEY_PASSWORD)$/.test(key)) delete env[key];
  const r = spawnSync(process.execPath, [cli, '--config', configFile, '--projectDir', proj, '--prepackaged', pre, '--win', 'nsis', '--x64', '--publish', 'never'], {
    cwd: proj, stdio: 'inherit', env,
  });
  if (r.status !== 0) throw new Error(`electron-builder failed for ${name} (${r.status})`);
  const installer = path.join(out, `${app.productName}-${app.version}.exe`);
  if (!fs.existsSync(installer)) throw new Error(`installer not found: ${installer}`);
  return installer;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertForwardIsolated();
  const i = process.argv.indexOf('--work');
  const work = i >= 0 ? path.resolve(repoRoot, process.argv[i + 1]) : workDir();
  const built = {};
  for (const name of Object.keys(VARIANTS)) built[name] = buildVariant(name, work);
  console.log(JSON.stringify(built, null, 2));
}
