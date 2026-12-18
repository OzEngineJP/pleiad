// Windows の「進む」の引き継ぎ（Issue #134・PR-7w: 旧 appId の版 → 新 appId の版）の静的な守り。実際のインストールの動きは CI の Windows ジョブ（scripts/zero-downtime/forward/run.mjs）が確かめる。
// ここでは、installer.nsh の旧 GUID・appId・実行ファイル名が食い違わないこと、製品のビルドに試験用の差し替えが入らないこと、
// 試験用の構成が本物と重ならないこと、ビルドの入力の検査が働くことを見る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEW, OLD, REAL, REAL_GUID, TEST, assertForwardIsolated, guidOf } from '../../scripts/zero-downtime/forward/config.mjs';
import { VARIANTS } from '../../scripts/zero-downtime/forward/build-installers.mjs';
import { verifyWindowsInstallerForward } from '../../scripts/verify-windows-architectures.mjs';

export const name = 'windows-forward-installer';
export const title = 'Windows の進む引き継ぎ: 旧 GUID・appId・exe が食い違わず、製品のビルドに試験用の差し替えが無く、試験用の構成が本物と重ならない';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rejects = async fn => { try { await fn(); return null; } catch (error) { return error.message; } };

export default async function (t) {
  const nsh = await fs.readFile(path.join(root, 'build', 'installer.nsh'), 'utf8');
  const builder = await fs.readFile(path.join(root, 'electron-builder.yml'), 'utf8');
  const lines = nsh.split(/\r?\n/);
  const beforeInstall = nsh.split(/!macro customInstall\r?\n/)[0];
  // 試験用の exe 削除（PLEIAD_TEST_DROP_APP_EXECUTABLE*）は製品のビルドに入らないので外す
  const destructiveScan = beforeInstall
    .replace(/^[ \t]*!ifdef PLEIAD_TEST_DROP_APP_EXECUTABLE(?:_AFTER_RETRY)?\r?\n[\s\S]*?^[ \t]*!endif\r?\n/gm, '');
  const verifyFunction = nsh.split('Function pleiadVerifyAppExecutable')[1]?.split('FunctionEnd')[0] ?? '';
  const testDropBlocks = [...nsh.matchAll(/^[ \t]*!ifdef PLEIAD_TEST_DROP_APP_EXECUTABLE(?:_AFTER_RETRY)?\r?\n([\s\S]*?)^[ \t]*!endif/gm)].map(m => m[1]);

  t.ok('installer.nsh の PLEIAD_OLD_GUID の既定は、旧 appId の GUID', nsh.includes(`!define PLEIAD_OLD_GUID "${guidOf(REAL.oldAppId)}"`) && guidOf(REAL.oldAppId) === REAL_GUID.old);
  t.ok('旧い実行ファイルと入れ先のフォルダー名の既定は Ply.exe・Ply（旧い版の入れ方のまま）', /!define PLEIAD_OLD_EXE "Ply\.exe"/.test(nsh) && /!define PLEIAD_OLD_DIRNAME "Ply"/.test(nsh)); // legacy-name-ok
  t.ok('electron-builder.yml: appId は新しい名前、実行ファイルは Pleiad.exe、nsis.guid は固定しない（GUID は appId から決まる）',
    /^appId:\s*dev\.pleiad\.desktop\s*$/m.test(builder) && /^\s+executableName:\s*Pleiad\s*$/m.test(builder) && !/^\s*guid:/m.test(builder) && guidOf('dev.pleiad.desktop') === REAL_GUID.new);

  // 旧い版の片付け: customInit・customUnInstallCheck・customInstall の 3 つに、それぞれの役目が入る
  t.ok('customInit: 旧 GUID の HKCU・HKLM の InstallLocation を読み、全ユーザー向けにだけ入っているときは全ユーザーの扱いにする',
    /!macro customInit\r?\n\s*!if "\$\{APP_GUID\}" != "\$\{PLEIAD_OLD_GUID\}"\r?\n\s*!insertmacro pleiadForwardInit/.test(nsh)
    && /ReadRegStr \$pleiadFwdUser HKCU "Software\\\$\{PLEIAD_OLD_GUID\}" InstallLocation/.test(nsh) && /ReadRegStr \$pleiadFwdMachine HKLM "Software\\\$\{PLEIAD_OLD_GUID\}" InstallLocation/.test(nsh)
    && /setInstallModePerAllUsers/.test(nsh));
  t.ok('customUnInstallCheck: 旧 GUID のアンインストーラーを HKCU・HKLM とも、データを残す引数（/KEEP_APP_DATA --updated）で走らせる',
    /!insertmacro pleiadRemoveInstall HKCU "\/currentuser" \$\{PLEIAD_OLD_GUID\}/.test(nsh) && /!insertmacro pleiadRemoveInstall HKLM "\/allusers" \$\{PLEIAD_OLD_GUID\}/.test(nsh)
    && /\/S \/KEEP_APP_DATA \$\{FLAG\} --updated \$pleiadRevKeep _\?=\$pleiadRevDir/.test(nsh) && !/--delete-app-data/.test(nsh));
  t.ok('customUnInstallCheck: 旧い版を消せなかったら入れずに止める（終了コード 3）', /\$pleiadRevFail != ""[\s\S]{0,1500}?SetErrorLevel 3\r?\n\s*Quit/.test(nsh.split('!macro pleiadForwardRemove')[1] ?? ''));
  t.ok('customInstall: 固定の付け替えを呼び、AUMID を付け直す', /Call pleiadRepinTaskbar/.test(nsh) && /WinShell::SetLnkAUMI "\$newStartMenuLink" "\$\{APP_ID\}"/.test(nsh) && /WinShell::SetLnkAUMI/.test(nsh.split('!macro pleiadForwardFunctions')[1] ?? ''));
  t.ok('固定の付け替え: 旧い exe を指すものだけを新しい exe に書き換える（旧 exe の入れ先は旧い入れ先から決め、無関係の固定には触れない）', /\$3 == \$pleiadFwdExeUser/.test(nsh) && /\$3 == \$pleiadFwdExeMachine/.test(nsh));
  t.ok('展開の直後の確認: customFiles_x64・customFiles_arm64 が同じ確認の Function を呼ぶ', /!macro customFiles_x64\r?\n\s*StrCpy \$pleiadRetryPackageFile "\$PLUGINSDIR\\app-64\.\$\{COMPRESSION_METHOD\}"\r?\n\s*Call pleiadVerifyAppExecutable/.test(nsh) && /!macro customFiles_arm64\r?\n\s*StrCpy \$pleiadRetryPackageFile "\$PLUGINSDIR\\app-arm64\.\$\{COMPRESSION_METHOD\}"\r?\n\s*Call pleiadVerifyAppExecutable/.test(nsh));
  t.ok('本体の exe が無ければ package の 7z を確かめてインストール先へ直接展開し直し、それでも無ければ終了コード 4 で止める', verifyFunction.includes('SetOutPath $INSTDIR') && verifyFunction.includes('Nsis7z::Extract "$pleiadRetryPackageFile"') && /SetErrorLevel 4\r?\n\s*Quit/.test(verifyFunction));
  t.ok('試験用の exe 削除に失敗したら終了コード 5 で止まる', testDropBlocks.length === 2 && testDropBlocks.every(body => /Delete "\$appExe"[\s\S]{0,500}?\$\{if\} \$\{FileExists\} "\$appExe"[\s\S]{0,500}?SetErrorLevel 5\r?\n\s*Quit/.test(body)));
  t.ok('exe 不明の中止の文面は !define 1 か所にまとめ、2 つの MessageBox から使う', (nsh.match(/^[ \t]*!define PLEIAD_MISSING_EXE_MESSAGE /gm) ?? []).length === 1 && (nsh.match(/MessageBox MB_OK\|MB_ICONSTOP "\$\{PLEIAD_MISSING_EXE_MESSAGE\}"/g) ?? []).length === 2);

  // 製品のビルドの安全
  t.ok('製品の installer.nsh は PLEIAD_TEST_PIN_DIR・PLEIAD_TEST_SILENT_DIALOG・PLEIAD_TEST_DROP_APP_EXECUTABLE* を !define しない（試験のビルドだけが定義する）', !/^\s*!define\s+PLEIAD_TEST_(PIN_DIR|SILENT_DIALOG|DROP_APP_EXECUTABLE|DROP_APP_EXECUTABLE_AFTER_RETRY)\b/m.test(nsh));
  {
    const product = beforeInstall.replace(/^[ \t]*!ifdef PLEIAD_TEST_SILENT_DIALOG\r?\n[\s\S]*?^[ \t]*!else\r?\n([\s\S]*?)^[ \t]*!endif\r?\n/gm, '$1');
    const boxes = product.split(/\r?\n/).filter(l => /^\s*MessageBox\b/.test(l));
    t.ok('製品のビルドの MessageBox は 4 つで、どれにも /SD を付けない（失敗を、黙って入れるときも利用者に見せる）',
      boxes.length === 4 && boxes.every(l => !/\/SD\b/.test(l)));
  }
  t.ok('ファイルを置く前（customInstall より前）には、旧 GUID のレジストリと試験用の exe 削除以外を消すコマンドが無い（RMDir・Delete・RMDir /r なし）', !/RMDir|\bDelete\s/.test(destructiveScan));
  t.ok('旧い版のレジストリの控え（入れ先・ショートカット）は、旧いアンインストーラーを走らせる前に取る', (() => {
    const body = nsh.split('!macro pleiadForwardRemove')[1] ?? '';
    const note = body.indexOf('pleiadForwardNote'), run = body.indexOf('pleiadRemoveInstall');
    return note >= 0 && run > note;
  })());
  t.ok('旧い版のアンインストーラーの引数にユーザーのデータを消すものが無い（--delete-app-data を渡さない・/KEEP_APP_DATA を渡す）', !lines.some(l => /ExecWait/.test(l) && /delete-app-data/i.test(l)) && lines.some(l => /ExecWait/.test(l) && /KEEP_APP_DATA/.test(l)));

  // 試験用の構成
  t.ok('試験用の 2 つの appId・GUID は本物と重ならず、互いに違う（assertForwardIsolated）', (() => { try { const r = assertForwardIsolated(); return r.old === OLD.guid && r.new === NEW.guid && OLD.guid !== NEW.guid; } catch { return false; } })());
  t.ok('試験用の製品名・パッケージ名・場所に ply・pleiad を含まない（本物と間違えて触れない）',
    [OLD, NEW].every(a => !/ply|pleiad/i.test(`${a.productName} ${a.packageName}`)) && [TEST.chosenDir, TEST.explicitDir, TEST.pinDir].every(p => /zdforward/i.test(p)));
  t.ok('試験の変種: new は旧 GUID に old の GUID・control は何にも当たらない・old は引き継ぎを働かせない',
    VARIANTS.new.oldGuid === OLD.guid && VARIANTS.new.app === NEW && VARIANTS.old.app === OLD && VARIANTS.control.oldGuid !== OLD.guid && VARIANTS.control.oldGuid !== REAL_GUID.old
    && VARIANTS.old.oldGuid !== OLD.guid && VARIANTS.oldrename.shortcut !== VARIANTS.old.shortcut);
  t.ok('試験の変種: missingexe は展開後の削除だけ、missingexefail は展開後と再展開後の削除を試験のビルドにだけ入れる',
    VARIANTS.missingexe.testDefines?.join(' ') === 'PLEIAD_TEST_DROP_APP_EXECUTABLE'
    && VARIANTS.missingexefail.testDefines?.join(' ') === 'PLEIAD_TEST_DROP_APP_EXECUTABLE PLEIAD_TEST_DROP_APP_EXECUTABLE_AFTER_RETRY'
    && !VARIANTS.new.testDefines && !VARIANTS.control.testDefines);

  // ビルドの入力の検査（verifyWindowsInstallerForward）
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forward-verify-'));
  try {
    await verifyWindowsInstallerForward(dir, { root, projectDir: root });
    t.ok('本物のリポジトリでは、appId・実行ファイル名・installer.nsh の引き継ぎの処理が揃っていると確かめる', true);
    const project = path.join(dir, 'proj');
    await fs.mkdir(path.join(project, 'build'), { recursive: true });
    const write = async (yml, text) => {
      await fs.writeFile(path.join(project, 'electron-builder.yml'), yml);
      await fs.writeFile(path.join(project, 'build', 'installer.nsh'), text);
    };
    const check = () => verifyWindowsInstallerForward(dir, { root: project, projectDir: project });
    const good = 'appId: dev.pleiad.desktop\nwin:\n  executableName: Pleiad\nnsis:\n  include: build/installer.nsh\n';
    await write(good, '!macro customInstall\n!macroend\n');
    t.ok('引き継ぎの処理の無い installer.nsh は拒否する', /PLEIAD_OLD_GUID/.test(await rejects(check) ?? ''));
    await write(good, nsh.replace(REAL_GUID.old, '00000000-0000-5000-8000-000000000000'));
    t.ok('旧 GUID が旧 appId の値と違えば拒否する', /PLEIAD_OLD_GUID/.test(await rejects(check) ?? ''));
    await write(good.replace('dev.pleiad.desktop', 'jp.ply.desktop'), nsh); // legacy-name-ok
    t.ok('appId が旧い名前のままなら拒否する', /appId/.test(await rejects(check) ?? ''));
    await write(good.replace('Pleiad', 'Ply'), nsh); // legacy-name-ok
    t.ok('実行ファイル名が Pleiad でなければ拒否する', /executableName/.test(await rejects(check) ?? ''));
    await write(good.replace('nsis:\n', `nsis:\n  guid: ${REAL_GUID.old}\n`), nsh);
    t.ok('nsis.guid を固定していれば拒否する（GUID が appId から決まらなくなる）', /nsis\.guid/.test(await rejects(check) ?? ''));
    const withoutExeVerification = nsh.replace(/; --- 本体の exe が残らない更新[\s\S]*?^; 片付けの 1 回分/m, '; 片付けの 1 回分');
    await write(good, withoutExeVerification);
    t.ok('古いタグのように exe 確認が無くてもビルド入力の検査は通す', !withoutExeVerification.includes('!macro customFiles_x64') && (await rejects(check)) === null);
    await write(good, `!define PLEIAD_TEST_PIN_DIR "C:\\x"\n${nsh}`);
    t.ok('試験用の PLEIAD_TEST_PIN_DIR を !define した installer.nsh は拒否する', /PLEIAD_TEST_PIN_DIR/.test(await rejects(check) ?? ''));
    await write(good, `!define PLEIAD_TEST_SILENT_DIALOG\n${nsh}`);
    t.ok('試験用の PLEIAD_TEST_SILENT_DIALOG を !define した installer.nsh は拒否する', /PLEIAD_TEST_SILENT_DIALOG/.test(await rejects(check) ?? ''));
    await write(good, `!define PLEIAD_TEST_DROP_APP_EXECUTABLE\n${nsh}`);
    t.ok('試験用の PLEIAD_TEST_DROP_APP_EXECUTABLE を !define した installer.nsh は拒否する', /PLEIAD_TEST_DROP_APP_EXECUTABLE/.test(await rejects(check) ?? ''));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
