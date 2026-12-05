import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export async function verifyWindowsArchitectures(directory) {
  for (const [folder, expected] of [['win-unpacked', 0x8664], ['win-arm64-unpacked', 0xaa64]]) {
    const file = path.join(directory, folder, 'Ply.exe');
    const handle = await fs.open(file, 'r');
    try {
      const dos = Buffer.alloc(64);
      if ((await handle.read(dos, 0, dos.length, 0)).bytesRead !== dos.length || dos.readUInt16LE(0) !== 0x5a4d) throw new Error(`Invalid executable: ${folder}`);
      const pe = Buffer.alloc(6);
      if ((await handle.read(pe, 0, pe.length, dos.readUInt32LE(0x3c))).bytesRead !== pe.length || pe.readUInt32LE(0) !== 0x4550) throw new Error(`Invalid PE header: ${folder}`);
      if (pe.readUInt16LE(4) !== expected) throw new Error(`Wrong executable architecture: ${folder}`);
    } finally { await handle.close(); }
  }
  console.log('Windows x64 and arm64 executable architectures verified.');
}

/** electron-builder が appId から GUID を作る名前空間（app-builder-lib の NsisTarget.js と同じ） */
const GUID_NAMESPACE = '50e065bc-3134-11e6-9bab-38c9862bdaf3';
const NEW_APP_ID = 'dev.pleiad.desktop';

/**
 * Windows のインストーラーが「新しい内部名の版が入っていれば先に片付ける」処理（build/installer.nsh の customUnInstallCheck）を持つことを、ビルドの入力から確かめる。
 * コンパイル済みの NSIS は中身が圧縮されていて GUID を直接は探せないので、ビルドが実際に使った設定（builder-effective-config.yaml）が
 * その .nsh を include していることと、その .nsh が処理・GUID の既定を持つことを見る。動きそのものは CI の scripts/zero-downtime/revert/run.mjs が確かめる。
 * @param {string} directory ビルドの出力（builder-effective-config.yaml があれば、それを見る）
 * @param {{ root?: string, projectDir?: string }} [options] root: リポジトリの根（既定はこのファイルの 1 つ上）。projectDir: ビルドした場所（既定は実行場所）
 */
export async function verifyWindowsInstallerRevert(directory, { root = path.resolve(here, '..'), projectDir = process.cwd() } = {}) {
  const { parse } = require('yaml');
  const { UUID } = require('builder-util-runtime');
  const configFile = await fs.readFile(path.join(directory, 'builder-effective-config.yaml'), 'utf8').then(
    text => ({ text, origin: 'builder-effective-config.yaml' }),
    () => null,
  ) ?? { text: await fs.readFile(path.join(root, 'electron-builder.yml'), 'utf8'), origin: 'electron-builder.yml' };
  const include = parse(configFile.text)?.nsis?.include;
  if (typeof include !== 'string' || !include) throw new Error(`Windows installer revert: nsis.include is not set in ${configFile.origin}`);
  // include はビルドしたプロジェクト（実行場所）からの相対。リリースではこのスクリプトは別の checkout（release-prep）にあるので、実行場所を先に見る
  let nsh = null;
  for (const base of [projectDir, root]) {
    nsh = await fs.readFile(path.resolve(base, include), 'utf8').catch(() => null);
    if (nsh !== null) break;
  }
  if (nsh === null) throw new Error(`Windows installer revert: ${include} (nsis.include) was not found`);
  const expected = UUID.v5(NEW_APP_ID, UUID.parse(GUID_NAMESPACE));
  const missing = [
    ['!macro customUnInstallCheck', nsh.includes('!macro customUnInstallCheck')],
    [`PLEIAD_NEW_GUID "${expected}" (the GUID of ${NEW_APP_ID})`, nsh.includes(`!define PLEIAD_NEW_GUID "${expected}"`)],
    ['the /KEEP_APP_DATA uninstall of the new GUID', /\/S \/KEEP_APP_DATA .*--updated --keep-shortcuts/.test(nsh)],
    // 試験のビルドだけが定義する印。製品の .nsh が定義すると、template 既定のエラーの窓に /SD IDOK が付き、自動更新の失敗が利用者に見えなくなる
    ['no PLEIAD_TEST_SILENT_DIALOG define (test-only; it would hide the update-failure dialog)', !/^\s*!define\s+PLEIAD_TEST_SILENT_DIALOG\b/m.test(nsh)],
  ].filter(([, ok]) => !ok).map(([what]) => what);
  if (missing.length) throw new Error(`Windows installer revert: ${include} is missing ${missing.join(', ')}`);
  console.log('Windows installer revert cleanup (new GUID) verified in the build inputs.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2] ?? 'dist-desktop';
  await verifyWindowsArchitectures(directory);
  await verifyWindowsInstallerRevert(directory);
}
