# iOS の殻と TestFlight

iPhone・iPad（iOS / iPadOS 16 以上）向けの Capacitor の殻は `mobile/ios/App/`。ホスト一覧は Android と同じ `mobile/www`、暗号とループバックの中継は `mobile/ios/remote-core/` を使う。通知は Plus の経路の PC だけ APNs で届く（`docs/specs/mobile.md`）。

## モバイルの購入と契約管理

Android と iOS のホスト一覧から開く「Pleiad Plus」では、各ストアでの購入・復元と、購入元ごとの契約管理ができる。

- **Plus へのログイン・ホストの一覧からの Plus の行・ホストの窓**: Android と同じ。Plus のホストは QR 無しで一覧に並び、初回に開いても確認コードやホスト側の承認は要らない。自分の中継で追加したホストと `hostId` ごとに 1 行にまとめ、経路は `HostRoute` の規則（docs/specs/remote-relay.md）
- **ホストの窓の中**: PC が Plus にログインしているとホストの画面に Plus のまとまりが並ぶが、モバイルの殻（`shell: 'mobile'`。`web/remote-shell.mjs` の `inMobileShell()`）の中では購入・支払い・アップグレードへの誘導を出さない（Android でも同じ）
- **アカウントと契約の管理**: アカウントの削除はプロフィールのページから行う。Web で購入済みの契約はアカウントサイトの管理ページを開く。新規購入の入口は各ストアに限る
- **通知**: iOS の通知は Plus の経路の持ち主の PC だけが APNs で届く（自分の中継だけの組とクラウドは対象外）。Android の通知の線（前面サービス）は iOS に無い。通知の拡張（`mobile/ios/App/NotifyService`）が共有の Keychain の通知鍵で開く。Apple 側の準備は `ios-provision.yml`（手動）で整える

Windows で確かめられるのは下の `swift test` と `node tests/run.mjs ios-shell`・`mobile-shell`・`mobile-web`（殻と JS の取り決め・画面の分岐の単体試験）。Xcode の型検査・全体のビルド・実機での見え方は macOS CI と TestFlight の確認に委ねる。

## 登録前にできること

Apple Developer Program の登録も署名も、シミュレーターのビルドには要らない。

```sh
npm ci
cd mobile
npm ci
npm run sync:ios
```

Mac では `.github/workflows/ios-app.yml` と同じ Xcode とシミュレーターでビルドと試験を行う。Windows での確認はリポジトリのルートから次を実行する。

```sh
swift test --package-path mobile/ios/remote-core
node tests/run.mjs ios-shell
node tests/run.mjs mobile-shell
node tests/run.mjs mobile-web
```

`PLEIAD_INTEROP=on` を付けると、Node が無い場合も往復試験を黙って省略しない。起動するとチャットを開く（ホストの追加は Web の設定 › ワークスペース）。シミュレーターでは Plus にログインして接続する。Xcode では `npm run open:ios` から App スキームを開ける。

## TestFlight への配布

GitHub Actions の **iOS TestFlight** を `main` で手動実行する。

- **版を上げるとき**: App Store で公開した版（例 `0.1.0`）には、後からビルドを足せない（Apple が拒む）。審査に出した版が公開されたら、次の変更の前に `mobile/package.json` の `version` を上げる（Android の `versionName` の頭も一緒に変わる）。
- **秘密の扱い**: 証明書・プロファイル・API キーは実行の間だけ一時の Keychain とランナーの一時領域に復元し、成否にかかわらず消す。Keychain の検索リストは終わったら元に戻す（手元の Mac で流しても利用者の設定を残さない）。プロファイルの Bundle ID が `capacitor.config.json` の `appId` と違えば止まる。
- **上がった後**: App Store Connect の処理が終わると TestFlight に出る。暗号の輸出コンプライアンスは Info.plist の `ITSAppUsesNonExemptEncryption` = NO で宣言し、ビルドごとの質問を出さない（暗号は HTTPS と、リモートの Noise の計算に使う iOS の CryptoKit の標準の方式〈AES-GCM・ChaChaPoly・Curve25519・SHA-256〉だけで、独自の暗号は使わない。申告時の前提）。独自の暗号や iOS に無い暗号のライブラリを足すときは、この宣言を見直す。内部テスターのグループに自動で配るかは、TestFlight のグループの設定で決める。

Secrets は Environment `release` に置く。秘密ファイルはリポジトリに置かない。

### App Store の審査

Actions の **iOS App Review**（`.github/workflows/ios-review.yml`）を `main` から手動で起動する。提出時だけ TestFlight のワークフローと同じ順番待ちに入る。`mode=status` は読むだけで、`mobile/package.json` の版の状態・審査の提出・最近のビルド・審査用の連絡先とデモアカウントの有無・ja の「新機能」の有無を出す（パスワードの値は出さない）。`mode=submit` は、処理済みの最新ビルド（`build` を入れたときはその番号）を選び、その版を審査に出す。`whats_new_override` は `submit` のときだけ使う入力で、既定は false。

`submit` は、その版が無ければ手動公開で作り、審査用の連絡先とデモアカウントが欠けていれば前の版から写す。ja（あれば en も）の「新機能」が空なら `whats_new` を入れる。前の公開版から写った文だけなら空とみなすので、そのときも `whats_new` が要る。`whats_new_override` を付けると、ja に既に入っていても `whats_new` の文で上書きする。

審査待ち・審査中の提出を取り下げて出し直すには、`build` と `replace_review=true` を指定する（手元では `--build 番号 --replace-review`）。同じビルドで「新機能」だけを入れ直すときは、`whats_new` と `whats_new_override=true` も付ける。文が同じなら何もせず、違えば文と審査情報を入れられるか確かめてから取り下げ、文を入れて同じビルドで出し直す。審査情報を補えない場合は取り下げる前に止まる。

公開済みの版では止まるので、`mobile/package.json` の `version` を上げてからやり直す。承認済みで公開待ちの版は出し直さず止まる（公開もしない）。手元から同じことをするときは、Environment `release` と同じ名前の環境変数を付けて `node mobile/scripts/asc-review.mjs status --bundle-id dev.pleiad.app`（または `submit`）を実行する。

承認済みで公開待ち（`PENDING_DEVELOPER_RELEASE`）の版に別のビルドを出し直すときは、次の順にする。API では取り下げられない（`reviewSubmissionItems` の `removed` は 404 になる）ので、取り下げだけは画面で行う。

1. App Store Connect でアプリ › 配信 › iOS アプリのその版のページを開き、青い案内の中の「リリースをキャンセル」を押して、確認の「リリースをキャンセルする」を押す。状態が「デベロッパにより却下済み」（`DEVELOPER_REJECTED`）になる。
2. **iOS App Review** を `mode=submit`（出すビルドの `build`、「新機能」を書き換えるなら `whats_new` と `whats_new_override=true`）で流す。ビルドの付け替え・「新機能」の上書き・提出まで進む。

### 配布用の証明書とキーを更新する

1. CSR を作る: `openssl genrsa -out dist.key 2048` と `openssl req -new -key dist.key -out dist.csr -subj "/emailAddress=<メール>/CN=<名前>/C=JP"`。Apple Developer の Certificates で「Apple Distribution」を選んで CSR を上げ、`.cer` を落とす。
2. `.p12` にする: `openssl x509 -inform DER -in dist.cer -out dist.pem` と `openssl pkcs12 -export -legacy -inkey dist.key -in dist.pem -out dist.p12`（macOS の `security import` が読める形にするため `-legacy`）。
3. Profiles で「App Store Connect」を選び、App ID `dev.pleiad.app` と 1 の証明書でプロファイルを作って落とす。
4. App Store Connect の「ユーザとアクセス」→「統合」→「チームキー」で App Manager のキーを作る（`.p8` は一度しか落とせない）。[API キーの管理](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/)
5. `.github/workflows/ios-testflight.yml` に記載の名前で Environment `release` に登録し、手元の一時ファイルを消す。

`mobile/scripts/ios-testflight.sh` は実際に TestFlight へ送信する。ビルドだけを確かめるときは実行しない。手元から送る場合も前回より大きいビルド番号を使う。

## iPad の TestFlight 確認

App Store Connect で処理が終わった後、内部テスターのグループにビルドを追加する。招待先の iPad に TestFlight を入れ、招待を受けて Pleiad をインストールする。外部テスターへ配る場合はベータ版の審査も必要になる。[内部テスターを招待](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)

- 起動してチャットが開くこと（PC が無ければクラウドホストを起こして待つこと）、初回に出る 6 桁のコードをホストで承認することを確かめる。ログインしていない・ホストが無いときの表示も見る。
- 会話の表示・送信、添付の選択と保存、可視化の別窓、外部リンク、縦横の回転・キーボード・Split View を試す。
- 背面・画面ロック・Wi-Fi の切替後に戻り、接続と最後の会話が復帰するか見る。再起動、一旦チャットを離れた後の起動、端末の失効、ホスト削除も試す。
- WKWebView のループバックで `isSecureContext`・`crypto.randomUUID()`・Cookie・WebSocket が動くか確認する（[docs/specs/mobile.md](specs/mobile.md)）。端末移行後は Keychain の鍵が移らず、再ペアリングすることを確かめる。

Windows では UIKit・WebKit・AVFoundation・Security の型検査と署名を実行できない。Swift の核と JS の試験が通っても、アプリ全体のビルド・Keychain の試験は macOS CI、カメラ・中断復帰・配布は実機で初めて確かめられる。
