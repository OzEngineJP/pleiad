// Windows の「戻す」の片付け（Issue #134・PR-4w）の静的な守り。実際のインストールの動きは CI の Windows ジョブ（scripts/zero-downtime/revert/run.mjs）が確かめる。
// ここでは、installer.nsh に書いた新しい内部名の GUID が appId と食い違わないこと、試験用の構成が本物と重ならないこと、ビルドの入力の検査が働くことを見る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL, REAL_GUID, NEW, OLD, assertRevertIsolated, guidOf } from '../../scripts/zero-downtime/revert/config.mjs';
import { VARIANTS } from '../../scripts/zero-downtime/revert/build-installers.mjs';
import { verifyWindowsInstallerRevert } from '../../scripts/verify-windows-architectures.mjs';

export const name = 'windows-revert-installer';
export const title = 'Windows の戻す片付け: 新 GUID が appId と一致し、試験用の構成が本物と重ならず、ビルドの入力に処理が入っている';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rejects = async fn => { try { await fn(); return null; } catch (error) { return error.message; } };

export default async function (t) {
  const nsh = await fs.readFile(path.join(root, 'build', 'installer.nsh'), 'utf8');
  t.ok('旧 appId（jp.ply.desktop）の GUID は、electron-builder が作る値（6cc4cb2e-…）', REAL_GUID.old === '6cc4cb2e-13ed-5673-aa7d-7c6340bf0fe9');
  t.ok('新 appId（dev.pleiad.desktop）の GUID は 9981391c-98cf-550f-9988-a89c2581609e', REAL_GUID.new === '9981391c-98cf-550f-9988-a89c2581609e');
  t.ok('installer.nsh の PLEIAD_NEW_GUID の既定は、新 appId の GUID', nsh.includes(`!define PLEIAD_NEW_GUID "${guidOf(REAL.newAppId)}"`));
  t.ok('installer.nsh は新 GUID のアンインストーラーを、データを残す引数で走らせ、ショートカットを残す（/S /KEEP_APP_DATA --updated --keep-shortcuts _?=）', /\/S \/KEEP_APP_DATA \$\{FLAG\} --updated \$pleiadRevKeep _\?=\$pleiadRevDir/.test(nsh) && /StrCpy \$pleiadRevKeep "--keep-shortcuts"\r?\n\s*!insertmacro pleiadRemoveInstall \$\{ROOT\} "\$\{FLAG\}" \$\{PLEIAD_NEW_GUID\}/.test(nsh));
  t.ok('installer.nsh は HKCU と HKLM の両方を見る（/currentuser・/allusers）', /pleiadRevertOne HKCU "\/currentuser"/.test(nsh) && /pleiadRevertOne HKLM "\/allusers"/.test(nsh));
  t.ok('installer.nsh は失敗したら入れずに止め、データを消すコマンドを持たない（RMDir・Delete は新 GUID のレジストリ以外に無い）', /SetErrorLevel 3/.test(nsh) && !/RMDir|\bDelete\s/.test(nsh.split(/!macro customInstall\r?\n/)[0]));
  t.ok('新 GUID のインストーラー自身は自分を消さない（APP_GUID の比較で囲う）', nsh.includes('!if "${APP_GUID}" != "${PLEIAD_NEW_GUID}"'));
  {
    // 製品のビルド（PLEIAD_TEST_SILENT_DIALOG が無い側）の revert・forward の部分を取り出す。MessageBox は 3 つ（旧 GUID の片付けの失敗・旧版の削除の失敗・新版の片付けの失敗）で、どれにも /SD を付けない
    const revert = nsh.split(/!macro customInstall\r?\n/)[0];
    const product = revert.replace(/^[ \t]*!ifdef PLEIAD_TEST_SILENT_DIALOG\r?\n[\s\S]*?^[ \t]*!else\r?\n([\s\S]*?)^[ \t]*!endif\r?\n/gm, '$1');
    const boxes = product.split(/\r?\n/).filter(l => /^\s*MessageBox\b/.test(l));
    t.ok('製品のビルドでは MessageBox（旧 GUID の片付けの失敗・旧版の削除の失敗・新版の片付けの失敗）に /SD を付けず、黙って入れるときも窓を出す（試験のビルドだけ PLEIAD_TEST_SILENT_DIALOG で /SD IDOK）',
      boxes.length === 3 && boxes.every(l => !/\/SD\b/.test(l)) && /Could not remove the previous Pleiad/.test(boxes[0]) && /\$\(uninstallFailed\)/.test(boxes[1]) && /Could not remove the renamed Pleiad/.test(boxes[2])
      && (revert.match(/^[ \t]*!ifdef PLEIAD_TEST_SILENT_DIALOG/gm) ?? []).length === 3
      && !/^\s*!define\s+PLEIAD_TEST_SILENT_DIALOG\b/m.test(nsh));
  }
  t.ok('試験用の GUID は 2 つとも本物と重ならず、互いに違う', (() => { try { assertRevertIsolated(); return OLD.guid !== NEW.guid; } catch { return false; } })());
  t.ok('試験用の製品名・パッケージ名（インストール先・データの名前になる）に ply・pleiad を含まない（本物と間違えて触れない）', [OLD, NEW].every(a => !/ply|pleiad/i.test(`${a.productName} ${a.packageName}`)));
  t.ok('試験の変種: old は new の GUID を片付ける、control は何にも当たらない、new は自分の GUID', VARIANTS.old.guid === NEW.guid && VARIANTS.old.app === OLD && VARIANTS.new.app === NEW && VARIANTS.control.guid !== NEW.guid && VARIANTS.control.guid !== OLD.guid);

  // ビルドの入力の検査（verifyWindowsInstallerRevert）
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'revert-verify-'));
  try {
    await verifyWindowsInstallerRevert(dir, { root, projectDir: root });
    t.ok('本物のリポジトリでは、electron-builder.yml の nsis.include の installer.nsh に処理が入っていると確かめる', true);
    const project = path.join(dir, 'proj');
    await fs.mkdir(path.join(project, 'build'), { recursive: true });
    await fs.writeFile(path.join(project, 'electron-builder.yml'), 'nsis:\n  include: build/installer.nsh\n');
    await fs.writeFile(path.join(project, 'build', 'installer.nsh'), '!macro customInstall\n!macroend\n');
    const check = () => verifyWindowsInstallerRevert(dir, { root: project, projectDir: project });
    const missing = await rejects(check);
    t.ok('処理の無い installer.nsh は拒否する', /customUnInstallCheck/.test(missing ?? ''));
    await fs.writeFile(path.join(project, 'build', 'installer.nsh'), nsh.replace(REAL_GUID.new, '00000000-0000-5000-8000-000000000000'));
    const wrong = await rejects(check);
    t.ok('GUID が新 appId の値と違えば拒否する', /PLEIAD_NEW_GUID/.test(wrong ?? ''));
    await fs.writeFile(path.join(project, 'build', 'installer.nsh'), `!define PLEIAD_TEST_SILENT_DIALOG\n${nsh}`);
    const silent = await rejects(check);
    t.ok('試験用の PLEIAD_TEST_SILENT_DIALOG を !define した installer.nsh（エラーの窓が /SD IDOK で消える）は拒否する', /PLEIAD_TEST_SILENT_DIALOG/.test(silent ?? ''));
    await fs.writeFile(path.join(project, 'electron-builder.yml'), 'nsis:\n  oneClick: false\n');
    const none = await rejects(check);
    t.ok('nsis.include が無ければ拒否する', /nsis\.include/.test(none ?? ''));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
