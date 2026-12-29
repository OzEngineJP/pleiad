# デスクトップのバージョンと更新

Android 版の配布は [android-releases.md](android-releases.md)。
Microsoft Store から配る MSIX（Store が署名し、更新も Store が行う。試作の段階）は [microsoft-store.md](microsoft-store.md)。
iPhone・iPad の審査と配布は [iOS](ios.md) を参照する。

## 版を選ぶ

先行版（β）は、merge queue の全統合試験が緑になって main に入った版で、前の β から出荷物に変更があれば自動で出る（緑の版だけ。最短 30 分おき。止めるのは変数 `PLEIAD_AUTO_BETA=off`）。手で出すときは `PLEIAD_RELEASE_ACTORS` に登録した担当者が `Evaluation release` を `main` で `tag` を空にして実行する（`gh workflow run evaluation-release.yml --ref main`。`sha` を空にすると main の最新の緑の版を使う）。
変更ごとに `releases/unreleased/` に原稿の断片を置く。依存の欄だけの変更（`package.json` の `dependencies` などと `package-lock.json`）では要らない。書式は `tests/lint-release-notes.mjs`、版の方針は [版の決め方](decisions/desktop-release-versioning.md) を参照する。
見える変更の断片には利用者向けの短い `title` を付け、`section` は「新機能」「改善」「不具合の修正」から選ぶ。
公開前に原稿の日付と検証結果を確定する。コミットの羅列はリリースノートの本文にしない。
リリースノートは利用者が使える機能・操作の変更に絞り、リポジトリ移行などの運用経緯は載せない。

公開には[配布対象の全統合試験の合格](release-ci-reuse.md)が必要。公開前に下の「リリース判定」で実機に残る確認を行う。
GitHub の hosted runner を取得できず job が始まらなかった失敗は、evaluation-release-retry が attempt 3 まで自動でやり直す。試験・署名・公証などの失敗では自動でやり直さない。判断は evaluation-release-retry の run のまとめに残る。Evaluation release gate が GITHUB_TOKEN（github-actions[bot]）で起こした run は、終わっても workflow_run を起こさないため、Evaluation release の最後の job `retry` が、公開ジョブが成功しなかったときや公開後に失敗・取り消しがあるときに `always()` で evaluation-release-retry を run_id・run_attempt 付きで dispatch する（run の完了を待ってから判定し、やり直さずに終わるときは gate を起こし直す）。公開ジョブが成功し、失敗・取り消しが無いときは `rearm` が gate を起こし直す。

### 正式版を切る手順

正式版は人が指示したときだけ出す。以下の `X.Y.Z` は出す版に置き換える。初回は旧手順の公開がすべて終わり、新手順が main に入ってから切る。

1. **切る**　`gh workflow run release-cut.yml --ref main -f version=X.Y.Z` を実行し、`gh run list -w release-cut.yml` で成功を確認する。既定は全統合試験が通った最新の main。指定するなら `-f sha=<40桁>` を足す。すでに出した β を含む版を選ぶ。
2. **直す**　先に main に入れる。`git fetch origin` → `git switch -c backport/X.Y.Z origin/release/X.Y.Z` → `git cherry-pick -x <修正のコミット>`（マージコミットなら `-m 1` も付ける）→ `git push -u origin HEAD` → `gh pr create --base release/X.Y.Z --fill`。試験を通して取り込む。
3. **出す**　`git fetch origin` → `git switch -c release/X.Y.Z origin/release/X.Y.Z`。断片をまとめて `releases/X.Y.Z.json` を書き、`node scripts/release-bump.mjs X.Y.Z --stable --consume-notes-fragments`。確認後に `node scripts/release-bump.mjs X.Y.Z --stable --push-existing` でブランチとタグを一緒に送る。送信失敗時も同じコマンドを使う。タグで起動した `Evaluation release` の公開を確認する。
4. **戻す**　`git fetch origin --tags` → `git switch -c restore/X.Y.Z origin/main` → `node scripts/release-branch.mjs restore X.Y.Z` → `git add package.json package-lock.json web/release-info*.json scripts/release-beta-base.json releases` → `git commit -m "正式版 X.Y.Z の原稿と版番号を反映"` → `git push -u origin HEAD` → `gh pr create --base main --fill`。取り込み忘れは毎日と次の切り出し時に検出する。

切り出しと β 公開は同時に行わない。切った瞬間から main の β は X.Y.(Z+1) になり、通し番号は main 上の従来の起点から数え続ける。正式版ブランチは削除・作り直しをせず、手動で切らない。GitHub で `release/*` の作成を配布用 App に限定し、削除と強制 push を禁止する。公開後はブランチに追加の変更を入れない。

### 統合ブランチの試験用に α を出す

α は人の指示があるときだけ、受信を選んだ人に配る。解除しても版は下がらない。次の β・正式版で α のデータを読めることが前提になる。

1. `integ/<名前>` に origin/main を取り込み、検証した内容を origin に置く。タグと統合ブランチの保護が有効であることを確認する。
2. データ形式・通信・設定を変える場合は先に main で β を出す。特に設定には形式番号が無いため、人が差分を見る。
3. 最新の β・正式版よりパッチ番号を一つ上げ、統合ブランチで `node scripts/release-bump.mjs X.Y.Z-alpha.N --push` を実行する。タグ送信後に起動だけ失敗したら、表示されたコマンドで main の `Evaluation release` に同じ `alpha-v` タグを渡す。
4. main への統合では版番号と生成済みのリリース情報は main 側を採り、`npm run release:prepare` で作り直す。

古いアプリは公開一覧の先頭100件しか見ない。α が増えて β や正式版が見えなくなる前に、統合後の β に移れた古い α から整理する。

## Plus への通知

正式版の公開後に Plus へ通知する。Plus 側で受信対象の最新版を選ぶため、古いタグの再実行で版を戻さない。通知に失敗した場合は Plus の毎時の処理も確認する。Plus が配るのは正式版だけなので、β と α では通知しない（Plus が β も配る設定にしたら、毎時の処理が拾う）。
通知用の `PLUS_ACTIONS_TOKEN` は `OzEngineJP/pleiad-plus` の Actions 読み書きだけに絞る。更新時は配布用の Environment `release` と共通パッケージ同期用の Repository secret の両方を替える。値をログに残さない。

## 適用とデータ保護

更新は利用者の操作で適用する。切り替えを断られたら、保存や引き継げない作業が終わるまで待つ。ロックを消したり、作業中のプロセスを強制終了したりしない。
最低の対応版は 0.48.0（形式 6。`core/data-schema.mjs` の `MIN_SUPPORTED` の 1 か所だけで宣言する）。それより前の版が作った置き場（形式 5 以前、または形式番号が無く記録ごとの JSON だけがある置き場）は移行せず、書き込みを始める前に起動を止める。理由には入れる版（0.48.0）を示し、データには触れない。0.48.0 を一度入れて起動し、移行してから更新する。
未知の形式（この版より新しい番号）や壊れた形式番号では起動を止め、データを上書きしない。

形式を移す前に全書き込みを止め、データベースと形式番号を一緒に退避する。読み戻しに成功してから形式番号を進める。失敗時は元データを保ち、復元では同じ退避時点の組を使う。
形式 9（会話のファイルの圧縮）は DB を変えないので、退避を作らず番号だけを進める。会話のファイルは 1 件ずつ、展開して元と同じと確かめてから置き換える。形式 9 にした置き場は前の版では開けない。番号だけを進めた起動では、下の片付けを普段どおり行う。
形式 10（bot との DM を投稿ごとのスレッドにする。`core/dm-threads-migration.mjs`）は、データベース・形式番号に加えて、触れる DM の投稿の記録と送信待ちも退避する。止まった後のやり直しで取り直す控えにも、移行が足した行を除いた、変える前の記録を入れる。投稿の記録へ集める 1 行を足す → データベースを 1 つのトランザクションで直して済んだ印を書く → 送信待ちを直す → 番号を進める、の順で、どこで止まっても次の起動がやり直して同じ結果になる。データベースが確定する前に止まった置き場は、前の版でそのまま使える。形式 10 にした置き場は前の版では開けない。
形式 11（bot・チャンネル・見出し・記憶・ルーティン・bot の ToDo の正本を `place.db` に置く。`core/place/first-run.mjs`）は、ログイン中の人とホストの番号が決まった後、使う側を組み立てる前に作り変える。前のファイルは読むだけで消さず、控えにも写す。`place.db` へ書く → 読み戻して比べる → 保存先を覚える `data-place.json` を書く → 控えを作る（前の段の控えがあれば、そこへ前のファイルを足す）→ 番号を進める、の順で、番号が進む前に止まった置き場は、次の起動が `place.db` を捨てて最初から作り直す（前の版でもそのまま使える）。形式 11 にした置き場は前の版では開けない。
1 回の更新で何段か続けて上がるとき、退避は最初の段の 1 つにまとめる。途中の形式番号と一緒に控えの名前を記録し、再起動しても同じ控えに足りないファイルだけを足す。形式 10 に上げる前にデータベースの変更が確定した場合は、変更と一緒に記録した名前を使う。最後の形式番号を書くときは控えの名前を付けない。控えを作る途中で失敗したときは、その回に作ったフォルダーを消す。
控えには会話の本文が入らず、新しい版が会話のファイルを圧縮し直すため、控えだけでは前の版に戻せない。
退避（データ置き場の直下の `backup-schema<元の番号>-<日時>/`）は最新の 1 つだけ残す。形式を移さなかった起動の後に、残りを自動で消す（移した起動では何も消さない）。最新は名前の日時で決め、同じ日時なら元の番号、次に末尾の連番が大きい方。消すのは名前の形が完全に一致する本物のフォルダーだけで、リンク・ジャンクションとほかのファイル・フォルダーには触れない。消せなくても起動は続け、ログに残す。
最低の対応版を上げるときは、`MIN_SUPPORTED` を変え、それより前の移行とその試験を同じ PR で消す。
アプリの自動ダウングレードは無効。問題があれば修正版の番号を上げて配る。

## 公開前の設定

配布手順を変えたら管理者が GitHub の Settings → Environments で `release` の許可対象が main と `v*` タグだけか確認する（[許可する参照](decisions/release-environment-refs.md)）。
通常の `Evaluation release` は Environment `release` を使う。Windows の署名方式はリポジトリ変数 `PLEIAD_WINDOWS_SIGNING` を確認し、`none` のときだけ無署名、それ以外は自己署名として扱う。
アプリに焼き込む更新フィード（`app-update.yml` の owner/repo）は `PLEIAD_RELEASE_REPOSITORY` で指定する。新名が未指定のときだけ旧名 `PLY_RELEASE_REPOSITORY` を読む。未指定または空なら `OzEngineJP/pleiad`。`GITHUB_REPOSITORY` からは導かない。

### 更新の確かめ（Windows）

更新を受け入れる条件は導入済みの版の `desktop/update-trust.json` で決まる。署名を替える前に新しい指紋または発行元を許可した版を従来の方式で配り、再起動して届く時間を取る。古い鍵を外すのは移行後にする。
無署名では同じ公開先の SHA-512 照合だけでは発行者を証明できない。公開後の変更禁止、二段階認証、公開権限と承認者の制限を維持する。署名や照合の失敗を無署名への切り替えで回避しない。

無署名に移る前に `unsigned: "accept"` の版を配り、Latest と最新の対象版（α を含む）の `BUILD-INFO.json` で `updateAcceptsUnsigned` を確認する。記録が無いときは `Evaluation release` で移行用の版を出す。
橋渡しの版が届く前に止まっていた PC（オフラインのまま・更新を切った PC）は、無署名の版を受け取れない。Releases から手動でインストールし直す（設定と会話は残る）。

認証局の署名に切り替える場合は `Desktop signed release` を使う。発行元を `publishers` に先に登録し、特に `pfx` では登録漏れを人が確かめる。全員が署名版に移ってから `unsigned: "reject"` に戻す。

手元の確かめは `scripts/verify-update-signature.ps1`。本物の koffi で、次を確かめてから、使い捨ての証明書を消す。
- 無署名を、方針で受け入れる・受け入れない
- `latest.yml` の sha512 との不一致
- 指紋を固定した自己署名・固定していない自己署名
- 1 バイト変えた署名済みのファイル
- Windows が信頼する署名（`node.exe`）を、発行元が一覧にあるとき・無いとき

`-Installer <exe>` を付けると実物も確かめる。

### 自己署名での評価

初回設定は `powershell -File scripts/setup-evaluation-secrets.ps1`。GitHub CLIで認証済みの管理者が実行する。
GitHub用の自己署名証明書を作成し、暗号化PFXのBase64を `WIN_CSC_LINK`、ランダムなパスワードを `WIN_CSC_KEY_PASSWORD` として、Environment `release` の Secrets へ標準入力で登録する。署名・ストアの Secrets は Repository Secrets に置かず、`main` と `v*` のタグからしか使えない Environment `release` にだけ置く。
発行元と公開指紋は `PLEIAD_WIN_PUBLISHER` / `PLEIAD_WIN_CERTIFICATE_SHA1` Repository Variablesに登録する。
`PLEIAD_WIN_CERTIFICATE_SHA1` を登録してあれば、ビルドは署名の準備で `desktop/update-trust.json` の `signers` にその指紋があるかを確かめ、無ければ止まる（`scripts/release-signing.cjs`。ストアの証明書は常に確かめる）。Azure（認証局）の署名は、発行元が `publishers` にあるかを確かめる。macOS は対象外。新しい鍵へ替えるときは、先に一覧へ足す。
秘密鍵・パスワードはソース、ログ、Releaseアセットに含めない。署名ステップだけがSecretsを参照し、runnerの一時PFXと証明書ストアは処理後に掃除する。
この証明書は自己署名であり、公的な認証局による署名ではない。

個人・少人数での検証では、無料の自己署名証明書を使える。一般のPCに最初から信頼される署名ではない。
`powershell -NoProfile -File scripts/evaluation-certificate.ps1 -Action Create` で評価用証明書を作る。
秘密鍵は Windows の `CurrentUser/My` に非エクスポート可能で保存し、GitHub や配布物へ入れない。
公開証明書と管理情報は `%LOCALAPPDATA%/Ply/signing/evaluation` に保存する。同じPCでは既存の鍵を再利用する。
この鍵はローカルビルド専用。PC変更や鍵紛失の場合は新しい証明書の信頼設定が必要になる。

自動更新を受けるだけなら、この信頼設定（`Trust`）は要らない。インストーラーを `Get-AuthenticodeSignature` で `Valid` と確かめたい検証PCでは、公開 `.cer` の拇印を別途確認し、次のコマンドで現在のユーザーに限定して信頼する。
秘密鍵入りの `.pfx` は利用者へ渡さない。この操作はコード署名用途だけの証明書を受け付ける。

```powershell
powershell -NoProfile -File scripts/evaluation-certificate.ps1 -Action Trust -CertificateFile <公開証明書.cer> -ExpectedThumbprint <確認済みの拇印>
powershell -NoProfile -File scripts/build-evaluation.ps1
```

公開証明書の信頼と SmartScreen の評価は別であり、警告が消えることは保証しない。
証明書の削除・切替は利用者が対象の拇印を確認して行う。正式署名への切替時も更新検証を行う。

### macOS の署名と公証

公証の試行回数は `PLEIAD_NOTARIZE_ATTEMPTS`（既定 5 回）、間隔は `PLEIAD_NOTARIZE_DELAY_MS`（既定 90,000 ミリ秒）で指定する。それぞれ新名が未指定のときだけ旧名 `PLY_NOTARIZE_ATTEMPTS`、`PLY_NOTARIZE_DELAY_MS` を読む。空文字、0、数値に変換できない値では既定値を使う。

Repository Variable `PLEIAD_MAC_RELEASE` が `on` のとき、`Evaluation release` は macOS 版も作る。`on` でなければ今までどおり Windows だけ。

Intel 版と Apple シリコン版は、それぞれ Intel の実行機（`macos-15-intel`、Xcode 16.4）で組み、署名・公証とその検査まで行う。環境とキーチェーンの試験を終えてから、Apple シリコン版の配布用の依存を arm64 に差し替える。アプリ内の Mach-O はすべて arm64 を含むことを確かめる。両 CPU 分を同梱する node-pty のうち Intel 用の pty.node と spawn-helper だけは x86_64 を確認する。

Apple シリコンの実機（`macos-26`）では、同じコミットの配布用 zip を展開し、環境・キーチェーン・音声ヘルパー・画面の起動を確認する。署名用の資格情報は渡さない。

- 正式版は実機確認が通るまで公開しない。実行機を取得できなかった場合は、既存の自動再試行で成功済みのビルドを残して確認からやり直す。
- β・α は実機確認を別の実行として起動し、公開と公開後の処理を先に進める。配布の要約から `Apple Silicon smoke` を開くと、実行機が割り当てられなかった場合も確認結果を要約で追える。

初回設定（Apple Developer Program の管理者）:
1. 「Developer ID Application」の証明書を作り、秘密鍵ごと `.p12` に書き出す。Base64 を `MAC_CSC_LINK`、書き出しのパスワードを `MAC_CSC_KEY_PASSWORD` として Environment `release` の Secrets に登録する（`gh secret set <名前> --env release`）。
2. App Store Connect の「ユーザーとアクセス → 統合 → App Store Connect API」でチームのキー（役割は Developer）を作る。`.p8` の中身を `APPLE_API_KEY`、キー ID を `APPLE_API_KEY_ID`、Issuer ID を `APPLE_API_ISSUER` として同じく Environment `release` の Secrets に登録する（`.p8` は 1 度しか取れない）。
3. Repository Variable `PLEIAD_MAC_RELEASE` を `on` にする。
実機で Gatekeeper の警告が出ずに新規導入でき、旧版から自動更新できることを確認する。

### 認証局の署名で下書きを作る場合

ソースリポジトリの GitHub Environment `desktop-release` に必要な値を設定する。
Environment に必要なレビュアーとタグ制限を設定し、秘密情報は信頼するリリースタグだけに渡す。

| 種別 | 名前 | 内容 |
|---|---|---|
| Actions自動提供 | `GITHUB_TOKEN` | 下書き登録・公開・段階配信のジョブだけ `contents: write`。配布専用PATは不要 |
| Variable | `PLEIAD_WINDOWS_SIGNING` | Windowsの署名方式。`none`（無署名）・`pfx`・`azure`。ローカルでは `store` も対応。`Evaluation release` は `none` でなければ自己署名で出す |
| Variable | `PLEIAD_WIN_PUBLISHER` | Windows証明書のCommon Nameと完全一致する発行元。更新時にも検証 |
| Secret | `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` | `pfx` 用の証明書とパスワード。ローカルでは `CSC_LINK` / `CSC_KEY_PASSWORD` |
| Variable | `PLEIAD_AZURE_ENDPOINT` / `PLEIAD_AZURE_ACCOUNT` / `PLEIAD_AZURE_PROFILE` | `azure` 用のHTTPSエンドポイント・署名アカウント・証明書プロファイル。古いタグを再ビルドするときもこの3件を使う。 |
| Secret | `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` | `azure` 用の署名権限を持つサービスプリンシパル |
| Secret | `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` | Developer ID Application証明書とパスワード |
| Secret | `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | Apple公証の資格情報（`Evaluation release` は App Store Connect の API キー。「macOS の署名と公証」を参照） |

配布用の Repository Variables は新名（`PLEIAD_*`）だけを読む。旧名（`PLY_*`）の変数は読まない。`PLEIAD_ANDROID_CERT_SHA256`・`PLEIAD_ANDROID_UPLOAD_CERT_SHA256`・`PLEIAD_AUTO_RELEASE_APP_CLIENT_ID`・`PLEIAD_MAC_RELEASE`・`PLEIAD_RELEASE_ACTORS`・`PLEIAD_WINDOWS_SIGNING`・`PLEIAD_WIN_PUBLISHER`・`PLEIAD_WIN_CERTIFICATE_SHA1` の 8 件を登録しておく。古いタグを再配布するとき、その版の `scripts/` は環境変数 `PLY_WINDOWS_SIGNING`・`PLY_WIN_PUBLISHER`・`PLY_WIN_CERTIFICATE_SHA1` を読むので、`desktop-release.yml` と `evaluation-release.yml` が同じ値を旧名の環境変数でも渡す（Azure と同じ形）。旧名の環境変数の別名は、再配布の対象に旧名を読む版が無くなってから外す。release 環境の公開用 App の鍵は新名 `PLEIAD_AUTO_RELEASE_APP_PRIVATE_KEY` で読む。Android の Secrets（`PLY_ANDROID_*`）だけ旧名のまま読む。

Windowsのハードウェア証明書は、署名用端末で `PLEIAD_WINDOWS_SIGNING=store` と証明書のthumbprint `PLEIAD_WIN_CERTIFICATE_SHA1` を指定する。
Windows証明書ストアに秘密鍵へのアクセスを持つ証明書・プロバイダーが必要。GitHubの標準runnerへUSBトークンを持ち込むフローは含まない。
契約前に Microsoft Artifact Signing の対象地域と申請者の区分を確認する。
対象外の場合は、その所在地・区分に対応する認証局のハードウェア署名を選ぶ。PFXは利用できる既存契約向けで、秘密鍵の書き出しを前提に新規契約しない。
AzureにはCertificate Profile Signerの権限とPublic Trustプロファイルを用意し、発行元名を証明書に合わせる。
現実の資格情報をコード・CLI引数・成果物・アプリに埋め込まない。CI用の書き込みトークンを利用者へ配らない。
証明書が未設定の場合に、未署名で公開へ進むフォールバックはない。無署名は `PLEIAD_WINDOWS_SIGNING=none` を明示したときだけ。

1. 正式版では、先に GitHub Actions で `Evaluation release` を無効にし、無効になったことを確認する。有効なままタグを送ると、下書きの確認前に評価版が自動公開される。無効にできなければタグを送らずに止める。
   「正式版を切る手順」で版とタグを送信し、評価版の実行が起動していないことを確認してから、今回無効にしたワークフローを再び有効にする。
2. `Desktop signed release` をそのタグ・対象OS・初期配信率で実行する。
   既定の `platforms=windows` はWindows x64/ARM64のみ。`all` はmacOS Intel/Apple Siliconも含める。
3. ダウンロードした署名済みインストーラーで、下表の旧版からの更新確認を行う。
4. `Desktop publish or rollout` の `publish` で下書きを公開する。betaはpre-release、安定版はlatest。

配信率は下書きの間に決める。公開後は配布物を変更できず、`rollout` で率を変更できない。障害や問い合わせを確認し、率の変更は次の版で行う。

## 公開確認と配信停止

通常の `Evaluation release` は下書きの全ファイルを再取得して SHA-256 が一致してから対象者全員に配る。失敗時は公開に進まない。
公開後に対象のタグ、正式版の Latest、各 OS 用の更新情報と添付ファイルが一致し、別の配信先の更新情報が混ざっていないことを確認する。照合に失敗したら再公開せず、実際の公開状態を先に調べる。

公開済みの配布物は immutable なので、配信率を 0 にするメタデータの差し替えでは停止できない。重大な不具合のある版は、`scripts/release-withdrawn.json` に理由とタグを登録し、Release と添付ダウンロードを取り下げる。ソースのタグは残す。同じ版は再公開せず、障害版より高い版で修正する。

1. `GH_REPO=OzEngineJP/pleiad` を環境に設定し、`node scripts/release-withdraw.mjs plan` で対象を確認する。既定は読み取りだけ。
2. `node scripts/release-withdraw.mjs apply <新しい監査用ディレクトリ>` で、対象 Release の API 情報を保存してから、その ID の Release だけを削除する。配布物そのもののバックアップではない。immutable release を削除した版は再利用できない。
3. `node scripts/release-withdraw.mjs verify` で、公開一覧から対象が消え、最新版が取り下げた版を指さないことを確認する。取り下げ前に保存した asset ID の取得口も 404 になることを確認する。

既にダウンロード済みの更新を回収・適用禁止にする機能ではない。インストール済みの不具合版を旧版へ自動で戻すものでもない。起動できない利用者には、修正版のインストーラーによる更新を案内する。

## 識別子を変更した版への更新と復旧

既定の保存先は起動時に `~/.agent-host` から `~/.pleiad` へ移る。開発版の移行先は `~/.pleiad-dev`。保存先を環境変数で指定した場合は移動しない。形式 6 未満なら先に 0.48.0 で移行する。

データのロック、作業を保持するプロセスやアプリ本体の接続が残る場合や、フォルダーを改名できない場合は、旧保存先と旧実行場所を使い、次回起動時に再試行する。手でコピーしたり旧保存先を削除したりしない。保存済みの添付パスは開くときだけ読み替えるため、更新後に以前の添付が開くことも確かめる。

改名を含む正式版を利用者が通るまでは旧名からの移行手順を残す。過去の会話の識別子や旧キーチェーンの項目は移行後も消さない。

### macOS

旧版が動いている間はアプリの設定（userData）を移さない。旧版の終了後に起動し、移行先の `<appData>/Pleiad` で設定が引き継がれることを確認する。

旧識別子向けの `latest-mac.yml` は `MAC_BRIDGE_VERSION` の版で固定し、その署名済みの zip を保持する。新識別子向けは `pleiad-mac.yml`、α は `pleiad-alpha-mac.yml` に分ける。旧版からの更新経路を確認できないまま公開しない。

試験用の署名済みアプリで、更新中断から旧版に戻れること、署名不正で置換しないこと、管理者所有の入れ先で昇格せずディスクイメージ（DMG）を案内することを確かめる。
更新後は Plus のログインと保存済みの鍵を使えることを確認する。秘密情報の再暗号化に成功する前に旧アプリの控えを消さない。鍵束へのアクセスを拒んだ場合は `.bak` が残り、再入力の案内が出ることも試す。

利用者には次の点を知らせる。

- 識別子が変わるアップデートの最初の起動で、画面収録とアクセシビリティを許可し直してください（画面操作を使う人）。通話を使う人はマイクも。案内の窓が設定を開きます。bundle id が変わったため、以前の許可は引き継がれません
- アプリの持ち主が管理者（root）の場合は、自動では入れ替えません（管理者のパスワードも聞きません）。一度だけ、配布ページから DMG で入れ直す案内が出ます
- まれに、キーチェーンの確認の窓が出ます。「常に許可」を選んで、ログインのパスワードを入れてください。断る・失敗すると、Plus のログイン・API キー・MCP の秘密は入れ直しになります
- 通知の許可は、最初の通知のときに OS が聞きます
- 置換に失敗した場合や管理者のパスワードを聞かれて更新できない場合は DMG から入れ直す。

### Windows

Windows の移行後は実行場所が `%LOCALAPPDATA%/pleiad-runtime`、アプリの設定が `%APPDATA%/Pleiad` になる。

旧版の削除では `/KEEP_APP_DATA` を使い、`--delete-app-data` を渡さない。戻す場合もアプリの登録だけを対象にし、会話・設定・実行場所を残す。昇格した処理の結果は外側の終了コードだけで判断せず、両方の登録と実ファイルを確認する。

**利用者が 1 度だけすること**
- 全ユーザー向けに入れていた人: 初めて上げるときに UAC の許可が 1 回出る。
- 通知を切っていた人: 通知の設定は AUMID ごとに持つので、新しい Pleiad の通知を、Windows の設定（システム > 通知）でもう一度切る（旧い名前の設定は引き継げない）。
- タスクバーの固定は付け替えるが、固定の並び順が入れ替わることがある。

**実機で確かめること**
- 本物の Windows の実機での、旧い版（`Ply.exe`）から新しい版への実際の更新（自動更新・UAC の画面・Pleiad が起動中のとき）。CI は試験用の appId と偽のタスクバーのフォルダーまで。
- 固定に付け直した AUMID が、実際のタスクバーとトーストの表示で効くこと（CI は固定のファイルの指す先まで確かめる）。
- ログイン時の起動の Run の値について、Electron の `getLoginItemSettings().launchItems` が旧い名前の値を返すことと、`name` を指した `openAtLogin: false` で消えること（試験は偽の `app` で確かめる。実機では未確認）。
- 実機で確かめる手順（2 台目の PC）: 設定をオン → タスクマネージャーの「スタートアップ アプリ」に Pleiad が出る → サインアウト・サインインで窓なしで上がりトレイ（または最小化）にいる → 更新後も同じ項目が有効 → 設定をオフにすると項目が消える。レジストリは `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` の値を読むだけにする

## 配布物の点検

リリースごとに [接続先の検証](specs/host.md) を見直し、検証した版と非公開形式の依存を更新する。検証した版は `core/backend-shape-diagnostics.mjs` の `VERIFIED` に記録する。
確かめ方: `npm run desktop:pack` の `dist-desktop/win-unpacked/resources/app/bin/pleiad.cmd status` が、Pleiad が起動していなければ「起動していません」と終了コード 3 で終わる。
両 OS でアプリ内の `LICENSE`（Apache License 2.0 全文）、`NOTICE`（モデルの出典と改変内容を含む）、`desktop/LICENSE-speech.txt`（本体と静的に含むライブラリの表示）を原文と照合する。

## Claude Agent SDK と Claude Code の実行ファイルは同梱しない

配布物（インストーラー・Store 版・macOS・Linux）には、Anthropic のライセンス（OSI のライセンスではない）のコードを 1 バイトも入れない（SignPath Foundation の無償の署名の条件）。

- **SDK**（`@anthropic-ai/claude-agent-sdk`）は devDependencies に版を固定して置き、`electron-builder.yml` の `files` でも除く。peer の `@anthropic-ai/sdk`（MIT）も devDependencies 扱いになり、同梱されない。配布物は、Claude のバックエンドを初めて使うとき（または設定の「エージェント」のボタン）に、`core/claude-sdk-pin.json` の版を `registry.npmjs.org` から取り、`package-lock.json` と同じ sha512 で確かめて `<データ置き場>/claude-sdk/<版>/` に置く（`core/claude-sdk-install.mjs`）。取る前に、Anthropic の利用条件が適用される旨を画面に出して同意を取る。一度同意した人には、以後は案内を出さずに取る。同意をまだ済ませていない人には、最初に案内を出す
- **SDK を上げるとき**は、`package.json`・`package-lock.json`・`core/claude-sdk-pin.json` を一緒に直す（`tests/unit/claude-sdk-pin.mjs` が食い違いを落とす）。更新で版が変わると、新しい main が切り替えの前に新しい版を取っておく（[設計](specs/desktop.md)）
- **Claude Code の実行ファイル**（SDK の optionalDependencies の `@anthropic-ai/claude-agent-sdk-<os>-<arch>`、win32-x64 で約 238MB）も `files` で除く。Pleiad は Claude の起動で必ず `pathToClaudeCodeExecutable` に利用者が入れた claude（`claudeExecutable()`）を渡すので、SDK 同梱の実行ファイルは読まれない（見つからなければ「未インストール」のエラー）。取得する SDK も tarball だけで、optionalDependencies は取らない
- 確かめ方: `npm run desktop:pack` の `dist-desktop/win-unpacked/resources/app/node_modules/@anthropic-ai/` が無い（中身が空）。`dist-desktop/win-unpacked/` の全体を `claude-agent-sdk`・`@anthropic-ai/sdk`・`All rights reserved` で探して、アプリのコード（`core/claude-sdk*.mjs` の名前の参照）のほかに当たらない。取得の経路は、`PLEIAD_CLAUDE_SDK=download` と一時の `PLEIAD_DATA` で開発版を立てても試せる

## リリース判定

| ケース | 必須確認 |
|---|---|
| 新規インストール | 両OS/CPUの起動、公式CLIの検出、オンボーディング |
| 旧版→新版 | 会話・下書き・設定・CLI認証が残り、更新後の会話を開ける |
| ターン・承認・保存中 | 引き継げる作業は更新をまたいで完了し、承認には新しい版から答えられる。引き継げない処理・保存・ログイン中は理由を表示して待ち、処理を失わない |
| サーバーの継続 | 署名済みの旧版から更新し、実行場所のサーバーが止まらず、新しいアプリが再接続する |
| 導入したファイル | `resources/app` が `manifest.json` と一致し、実行場所を構成できる |
| 新しいサーバーが立たない版 | 前の版のサーバーで動き続け、その旨が出る |
| 非互換の版 | データ形式・IPC の互換性検査に失敗したときだけ切り替えの確認を出す。互換性が合わないサーバーは起動しない |
| ダウンロード失敗・回線断 | 現行版で作業を続けられ、再試行できる |
| 改ざん・署名不正 | 更新を適用しない（`latest.yml` の sha512 と合わない・署名の改ざん・方針に無い署名者や発行元。無署名は、インストール済みの版の方針が `accept` のときだけ通る） |
| 無署名への橋渡し | 自己署名の旧版 → 橋渡しの版（自己署名・`unsigned: accept`）→ 無署名の版の順に、手動の操作なしで更新できる |
| 安定版/先行版 | betaが安定版に流れず、古い版に戻らない。正式な版が Latest、先行版が Pre-release で出る |
| α | α が β・安定版の利用者と今までの版に届かず（`alpha-v` のタグと α 専用の更新情報を使う）、α を外しても古い版に戻らない。α が Pre-release で出て、Plus を起こさない |
| 段階配信 | 0%で対象外、100%で対象、設定変更後も同一端末の割当が安定 |
| 更新通知 | 初回導入は通知なし、更新後1回、リロードで再表示なし |

通常テストでは状態機械・保存・配布物照合・ロックを検証する。ブラウザーではIPCを模した画面状態を検証する。
Windows の更新試験は [開発中の確かめ方](dev-verification.md) の `ZdTestPleiad` を使う。専用の作業場所で `npm ci` を行い、再起動後も試験用の設定が効くことを確かめる（[デスクトップの仕様](specs/desktop.md)）。
選んだOSで署名済み旧版から新版へのインストール試験が終わるまで一般公開しない。macOSを追加するときは実機・公証も確認する。

### インストーラー画面の手元確認（Windows）

`build/installer.nsh` を変えたときの画面・起動の確認用。署名済みの更新試験の代わりにはならない。
インストーラーの引数は**更新前の版**の `quitAndInstall` が決める。`installer.nsh` と一緒に引数を変えても、その版から先の更新にしか効かない。

appId・製品名を変え、中身を「起動を記録して終わるだけ」の stub に差し替えて作る。
同じ appId だと導入済みの Pleiad を終了・上書きし、本物のアプリだと再起動時に 利用者の実データで2台目が立つため。

```
npx electron-builder --win nsis --x64 --publish never -c.appId=jp.ply.updtest -c.productName=PlyUpdTest -c.extraMetadata.main=desktop/<stub>.cjs -c.directories.output=<出力先>
```

- stub は `desktop/` 配下に置く（`files` の対象）。`process.argv` を `%TEMP%` のログへ追記して `app.quit()` する。コミットしない。
- 導入は `<installer> /S /currentuser`、更新の再現は electron-updater と同じ `--updated --force-run`（サイレントなら `/S` を足す）。消すのは `"%LOCALAPPDATA%\Programs\PlyUpdTest\Uninstall PlyUpdTest.exe" /S /currentuser`。
- 画面の記録は `PrintWindow(h, hdc, 2)` で窓だけを撮る。`CopyFromScreen` は手前にある別のウィンドウを撮る。MUI の完了ページは PrintWindow では黒く写るので、ページの有無は起動ログ（`--updated` の有無）で判断する。
- Pleiad 自身が起動したインストーラーの窓が前面に出るかは、この方法では確かめられない（シェルから起動すると後ろに回る）。

### 完了通知が出ないときの切り分け（Windows）

更新後の完了通知は、対象版のアプリ識別子に対する Windows の通知設定と「応答不可」の自動規則を確認する。試験用の会話で通知センターへの到着とバナー表示を分けて確かめる。
