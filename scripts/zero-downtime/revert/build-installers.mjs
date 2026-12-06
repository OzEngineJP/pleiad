// 「戻す」の試験用の NSIS インストーラー（署名なし）を作る。中身は小さな実行ファイルの写しだけ（Electron は入れない）。
//   node scripts/zero-downtime/revert/build-installers.mjs [--work temporary/revert]
// 作るもの（<work>/<名前>/<製品名>-<版>.exe）:
//   new      新しい内部名の版を模す（appId test.pleiad.zdrevertnew）。build/installer.nsh を、そのまま（自分の GUID なので片付けは働かない）
//   old      古い内部名の版を模す（appId test.pleiad.zdrevertold）。build/installer.nsh の PLEIAD_NEW_GUID を new の GUID にして、片付けを働かせる
//   control  old と同じ appId で、PLEIAD_NEW_GUID をどれにも当たらない値にしたもの。片付けが無い旧版の動き（2 つ並ぶ）を見せる対照
// どの変種も PLEIAD_OLD_GUID は何にも当たらない値（前向きの移行の処理は止める。それは scripts/zero-downtime/forward が試す）
// 本物の build/installer.nsh を include するので、本番の NSIS の処理をそのまま試せる。本物の GUID は PLEIAD_NEW_GUID の既定値として本番の版に入る
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, repoRoot } from '../stage1-7/lib.mjs';
import { NEW, NO_MATCH_GUID, OLD, assertRevertIsolated, work as workDir } from './config.mjs';

export const VARIANTS = {
  new: { app: NEW, guid: NEW.guid },
  old: { app: OLD, guid: NEW.guid },
  control: { app: OLD, guid: NO_MATCH_GUID },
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
  const { app, guid } = VARIANTS[name];
  const dir = path.join(work, name);
  const proj = path.join(dir, 'proj');
  const pre = path.join(dir, 'pre');
  const out = path.join(dir, 'out');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(pre, 'resources'), { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  fs.copyFileSync(stubExe(), path.join(pre, app.exe));
  fs.writeFileSync(path.join(pre, 'resources', 'note.txt'), `test payload for ${app.productName}\n`);
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: app.packageName, version: app.version, description: 'installer revert test', author: 'test' }, null, 2));
  // 本物の installer.nsh を include する前に、PLEIAD_NEW_GUID を試験用の値にする。
  // PLEIAD_TEST_SILENT_DIALOG は試験のビルドだけに入れる（template 既定のエラーの窓に /SD IDOK を付け、黙って入れる試験が窓で止まらないようにする）。製品のビルドには入れない
  const include = path.join(dir, 'installer-test.nsh');
  // 前向きの移行（旧 GUID の版の引き継ぎ・PR-7w）の部分は、旧 GUID を何にも当たらない値にして止める（本物の旧 GUID を読んで、この PC の本物の Pleiad を片付けないため）
  fs.writeFileSync(include, `!define PLEIAD_NEW_GUID "${guid}"\n!define PLEIAD_OLD_GUID "${NO_MATCH_GUID}"\n!define PLEIAD_TEST_SILENT_DIALOG\n!include "${installerNsh}"\n`);
  const config = {
    appId: app.appId, productName: app.productName, artifactName: `${app.productName}-\${version}.\${ext}`,
    compression: 'store', npmRebuild: false, electronVersion: '44.5.1',
    directories: { output: out },
    win: { executableName: app.productName, target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, include },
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
  assertRevertIsolated();
  const i = process.argv.indexOf('--work');
  const work = i >= 0 ? path.resolve(repoRoot, process.argv[i + 1]) : workDir();
  const built = {};
  for (const name of Object.keys(VARIANTS)) built[name] = buildVariant(name, work);
  console.log(JSON.stringify(built, null, 2));
}
