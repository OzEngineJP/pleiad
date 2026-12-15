# Microsoft Store 版（MSIX）

Windows 版を Microsoft Store から MSIX で配るための設定と、MSIX で動かしたときの違い。GitHub Releases の NSIS の配布（[desktop-releases.md](desktop-releases.md)）はそのまま残す。
Store の版は Store が更新する。electron-updater の確認もダウンロードもしない（`desktop/updates.cjs` の `updaterEnabled`）。

## 作り方

```
PLEIAD_STORE_IDENTITY_NAME=<Package/Identity/Name> PLEIAD_STORE_PUBLISHER=<Package/Identity/Publisher> PLEIAD_STORE_PUBLISHER_DISPLAY_NAME=<Package/Properties/PublisherDisplayName> PLEIAD_STORE_REQUIRE_IDENTITY=1 npm run desktop:store
```

- 設定は `electron-builder.store.cjs`。`electron-builder.yml` を読み、Windows の対象だけを `appx`（x64・arm64）に替える。出力は `dist-desktop/Pleiad-<版>-store-<arch>.msix`。署名はしない（Store が署名する）。
- Store が割り当てる 3 つの値は環境変数で渡す。Partner Center の「製品の管理」→「製品 ID」にある値をそのまま使う。

  | 環境変数 | manifest の場所 | 無いとき |
  |---|---|---|
  | `PLEIAD_STORE_IDENTITY_NAME` | `Package/Identity/Name` | `PleiadPlaceholder.Pleiad` |
  | `PLEIAD_STORE_PUBLISHER` | `Package/Identity/Publisher`（`CN=` で始まる） | `CN=00000000-0000-0000-0000-000000000000` |
  | `PLEIAD_STORE_PUBLISHER_DISPLAY_NAME` | `Package/Properties/PublisherDisplayName` | `Pleiad` |
  | `PLEIAD_STORE_DISPLAY_NAME` | `Properties/DisplayName`（Store で予約した名前） | `Pleiad` |

  `PLEIAD_STORE_REQUIRE_IDENTITY=1` を付けると、仮の値のままでは作らずに止まる（提出用）。
  5 項目とも、新名が未指定のときだけ対応する旧名 `PLY_STORE_*` を使う。新名が空文字なら表の既定値を使い、`PLEIAD_STORE_REQUIRE_IDENTITY` の空文字は提出用の検証を有効にしない。
- 手元で入れて試すには、自己署名で署名して、その証明書をコンピューターの「信頼されたユーザー」（`LocalMachine\TrustedPeople`。管理者権限が要る）に入れる。ユーザーの証明書ストアでは `0x800B0109` で入らない。署名なしの MSIX（発行元に `OID.2.25.311729368913984317654407730594956997722=1`）は、実行ファイルを持つアプリを入れられない（`0x80073D2B`）。管理者権限が無ければ、開発者モードで展開したフォルダーを登録する（`makeappx unpack` → `Add-AppxPackage -Register <フォルダー>\AppxManifest.xml`）。識別子・仮想化・エイリアスは同じで、置き場だけが WindowsApps ではなくそのフォルダーになる。署名は Windows SDK の `signtool`（10.0.22621）で行う。electron-builder が持ってくる古い `signtool`（winCodeSign 2.6.0）は MSIX に署名できない（`A required function is not present`）。

## 提出前の実機確認

- Store が署名する版で、WindowsApps への導入、x64 と arm64 の更新、Windows App Certification Kit の検査を行う。展開したフォルダーでの確認だけでは足りない。
- `build/appx-manifest.xml` の起動名 `Ply.exe` と実行ファイル `Pleiad.exe` は異なる。更新後もジャンプリストと外部ツールから起動できることを確認する。起動名が無効なら Windows で有効にし、古い設定は「MCP の設定をコピー」で貼り直す。
- 通常版と Store 版は `~/.pleiad` を共有する。同じパソコンで併用しない。設定の保存先が分かれると暗号文を別の鍵で開けなくなり、Store 版の削除時にその鍵も消える恐れがある。試験用データで認証情報が更新後も読めるか確かめる。
- 子プロセスが作った設定が他のアプリから読めるか、アンインストールで消えないか調べる。仮想化を解除する場合は `unvirtualizedResources` の必要性を審査で説明し、承認を受ける。

## Store の審査とポリシー

提出時は最新の [Microsoft Store Policies](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies) と照合する。

| 項目 | 内容 | Pleiad で要ること |
|---|---|---|
| 外部ソフトへの依存（10.2.4） | 主な機能が別のソフト・サービスに依るなら、説明の冒頭に書く | Claude Code・Codex・Antigravity の CLI とそのアカウントが要ることを、掲載情報の説明の冒頭に書く |
| 動的なコード（10.2.2） | 説明した機能から外れるコードを、後から取り込んで動かしてはいけない | エージェントが利用者の指示でコマンド・スクリプトを走らせることを、説明した機能として掲載情報に書く |
| Windows の設定の変更（10.2.8） | 支持された方法と利用者の同意が要る。アクセシビリティ API などで変えてはいけない | computer use が設定の画面を操作しうる。操作の前に承認を取ることを審査メモに書く |
| 試せること（10.3・10.3.1） | 審査で試せなければ落ちる。ログインが要るなら試用のアカウントを審査メモに | 外部の CLI とアカウントが無いと会話できない。審査メモに入れ方と試し方を書く |
| プライバシーポリシー（10.5.1） | Desktop Bridge・Win32 の製品は常に要る | プライバシーポリシーの URL を用意する |
| 生成 AI（11.16） | 掲載情報と Partner Center で生成 AI の使用を申告し、不適切な内容を開発者へ報告する手段を製品に置き、報告に応じて対処する | Chats と Channels の AI 返答のメニューから Pleiad の GitHub Issue 作成画面を開く。返答本文は自動送信しない |
| capability（10.6・制限付きの承認） | 宣言する capability は機能に正当に関係すること。制限付きは提出時に理由を書いて承認を受ける | `runFullTrust` の理由。`unvirtualizedResources` を使うならその理由（想定外の用途とされている） |
| カスタムの AUMID・ジャンプリスト | パッケージの AUMID しか使えない。ジャンプリストはエイリアスを指す | 直した |
| コマンドの起動と Windows 10 S | MSIX の準備の文書は、Store のアプリは Windows 10 S（S モード）で動くこと、`cmd.exe`・PowerShell の起動を避けることを求めている | シェルと外部 CLI の起動は Pleiad の中心なので、S モードでは使えない。審査で問われうる |
| アンインストール（10.2.7） | 削除後に残るデータを説明する | 仮想化を切ると `%APPDATA%/Pleiad` と `~/.pleiad` が残る。通常版のデータを消さず、利用者に保存先と削除方法を案内する |
| アカウントの種類（10.14） | 個人の開発者は個人のアカウントでよい。製品名・発行元名が会社に見えるなら会社のアカウント | 個人の登録で出す |

- [App capability declarations](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/app-capability-declarations)（`runFullTrust`・`unvirtualizedResources`・承認の流れ）
- [Prepare to package a desktop application](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-prepare)（AUMID・ジャンプリスト・コマンドの起動・AppData の共有）
- [Understanding how packaged desktop apps run on Windows](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)（AppData・HKCU の仮想化）
- [Flexible virtualization](https://learn.microsoft.com/en-us/windows/msix/desktop/flexible-virtualization)（`desktop6` の要素）
- [Test your Windows app for Windows 10 S](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-test-windows-s)

### 生成内容の報告と審査メモ

Pleiad は利用者が用意した Claude Code・Codex・Antigravity の CLI の返答を表示する。モデルの提供元ではないが、Pleiad 内で見た不適切な生成内容は開発者へ報告できるようにする。返答の `⋮` →「不適切な AI の内容を報告」は Pleiad の公開 GitHub Issue 作成画面を開く。GitHub アカウントが必要で、本文の共有範囲と送信は利用者が決める。会話・添付・作業パスは自動で付けない。開発者は報告を確認し、Pleiad の表示・制御に原因があれば修正し、モデルや CLI に起因するものは該当する提供元への報告を案内する。公開 Issue に秘密を書かないよう、作成画面の本文で注意を出す。

Notes for certification に記す内容: "In Chats and Channels, open the menu (⋮) on an AI response and select 'Report inappropriate AI content'. This opens a new issue in the Pleiad developer's GitHub repository. No conversation text is uploaded automatically; the user chooses what to submit. The developer reviews reports and fixes Pleiad issues or directs model/CLI concerns to the relevant provider."

## Partner Center でやること

アカウントの操作は利用者が行う。

1. 個人の開発者アカウントを登録する（無料。本人確認がある）。
2. 製品名「Pleiad」を予約する。
3. 「製品の管理」→「製品 ID」の `Package/Identity/Name`・`Package/Identity/Publisher`・`Package/Properties/PublisherDisplayName` を控え、上の環境変数で渡して作る。
4. 価格と提供する市場、年齢区分（IARC の質問票）を決める。
5. プライバシーポリシーの URL を入れる。
6. 掲載情報（日本語・英語）を書く。説明の冒頭に外部の CLI とアカウントへの依存、生成 AI の使用、エージェントがコマンドを走らせ PC を操作することを書く。スクリーンショットを付ける。
7. 提出で生成 AI の使用を申告し、制限付きの capability（`runFullTrust`、使うなら `unvirtualizedResources`）の理由を書く。
8. 審査メモ（Notes for certification）に、外部の CLI の入れ方と試し方、computer use の承認を書く。
9. x64 と arm64 の `.msix` をアップロードする。
