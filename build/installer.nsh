; --- 新しい内部名（appId dev.pleiad.desktop）の版から、この版（appId jp.ply.desktop）へ戻すときの片付け（Issue #134・PR-4w） ---
; 新しい内部名の GUID（electron-builder の UUIDv5(appId, 50e065bc-3134-11e6-9bab-38c9862bdaf3)。tests/unit/windows-revert-installer.mjs が appId と突き合わせる）。
; 試験はこれを試験用の値に差し替えて（-D ではなく、この .nsh を include する前に !define する）、本物の GUID に触れない。
!ifndef PLEIAD_NEW_GUID
  !define PLEIAD_NEW_GUID "9981391c-98cf-550f-9988-a89c2581609e"
!endif

; 片付けの 1 回分（ROOT は HKCU か HKLM のリテラル。NSIS のレジストリのルートは変数にできない）。
; 新 GUID の InstallLocation / UninstallString があれば、そのアンインストーラーを待って走らせ、レジストリから消えたことを確かめる。
; データ（userData・データ置き場・実行場所）は --updated と KEEP_APP_DATA で消さない。失敗は $pleiadRevFail に印を付けるだけで、止めるのは呼び出し側
!macro pleiadRevertOne ROOT FLAG
  ReadRegStr $pleiadRevExe ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PLEIAD_NEW_GUID}" UninstallString
  ReadRegStr $pleiadRevDir ${ROOT} "Software\${PLEIAD_NEW_GUID}" InstallLocation
  ${if} $pleiadRevExe != ""
  ${orIf} $pleiadRevDir != ""
    DetailPrint "Found the renamed Pleiad install (${ROOT}). Removing it before installing this version."
    !insertmacro GetInQuotes $pleiadRevExe "$pleiadRevExe"
    ${if} $pleiadRevDir == ""
    ${andIf} $pleiadRevExe != ""
      Push $pleiadRevExe
      Call GetFileParent
      Pop $pleiadRevDir
    ${endIf}

    ${if} $pleiadRevExe != ""
    ${andIf} ${FileExists} "$pleiadRevExe"
      ; template の uninstallOldVersion と同じく、消える自分の置き場の外に写してから走らせる
      StrCpy $pleiadRevCopy "$PLUGINSDIR\pleiad-new-uninstaller.exe"
      CopyFiles /SILENT "$pleiadRevExe" "$pleiadRevCopy"
      ${ifNot} ${FileExists} "$pleiadRevCopy"
        StrCpy $pleiadRevCopy "$pleiadRevExe"
      ${endIf}
      ClearErrors
      ExecWait '"$pleiadRevCopy" /S /KEEP_APP_DATA ${FLAG} --updated --keep-shortcuts _?=$pleiadRevDir' $pleiadRevRc
      DetailPrint "The renamed Pleiad uninstaller returned: $pleiadRevRc"
    ${else}
      ; アンインストーラーが無い。入れ先も無ければ残ったレジストリだけなので消す。入れ先が残っていれば 2 つ並ぶので失敗にする
      ${if} $pleiadRevDir == ""
      ${orIfNot} ${FileExists} "$pleiadRevDir\*.*"
        DeleteRegKey ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PLEIAD_NEW_GUID}"
        DeleteRegKey ${ROOT} "Software\${PLEIAD_NEW_GUID}"
      ${endIf}
    ${endIf}

    ; 外側のプロセスの終了コードは UAC の昇格で当てにならないので、消えたことをレジストリで確かめる（最大 約 15 秒待つ）
    StrCpy $pleiadRevTry 0
    ${do}
      ReadRegStr $pleiadRevExe ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PLEIAD_NEW_GUID}" UninstallString
      ReadRegStr $pleiadRevDir ${ROOT} "Software\${PLEIAD_NEW_GUID}" InstallLocation
      ${if} $pleiadRevExe == ""
      ${andIf} $pleiadRevDir == ""
        ${exitDo}
      ${endIf}
      IntOp $pleiadRevTry $pleiadRevTry + 1
      ${if} $pleiadRevTry >= 30
        StrCpy $pleiadRevFail "1"
        ${exitDo}
      ${endIf}
      Sleep 500
    ${loop}
  ${endIf}
  ; 新 GUID が無い PC の ReadRegStr が立てたエラーフラグを残さない（後ろの handleUninstallResult の IfErrors に拾われないように）
  ClearErrors
!macroend

; 古い内部名（この版）が入れるとき、新しい内部名の版が入っていれば、先にアンインストールする（2 つ並べない）。
; customUnInstallCheck は template の handleUninstallResult の既定を置き換えるので、旧 GUID の結果の扱い（既定）を最初に再現する。
; 新 GUID が無い PC では、ここから先は何もしない（旧 → 旧の更新は変わらない）
!macro customUnInstallCheck
  ${if} ${errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${elseIf} $R0 != 0
    ; template の既定と同じく /SD を付けない。黙って入れる（/S）ときも、利用者にエラーの窓が出る（自動更新で前の版の削除に失敗したとき、何が起きたか分かる）。
    ; 試験のビルドだけ、試験を止めないよう /SD IDOK を付ける（試験用の .nsh が PLEIAD_TEST_SILENT_DIALOG を !define する。製品のビルドでは定義しない）
    !ifdef PLEIAD_TEST_SILENT_DIALOG
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    !endif
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endIf}

  ; 新しい内部名の版自身のインストーラー（APP_GUID が同じ）では、自分を消さない
  !if "${APP_GUID}" != "${PLEIAD_NEW_GUID}"
    Var /GLOBAL pleiadRevExe
    Var /GLOBAL pleiadRevDir
    Var /GLOBAL pleiadRevCopy
    Var /GLOBAL pleiadRevRc
    Var /GLOBAL pleiadRevTry
    Var /GLOBAL pleiadRevFail
    StrCpy $pleiadRevFail ""
    !insertmacro pleiadRevertOne HKCU "/currentuser"
    !insertmacro pleiadRevertOne HKLM "/allusers"
    ${if} $pleiadRevFail != ""
      DetailPrint "The renamed Pleiad could not be removed. Aborting so that two copies are not left side by side."
      ; 黙って入れる（/S）ときも窓を出す（/SD を付けない）。失敗したまま何も出ずにアプリが戻らない、を避ける。試験のビルドだけ /SD IDOK（上の窓と同じ）
      !ifdef PLEIAD_TEST_SILENT_DIALOG
        MessageBox MB_OK|MB_ICONSTOP "Could not remove the renamed Pleiad that is already installed, so this older version was not installed. Please quit Pleiad first (also from the tray icon), then run this installer again. If it still fails, uninstall the renamed Pleiad from Windows Settings > Apps and run this installer again. Your data was not touched." /SD IDOK
      !else
        MessageBox MB_OK|MB_ICONSTOP "Could not remove the renamed Pleiad that is already installed, so this older version was not installed. Please quit Pleiad first (also from the tray icon), then run this installer again. If it still fails, uninstall the renamed Pleiad from Windows Settings > Apps and run this installer again. Your data was not touched."
      !endif
      SetErrorLevel 3
      Quit
    ${endIf}
  !endif
!macroend

; 更新時は既存のショートカットを残し（KeepShortcuts=true）、AUMID を付け直さない。
; AUMID の無いショートカットはタスクバーと通知で Pleiad として解決されないため、毎回付け直す
!macro customInstall
  ${if} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ${if} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endIf}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

; 更新はインストーラーの画面を出して進捗バーだけを見せる（desktop/main.cjs の quitAndInstall）。
; 「すべてのユーザー／自分のみ」の選択は前回のインストールを引き継いで飛ばす。
; 前回が全ユーザー向けだけのときは全ユーザー向け（必要なら UAC で昇格）、それ以外は自分のみ
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerMachineInstallation == "1"
      ${andIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend

; 完了ページは初回インストールでは既定どおり出す。更新時は飛ばして閉じ、Pleiad を起動し直す。
; 画面ありの assisted インストーラーは --force-run でも自分では起動しないため、ここで起動する
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function skipFinishPageIfUpdated
    ${if} ${isUpdated}
      ${if} ${isForceRun}
        HideWindow
        Call StartApp
      ${endIf}
      Abort
    ${endIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE skipFinishPageIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend
