# Android 版の配布

GitHub Actions の「Android release」を `main` で手動実行し、署名済み APK を GitHub Release に公開する。

同じコミットの Android App Bundle（AAB）も Google Play の内部テストに配る。別のトラックへは Play Console で昇格する。

Android のアプリ ID は `dev.pleiad.android`。`com.procway.pleiad` と `dev.pleiad.app` の旧版は上書きできないので、入れ直して再ペアリングする。旧名の第三者利用を防ぐため、Play の `dev.pleiad.app` は未公開のまま登録を残す。iOS の識別子は変更しない。

## 署名鍵

同じ鍵で署名した APK だけが、入っている版の上から更新できる。**鍵を失うと、既に入っている端末では上書き更新ができなくなる**（アンインストールして入れ直すことになり、端末内のデータは消える）。鍵ファイルの控えは、リポジトリとは別の安全な場所に保管する。**鍵の控えはリポジトリに置かない**（`temporary/` も含む）。

| 種類 | 名前 | 内容 |
|---|---|---|
| Secret | `PLY_ANDROID_KEYSTORE_BASE64` | PKCS12 の keystore を base64 にしたもの |
| Secret | `PLY_ANDROID_KEYSTORE_PASSWORD` | keystore のパスワード |
| Secret | `PLY_ANDROID_KEY_ALIAS` | 鍵の別名 |
| Secret | `PLY_ANDROID_KEY_PASSWORD` | 鍵のパスワード |
| 変数 | `PLEIAD_ANDROID_CERT_SHA256` | 署名証明書の SHA-256（大文字 16 進・コロン無し。比較は大小文字と区切りを正規化する） |

Secret は Repository Secrets ではなく Environment `release`（`main` と `v*` のタグからしか使えない）に置く。この節と下の Play の表の Secret も同じ。どれかが空なら、ワークフローは署名の手順で明確なエラーを出して落ちる。keystore は実行の間だけ `$RUNNER_TEMP` に復元し、成否にかかわらず最後に消す。

Play のアプリ署名鍵は GitHub 配布の APK と共通にし、アップロードには別の鍵を使う。両者の証明書を取り違えない。

| 種類 | 名前 | 内容 |
|---|---|---|
| Secret | `PLY_ANDROID_PLAY_SERVICE_ACCOUNT_JSON` | サービスアカウントの鍵の JSON の全文（下の「サービスアカウント」） |
| Secret・変数 | `PLY_ANDROID_KEYSTORE_*`・`PLY_ANDROID_KEY_*`・`PLEIAD_ANDROID_CERT_SHA256` | APK と同じ署名鍵（上の「署名鍵」）。既定ではこれをアップロード鍵にも使う |
| Secret・変数（任意） | `PLY_ANDROID_UPLOAD_KEYSTORE_BASE64`・`PLY_ANDROID_UPLOAD_KEYSTORE_PASSWORD`・`PLY_ANDROID_UPLOAD_KEY_ALIAS`・`PLY_ANDROID_UPLOAD_KEY_PASSWORD`・`PLEIAD_ANDROID_UPLOAD_CERT_SHA256` | 別のアップロード鍵を Play に登録したときだけ。5 つ全部あればこちらで署名し、APK の鍵の Secrets は使わない。一部だけなら止まる |

## 手元で署名付きビルドを作る

`mobile/android/app/build.gradle` は、`PLEIAD_ANDROID_KEYSTORE`（keystore のパス）を含む次の 4 項目が環境変数にそろっているときだけ release に署名する（PKCS12）。新名・旧名のどちらの指定も無いときは署名なしの `app-release-unsigned.apk` になり、debug ビルドも影響を受けない。GitHub Actions の secrets / vars は `PLY_ANDROID_*` のままだが、ワークフローは Gradle へ渡すときに `PLEIAD_ANDROID_*` へ写す。

```
PLEIAD_ANDROID_KEYSTORE=<keystore のパス>
PLEIAD_ANDROID_KEYSTORE_PASSWORD=…
PLEIAD_ANDROID_KEY_ALIAS=…
PLEIAD_ANDROID_KEY_PASSWORD=…
```

4 項目の一部だけの指定や空文字があるときは、release（`assembleRelease`・`bundleRelease`）のビルドが止まる。debug（`assembleDebug`）には鍵が要らず、環境変数が残っていても止まらない。PR の Android 試験（`android.yml`）は、その実行の中だけで作る使い捨ての鍵で release を署名し、その鍵で署名されたことを確かめる。従来の `PLY_ANDROID_*` 4 項目は、新名が 1 つも無く旧名だけが 4 つそろっているときだけ使える。新旧を混ぜてはいけない（両方の名前があるとビルドが止まる）。

環境変数を付けて `mobile/` で `npm run build:release`（`cap sync android` → `gradlew assembleRelease`）。版を決めるときは `-PpleiadVersionCode=<整数> -PpleiadVersionName=<文字列>` を `gradlew assembleRelease` に付ける（省くと `1` / `mobile/package.json` の `version`）。出力は `mobile/android/app/build/outputs/apk/release/app-release.apk`。JDK 21 と Android SDK（`local.properties` の `sdk.dir`）が要る。

手元で AAB を作るときは `mobile/android` で `./gradlew bundleRelease -PpleiadVersionCode=<整数> -PpleiadVersionName=<文字列>` を使う。署名設定が無ければ無署名になる。

従来の `-PplyVersionCode` と `-PplyVersionName` も使える。番号と名前のそれぞれで、新旧両方を指定すると新しい指定を優先する。

## Google Play

Google Play だけに送るときは「Android Play upload」を `main` で手動実行し、内部テストかクローズドテストを選ぶ。`draft` は下書き、`completed` は即時公開。自動で審査に送れない場合は `changes_not_sent_for_review` を指定し、Play Console から送る。

申請に要る資料の下書きは [play-store/](play-store/) にある（掲載文・前面サービスの申告・コンテンツのレーティング）。プライバシーポリシーはサイトの `site/privacy/`（https://pleiad.dev/privacy/ ）で、アプリのホスト一覧の下からも開ける。

### 配布が途中で止まったとき

- APK の公開前なら設定を直して `main` から「Android release」を再実行する。
- APK だけ公開済みなら、Play Console で受理済みかを先に調べる。未受理なら `main` の対象を確認し「Android Play upload」で内部テストに送る（`track=internal`、公開済みアプリなら `status=completed`）。
- **同じ `versionCode` は二度と上げられない。** 同じコミットでやり直すと Play が拒むので、新しいコミットを `main` に入れてから上げ直す。上げた AAB を別のトラックへ移すときは、Play Console でリリースを昇格させる。

### Play Console でやること（順番）

アカウントの操作は人が行う。鍵の控え・PEPK の出力・サービスアカウントの JSON は、リポジトリ（`temporary/` も含む）に置かない。

1. **開発者アカウントを作る（個人）。** Google アカウントで Play Console に登録し、デベロッパー配布契約に同意して登録料 25 米ドルを払う（18 歳以上）。デベロッパー名・法的な氏名と住所・連絡先のメールと電話番号・デベロッパーのメールを入れる。Google Play に出るのは、法的な氏名・国（住所から）・デベロッパーのメールで、収益化すると住所全体も出る。連絡先の電話番号とメールは出ない。[^start][^info]
2. **本人確認を済ませる。** 政府発行の身分証で本人確認をし、連絡先の電話とメールを確かめる。新しい個人アカウントは、Play Console のモバイルアプリで実機の Android 端末を持っていることも確かめる（済まないとアプリを公開できない）。[^verify]
3. **サイトのプライバシーポリシーを公開する。** `main` に入れると Cloudflare がサイトを出し直す（[site/README.md](../site/README.md)）。https://pleiad.dev/privacy/ が開けることを確かめる。
4. **アプリを作る。** 既定の言語（日本語）・アプリ名「Pleiad」（30 字まで）・アプリ（ゲームではない）・無料・連絡先のメールを入れ、宣言（デベロッパー プログラム ポリシー・米国の輸出法・Play App Signing の利用規約）に同意する。パッケージ名は最初に上げる AAB の `dev.pleiad.android` になり、後から変えられない。[^create]
5. **申告を埋める。** [申告と掲載の資料](play-store/README.md) を使い、審査用のアクセス方法、対象年齢（18 歳以上）、データセーフティを実装・公開方針と照合する。
   - 前面サービス（AAB を上げた後に出る）: [前面サービスと通知の動作](play-store/foreground-service.md)を確認し、申告用の動画を用意する。
6. **ストアの掲載情報を入れる。** 文は [play-store/listing.md](play-store/listing.md)。アイコン（512×512 の PNG。`docs/play-store/icon-512.png`）・フィーチャー グラフィック（1024×500）・スクリーンショット（2 枚以上）が要る。[^listing]
7. **Play App Signing に今の鍵を登録する（最初のリリースを出す前に）。** 新しいアプリは、既定で Google が作る鍵になる。自分の鍵に変えられるのは、オープンテストか製品版にリリースを出す前まで。[^signing]
   1. 鍵が条件を満たすか確かめる: `keytool -list -v -storetype PKCS12 -keystore <keystore>`。自分の鍵は RSA 2048 ビット以上が要る（「2048 ビット RSA 鍵」以上と出ること）。証明書の SHA-256 が変数 `PLEIAD_ANDROID_CERT_SHA256` と同じことも見る。
   2. Play Console の［Google Play による保護］→［Google Play ストアでの配信］→［Play アプリ署名に移動］で［アプリ署名鍵を変更］を押す。
   3. Java キーストアから鍵を書き出して上げる選択肢（英語の画面では「Export and upload a key from Java keystore」）を選び、画面の PEPK と暗号化の公開鍵を落とす。画面に出るコマンド（`java -jar pepk.jar --keystore=<keystore> --alias=<別名> --output=<出力.zip> --include-cert --rsa-aes-encryption --encryption-key-path=<公開鍵>` の形）を、そのまま手元で実行して鍵を暗号化し、出力の ZIP を上げる。
   4. アップロード鍵の公開証明書を登録し、`PLY_ANDROID_UPLOAD_*` の設定をそろえる。紛失時に Play にリセットを依頼できるのはアップロード鍵。アプリ署名鍵は別途保管する。
   5. 登録後、Play アプリ署名のページの「アプリ署名鍵の証明書」の SHA-256 が `PLEIAD_ANDROID_CERT_SHA256` と同じことを確かめる。PEPK の出力の ZIP は消す。
8. **サービスアカウントを作り、Play に招待する。** Play Console の「API アクセス」でプロジェクトをつなぐ手順は要らなくなった。[^api]
   1. Google Cloud Console でプロジェクトを作り、「Google Play Android Developer API」を有効にする。
   2. サービスアカウントを作る（Cloud の役割は付けなくてよい）。鍵（JSON）を作って落とす。
   3. Play Console の「ユーザーと権限」→「新しいユーザーを招待」で、サービスアカウントのメールアドレスを入れ、Pleiad のアプリにテストのトラックへリリースする権限を与える。
   4. GitHub の Environment `release` の Secret `PLY_ANDROID_PLAY_SERVICE_ACCOUNT_JSON` に JSON の全文を入れ（`gh secret set PLY_ANDROID_PLAY_SERVICE_ACCOUNT_JSON --env release < <JSON>`）、手元の JSON を消す。
9. **最初の AAB を上げる。** 「Android Play upload」を `track: internal`・`status: draft` で実行する。Play Console で内部テストのテスター（自分のアカウント）を決めてロールアウトする。内部テストは 100 人まで・アプリの設定が終わっていなくても作れる。[^testing] ここで前面サービスの申告が出るので、5 の申告を済ませる。
10. **鍵が同じことを実機で確かめる。** `dev.pleiad.android` の GitHub の APK が入った端末で、テスターの登録の後に Play から更新し、入れ直し無しで上書きされ、ペアリングしたホストが残ることを見る。
11. **クローズドテストを 14 日続ける。** 既定のクローズドテストのトラックにテスターのリスト（メールアドレスのリストか Google グループ）を付け、配布する国を選び、ワークフローを `track: alpha` で実行するか内部テストのリリースを昇格させて、審査に出す。テスターは参加用のリンクから参加する。**12 人以上が 14 日続けて参加**している必要があり、途中で抜けて入り直した人は数え直しになる。内部テストは数えない。[^test-req][^testing]
12. **製品版を申請する。** ダッシュボードの「製品版へのアクセスを申請」で、クローズドテスト（テスターの集め方・使われた機能・フィードバック）・アプリ（対象の利用者・価値・1 年目のインストール数の見込み）・準備（テストで直したこと）について答える。[^test-req]
13. Google Play 以外で配る APK も同じパッケージ名と署名鍵でデベロッパー確認に登録されているか見る。[^devverify]

[^start]: Google Play Console を使ってみる — https://support.google.com/googleplay/android-developer/answer/6112435
[^info]: Google Play Console デベロッパー アカウントを作成する場合に必要な情報 — https://support.google.com/googleplay/android-developer/answer/13628312
[^verify]: デベロッパーの身元確認情報を認証する — https://support.google.com/googleplay/android-developer/answer/10841920
[^create]: アプリを作成して設定する — https://support.google.com/googleplay/android-developer/answer/9859152
[^listing]: プレビュー用アセットを追加してアプリをアピールする — https://support.google.com/googleplay/android-developer/answer/9866151
[^signing]: Play アプリ署名を使用する — https://support.google.com/googleplay/android-developer/answer/9842756
[^api]: Google Play Developer API のスタートガイド — https://developers.google.com/android-publisher/getting_started 、APK とトラック — https://developers.google.com/android-publisher/tracks
[^testing]: オープンテスト版、クローズド テスト版、内部テスト版をセットアップする — https://support.google.com/googleplay/android-developer/answer/9845334
[^test-req]: 新しい個人用デベロッパー アカウント向けのアプリテスト要件 — https://support.google.com/googleplay/android-developer/answer/14151465
[^devverify]: Android デベロッパーの確認 — https://developer.android.com/developer-verification
