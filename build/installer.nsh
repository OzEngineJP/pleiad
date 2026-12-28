; --- 内部名の移行（Issue #134）: 旧 appId jp.ply.desktop（旧 GUID）と、新 appId dev.pleiad.desktop（新 GUID）の間の片付け ---
; この 1 つのファイルが、旧 appId の版（N）にも新 appId の版（N+1 以降）にも入る。どちらの向きの処理かは APP_GUID と下の 2 つの GUID の比較で決まる（!if）。
;   - 旧 appId の版が入るとき（APP_GUID が旧）: 新 GUID の版が入っていれば先にアンインストールする（戻した版で 2 つ並べない。PR-4w）
;   - 新 appId の版が入るとき（APP_GUID が新）: 旧 GUID の版が入っていれば先にアンインストールし、入れ先・全員用・タスクバーの固定・ショートカットを引き継ぐ（PR-7w）
; 試験は 2 つの GUID を試験用の値に差し替えて（-D ではなく、この .nsh を include する前に !define する）、本物の GUID に触れない。

; 新しい内部名の GUID（electron-builder の UUIDv5(appId, 50e065bc-3134-11e6-9bab-38c9862bdaf3)。tests/unit/windows-revert-installer.mjs が appId と突き合わせる）
!ifndef PLEIAD_NEW_GUID
  !define PLEIAD_NEW_GUID "9981391c-98cf-550f-9988-a89c2581609e"
!endif
; 改名前の内部名（appId jp.ply.desktop）の GUID・実行ファイル・入れ先の既定のフォルダー名。N+1 の版は、これを探して引き継ぐ（ずっと残す。何版を飛ばしても上がれるように）
!ifndef PLEIAD_OLD_GUID
  !define PLEIAD_OLD_GUID "6cc4cb2e-13ed-5673-aa7d-7c6340bf0fe9" ; legacy-name-ok
!endif
!ifndef PLEIAD_OLD_EXE
  !define PLEIAD_OLD_EXE "Ply.exe" ; legacy-name-ok
!endif
!ifndef PLEIAD_OLD_DIRNAME
  !define PLEIAD_OLD_DIRNAME "Ply" ; legacy-name-ok
!endif

; 変数は、実際に使う版にだけ宣言する（NSIS の「使われない変数」の警告はエラーとして扱われる）。
; アンインストーラーを作る側（BUILD_UNINSTALLER）では、この .nsh の処理は使わない。
!ifndef BUILD_UNINSTALLER
  ; 片付け（旧 → 新・新 → 旧の両方）の作業用の変数。どちらの向きでも使う
  Var /GLOBAL pleiadRevExe
  Var /GLOBAL pleiadRevDir
  Var /GLOBAL pleiadRevCopy
  Var /GLOBAL pleiadRevRc
  Var /GLOBAL pleiadRevTry
  Var /GLOBAL pleiadRevFail
  Var /GLOBAL pleiadRevKeep
  !if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"
    ; 新 appId の版が、旧 GUID の版を引き継ぐための変数
    Var /GLOBAL pleiadFwdUser
    Var /GLOBAL pleiadFwdMachine
    Var /GLOBAL pleiadFwdFound
    Var /GLOBAL pleiadFwdExeUser
    Var /GLOBAL pleiadFwdExeMachine
    Var /GLOBAL pleiadFwdHadDesktop
    Var /GLOBAL pleiadFwdHadMenu
    Var /GLOBAL pleiadFwdOldDesktop
    Var /GLOBAL pleiadFwdOldMenu
  !endif
!endif

; --- 本体の exe が残らない更新（Issue #1468）: 展開の直後に本体を確かめ、無ければ 1 回だけ展開し直す ---
; electron-builder は customFiles_x64 / customFiles_arm64 を extractEmbeddedAppPackage の展開直後に呼ぶ。
; ここは registryAddInstallInfo・addStartMenuLink・addDesktopLink・StartApp より前なので、失敗なら「インストール済み」の登録・ショートカット・起動へ進まない。
; x64・arm64 の両方の分岐に同じ確認がコンパイル時に並ぶので、確認本体は Function に置く（Section の中にラベルを 2 回出さない）。
; 再展開は CopyFiles の仲介をせず、extractUsing7za が最後の手段として使う形（Nsis7z::Extract でインストール先へ直接展開）で 1 回だけ行う。
; exe が無いのでその exe がロックされていることはなく、結果は直後に確かめる。問い合わせの窓と再試行の輪は要らない。
!define PLEIAD_MISSING_EXE_MESSAGE "Could not install ${PRODUCT_NAME} because the application executable is missing: $appExe. The installation was stopped before shortcuts and the installed-entry registration were created. Please run this installer again. If it still fails, restart the PC and run this installer again. Your data was not touched."
!macro pleiadInstallerVerificationFunctions
  Var pleiadRetryPackageFile

  ; 本体の exe だけを確かめる。ほかのファイルまで広げない（壊れ方の分からないものを特別扱いしない）。
  ; PLEIAD_TEST_DROP_APP_EXECUTABLE* は試験のビルドだけが定義する印。製品のビルドでは定義しない。
  Function pleiadVerifyAppExecutable
    !ifdef PLEIAD_TEST_DROP_APP_EXECUTABLE
      ${if} ${FileExists} "$appExe"
        DetailPrint "test only: removing the extracted application executable before verification: $appExe"
        ClearErrors
        Delete "$appExe"
        ${if} ${FileExists} "$appExe"
          DetailPrint "test only: could not remove the extracted application executable before verification: $appExe"
          SetErrorLevel 5
          Quit
        ${endIf}
        ClearErrors
      ${endIf}
    !endif

    ${ifNot} ${FileExists} "$appExe"
      DetailPrint "The application executable is missing after extracting the application files: $appExe"
      ${if} ${FileExists} "$pleiadRetryPackageFile"
        DetailPrint "Extracting the application package again from $pleiadRetryPackageFile"
        SetOutPath $INSTDIR
        Nsis7z::Extract "$pleiadRetryPackageFile"
      ${else}
        DetailPrint "The embedded application package is missing: $pleiadRetryPackageFile"
      ${endIf}
    ${endIf}

    !ifdef PLEIAD_TEST_DROP_APP_EXECUTABLE_AFTER_RETRY
      ${if} ${FileExists} "$appExe"
        DetailPrint "test only: removing the application executable after retrying extraction: $appExe"
        ClearErrors
        Delete "$appExe"
        ${if} ${FileExists} "$appExe"
          DetailPrint "test only: could not remove the application executable after retrying extraction: $appExe"
          SetErrorLevel 5
          Quit
        ${endIf}
        ClearErrors
      ${endIf}
    !endif

    ${ifNot} ${FileExists} "$appExe"
      DetailPrint "The application executable is still missing after retrying extraction: $appExe"
      ; 黙って入れる（/S）ときも窓を出す（/SD を付けない）。試験のビルドだけ /SD IDOK
      !ifdef PLEIAD_TEST_SILENT_DIALOG
        MessageBox MB_OK|MB_ICONSTOP "${PLEIAD_MISSING_EXE_MESSAGE}" /SD IDOK
      !else
        MessageBox MB_OK|MB_ICONSTOP "${PLEIAD_MISSING_EXE_MESSAGE}"
      !endif
      SetErrorLevel 4
      Quit
    ${endIf}
  FunctionEnd
!macroend

; --- 壊れたショートカットが残る更新（Issue #1469）: 既存のリンク先が今の exe と違うときだけ直す ---
; Electron は Windows の通知の準備で、スタートメニューの Programs\<製品名>.lnk を自分の場所に書き換える。
; 製品名が同じ写しを動かして消すと、更新で残すショートカットが無い exe を指したままになる。StartApp はこのショートカットを開くので、
; 起動より前の customInstall で直す。合っているものは書き直さない（利用者のショートカット キーなどを残す）。無いものは作らない。
!macro pleiadShortcutRepairFunctions
  Function pleiadRepairOneShortcut
    ; 入力: $R6 = ショートカットのパス。直したときだけ $R5 に "repaired" を入れる
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    StrCpy $R5 ""
    ${if} ${FileExists} "$R6"
      System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r1) i .r0'
      ${if} $0 == 0
        System::Call '$1->0(g "{0000010b-0000-0000-C000-000000000046}", *p .r2) i .r0'
        ${if} $0 == 0
          ; 32 ビットのインストーラーの IShellLink::GetPath は、リンク先の "C:\Program Files\..." を
          ; "C:\Program Files (x86)\..." の綴りで返すことがある（pleiadRepinOne と同じ）。全員用の入れ先は両方の綴りと比べる
          StrCpy $4 ""
          StrLen $5 "$PROGRAMFILES64"
          StrCpy $6 $appExe $5
          ${if} $6 == $PROGRAMFILES64
            StrCpy $6 $appExe "" $5
            StrCpy $4 "$PROGRAMFILES32$6"
          ${endIf}

          ; 読めない・リンク先が空・違うときは直す。読めないときに残すと StartApp が開けず、更新の後に戻らないため、起動できる側に倒す
          StrCpy $5 "rewrite"
          System::Call '$2->5(w "$R6", i 0) i .r0'
          ${if} $0 == 0
            StrCpy $3 ""
            System::Call '$1->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .r0'
            ${if} $0 == 0
              ${if} $3 == $appExe
                StrCpy $5 ""
              ${endIf}
              ${if} $4 != ""
                ${if} $3 == $4
                  StrCpy $5 ""
                ${endIf}
              ${endIf}
            ${endIf}
          ${endIf}
          ${if} $5 == "rewrite"
            System::Call '$1->20(w "$appExe") i .r0'
            ${if} $0 == 0
              System::Call '$1->9(w "$INSTDIR") i .r0' ; IShellLinkW::SetWorkingDirectory
            ${endIf}
            ${if} $0 == 0
              System::Call '$2->6(w "$R6", i 1) i .r0'
              ${if} $0 == 0
                StrCpy $R5 "repaired"
                DetailPrint "Re-pointed the shortcut to the installed application: $R6"
              ${else}
                DetailPrint "Could not save the repaired shortcut: $R6"
              ${endIf}
            ${else}
              DetailPrint "Could not re-point the shortcut: $R6"
            ${endIf}
          ${endIf}
          System::Call '$2->2()'
        ${endIf}
        System::Call '$1->2()'
      ${endIf}
    ${endIf}
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function pleiadRepairShortcuts
    Push $R5
    Push $R6
    StrCpy $R6 "$newStartMenuLink"
    Call pleiadRepairOneShortcut
    StrCpy $R6 "$newDesktopLink"
    Call pleiadRepairOneShortcut
    Pop $R6
    Pop $R5
  FunctionEnd
!macroend

; customHeader は installer.nsi で appExe の変数ができた後・install Section の前に展開される。
; BUILD_UNINSTALLER 側には入れない（appExe が無く、確認も install Section でだけ要る）。
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !insertmacro pleiadInstallerVerificationFunctions
    !insertmacro pleiadShortcutRepairFunctions
  !endif
!macroend

!macro customFiles_x64
  StrCpy $pleiadRetryPackageFile "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
  Call pleiadVerifyAppExecutable
!macroend

!macro customFiles_arm64
  StrCpy $pleiadRetryPackageFile "$PLUGINSDIR\app-arm64.${COMPRESSION_METHOD}"
  Call pleiadVerifyAppExecutable
!macroend

; 片付けの 1 回分（ROOT は HKCU か HKLM のリテラル。NSIS のレジストリのルートは変数にできない）。
; GUID の InstallLocation / UninstallString があれば、そのアンインストーラーを待って走らせ、レジストリから消えたことを確かめる。
; データ（userData・データ置き場・実行場所）は --updated と KEEP_APP_DATA で消さない。失敗は $pleiadRevFail に印を付けるだけで、止めるのは呼び出し側。
; $pleiadRevKeep は呼び出し側が決める（--keep-shortcuts か空）。空のときは、アンインストーラーが自分のショートカットと AUMID を外す
!macro pleiadRemoveInstall ROOT FLAG GUID
  ReadRegStr $pleiadRevExe ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${GUID}" UninstallString
  ReadRegStr $pleiadRevDir ${ROOT} "Software\${GUID}" InstallLocation
  ${if} $pleiadRevExe != ""
  ${orIf} $pleiadRevDir != ""
    DetailPrint "Found the other Pleiad install (${ROOT}). Removing it before installing this version."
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
      StrCpy $pleiadRevCopy "$PLUGINSDIR\pleiad-other-uninstaller.exe"
      CopyFiles /SILENT "$pleiadRevExe" "$pleiadRevCopy"
      ${ifNot} ${FileExists} "$pleiadRevCopy"
        StrCpy $pleiadRevCopy "$pleiadRevExe"
      ${endIf}
      ClearErrors
      ExecWait '"$pleiadRevCopy" /S /KEEP_APP_DATA ${FLAG} --updated $pleiadRevKeep _?=$pleiadRevDir' $pleiadRevRc
      DetailPrint "The other Pleiad uninstaller returned: $pleiadRevRc"
    ${else}
      ; アンインストーラーが無い。入れ先も無ければ残ったレジストリだけなので消す。入れ先が残っていれば 2 つ並ぶので失敗にする
      ${if} $pleiadRevDir == ""
      ${orIfNot} ${FileExists} "$pleiadRevDir\*.*"
        DeleteRegKey ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${GUID}"
        DeleteRegKey ${ROOT} "Software\${GUID}"
      ${endIf}
    ${endIf}

    ; 外側のプロセスの終了コードは UAC の昇格で当てにならないので、消えたことをレジストリで確かめる（最大 約 15 秒待つ）
    StrCpy $pleiadRevTry 0
    ${do}
      ReadRegStr $pleiadRevExe ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\${GUID}" UninstallString
      ReadRegStr $pleiadRevDir ${ROOT} "Software\${GUID}" InstallLocation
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
  ; 相手の GUID が無い PC の ReadRegStr が立てたエラーフラグを残さない（後ろの handleUninstallResult の IfErrors に拾われないように）
  ClearErrors
!macroend

; 旧 → 新の向き（戻す）: 新 GUID の片付け 1 回分。ショートカットは常に残す
!macro pleiadRevertOne ROOT FLAG
  StrCpy $pleiadRevKeep "--keep-shortcuts"
  !insertmacro pleiadRemoveInstall ${ROOT} "${FLAG}" ${PLEIAD_NEW_GUID}
!macroend

; --- 新 appId の版（PR-7w）: 旧 GUID の版を引き継ぐ ---
!if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"

  ; 旧 GUID の 1 つの根（ROOT）について、片付ける前に控える: 入れ先・実行ファイル・ショートカットの有無。
  ; ショートカットは、新しい版の入れ方（SHELL_CONTEXT）と同じ側のものだけを見る（反対側の分は、旧いアンインストーラーが自分で外す）
  !macro pleiadForwardNote ROOT
    ReadRegStr $R2 ${ROOT} "Software\${PLEIAD_OLD_GUID}" ShortcutName
    ${if} $R2 == ""
      StrCpy $R2 "${SHORTCUT_NAME}"
    ${endIf}
    StrCpy $pleiadFwdOldDesktop "$DESKTOP\$R2.lnk"
    StrCpy $pleiadFwdOldMenu "$SMPROGRAMS\$R2.lnk"
    ${if} ${FileExists} "$pleiadFwdOldDesktop"
    ${orIf} ${FileExists} "$newDesktopLink"
      StrCpy $pleiadFwdHadDesktop "1"
    ${endIf}
    ${if} ${FileExists} "$pleiadFwdOldMenu"
    ${orIf} ${FileExists} "$newStartMenuLink"
      StrCpy $pleiadFwdHadMenu "1"
    ${endIf}
  !macroend

  ; customInit: 旧 GUID の版が全員用（HKLM）にだけあるとき、全員用の扱いにする（管理者に上げるのはテンプレートの道。UAC は 1 回）。
  ; テンプレートの initMultiUser は新 GUID の鍵だけを見て「入っているか」を決めるので、旧 GUID の鍵からも同じ印を立てる。
  ; 入れ先は、ここで決めても、このあとのモードの選択（setInstallModePer*）が決め直してしまうので、ファイルを置く前（customUnInstallCheck）に決める
  !macro pleiadForwardInit
    ReadRegStr $pleiadFwdUser HKCU "Software\${PLEIAD_OLD_GUID}" InstallLocation
    ReadRegStr $pleiadFwdMachine HKLM "Software\${PLEIAD_OLD_GUID}" InstallLocation
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !ifndef ONE_CLICK
        ReadRegStr $R2 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
        ReadRegStr $R3 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${if} $R2 == ""
        ${andIf} $R3 == ""
        ${andIf} $pleiadFwdUser == ""
        ${andIf} $pleiadFwdMachine != ""
          ${GetParameters} $R0
          ClearErrors
          ${GetOptions} $R0 "/currentuser" $R1
          ${if} ${errors}
            StrCpy $hasPerMachineInstallation "1"
            StrCpy $hasPerUserInstallation "0"
            !insertmacro setInstallModePerAllUsers
          ${endIf}
        ${endIf}
        ClearErrors
      !endif
    !endif
  !macroend

  ; ファイルを置く前: 旧 GUID の版を片付け、失敗したら入れずに止める。成功したら、選んだ入れ先を引き継ぐ。
  ; 旧 GUID が無い PC では何もしない。
  !macro pleiadForwardRemove
    ReadRegStr $pleiadFwdUser HKCU "Software\${PLEIAD_OLD_GUID}" InstallLocation
    ReadRegStr $pleiadFwdMachine HKLM "Software\${PLEIAD_OLD_GUID}" InstallLocation
    ReadRegStr $R4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PLEIAD_OLD_GUID}" UninstallString
    ReadRegStr $R5 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PLEIAD_OLD_GUID}" UninstallString
    StrCpy $pleiadFwdFound ""
    ${if} $pleiadFwdUser != ""
    ${orIf} $pleiadFwdMachine != ""
    ${orIf} $R4 != ""
    ${orIf} $R5 != ""
      StrCpy $pleiadFwdFound "1"
    ${endIf}
    ClearErrors

    ${if} $pleiadFwdFound == "1"
      ; 控える（片付けると、旧い GUID の鍵とアンインストーラーが消える）
      StrCpy $pleiadFwdHadDesktop ""
      StrCpy $pleiadFwdHadMenu ""
      StrCpy $pleiadFwdOldDesktop ""
      StrCpy $pleiadFwdOldMenu ""
      StrCpy $pleiadFwdExeUser ""
      StrCpy $pleiadFwdExeMachine ""
      ${if} $pleiadFwdUser != ""
        StrCpy $pleiadFwdExeUser "$pleiadFwdUser\${PLEIAD_OLD_EXE}"
      ${endIf}
      ${if} $pleiadFwdMachine != ""
        StrCpy $pleiadFwdExeMachine "$pleiadFwdMachine\${PLEIAD_OLD_EXE}"
      ${endIf}
      ${if} $installMode == "all"
        !insertmacro pleiadForwardNote HKLM
      ${else}
        !insertmacro pleiadForwardNote HKCU
      ${endIf}

      StrCpy $pleiadRevFail ""
      ; 新しい版の入れ方と同じ側の旧版は、ショートカットを残す（付け替えは customInstall）。反対側の旧版は、旧いアンインストーラーが自分のショートカットを外す
      ${if} $installMode == "all"
        StrCpy $pleiadRevKeep ""
      ${else}
        StrCpy $pleiadRevKeep "--keep-shortcuts"
      ${endIf}
      !insertmacro pleiadRemoveInstall HKCU "/currentuser" ${PLEIAD_OLD_GUID}
      ${if} $installMode == "all"
        StrCpy $pleiadRevKeep "--keep-shortcuts"
      ${else}
        StrCpy $pleiadRevKeep ""
      ${endIf}
      !insertmacro pleiadRemoveInstall HKLM "/allusers" ${PLEIAD_OLD_GUID}
      ${if} $pleiadRevFail != ""
        DetailPrint "The previous Pleiad could not be removed. Aborting so that two copies are not left side by side."
        ; 黙って入れる（/S）ときも窓を出す（/SD を付けない）。試験のビルドだけ /SD IDOK（上の窓と同じ）
        !ifdef PLEIAD_TEST_SILENT_DIALOG
          MessageBox MB_OK|MB_ICONSTOP "Could not remove the previous Pleiad that is already installed, so the new version was not installed. Please quit Pleiad first (also from the tray icon), then run this installer again. If it still fails, uninstall Pleiad from Windows Settings > Apps and run this installer again. Your data was not touched." /SD IDOK
        !else
          MessageBox MB_OK|MB_ICONSTOP "Could not remove the previous Pleiad that is already installed, so the new version was not installed. Please quit Pleiad first (also from the tray icon), then run this installer again. If it still fails, uninstall Pleiad from Windows Settings > Apps and run this installer again. Your data was not touched."
        !endif
        SetErrorLevel 3
        Quit
      ${endIf}

      ; 入れ先を引き継ぐ。画面で選ぶ機会が無いとき（更新・黙って入れる）だけで、/D= の指定は優先し、既定の場所なら新しい既定（Programs\Pleiad）のままにする
      ${if} ${isUpdated}
      ${orIf} ${Silent}
        !insertmacro GetDParameter $R0
        ${if} $R0 == ""
          ${if} $installMode == "all"
            StrCpy $R1 $pleiadFwdMachine
          ${else}
            StrCpy $R1 $pleiadFwdUser
          ${endIf}
          ${if} $R1 != ""
            Push $INSTDIR
            Call GetFileParent
            Pop $R2
            ${if} "$R2\${PLEIAD_OLD_DIRNAME}" != $R1
              StrCpy $INSTDIR $R1
              StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
              DetailPrint "Keeping the install folder the previous Pleiad was installed in: $INSTDIR"
            ${endIf}
          ${endIf}
        ${endIf}
      ${endIf}
      ClearErrors
    ${endIf}
  !macroend

  ; タスクバーの固定（利用者ごと）のうち、旧い実行ファイルを指すものを、新しい実行ファイルへ付け替える。
  ; ショートカットの中身は IShellLink / IPersistFile で読み書きする（System プラグインで COM の関数表を呼ぶ）。
  ; 付け替えたら AUMID も付け直す。試験のビルドだけ、固定のフォルダーを PLEIAD_TEST_PIN_DIR に差し替える
  !macro pleiadForwardFunctions
    Function pleiadRepinOne
      ; 入力: $R6 = ショートカットのパス。付け替えたら $R5 に "1" を入れる
      Push $0
      Push $1
      Push $2
      Push $3
      Push $4
      Push $5
      Push $6
      StrCpy $R5 ""
      System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r1) i .r0'
      ${if} $0 == 0
        System::Call '$1->0(g "{0000010b-0000-0000-C000-000000000046}", *p .r2) i .r0'
        ${if} $0 == 0
          System::Call '$2->5(w "$R6", i 0) i .r0'
          ${if} $0 == 0
            StrCpy $3 ""
            System::Call '$1->3(w .r3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .r0'
            ; LogicLib の ${andIf}・${orIf} には優先順位が無いので、旧い exe のどちらか（利用者ごと・全員用）と一致するかを別に求める
            ; 32 ビットのインストーラーの IShellLink::GetPath は、リンク先の "C:\Program Files\..." を "C:\Program Files (x86)\..." の綴りで返す（CI の windows-forward で、全員用の固定の比較に使った値を見て確かめた）。
            ; 全員用の旧い exe は両方の綴りと比べる（$4 = 64 ビット側の綴りの先頭を 32 ビット側に替えたもの）
            StrCpy $4 ""
            ${if} $pleiadFwdExeMachine != ""
              StrLen $5 "$PROGRAMFILES64"
              StrCpy $6 $pleiadFwdExeMachine $5
              ${if} $6 == $PROGRAMFILES64
                StrCpy $6 $pleiadFwdExeMachine "" $5
                StrCpy $4 "$PROGRAMFILES32$6"
              ${endIf}
            ${endIf}
            StrCpy $0 ""
            ${if} $3 != ""
              ${if} $3 == $pleiadFwdExeUser
                StrCpy $0 "1"
              ${elseIf} $3 == $pleiadFwdExeMachine
                StrCpy $0 "1"
              ${elseIf} $3 == $4
                StrCpy $0 "1"
              ${endIf}
            ${endIf}
            ${if} $0 == "1"
              System::Call '$1->20(w "$appExe") i .r0'
              System::Call '$1->17(w "$appExe", i 0) i .r0'
              System::Call '$1->9(w "$INSTDIR") i .r0'
              System::Call '$2->6(w "$R6", i 1) i .r0'
              ${if} $0 == 0
                StrCpy $R5 "1"
              ${endIf}
            ${endIf}
          ${endIf}
          System::Call '$2->2()'
        ${endIf}
        System::Call '$1->2()'
      ${endIf}
      Pop $6
      Pop $5
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd

    Function pleiadRepinTaskbar
      Push $R5
      Push $R6
      Push $R7
      Push $R8
      Push $R9
      ; 固定は利用者ごと。全員用の入れ方でも、今の利用者の分を見る
      SetShellVarContext current
      StrCpy $R9 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
      !ifdef PLEIAD_TEST_PIN_DIR
        StrCpy $R9 "${PLEIAD_TEST_PIN_DIR}"
      !endif
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endIf}
      ${if} ${FileExists} "$R9\*.lnk"
        FindFirst $R8 $R7 "$R9\*.lnk"
        ${do}
          ${if} $R7 == ""
            ${exitDo}
          ${endIf}
          StrCpy $R6 "$R9\$R7"
          Call pleiadRepinOne
          ${if} $R5 == "1"
            DetailPrint "Re-pointed the taskbar pin: $R6"
            WinShell::SetLnkAUMI "$R6" "${APP_ID}"
          ${endIf}
          FindNext $R8 $R7
        ${loop}
        FindClose $R8
      ${endIf}
      Pop $R9
      Pop $R8
      Pop $R7
      Pop $R6
      Pop $R5
    FunctionEnd
  !macroend

!endif

; customInit: テンプレートの initMultiUser の直後に呼ばれる。旧 GUID の版が全員用にだけあるときの印を立てる（新 appId の版だけ）
!macro customInit
  !if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"
    !insertmacro pleiadForwardInit
  !endif
!macroend

; customUnInstallCheck は template の handleUninstallResult の既定を置き換えるので、旧 GUID の結果の扱い（既定）を最初に再現する。
; そのあとで、相手側の GUID の版が入っていれば、先にアンインストールする（2 つ並べない）。
; 相手側の GUID が無い PC では、ここから先は何もしない（旧 → 旧・新 → 新の更新は変わらない）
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

  ; 改名前の内部名の版自身のインストーラー（APP_GUID が旧）では、自分を消さない
  !if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"
    !insertmacro pleiadForwardRemove
  !endif
!macroend

; 更新時は既存のショートカットを残し（KeepShortcuts=true）、AUMID を付け直さない。
; AUMID の無いショートカットはタスクバーと通知で Pleiad として解決されないため、毎回付け直す
!macro customInstall
  ; 更新で残ったショートカットのリンク先を直してから AUMID を付け直す（COM の保存でプロパティが落ちても、最後は今までどおり AUMID が付く）
  ${if} ${isUpdated}
    Call pleiadRepairShortcuts
  ${endIf}
  ${if} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ${if} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endIf}
  !if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"
    ${if} $pleiadFwdFound == "1"
      ; 旧い版を片付けたとき: 新しい GUID の入れ方はショートカットを作り直す（KeepShortcuts が無い）ので、
      ; 旧い版で無かった（利用者が消していた）ものは、作り直されたものを消して元に戻す
      ${if} $pleiadFwdHadDesktop != "1"
      ${andIf} ${FileExists} "$newDesktopLink"
        Delete "$newDesktopLink"
      ${endIf}
      ${if} $pleiadFwdHadMenu != "1"
      ${andIf} ${FileExists} "$newStartMenuLink"
        Delete "$newStartMenuLink"
      ${endIf}
      ; 旧い版のショートカットの名前が今の名前と違うときは、旧い名前のものを外す
      ${if} $pleiadFwdOldDesktop != ""
      ${andIf} $pleiadFwdOldDesktop != $newDesktopLink
      ${andIf} ${FileExists} "$pleiadFwdOldDesktop"
        WinShell::UninstShortcut "$pleiadFwdOldDesktop"
        Delete "$pleiadFwdOldDesktop"
      ${endIf}
      ${if} $pleiadFwdOldMenu != ""
      ${andIf} $pleiadFwdOldMenu != $newStartMenuLink
      ${andIf} ${FileExists} "$pleiadFwdOldMenu"
        WinShell::UninstShortcut "$pleiadFwdOldMenu"
        Delete "$pleiadFwdOldMenu"
      ${endIf}
      ; タスクバーの固定を付け替える
      Call pleiadRepinTaskbar
    ${endIf}
  !endif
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
; 画面ありの assisted インストーラーは --force-run でも自分では起動しないため、ここで起動する。
; 起動の依頼が失敗したら（Issue #1469）、利用者の権限のまま 1 回だけ起こし直す。結果はアプリの更新の記録に残す
!macro customFinishPage
  !if "${APP_GUID}" != "${PLEIAD_OLD_GUID}"
    !insertmacro pleiadForwardFunctions
  !endif

  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    ; 下の UAC_IsAdmin が $0 を上書きするので控える。"ok"・"fallback" は依頼できた、ほか（error・timeout・not_found 等）は失敗
    StrCpy $2 $0
    StrCpy $3 ""
    ${if} $2 != "ok"
    ${andIf} $2 != "fallback"
      ClearErrors
      ${if} ${UAC_IsAdmin}
        ; 昇格したまま直接起こさない。explorer.exe に渡すと利用者の普段の権限で起動する
        Exec '"$WINDIR\explorer.exe" "$appExe"'
      ${else}
        Exec '"$appExe" $1'
      ${endIf}
      ${if} ${errors}
        StrCpy $3 " retry=failed"
      ${else}
        StrCpy $3 " retry=started"
      ${endIf}
      ClearErrors
    ${endIf}

    ; 記録は userData の logs\updater.log（desktop/update-log.cjs と同じ形の 1 行）。フォルダーが無ければ書かない（作らない）
    SetShellVarContext current
    ${if} ${FileExists} "$APPDATA\${PRODUCT_NAME}\logs\*.*"
      ${GetTime} "" "LS" $R0 $R1 $R2 $R3 $R4 $R5 $R6
      IntFmt $R4 "%02d" $R4
      FileOpen $R7 "$APPDATA\${PRODUCT_NAME}\logs\updater.log" a
      FileSeek $R7 0 END
      FileWrite $R7 "$R2-$R1-$R0T$R4:$R5:$R6.000Z info [installer] start app: result=$2$3$\n"
      FileClose $R7
      ClearErrors
    ${endIf}
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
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
