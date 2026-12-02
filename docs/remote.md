# リモート対応

作成 2026-09-23（issue #10、親 #17）。PC やクラウドで動くホストの Pleiad に、デスクトップ版・モバイル版・ブラウザーから接続する。方式の理由は [ADR 0013](adr/0013-remote-via-relay-with-noise.md) と [ADR 0369](adr/0369-browser-remote-with-noise.md)。

## 1. 目的と範囲

### やること

- デスクトップ版・モバイル版から、ホストの Pleiad を**ホストの画面と同じように**使う（会話・承認・設定・MCP・アカウントまで）
- ブラウザーでは、Pleiad Plus の殻からホストの画面を開き、暗号化したチャネルで画面を読む。個人のワークスペースと、組織のクラウドホストのオーナー・管理者は、デスクトップ版・モバイル版のリモートと同じ命令（設定を含む）を使える。それ以外は、そのワークスペースの会話とファイルの送受信だけを扱う（§3.4.1、§8.7）
- 通信は自前の中継サーバー（Docker で動かす）を通す。ホストも端末も外向きに接続するので、ポート開放も VPN も要らない
- **中継は中身を読めない。** 端末とホストの間で暗号化する。鍵は QR のペアリングか Pleiad Plus の受け入れで確かめる
- ホストの既存サーバーは今のまま `127.0.0.1:7420` で待ち受ける。外に出る口は増やさない
- リモートの窓は、ローカルの窓と一目で見分けられる
- 離れていても、返事が要るとき・失敗したとき・終わったときにスマホ（Android）へ通知する。同じ中継の通知の線で、中身はホストが端末ごとの鍵で暗号化する（§5.6・§11-5、[ADR 0086](adr/0086-notifications-through-relay.md)）

### やらないこと

- webhook の中継。`/hooks` 以下は接続口の防火壁が通さない。外部からの POST は利用者のトンネルを使う（[webhook の仕様](channels.md#webhook)）。

- 端末ごとの権限（閲覧だけ・設定変更不可など）。当面は**全権限**（トークン保持者 = ホストの利用者、という今の信頼モデルのまま）。画面の権限は全権限のままで、端末の AI からの委譲を受けるかだけは端末ごとに決める（既定オフ。§4.5）
- ブラウザーでの音声通話、実行できる HTML のプレビュー、端末の AI からの委譲。ブラウザーの対応範囲は §8.7 を参照
- 複数の利用者で 1 台の中継を共有すること。中継は 1 人の持ち物（§5.4）。開発者が運営し、アカウントで分けて共有する「公式の中継」は [ADR 0263](adr/0263-accounts-and-hosted-relay.md)（提案）で別に足す。自分の中継はこのまま
- P2P（WebRTC）、Tailscale・Cloudflare Tunnel（決定済み。第三者のアカウントや TLS 終端を挟まない）
- FCM・APNs などの第三者のプッシュ通知（§11-5）、iOS への通知、リモートからのホストのアプリ更新、リモートからのログイン操作（§7.3）、モバイルからのフォルダー送信

## 2. 全体構成

```
 端末（デスクトップ版 / モバイル版）                 中継                               ホスト PC
┌──────────────────────────────┐                ┌──────────────────┐          ┌──────────────────────────────────────┐
│ 窓 / WebView                  │                │ HTTPS 逆プロキシ │          │ Pleiad（デスクトップ版 or npm start）   │
│  http://127.0.0.1:<p>/?token= │                │        │         │          │                                      │
│        │ HTTP + WS（平文・     │                │  relay/server.mjs│          │  ホストの接続口 core/remote/connector  │
│        ▼  ループバック）       │   wss://       │  ・照合だけ       │  wss://  │   │ 復号 → HTTP/WS を組み立て直す       │
│ 端末内プロキシ ───────────────┼──暗号文────────▶│  ・右から左へ流す │◀─暗号文──┼───┤ トークンを差し込む                  │
│  ・ストリームを多重化          │ (Noise IK の    │  ・中身は読めない │ (外向き) │   ▼                                  │
│  ・Noise で暗号化              │  transport)    └──────────────────┘          │  既存サーバー 127.0.0.1:7420（変更なし）│
│ 資格情報: 端末の静的鍵,        │                                              │   ・/ws  ・web/ ・/local-file ...     │
│  中継用トークン（安全な保管庫） │                                              │   ・/mcp/*（内部用。接続口が通さない）  │
└──────────────────────────────┘                                              └──────────────────────────────────────┘
```

- 端末の画面は**端末内プロキシ（`127.0.0.1`）から読む**。プロキシが HTTP と WebSocket を 1 本の暗号化チャネルに載せ、ホストの接続口がホストの `127.0.0.1` へ組み立て直す。
  画面はホストが配るので、UI とサーバーの版ずれが起きない。ループバックなので `ws://` 固定（`web/client.mjs:3140`）も secure context 限定の API（`crypto.randomUUID()`、`web/client.mjs:3123`）もそのまま動く（WKWebView は §8.3 で確認）
- 既存サーバーから見ると、リモートの端末は「ループバックから来たもう 1 つのタブ」。複数タブ・複数端末の同時接続は既に設計に入っている（全イベント配信・途中参加のスナップショット・承認の全端末同期・送信の冪等化）。流れの出来事は、各端末が開いている会話の分だけ届く（[ADR 0024](adr/0024-watch-open-session-stream.md)）
- 中継は「どのホスト ID にどの端末がつないでよいか」をハッシュで照合し、通ったら 2 本の WebSocket をつなぐだけ
- ブラウザーでは、殻の通信 Worker と、ホスト専用のオリジンにある Service Worker が、端末内プロキシに相当する。殻が開いたタブごとに `MessagePort` を渡す（§8.7）

### 2.1 置き場所

| 部品 | 場所 | 言語 |
|---|---|---|
| 中継 | `relay/`（独立した `package.json`、依存は `ws` だけ。`Dockerfile`） | Node |
| 暗号・フレーム・チャネル | Noise は `core/remote/noise.mjs` と `web/remote/noise.mjs`。ストリームの多重化と流量の制御は共通の `web/remote/frames.mjs`、`web/remote/channel.mjs`（Node の入口は `core/remote/`） | Node / JS |
| ブラウザーの殻と埋め込み画面をつなぐ部品 | `web/remote/browser-shell.mjs`、`browser-worker.mjs`、`browser-loader.mjs`、`browser-service-worker.mjs`、`browser-view.mjs` | JS（ビルド不要） |
| ホストの接続口・ペアリング・端末一覧 | `core/remote/connector.mjs`、`core/remote/devices.mjs`。サーバーのプロセス内で動く（`npm start` のホストでも使える） | Node |
| 端末の AI からの委譲（§4.5） | ホスト: `core/remote/agent-port.mjs`（`/agent` の口・許可・上限・中継する承認）。端末: `core/remote/agent-link.mjs`（main がホストへ張る線）、`desktop/remote-agent-bridge.cjs`（main とローカルのサーバーの橋）、`core/remote-delegation.mjs`（ローカルのサーバーの側。`ply_delegate` の `host`・タスクの追跡・中継の承認） | Node |
| 端末の資格情報・ペアリング・端末内プロキシ | `core/remote/device.mjs`（置き場・ペアリング・ホストごとのプロキシの管理）、`core/remote/device-link.mjs`（中継への線・張り直し・状態）、`core/remote/device-proxy.mjs`（127.0.0.1 の HTTP と /ws）。デスクトップの main から `import()`、試験からも使う | Node |
| リモートの窓・ほかの PC へ | `desktop/remote-windows.cjs`（窓・IPC・印。main プロセス）、`desktop/remote-preload.cjs`（リモートの窓の preload）、`desktop/preload.cjs` の `plyDesktop.hosts`（主の窓の 設定 › リモート › ほかの PC へ が使う口）、`desktop/window-trust.cjs`（窓ごとのオリジンの表）、`desktop/i18n.cjs`（本体の文言）。画面の印は `web/remote-badge.mjs` | Node |
| 手元のフォルダーを送る（§8.1） | `core/folder-uploads.mjs`（`upload*` コマンドの中身・置き場・パスの検査）、`web/folder-upload.mjs`（送る流れとドロップの問い）、`web/attach-menu.mjs`（添付のボタンのメニュー） | Node / JS |
| モバイルの殻 | `mobile/`（Capacitor 8。独立した `package.json`）。Android: `mobile/android/remote-core/`（端末側の Kotlin 移植。純粋な JVM で Gradle の試験）、`mobile/android/app/`（殻・ホストの窓・Keystore）、`mobile/www/`（同梱のホスト一覧）、`mobile/scripts/fake-host.mjs`（試験用の中継 + fake のホスト）。iOS: `mobile/ios/remote-core/`（端末側の Swift 移植。Swift Package で `swift test`。§8.3）。iOS の殻は `mobile/ios/App/`（SPM・Keychain・AVFoundation・WKWebView。[ios.md](ios.md)）。Android の配布は [android-releases.md](android-releases.md) | Kotlin / Swift / JS |
| 離れた端末への通知（§5.6・§11-5） | ホスト: `core/notify/`（`policy.mjs` 判定・`notifier.mjs` 送る・`crypto.mjs` 暗号・`presence.mjs` 見ている会話・`settings.mjs` この PC の設定）。Android: `mobile/android/remote-core/` の `Notify*.kt`（線・復号・束ね方・鍵の登録）と `mobile/android/app/` の `NotifyService`・`NotifyPresenter`・`NotifyControl`。試験の例は `tests/remote/notify-vectors.json` | Node / Kotlin |
| 試験ベクトル | `tests/remote/vectors.json`（Noise の公式ベクトル + フレームの例。Node・Kotlin・Swift が同じものを読む） | — |

## 3. 暗号とペアリング

### 3.1 鍵と識別子

| もの | 持ち主 | 保存 | 用途 |
|---|---|---|---|
| ホストの静的鍵（X25519） | ホスト | `<data>/remote/secrets.json` の `hostKey`（`core/secret-store.mjs`。デスクトップは safeStorage、`npm start` は 0600）。公開鍵は秘密鍵から導く | Noise の静的鍵。端末が QR で公開鍵を覚えて照合する |
| `hostId` | 公開 | — | `base32(SHA-256(ホストの公開鍵))` の先頭 26 字。中継での宛先 |
| 端末の静的鍵（X25519） | 端末 | Electron は safeStorage、iOS は Keychain（`AfterFirstUnlockThisDeviceOnly`）、Android は Keystore で包む | Noise の静的鍵。ホストの端末一覧に公開鍵を登録 |
| `deviceId` | ホストが発行 | ホストの `devices.json`・端末の保管庫 | 端末一覧と中継での識別 |
| 中継用トークン（256bit） | ホストが発行し端末へ | 端末の保管庫。ホストと中継は **SHA-256 だけ** | 中継が「この端末はこのホストにつないでよい」を照合する |
| 中継の登録用の秘密 `RELAY_ENROLL_SECRET` | 中継の持ち主 | 中継の環境変数・ホストの設定（secret-store） | ホストが中継に登録できる者を限る（開いた中継にしない） |
| ペアリングの秘密（256bit） | ホストが生成 | QR の中だけ。5 分・1 回で失効 | Noise の psk と、中継で使う入場券を別々に導く |

### 3.2 ハンドシェイク

**Noise の既存パターンをそのまま実装する**（自作の組み立てはしない）。

- 通常の接続: `Noise_IK_25519_AESGCM_SHA256`。端末はホストの公開鍵を知っている（IK の前提）。ホストは届いた端末の静的公開鍵が端末一覧にあり、取り消されていないことを確かめる
- ペアリング: `Noise_IKpsk2_25519_AESGCM_SHA256`。psk = `HKDF(ペアリングの秘密, "pleiad pair psk")`。QR を読んだ端末だけが通る
- prologue: `"pleiad-remote/1" || hostId`。別のホスト・別の版への付け替えを防ぐ
- メッセージ 1 は再送（リプレイ）されうるが、中身は版と端末名だけで、データはメッセージ 2 以降のホストの一時鍵の上でしか流れないので、再送しても何も得られない。確立後の通信は一時鍵どうしで前方秘匿
- 鍵を回すのは接続ごと（再接続 = 新しいハンドシェイク）。1 本の接続で 2^32 通を超えたら切って張り直す（実質起きない）

**Node の標準 `crypto` だけで組める。新しい依存は足さない。**
X25519 は `generateKeyPairSync('x25519')` と `diffieHellman()`（生の 32 バイトは PKCS#8 / SPKI の DER の決まった前置きを付けて出し入れ）、AEAD は `createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })`、HASH と HKDF は `createHash('sha256')`・`createHmac('sha256')`（Noise の HKDF は HMAC で書く定義どおり）。nonce は Noise の定めどおり 4 バイトの 0 + 64bit **大端**の通番（AESGCM の定義。ChaChaPoly の小端と取り違えない）。
AEAD は AES-256-GCM にする（2026-09-23 に ChaChaPoly から変更）。Electron の Node は BoringSSL で `chacha20-poly1305` が無く（electron 44 で `Unknown cipher`）、デスクトップ版の端末（main）もホスト（utilityProcess。`ELECTRON_RUN_AS_NODE` でも同じ BoringSSL）もつなげなかったため。`aes-256-gcm` は Node（OpenSSL）と Electron（BoringSSL）の両方にあり、iOS の CryptoKit（`AES.GCM`・`Curve25519.KeyAgreement`・`HKDF`）と Android の `javax.crypto`（`AES/GCM/NoPadding`）にも揃うので、3 実装が同じ組を使える。タグは 16 バイト、1 通の大きさの上限も変わらない。`tests/unit/remote-noise.mjs` が `crypto.getCiphers()` に入っていることを確かめる。実装は公式の試験ベクトル（cacophony の IK / IKpsk2 の AESGCM）で確かめる。

細部（実装 `core/remote/noise.mjs` で決めたこと。3 実装が揃える。例は `tests/remote/vectors.json` の `pleiad`）:

- psk と入場券の `HKDF(秘密, 札)` は RFC 5869 の HKDF-SHA256（salt は空、info は札の UTF-8、長さ 32）。Noise の内側の HKDF とは別物
- `hostId` の base32 は RFC 4648 の字母を小文字で、埋めなし
- 確認コード = `HMAC-SHA256(key = ハンドシェイクのハッシュ h, "pleiad pair code")` の先頭 4 バイト（BE）を 10^6 で割った余りを 0 埋め 6 桁。表示は 3 桁ずつ区切る
- 2^32 通の上限は送り・受けの nonce ごと。達したら暗号化・復号が例外になり、呼び側はチャネルを閉じて張り直す

### 3.3 ペアリングの流れ

1. ホスト: 設定 › リモート › この PC へ で「ほかの端末からの操作を許可する」を入れ、＋ の流れの「つなぎ方」で中継の URL と登録用の秘密を入れる（入れてあれば飛ばす）。接続口が中継へつながる
2. ホスト: 「端末を追加」→ ペアリングの秘密を作り、中継に入場券のハッシュ `SHA-256(HKDF(秘密, "pleiad pair ticket"))` を 5 分・1 回の約束で登録 → QR を表示（残り時間の表示。期限が来たら作り直せる）
   QR の中身: `pleiad://pair?v=1&r=<中継の URL>&h=<hostId>&k=<ホストの公開鍵 base64url>&s=<ペアリングの秘密>&n=<ホスト名>`。
   QR の下に同じ文字列の「コードをコピー」（デスクトップ版どうしは貼り付けで足す）
3. 端末: QR を読む（モバイルはカメラ、デスクトップ版は貼り付け）。静的鍵が無ければ作る → 入場券で中継へつなぎ、IKpsk2 でハンドシェイク。最初のメッセージに端末名・種類（デスクトップ / iPhone / Android）・アプリの版
4. ホスト: **承認のダイアログ**「『Pixel 9』をこのホストに追加しますか？ 確認コード 482 193」。確認コードは両側でハンドシェイクのハッシュから導いた 6 桁で、端末の画面にも同じものを出す。QR が写真や画面共有で漏れても、承認する人が自分の端末の数字と見比べて止められる
5. 承認したら、ホストが `deviceId` と中継用トークンを発行し、端末一覧（`<data>/remote/devices.json`: `{ id, name, platform, publicKey, createdAt, lastSeenAt }`）に加え、中継にトークンのハッシュを登録し、チャネルの中で端末へ渡す。入場券は消す
6. 端末は `{ hostId, ホストの公開鍵, 中継の URL, deviceId, 中継用トークン, ホスト名 }` を保管庫に置き、ホスト一覧に出す

細部（実装 `core/remote/connector.mjs`・`pairing.mjs` で決めたこと）:

- IKpsk2 の psk はメッセージ 2 の最後で混ぜるので、ホストはメッセージ 1 だけでは QR を読んだ端末か分からない。端末はメッセージ 2 のあと transport で `{ type: 'pair' }` を 1 通送り、ホストはそれを復号できたときに初めて承認待ちを出す
- 結果はホストから transport の 1 通で返す: `{ type: 'approved', deviceId, token, hostName }` か `{ type: 'denied' | 'expired' }`。そのあとホストが 1000 で閉じる。transport の平文はどれも UTF-8 の JSON
- 通常の接続（IK）のメッセージ 1 の payload は JSON `{ proto: 1, name?, app? }`、メッセージ 2 は空。そのあと §4 のチャネル（最初は HELLO）
- ペアリングの入場券は、ペアリングの接続が来た時点でホストも捨てる（成否によらず 1 回きり）。承認待ちは 5 分で `expired`、端末が切れたら `cancelled`
- ホストが中継名乗りの `deviceId` の公開鍵とハンドシェイクで証明された鍵を比べ、違う・一覧に無い・ハンドシェイクの失敗はデータ用の接続を 4401 で閉じる（中継がそのまま端末へ渡す）。取り消しでは GOAWAY `revoked` のあと 4401
- `deviceId` は `d` + 12 バイトの base64url、中継用トークンは 32 バイトの base64url。`devices.json` には `tokenHash` も置く（`sync` に要る）
- 中継の URL は `https://`（`wss://`）だけ。`http://` はループバックの中継だけ（試験用。登録用の秘密を平文で流さない）
- 設定が空のときは環境変数 `AGENT_HOST_RELAY_URL`・`AGENT_HOST_RELAY_SECRET` を代わりに使う（有効にするのは設定だけ）
- **審査の招待（審査モードのホストだけ。[ADR 0172](adr/0172-play-review-access.md)、[play-store/review-host.md](play-store/review-host.md)）。** Play の審査員に渡す、期限つき（既定 90 日・最長 180 日）で何度でも使えるコード。ペアリングの秘密を `core/review-invite.mjs create` が secret-store に 1 つだけ置き、入場券は同じ秘密から導いて、使うたびと 4 分ごとに中継へ置き直す（中継の「5 分・1 回」の約束と中継のコードは変えない）。確認コードの突き合わせと持ち主の承認は省き、自動で通す。上限は生きている端末 8 台・自動で通すのは 1 時間に 4 台で、超えたら `denied` で閉じる（承認待ちを残さない）。入った端末は `devices.json` の `invite` に招待の id を持ち、招待の取り消し・作り直し・期限切れで、その端末がすべて取り消される。審査モードでは通常の「端末を追加」は使えない。Noise_IKpsk2 とホストの公開鍵の照合はそのまま

**取り消し**: ホストの端末一覧で「取り消す」→ 鍵を取り消した鍵の一覧（`<data>/remote/revoked.json`）に書き、一覧から消し、中継からトークンのハッシュを消し、その端末のチャネルを即座に切る。中継が古い情報のままでも、ホストがハンドシェイクで静的鍵を弾く（二重）。取り消した鍵は、どの中継から来ても、受け入れも通常の接続も通さない。同じ鍵の記録も一緒に取り消す（その端末が許可した端末もたどるが、今は許可が PC の画面だけなので、ここで外れる端末は無い）。取り消しは端末の画面からもできる（取り消した機器を `by` に残す）。「一覧から消す」は表示だけを外す（[ADR 0248](adr/0248-device-approval-and-revocation.md)）。
端末一覧は名前・種類・追加した日・最後に使った時刻・今つながっているかを出す。ホスト自身の窓は一覧に出さない（ローカルは今のままの一時トークン）。

### 3.4 同じアカウントの端末の受け入れ（Pleiad Plus）

公式の中継（Pleiad Plus）では QR の代わりに、アカウントで中継を通り、PC の画面の承認の窓で許可する（[ADR 0248](adr/0248-device-approval-and-revocation.md)。前の [ADR 0240](adr/0240-plus-same-account-admission.md) を置き換えた）。端末は自分の鍵で api から券（docs/plus.md「券」。[ADR 0249](adr/0249-plus-tickets.md)）を取り、`/v1/device` に `X-Pleiad-Host`・`X-Pleiad-Ticket`（中継の券）だけでつなぎ、Noise_IK のメッセージ 1 に `{ proto, name, platform, app, plus: { ticket } }`（受け入れの券）を入れる。ホストは券を自分で確かめ（署名・期限・`hostId` が自分・`devicePub` が相手の静的鍵・uid が今のアカウント・一度きり）、合わなければ窓を出さずに断る。券の無い前の版の api の間は `X-Pleiad-Account`（ID トークン）と `plus: { idToken }` を使い、ホストは ID トークンの uid を確かめる。

- 端末はメッセージ 2 のあと transport で 1 通送る。`{ type: 'admit' }` は裏でのつなぎ直し、`{ type: 'pair' }` は人がホストを選んだつなぎ
- 許可済みの鍵（`approvedBy` を持つ記録の鍵。QR で足した端末の鍵も含む）なら、どちらでも窓を出さずに `{ type: 'approved', deviceId, token, hostName }` を返す（同じ deviceId でトークンを出し直す）
- 許可していない鍵は、`admit` なら `{ type: 'denied', reason: 'approval' }`（窓を出さない）。`pair` なら台数・回数を確かめてから `{ type: 'waiting' }` を返し、QR と同じ承認の窓に同じ確認コードで出す（§3.3 の 4.）。許可で `approved`（`approvedBy: 'host'`）、拒否で `{ type: 'denied', reason: 'rejected' }`、5 分で `expired`
- 断りの `reason`: `account`（ほかのアカウント・確かめに落ちた券）・`update_required`（券を出す api なのに ID トークンだけで申し込んだ。端末は更新を促す）・`revoked`（取り消した鍵）・`rejected`（拒否してから 1 時間・続けて断ったアカウントの申し込みを止めている間）・`approval`（許可していない鍵の裏のつなぎ直し）・`devices`・`unavailable`・`rate`
- 同じアカウントからの申し込みをこの PC で 1 時間に 3 回拒否したら、そのアカウントの許可していない鍵の `pair` を 1 時間、窓を出さずに `rejected` で断る（待っている窓も閉じる。許可済みの鍵は通る）。記録は `<data>/remote/plus-requests.json`。止めている間は PC の画面の「Pleiad Plus」のまとまりに警告の一行と「再開する」（`remotePlusRequestsResume`、ホストだけの操作）を出す
- 承認を待っている間は、PC の通知の一覧（あなた待ち）・OS の通知・許可済みのスマホへの通知（ボタン無し。ロック画面は題だけ）で知らせる。許可は PC の画面だけ
- 前の版で確認コードなしに入った `via: 'plus'` の記録（`approvedBy` が無い）は「もう一度の許可が要る端末」。通常の接続も `admit` も通さず、`pair` で同じ記録のまま窓に出る（`again`）
- 登録は `devices.json` の `via: 'plus'`・`plusUid`・`approvedBy`・`approvedAt`。細部は docs/plus.md
- 端末の鍵の順: Plus の記録の鍵 → 同じホストの QR の記録の鍵 → 端末の鍵。`pair` で `revoked` と断られたら新しい鍵で申し込み直す。その新しい鍵は許可されるまで手元に残し（デスクトップは秘密の `host-plus-pending:<hostId>`、Android は `plusPending:<hostId>`）、拒否のあとにもう一度選んでも同じ鍵で申し込む。PC は拒否した鍵を 1 時間 `rejected` で断るので、端末は待たずに「ホストで断られました」を出し、PC に窓は出ない（2026-10-22。前は選ぶたびに鍵を作り直し、拒否の 1 時間をすり抜けて窓を出し直させていた）。残した鍵が許可されたあと保存する前に取り消されていたら、別の新しい鍵で 1 度だけ始め直す

端末の画面（中継越し）からの接続は、ホストだけの操作（リモートの設定・ペアリングの開始と答え・Plus のつなぎ直し・Plus のログインとログアウト・止めた申し込みの再開）を `host_only` で断る（`core/ops/policy.mjs` の `HOST_ONLY_COMMANDS`）。操作の一覧の口（`invoke { op }`）で来る Plus の同期のスイッチ・やり直し・登録し直し（`plus.syncSetEnabled`・`plus.syncReset`・`plus.hostReregister`）は、操作の `hostScreenOnly` で `HOST_SCREEN_ONLY` を返す。

#### 3.4.1 ブラウザーの券と受け入れ

ブラウザーは、端末の X25519 公開鍵を使って中継用の券とホスト受け入れ用の券を一組で得る。どちらも有効期間は 60 秒で、一回限り。殻は既存の [ADR 0249](adr/0249-plus-tickets.md) と同じ端末の鍵の所持証明を使う。チャレンジに `publicKey` を渡し、応答の `challengeId`・`nonce`・`serverPublicKey` を受け取る。通信 Worker が `proof` を作り、殻は `challengeId` と `proof` を送って `{ relay, admission, expiresAt }` を得る。

| 券の用途 | 署名される欄 |
|---|---|
| 中継 | `iss: "pleiad-tickets"`、`aud: "relay"`、`role: "device"`、`uid`、`hostId`、`sub`（端末の公開鍵から導く識別子）、`lim`、`iat`、`exp`、`jti`、`deviceKind: "browser"`、`origin` |
| ホスト受け入れ | `iss: "pleiad-tickets"`、`aud: "pleiad-host"`、`uid`、`hostId`、`devicePub`（端末の X25519 公開鍵をパディングなしの base64url にしたもの）、`iat`、`exp`、`jti`、`deviceKind: "browser"`、`origin`、`tenantId`、`workspaceKind`（`personal` か `organization`）。クラウドのホストには `cloudGeneration` を加え、組織のクラウドホストにはその組織での利用者の役割 `workspaceRole`（`owner`・`admin`・`member`）も加える |

1. 通信 Worker は公式の中継の `/v1/device` に WebSocket でつなぐ。`Sec-WebSocket-Protocol` に `pleiad-browser-v1` と中継券をこの順で提示する。中継はブラウザーが送った `Origin` を正確なオリジンの許可リストと券の `origin` に照合し、通ったら `pleiad-browser-v1` だけを返す。ホストへの接続は `admit: true` の経路に回す。
2. 通信 Worker はホスト鍵を固定した Noise IK のメッセージ 1 に `{ name, platform: "browser", plus: { ticket: admission, origin } }` を載せる。ホストは署名・用途・期限・一回限りの `jti`・ホスト ID・相手の Noise 静的鍵・現在のアカウント・`deviceKind` を確かめる。`origin` はメッセージの値とホストが許可した殻のオリジンの両方に一致する必要がある。ホストは検証した端末種別とオリジンを接続に固定する。
3. 端末がメッセージ 2 の後に `{ type: "pair" }` を送ると、未登録の鍵は PC の承認待ちになる。ホストは暗号化して `waiting` を返し、両側は同じ Noise ハンドシェイクのハッシュから同じ 6 桁の番号を求める。PC の「設定 › リモート」で番号を見比べて承認する。許可済みのブラウザー鍵は、`pair` と裏での再接続を示す `admit` のどちらでも承認を繰り返さずに通る。
4. 承認すると、ホストは暗号化して `{ type: "approved", deviceId, hostName }` を返す。続けて同じ接続でチャネルの `HELLO` を交換する。ブラウザーは切断後、保存済みの鍵で新しい券を二枚得てつなぎ直す。「設定 › リモート」の端末一覧から取り消すと使用中の接続が閉じ、以後は同じ鍵に有効な新しい券があっても `revoked` で断る。

ホストが許可する殻のオリジンの既定は `https://app.pleiad.dev`。起動時の `PLEIAD_REMOTE_BROWSER_ORIGIN` で正確なオリジンを一つ指定できる。HTTPS を使い、ローカル検証用のループバックだけ HTTP も受け付ける。

### 3.5 中継が知ること・知らないこと

| 知る | 知らない |
|---|---|
| `hostId`・`deviceId`、中継用トークンと入場券の**ハッシュ** | 会話・ファイル・設定・コマンドなど中身すべて |
| 接続元の IP、時刻、接続の長さ、送った量と大きさの傾向 | ホストの UI トークン（接続口の外に出ない。§4.2） |
| どの端末がいつどのホストにつないだか | ペアリングの秘密・psk（QR の中だけ。入場券とは別の HKDF の札で導く） |

中継が乗っ取られても、中身を読むことも、ホストや端末になりすますこともできない（両側が静的鍵を照合する）。できるのは止めることと、上の付随情報を見ることだけ。

## 4. チャネルとフレーム

### 4.1 フレーム

1 つの暗号化チャネルに、HTTP の要求と WebSocket を**ストリーム**として重ねる。WebSocket の 1 メッセージ（バイナリ）= Noise の 1 通 = 1 フレーム。
Noise の 1 通は 65535 バイトまでなので、平文は 65519 バイトまで。データは 60 KiB ごとに分ける。

```
平文のフレーム:  type (u8) | stream (u32, BE) | payload
stream 0 はチャネル自体。端末が開くストリームは奇数、ホストが開くもの（今は無い）は偶数
```

| type | 名前 | 向き | payload |
|---|---|---|---|
| 0x01 | HELLO | 両方 | JSON `{ proto: 1, app, shell: 'desktop'\|'mobile' }` / `{ proto: 1, app, hostName }`。`proto` が合わなければ GOAWAY |
| 0x02 / 0x03 | PING / PONG | 両方 | 8 バイト。20 秒ごと。3 回返らなければ切る |
| 0x04 | GOAWAY | 両方 | JSON `{ code, reason }`（取り消された・版が合わない・ホストが終了） |
| 0x10 | HTTP_REQ | 端末→ | JSON `{ method, path, headers }` |
| 0x11 | HTTP_RES | →端末 | JSON `{ status, headers }` |
| 0x12 | DATA | 両方 | 本文の断片 |
| 0x13 | END | 両方 | その向きの終わり（半閉じ） |
| 0x14 | RESET | 両方 | u16 の理由。ストリームを捨てる |
| 0x20 | WS_OPEN | 端末→ | JSON `{ path, protocols }` |
| 0x21 / 0x22 | WS_ACCEPT / WS_REJECT | →端末 | 空 / u16 の HTTP 状態 |
| 0x23 | WS_MSG | 両方 | u8 の印（bit0 文字、bit1 最後の断片）+ 断片。大きいメッセージ（`loadSession` の数 MB など）は分けて送り、受け側が組み立ててから渡す |
| 0x24 | WS_CLOSE | 両方 | u16 の close code + 理由 |
| 0x30 | WINDOW | 両方 | u32 の増分。stream 0 はチャネル全体 |

細部（実装 `core/remote/frames.mjs`・`channel.mjs` で決めたこと）:

- 最初のフレームは HELLO でなければならない。形の誤り（知らない型・HELLO / PING / PONG / GOAWAY が stream 0 以外・それ以外が stream 0・開いていないストリーム・番号の逆行・窓超え・増分 0・ストリームの種類に合わないフレーム）は GOAWAY `protocol` で閉じる。復号の失敗は何も送らずに閉じる
- GOAWAY の `code` は文字列（`protocol`・`version`・`revoked`・`shutdown` など）。GOAWAY は送っても受けてもチャネルの終わりで、処理中のストリームは捨てる
- RESET の理由: 0 取り消し、1 決まり違反、2 受け付けない（同時ストリームの上限・受ける者が居ない）、3 防火壁が通さない（§4.2）、4 受け側の失敗、5 窓超え、6 チャネルが閉じた（ローカルだけ）、7 組み立てた WebSocket のメッセージが上限（64 MiB）を超えた
- WebSocket のストリームは両方が WS_CLOSE を送れば終わる（受けた側が自分の WS_CLOSE を返す）。WS_REJECT は両方向の終わり
- 捨てたストリームに行き違いで届いた DATA / WS_MSG は読み捨て、チャネルの窓だけ返す

### 4.2 ホストの接続口が通すもの（ここが防火壁）

接続口は復号したストリームを `127.0.0.1:<PORT>` への HTTP / WebSocket に組み立て直す。そのとき:

- **`/mcp/` で始まるパスと `/api/ops` は通さない**（`/mcp/agents` `core/agent-bridge.mjs:3`、`/mcp/context` `core/context-bridge.mjs:8`、`/mcp/control`。エージェント CLI 用の内部口と、CLI 用の操作の一覧の口 `/api/ops`。ADR 0083）。RESET で返す
- HTTP は **GET・HEAD** と、認証済みのペアリング端末からの `/workspace-data/<operation>` への JSON POST を通す。ページ API はホストの Plus ログインと選択中のワークスペースを使う。ブラウザーの券でつないだ PC の窓では、ページを Plus の土台で開く。WebSocket は `/ws` だけ
- 端末から来た `Cookie`・`Authorization`・`?token=`・`Host`・`Origin`・hop-by-hop のヘッダーを捨て、**ホストの UI トークンを接続口が付ける**（HTTP は Cookie、`/ws` は `?token=`）。接続口はサーバーと同じプロセスにいるので `TOKEN` と実際のポートを知っている
- 応答の `Set-Cookie`（`agent_host_token`。`core/server.mjs` の静的配信）を捨てる。**ホストの UI トークンは端末に届かない**
- **WebSocket の `/agent` は接続口が自分で受ける**（ローカルのサーバーへは転送しない。§4.5）。`forward.mjs` は `/agent` を通さない（RESET 3）ので、同じパスがホストのローカルのサーバーに届くことは無い。端末の AI からの依頼は、この口の上の決まった種類の便りだけ
- Pleiad のページは本体の `/_pleiad/` へ、隔離の資源は決めた隔離のリスナーへ転送する。転送先・パス・応答量を両端で検査する（§8.5）

実装（`core/remote/forward.mjs`）では、端末のヘッダーは決まったものだけを通す（`accept`・`accept-language`・`accept-encoding`・`cache-control`・`pragma`・`if-none-match`・`if-modified-since`・`if-range`・`range`・`user-agent`）。パスは WHATWG の URL で読み直し、`/mcp` の判定は小文字にしたものと復号したものの両方で行い、判定した形のまま送る。通さないもの（`/mcp`・`/api/ops`・GET/HEAD 以外・`/ws` 以外の WebSocket）はどれも RESET 3。

将来、端末ごとの記録や権限を持たせるときは、接続口が `X-Pleiad-Device` を付ける余地がある（今は付けない）。

### 4.3 流量の制御と背圧

- HTTP/2 と同じ考えのクレジット方式。ストリームの初期窓 256 KiB、チャネル全体 1 MiB。DATA と WS_MSG の payload の分だけ減らし、窓が 0 のストリームは待つ。制御フレームは数えない
- **受け手は初期窓から自分の窓を広げる**（[ADR 0179](adr/0179-remote-throughput-and-list-size.md)）。HELLO の直後にチャネルへ 3 MiB、ストリームを開いた直後（端末は HTTP_REQ / WS_OPEN を送った直後、ホストは受け付けた直後）にそのストリームへ 768 KiB の WINDOW を送り、ストリーム 1 MiB・チャネル 4 MiB にする。ホスト・Node の端末（`core/remote/channel.mjs` の `RECV_STREAM_WINDOW`・`RECV_CHANNEL_WINDOW`）・Kotlin・Swift で同じ。ストリーム 1 MiB は往復 300 ms・20 Mbps の帯域と遅延の積（約 0.75 MB）を 1 本で満たす大きさで、それより広げると大きい返事の後ろに並ぶ小さい返事の待ち（窓 ÷ 帯域）が延びる
- 受け側は**下流に渡し終えてから** WINDOW を返す。HTTP はローカルのソケットへの `write()` が true を返したとき（または `drain`）、WebSocket は `ws.bufferedAmount` が 64 KiB を下回ったとき
- 送り側は中継への WebSocket の `bufferedAmount` が 4 MiB を超えたら全ストリームを止める
- これで中継に溜まるのは向きごとに最大でチャネルの窓（4 MiB）程度に抑えられる。中継はさらに相手側の `bufferedAmount` が上限（8 MiB）を超えた接続を切る
- 同時ストリームは 64 まで（ブラウザーは 1 オリジンに HTTP/1.1 を 6 本までしか張らないので、実際はそれより少ない）
- 窓の初期値は取り決めの定数で、交渉しない（HELLO にも載せない）。広げるのはふつうの WINDOW の足し増しなので、古い版の相手（広げない・広げた窓を知らない）とも、そのまま通る（古い相手は足し増しを受けて多めに送るだけ。古い相手が広げなければ初期窓のまま送る）。中継はフレームの中身を見ないので、中継の版も問わない。WS_MSG は印の 1 バイトも数える
- WS_MSG の途中の断片は、組み立ての入れ物に入れた時点で窓を返す（メッセージが窓より大きいと詰まるため）。下流を待って返すのは最後の断片の分
- `bufferedAmount` で止めるのはストリームのフレーム（HTTP_RES・END なども順序を保つため一緒に止まる）。チャネルの制御フレーム（PING・WINDOW・GOAWAY）は止めない

今のサーバーは `ws.bufferedAmount` を見ずに送る（`sendTo()` `core/server.mjs:586`）が、相手はループバックの接続口なので速く読み出され、背圧は接続口のところで効く。

WS は 1 本のストリームなので、大きいメッセージの後ろに並んだ小さいメッセージは、大きい方を送り終えるまで待つ。チャネルはストリームごとに 1 フレームずつ順に送る（`_pump`）ので、別のストリームなら交互に流れる。そこで、画面が `bulk: true` を添えたコマンドの返事が 64 KiB 以上で、つなぎ先がこの PC でないときは、サーバーが本文を `/bulk/<id>` に置き、WS には置き場の URL だけを返す（`core/bulk-replies.mjs`。GET だけ・1 回きり・60 秒・合計 64 MiB まで・`accept-encoding` に gzip があれば gzip）。画面はそれを HTTP（別のストリーム）で取る。使っているのは会話の一覧（`listSessions`。最初の 1 回の全部。2 回目からは前に受けた写しからの差分で小さい）。WS のメッセージの順序は変えない。WS の圧縮（permessage-deflate）は、接続口が WS をメッセージに組み立て直して渡すので中継の線では効かず、使わない（ADR 0179 の決定 3）。

### 4.4 再接続

- **ストリームは持ち越さない。** チャネルが切れたら、端末内プロキシは処理中の HTTP に 502 を返し、ローカルの WebSocket を 1006 で閉じる
- 画面は既に 1.5 秒ごとに再接続し（`web/client.mjs` の `connect`）、`ready` のあと一覧と開いている会話を読み直し、送信は `messageId` と受領控えで二重にならない。**再開の仕組みはアプリの層に既にあるので、トンネルに作らない**
- デスクトップ版の端末は、main プロセスが利用できるホストごとに暗号化された通信路（`DeviceLink`）を 1 本持つ。窓を閉じても通信路は残る。端末内プロキシの HTTP・`/ws` と、委譲用の `/agent` は、その上にそれぞれストリームを開く
- デスクトップ版の通信路は、接続に失敗すると 0.5 秒から 30 秒まで倍々で待つ（±25% の揺らぎ。10 秒つながり続けたら初めから）。ホストが中継にいない間（`host-offline`）と Plus の一時停止中（`paused`）は、窓を閉じている間の上限を 5 分にする。ホストが Plus のアカウントから外された場合（`removed`）は、窓の有無にかかわらず 5 分にする。窓を開くときと「再試行」は待ちを飛ばせる。端末の権限が取り消された場合（4401・GOAWAY `revoked`）は自動で張り直さない
- 張り直しを待っている間の要求は待たせずに断る（画面の読み込みは §7.4 の案内、ほかの HTTP と `/ws` は 502）。つないでいる最中に来た要求は結果を最大 10 秒待つ
- ホストの接続口は中継への制御用の接続を常に張り、切れたら 1 秒から 60 秒まで倍々で張り直し、つながるたびに端末一覧（ハッシュ）を送り直す（§5.2）
- 中継は両側に 30 秒ごとに WebSocket の ping を送り、返らない接続を捨てる（NAT の半開きの検出。前段の無通信切断も防ぐ）

### 4.5 端末の AI からの委譲の口（`/agent`）

端末のデスクトップ版の会話の AI が、ホストの Pleiad に仕事を任せるための口（提案。画面のモックは承認済み（2026-10-06）、[ADR 0146](adr/0146-remote-agent-delegation.md)、issue #57）。使う道具は既存の `ply_delegate`（任意の `host`）と `ply_task_*` で、新しい MCP は足さない（docs/agent-delegation.md「リモートのホストへ任せる」）。

```
端末の会話の AI ── ply_delegate { host } ──▶ 端末のローカルのサーバー ──parentPort──▶ main ──┐
                                                                                         │ /agent（WebSocket のストリーム。Noise の中）
ホストの接続口（agent-port.mjs）◀──────────────── 中継 ◀───────────────────────────────────┘
   │ 委譲の台帳（agent_tasks）・子の会話・承認の中継 ※ ホストのサーバーのプロセスの中
   ▼
ホストの子の会話（ホストの AI が、ホストの PC で作業する）
```

管理下のクラウドホストから利用者の PC へ任せるときも、既存の `ply_delegate { host, backend }` と `/agent` を使う。実行先の PC がバックエンドの登録、委譲の受け入れ、承認モードを判定する。ペアリング済みの PC が見つからない、同名の候補が複数ある、オフライン、委譲を受けられない、指定のバックエンドが無効、の各場合は理由を依頼元へ返す。

クラウド側では、ランナーが利用者に対応するペアリング情報を持つリモート端末を用意し、`AGENT_HOST_KIND=cloud` と Node.js のプロセス間通信を付けて `core/server.mjs` を起動する。ランナーは `core/remote/agent-service.mjs` の `createRemoteAgentService({ getDevice, post })` に端末を渡し、子からの `remote-agent` メッセージを `handle` へ、`post` の応答と通知を子へ送る。接続先の一覧が変わったら `refresh()` を呼び、再接続時は `resync()` で一覧と接続状態を送り直せる。

- **口**: ストリームの WS_OPEN の path が `/agent`（`checkPath` で読み直した結果）のものを、接続口が自分で受ける。`forwardStream`（ローカルのサーバーへの組み立て直し）は通さない。口の上は JSON の文字のメッセージ 1 通 = 1 つの便りで、1 通は 256 KiB まで。形の違う便り・知らない種類は捨てる（ストリームは閉じない）。端末が自分で名乗った `deviceId` は信じず、ハンドシェイクで確かめた端末（`device.id`）を使う。
- **主体**: agent・`via: 'remote'`・`deviceId`。会話には束縛されない。依頼元は `requester = { sessionId, title, mode }`（端末の会話の ID・題・承認モードの位置）で、ホストのタスクの親は `remote:<deviceId>:<sessionId>` の仮の ID。画面の human の権限は渡さない。
- **端末 → ホストの便り**（`t` で見分ける）:

  | `t` | 内容 |
  |---|---|
  | `req` | `{ id, op, args, requester }`。`op` は `delegate`・`status`・`wait`・`send`・`cancel`・`list` の 6 つだけ（`ply_delegate`・`ply_task_*` と同じ入力）。`delegate` には `confirm`（計画の鍵）を添えて確定できる |
  | `answer` | `{ id, receipt, allow, message?, answers?, annotations?, response? }`。**人の答え**（質問のカードの選んだ項目は `answers`）。端末の画面の `resolvePermission` からだけ作られる（下の「承認」） |
  | `view` | `{ id, taskId, cursor? }`。**人の読み出し**（バックグラウンドの詳細が、任せた子の会話の経過を読む）。端末の画面の `delegation.hostView` からだけ作られ、端末の AI の道具には無い（下の「経過の読み出し」） |
  | `sync` | `{ taskIds }`。つなぎ直したとき、持っているタスク（動いているもの・追えなくなっていたもの）の今の状態を求める。ホストの台帳に無い ID は `synced` の `unknown` で返る |
  | `ping` | 生きているかの確かめ |

- **ホスト → 端末の便り**: `ready`（`{ allowed, hostName, view, features, limits }`。`view` はこのホストが経過の読み出しを知っているか。`features` は口の版を上げずに名乗る機能の印（`instructionAnchor` は読み出しが追加指示の受付位置（anchor・`taskInstruction` の印の行）を運ぶ、`instructionSteer` は send が走っているターンへ即座に渡す。古いホストは付けず、端末は無いものをできない扱いにし、子の作業詳細に「ホストの Pleiad が古い」旨の 1 行を出す）。口を受けた直後と、許可が変わったとき `allowed`）・`res`（`req` への答え。`{ id, ok, result | code, error }`）・`task`（そのタスクの今の状態。状態が変わるたびに、依頼元の端末へ。便りの項目と写しの行の対応は `core/remote/agent-protocol.mjs` の `REMOTE_TASK_FIELDS` が正本で、追加の指示の変化番号 `instructionRevision` と待機件数 `pendingMessages` も運ぶ。`send` の答えには受け付けた指示の記録（表示契約の形。`web/task-instructions.mjs` の `INSTRUCTION_FIELDS`）を `instruction` として添え、端末は次の読み出しを待たずに指示の行を出せる。完了したら結果の最初の 16,000 字も。新しいホストは実行中に限り `telemetry: { version: 1, lastActivityAt, lastOutputAt, activeCommands, lockWaiting, background }` も載せ、活動の変化を最大 30 秒ごとにまとめる。古い端末はこの項目を無視する）・`relays`（今待っている中継する承認・質問の全部。`ready` の直後と `sync` の答え）・`relay`（新しい中継する承認・質問。`kind` は `tool`・`question`・`hostOnly`）・`relayUpdate`（開いている中継の中身の差し替え。`{ id, chromeWait }`。ホストの子の Chrome の待ち（`chromeWait` の印つきの `relay`）の状態が変わったとき。端末は同じ id のカードの中身を替え、新しいカードは作らない。知らない端末は無視する。つなぎ直しの `relays` の再送も、開いているカードは更新するだけ。[ADR 0204](adr/0204-chrome-wait-card-one-per-conversation.md)）・`relayEnd`（決着。`by` はどこで答えたか: `host`・`device`・`abort`。端末は `abort` を「取り下げ」として、カードを消す。Chrome の待ちのカードは `abort` も「待つのをやめた」の 1 行に縮める）・`answered`（`answer` の受領。`ok`・`code`）・`viewed`（`view` の答え。`{ id, ok, result | code, error }`）・`synced`（`sync` の答えの終わり。`{ unknown }`）・`pong`。
- **許可**: ホストの「ほかの端末からの操作を許可する」（`settings.json` の `enabled`）がオンなら、一覧にあるデスクトップ版の端末の依頼を受ける（[ADR 0239](adr/0239-remote-single-permission.md)。2026-10-21 に端末ごとの `agentDelegation` をやめた。前の版が書いた値は読まない）。スマホ版の端末の `req` は `NOT_ALLOWED` で断る（`ready.allowed` は `false`）。WS コマンド `setRemoteDeviceAgent { id, stopAll? }`（human-only）は「すべて止める」だけで、前の版の画面が送る `enabled` は何も変えない。1 台だけ止めたいときは、その端末を取り消す。受付を切る・取り消す・「すべて止める」は、つながっている口を閉じ（切るのと取り消し）、受け付けて子を作る前の依頼を今打ち切る（子を作ってしまう前に許可を再確認する）。取り消しと「すべて止める」は、任された子と**その子孫（ホストの中で子が作った孫まで）**をすべて止め、子の会話は「止めた」印を付けて、あとから届く孫の完了通知で新しいターンを始めない。
- **上限**: 端末ごとに動いているタスクは 8 件まで（任された子の子孫も数える。確かめる前に枠を予約するので、同時に投げても超えない。終わったタスクを起こし直す `send` も 1 枠。`TOO_MANY_TASKS`）、`delegate`・`send` は 1 分に 20 件まで（`RATE_LIMITED`）。委譲の鎖の深さと、任された会話（とその子孫）からの `host` の指定に、上限・禁止は無い（手元の委譲と同じ。2026-10-09 に外した。ホストどうしが互いに任せ合う鎖も、この端末ごとの上限の内側で続けられる）。端末 1 台の口は 4 本・保留の依頼は 64 件まで。
- **承認**: 子（と、その子孫）の承認・質問（AskUserQuestion）は、手元の中継と同じく依頼元へも出す。ホストは `relay`（承認の ID・受領証・見出し・入力。質問は `kind: question` と質問の中身。「常に許可」は無し）を端末へ流し、ホストの画面にも子の会話のカードが出る。先に答えた方で決着し、`relayEnd` で端末のカードを畳む。端末の人の答えは、端末の画面の WS の `resolvePermission` → ローカルのサーバー → main → `answer` の 1 本の道だけで運ぶ。ホストは `answer` を、(1) その端末へ中継した今待っている承認の ID、(2) 中継したときの受領証の一致、(3) 1 回だけ、のすべてを満たすときだけ受け、ほかは捨てて記録する（記録は human・`via: remote-device`・`deviceId`）。端末の AI が呼べる道具（MCP・CLI・`ply_task_*`）から `answer` は作れない。設定の変更の承認（受領証つきで、ターンを止めない承認）は端末から答えられないので、`kind: hostOnly` の「ホストの画面で答えてください」の知らせとして流し（端末のカードには答えるボタンが無く、`ply_task_status` の戻りにも `hostOnlyApproval` で書く。口からの `answer` は `NOT_ANSWERABLE`）、ホストの画面で答えると `relayEnd` で畳む。
- **経過の読み出し**（承認済み（2026-10-07）。バックグラウンドの詳細を手元の委譲と同じ筋で見せる）: 端末の画面の詳細 → 操作 `delegation.hostView`（画面（人）だけ。MCP・CLI には出さない）→ ローカルのサーバー → main の橋（`remote-agent` の `view`）→ `/agent` の `view` → ホストの `viewed`。`answer` と同じく、端末の AI が呼べる道具からは作れない（`AGENT_OPS` に入れない）。
  - **見せる範囲**: ホストは端末と許可（スマホ版なら `NOT_ALLOWED`）を確かめ、**この端末が任せた子とその子孫**（仮の親 `remote:<deviceId>:…` の木）のタスクだけを読む。ほかは `NOT_FOUND`（別の端末が任せた子・ホストの普通の会話・知らない ID）。読むだけで、書く・止める・答える道は足さない（止める・答えるは今の道）。ホストの利用者がその子の会話に書いた発言も筋に出る（同じ持ち主の信頼の内側。ADR 0013）。
  - **答えの形**（`result`）: `task`（`task` の便りと同じ形）・`sessionId`（ホストでの子の会話）・`messages`（末尾の発言。履歴と、走っているターンの出来事を畳んだ仮の発言を 1 つの並びにしたもの）・`from`（返した最初の発言の位置）・`total`（発言の総数）・`full`（端末が持っている分を捨てて置き換えるか）・`instructions`（AI が `ply_task_send` で送った追加の指示。本文 1,000 字・20 件まで）・`descendants`（子孫の要約 `{ taskId, parentTaskId, sessionId, title, status, rawStatus, backend, model, effort, createdAt, updatedAt, error }`。依頼文・結果は載せない。ただし題の無い子孫は、依頼文の最初の行（80 字）を題にする。走っているもの・新しいものを優先して 40 件まで）・`descendantsOmitted`（省いた子孫の件数。画面は「古い N 件は一覧に出していません」）・`userCount`（利用者の発言の総数。省いた分も数える。差し込み中の追加の指示を、筋に入ったかで見分けるため）・`waiting`。`task` は読んだタスク自身の、子孫の要約と同じ形（結果・作業場所・依頼元は運ばない。画面は孫の行の状態を替えるのに使う）。
  - **運ぶ前に絞る**（`core/remote/agent-view.mjs`）: 初回は末尾 40 発言（古い分は `from` で端末に知らせ、画面は「古い N 件のやり取りは省いています」と出す）。発言の本文は 16 KB・考えた内容は 4 KB・ツールの入力の文字列とツールの出力は 1 つ 2 KB（切ったら `truncated`）・画像と添付は枠（名前と種類）だけ・data URI は運ばない。発言 1 件は 48 KB まで（超えたら、本文 4 KB・入力と出力は 1 つ 256 字・ツールは 20 個まで、と一段絞り、それでも超えたら枠だけ（本文の頭とツールの名前）にして `viewOmitted` を付ける）。答え全体（`task`・追加の指示・子孫の要約を含む）は口の上限 256 KiB から 16 KiB の余白を引いた大きさまでで、収まらなければ発言を古い方から省く。秘密らしい名前の欄（`token`・`password` など）は、端末の画面へ返す前の伏せ字と同じ伏せ方（`maskOutput`）をしてから運ぶ（端末は伏せた後の発言で続きの位置の署名を作るので、ホストも同じ形で照合する）。
  - **更新**: 端末は詳細を開いている間だけ、今の読み直し（`refreshDetail`。2.5〜4 秒）に乗せて読む。続きは `cursor = { from, check }`（持っている末尾の 3 発言を取り直す位置と、その 1 つ前の発言の署名）。合えば `from` からの続きだけ、合わない・古すぎるときは末尾から（`full`）。閉じる・別の項目へ移ると止まり、終わったタスクは 1 回読んで止まる。ホストは購読を持たない。
  - **記録**: 子の会話の変更の記録へ、端末ごと・タスクごとの最初の 1 回だけ「読んだ」を残す（`by: human`・`via: remote-device`・`byDevice`。会話の中身も読んだ回数も残さない。口は記録へ運んだ発言の件数だけを渡し、中身は渡さない）。断った読み出しはコンソールに出すだけ。
  - **古いホスト**: 読み出しを知らないホストは `view` を捨てる（`default: return`）ので、端末は `ready` の `view` で先に分かり、読み出しの代わりに端末の台帳にある分（依頼と、便りで写した結果の 1 つの発言）を同じ筋で出して「読めなかった」の 1 行を添える。
  - **オフライン**: 線が使えなくなった時刻（`remoteHosts[hostId].since`）までの分を持ったまま、読み出しは待たずに `offline` を返す。つながり直したら続きを足す。まだ一度も読めていない詳細（端末の再起動の後など）は、端末の台帳にある分を同じ筋で出し、走っているタスクは末尾にオフラインの活動の行（衛星と「つながり直すと追いつきます」）を付ける。
  - **孫の行**: 読み出しの子孫の要約で一覧に出した孫の行は、根か孫の詳細を読んだときに替わる（孫の詳細の答えの `task` で、その行も置き換える）。詳細を閉じると読み出しは止まるので、走っている印のまま 20 秒より長く読めていない孫の行は古いとして「動いている」に数えず、弧の代わりに衛星と「HH:MM の時点 · 開くと読み直します」を出す。根の詳細は、根が終わっていても孫が走っている間は読み直す。
- **端末の通信路**: main プロセスが持つホストごとの 1 本を、窓と `/agent` が共有する（§4.4）。経路は `core/remote/device.mjs` の `pickHostRecord` が決める。両方の資格が使えるときは自分の中継（`own`）を先に選ぶ。Plus 経由は「Plus を使う」がオンの間だけ選べる。
- **委譲に使えるか**: 会話サーバーの `remoteHosts` は、共有の通信路の上に開いた `/agent` の準備状態とホストの許可を、main プロセスから受け取った写し。ホストの許可は [ADR 0239](adr/0239-remote-single-permission.md) の 1 つ。通信路がつながっていても、古いホストが `/agent` に未対応の場合は委譲できない（`HOST_NOT_ALLOWED`）。通信路が生きていて口だけが閉じた場合は、1 秒から 15 秒まで倍々で口を開き直す（取り消し・未対応を除く）。
- **切れたとき**: 端末の main は口を張り直す。オフラインのホストへの `ply_delegate` は即座に失敗する。走っているタスクはホストで続き、つながり直すと端末は `sync` で状態と完了に追いつく（ホストが知らない ID・許可が切れていた行も、ここで決着する。許可切れで終わらせた行は、ホストの状態に戻せる）。オフライン中の `ply_task_cancel`・会話の中断は「止める予定」として残し、つながり直したら送る（ホストの `running` の便りで止めた状態を戻さない）。ホストがオフラインの間、端末の中継のカードは答えを送れない（ボタンを止めて理由の 1 行を出す）。ホストを消したときは、動いていた写しを理由つきで終わらせる。つながり直したときホストが `relays` を送り直し、端末はそれに合わせてカードを足し・畳む。
- **落ちたままのとき**: ホストが 10 分（`AGENT_HOST_OFFLINE_MINUTES`）以上オフラインのままで、終わっていない子があれば、端末は依頼元の会話へ 1 通知らせる（ホストと依頼元の組ごと。続けば 60 分あけてもう 1 回だけ）。更新の引き継ぎの間（口が無い間）は数えない。知らせたホストがつながり直したら、`sync` の答えが揃ってから、まだ走っている・終わった・ホストに記録が無い、を 1 通で知らせる（[ADR 0171](adr/0171-remote-delegation-notices.md)）。ホストの PC の再起動で子の会話が無くなった行は、つながり直した後に `interrupted` として届き、完了通知になる。
- **端末のアプリの更新（無停止の更新。AGENT_HOST_HANDOVER=on）**: 線は main のもので、main が居ない間は無い。ローカルのサーバーは、口が切れたらホストを全部オフライン扱いにして依頼を待たせず失敗にする（上の「切れたとき」と同じ）。main が戻る・サーバーが新しい版に替わる（線は張ったまま）と、main の橋がホストの一覧と、つながっている線の `ready` を送り直し、サーバーが `sync` で追いつく（[zero-downtime-update/design.md](zero-downtime-update/design.md) §7.2）
- ホストの UI トークン・中継の秘密は、この口でも渡さない。

## 5. 中継サーバー（#12）

### 5.1 口

| 口 | 認証 | 内容 |
|---|---|---|
| `GET /healthz` | なし | `200 ok`。前段の health check |
| `WS /v1/host` | `Authorization: Bearer <RELAY_ENROLL_SECRET>`、`X-Pleiad-Host: <hostId>` | ホストの制御用の接続。JSON の制御メッセージだけ（中身は通らない） |
| `WS /v1/host/accept?conn=<id>` | 同上 | 端末 1 本ごとにホストが張るデータ用の接続。中継が端末の接続とつなぐ |
| `WS /v1/device` | `Authorization: Bearer <中継用トークン>`、`X-Pleiad-Host`、`X-Pleiad-Device`。ペアリングは `X-Pleiad-Pairing: <入場券>` | 端末の接続。照合が通れば、ホストが accept を張るまで最大 10 秒待つ |
| `WS /v1/device/notify` | `/v1/device` と同じ（ペアリングは無い） | 端末の通知の線（§5.6）。ホストが暗号化した通知を流すだけ |

端末もホストもアプリ内のネイティブの WebSocket（Node の `ws`・URLSession・OkHttp）なので、ヘッダーで認証できる（URL に秘密を載せない）。

制御メッセージ: ホスト→中継 `sync { devices: [{ id, tokenHash }] }`・`allow`・`revoke { id }`・`pairing { ticketHash, ttlMs }`・`notify { deviceId, blob, ttlMs }`（§5.6）、中継→ホスト `incoming { conn, deviceId | pairing: true }`・`closed { conn }`。

細部（実装 `relay/server.mjs` で決めたこと）:

- 制御メッセージは文字の WebSocket メッセージ 1 通に JSON 1 つ、種類は `type`（例 `{ "type": "sync", "devices": [...] }`）。形が違えば 4400 で閉じ、知らない `type` は無視する
- `allow { id, tokenHash }` は 1 台を足す（同じ `id` ならトークンの差し替え。古いトークンの接続は切る）。`pairing` の入場券はホストごとに 1 枚で、新しいものが置き換える。`pairing { ticketHash: null }` で取り下げ。`ttlMs` が無ければ `RELAY_PAIRING_TTL_MS`
- 中継用トークンと入場券は、ヘッダーでは 32 バイトの base64url（パディングなし 43 字）。`tokenHash`・`ticketHash` は生の 32 バイトの SHA-256 の 16 進（小文字 64 字）。`hostId` は大文字小文字を区別しない
- `sync`・`revoke` で表から消えた端末、トークンが変わった端末の、つながり中の接続は 4401 で切る。ペアリングの接続は切らない（その中でトークンを渡すため）
- 制御用の接続が切れたら照合の表を捨て、accept 待ちの接続は 4404 で閉じる。つながり中のデータ用の接続はそのまま流す（張り直しの `sync` に無い端末はそこで切れる）。制御用の接続をつないでから最初の `sync` までは、端末に 4404 を返す（空の表で正しい端末を 4401 にしない）
- accept の前に端末が送った分は溜めて、accept が来たら順に渡す（溜める量も `RELAY_MAX_BUFFER_BYTES` まで）
- 片側が閉じたら、もう片側も同じ close code で閉じる（1000 と 3000–4999 以外は 1001）。ホストには `closed { conn }` を送る

| close code | 意味 |
|---|---|
| 4400 | ヘッダー・制御メッセージの形が違う |
| 4401 | 登録用の秘密・トークン・入場券が合わない、取り消された |
| 4404 | ホストが居ない（`sync` 前を含む）、accept の `conn` が無い・別のホストのもの |
| 4408 | accept が 10 秒来ない |
| 4409 | 同じ `hostId` の新しい制御用の接続に置き換わった |
| 4413 | 相手側に溜まる量が上限を超えた |
| 4429 | 数の上限、ペアリングの試行の上限、admit の頻度の上限（§5.7） |
| 1009 | `RELAY_MAX_FRAME_BYTES` を超えるメッセージ |
| 1013 | 認可の差し込みの判定が例外・時間切れ・形が違う（§5.7）。端末は少し待って張り直す |

### 5.2 状態を持たない

中継はディスクに何も書かない。照合の表（`hostId → { devices: tokenHash[], pairing }`）はメモリだけで、ホストが接続のたびに `sync` で送り直す。
中継を再起動しても、ホストが張り直した時点で元に戻る。ボリュームもデータベースも要らない。同じ `hostId` で 2 本目の制御接続が来たら古い方を閉じる（登録用の秘密を持つ者だけができる）。

### 5.3 踏み台にされないための制限

- **行き先は固定。** 中継がつなぐのは「端末 ⇄ その端末を登録したホスト」だけで、任意の宛先へは出られない。開いたプロキシにはなりようがない
- ホストの登録は `RELAY_ENROLL_SECRET` を持つ者だけ。端末はホストが登録したトークンのハッシュに一致するものだけ
- 大きさ: `maxPayload` 66,000 バイト（Noise の 1 通 + 余白）。これを超える WebSocket メッセージは即切断
- 数: ホスト数・ホストあたりの端末数・ホストあたり / 端末あたりの同時接続数に上限（§5.5）
- 時間: 認証済みでも accept が 10 秒来なければ切る。ping に 2 回応えなければ切る
- 認証の失敗は IP ごとに数え（HTTPS の逆プロキシの後ろなので `X-Forwarded-For` の先頭を使う）、1 分に 10 回で 10 分止める（止めている間はどの口も Upgrade せずに HTTP 429。`/healthz` は止めない）。入場券は 1 回使えば消え、ペアリングの試行はホストごとに 1 分 5 回まで（入場券が合っていても 6 回目は 4429）
- ホストあたりの端末数を超えた `sync`・`allow` の分は登録しない（ログに残す。その端末は 4401）
- ログは接続の付随情報（`hostId` の先頭 8 字・`deviceId`・量・長さ・閉じた理由）だけ。中身は記録しようがない

### 5.4 置き方

`relay/Dockerfile`:

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs ./
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.mjs"]
```

中継は HTTP で待ち受けるので、HTTPS を終端し WebSocket の Upgrade を通す逆プロキシ（Caddy・Traefik・nginx など）の後ろに置く。前段の `X-Forwarded-For` を信じるときだけ `RELAY_TRUST_PROXY=1`。永続ストレージは要らない。台数は 1（状態をメモリに持つ。落ちてもホストが張り直す）。

| 環境変数 | 既定 | 意味 |
|---|---|---|
| `PORT` | `8080` | 待ち受け。HTTPS の逆プロキシからだけ届く |
| `RELAY_ENROLL_SECRET` | （必須。無いか 32 字未満なら起動しない） | ホストの登録用の秘密。32 バイト以上の乱数 |
| `RELAY_TRUST_PROXY` | `1` | `X-Forwarded-For` を信じる（前段の後ろで動かすため） |
| `RELAY_MAX_HOSTS` | `8` | 同時に登録できるホスト数 |
| `RELAY_MAX_DEVICES` | `16` | ホストあたりの端末数 |
| `RELAY_MAX_CONNS_PER_HOST` / `_PER_DEVICE` | `32` / `4` | 同時接続数 |
| `RELAY_MAX_FRAME_BYTES` | `66000` | WebSocket の 1 メッセージの上限 |
| `RELAY_MAX_BUFFER_BYTES` | `8388608` | 相手側に溜まってよい量。超えたら切る |
| `RELAY_PAIRING_TTL_MS` | `300000` | 入場券の寿命の上限（ホストの指定はこれで頭打ち） |
| `RELAY_LOG` | `info` | `debug` でも中身は出ない |

中継は 1 人（ホストの持ち主）の持ち物として動かす。登録用の秘密を他人と共有すると、その人のホストも同じ中継に載る（中身は読めないが、帯域と上限を分け合う）。多くの利用者が共有する公式の中継（アカウントで認可し、`hostId` の鍵の所有を確かめる）は [ADR 0263](adr/0263-accounts-and-hosted-relay.md)（提案）。

### 5.5 試験

`tests/unit/relay.mjs`（`npm test` から回す。LLM は使わない）: 登録用の秘密なし・違うトークン・取り消し済みでつながらない、入場券の 1 回きり・失効、ホストが居ないときの閉じ方（4404）、上限を超えるメッセージで切れる、背圧の上限で切れる、ホストの張り直しと `sync` で照合が戻る、2 本目の制御接続で古い方が閉じる、通知の線（溜めて渡す・`ack` で消す・寿命・取り消しで切れる）。暗号は中継の外なので、試験はバイト列が変わらずに届くことだけを見る。
`tests/unit/relay-authz.mjs`: 認可の差し込み（§5.7）の判定・admit・タグ・出来事・`RELAY_AUTHZ_MODULE`。

### 5.6 通知の線（2026-10-03）

離れた端末への通知（§11-5、[ADR 0086](adr/0086-notifications-through-relay.md)）を運ぶ。中継は deviceId 宛てに暗号文を流すだけで、中身（種類・会話名）は読めない。

- ホストは制御用の接続で `notify { deviceId, blob, ttlMs }` を送る。`blob` は base64url の暗号文で、平文が固定長なので大きさは常に同じ（§11-5）。形が違う・`blob` が 2048 字を超える・登録の無い端末宛ては捨てる（制御用の接続は切らない）。ホストあたり 1 分 120 件まで
- 端末は `WS /v1/device/notify` を張る（認証は `/v1/device` と同じヘッダー。ホストが居ない・`sync` 前は 4404、トークンが合わない・取り消しは 4401）。同じ端末の 2 本目は古い方を 4409 で閉じる。中継は届いた通知を `{ type: "notify", i, blob }` で流し、端末は `{ type: "ack", i }` を返す
- 端末が居ない間は、暗号文のままメモリに溜める（端末あたり 16 件。寿命は `ttlMs` で、最大 15 分・無ければ 5 分）。端末がつながったら寿命の内の分を順に渡し、`ack` で消す。線が半開きで落ちたときは次の線で送り直す（端末は通し番号で重複を捨てる）。ディスクには書かない
- 線は電池のために軽くする: 中継の ping は 5 分ごと（会話の線は 30 秒）、端末は OkHttp の ping を 4 分ごと。切れたら端末は 5 秒から 5 分まで延ばしながら張り直す
- `sync`・`revoke` で表から消えた端末の線は 4401 で切り、溜めた分も捨てる
- 互換: 古い中継には `/v1/device/notify` が無い（404）。端末は張り直しを延ばしながら続け、会話の線には影響しない。古い中継は知らない制御メッセージ `notify` を無視する

### 5.7 認可の差し込み（authz）

自分の中継に独自の認可（アカウントでの照合など）を足したい人のための口。`createRelay({ ...opts, authz })` に渡す。どの欄も任意。差し込みが無ければ、§5.1 の照合だけを行い、動きはまったく同じ。

```js
const authz = {
  // /v1/host と /v1/host/accept。登録用の秘密の照合の代わりに呼ぶ
  async host(ctx) { return { ok: true, tags: ['example:a'] }; },
  // /v1/device と /v1/device/notify。今のトークンの照合の「前」に呼ぶ（両方通って初めてつながる）
  async device(ctx) { return { ok: true, tags: [], admit: false }; },
  // 中継の出来事。返り値は待たない
  event(e) {},
  // 待ち受けを始めた後に一度だけ呼ばれる。中継を操作する手を渡す
  attach(handle) {},
  // relay.close() の中で呼ぶ（待つ）
  async close() {},
};
```

- `ctx` = `{ route, hostId, deviceId, pairing, enrollOk, headers, ip }`
  - `route` は 4 つの口のどれか。`hostId` は `X-Pleiad-Host` を直したもの（形が違えば、差し込みを呼ぶ前に 4400 `host id` で閉じる）
  - `deviceId` は `X-Pleiad-Device` の値（無ければ `null`）。`pairing` は `X-Pleiad-Pairing` のヘッダーがあるか
  - `enrollOk` は `Authorization: Bearer` が登録用の秘密と合うか（中継が計算して渡す。差し込みに秘密そのものは渡さない）
  - `headers` は小文字のヘッダーの写し（凍結）。`ip` は `clientIp` と同じ（`RELAY_TRUST_PROXY` に従う）
- 判定の返り値:
  - 通す: `{ ok: true, tags?: string[], admit?: boolean }`
  - 断る: `{ ok: false, code: 4400 | 4401 | 4404 | 4429, reason: string, count?: false }`。`reason` は 32 字以内の英小文字と空白（外れていれば `'denied'`）。この 4 つ以外の code は 4401 として扱う
  - `4401` の断りは失敗の回数（IP ごとのブロック）に数える。数えないのは、`reason` が `plus unavailable` のときと、`count: false` を付けたとき（正しいクライアントでも起きる断り。例: 正しく署名された券の使い回し・期限切れ。数えると同じ IP のほかの接続まで止めてしまう）。`count` が `false` 以外なら数える。ほかの code は数えない
  - 差し込みが例外を投げた・`authzTimeoutMs`（既定 5 秒。環境変数では変えない）で返らない・返り値の形が違うときは `1013 'try again later'` で閉じる。失敗の回数には数えない。端末は `1013` を「少し待って張り直す」（`classifyClose` の `'offline'`）として扱う
- 判定を待つ間に届いたメッセージは溜めておき、通ったら着いた順に流す（制御のメッセージ、または端末の accept 待ちの溜め）。溜めるのは 64KB・10 秒まで（超えたら `4413 'buffer'` / `4408 'authz timeout'`）。断ったら捨てる
- `admit: true` は `/v1/device` で `deviceId` も `pairing` も無いときだけ意味を持つ（ほかの経路・ほかの場合は無視する）。そのとき中継は端末のトークンを見ずに接続を始め、ホストの制御用の接続へ `{"type":"incoming","conn":"…","admit":true}` を送る（相手を確かめるのはホスト。Noise のハンドシェイクの中）。1 ホストにつき 1 分 10 回まで（`admitPerMinute`。超えたら `4429 'admit rate'`）。1 ホストあたりの接続数の上限にも数える。ホストが居ない・`sync` の前なら今と同じ 4404
- `tags`（文字列の配列。1 つ 64 字・16 個まで。外れたものは捨てる）を接続に覚えさせる（制御用・データ用・端末・通知の線のどれも）。`/v1/host/accept` のデータ用の接続は、差し込みが返した `tags` に、対応する制御用の接続の `tags` を足す（重ねない）
- `handle` = `{ closeTag(tag, code, reason) → 閉じた数, stats() }`。`closeTag` はその tag を持つ接続を全部閉じる（端末の接続は両側を閉じる）。`code` は 4000〜4999 か 1000/1001/1008/1013 のどれか（外れたら投げる）
- `event(e)`: `{ type: 'host-open' | 'host-close', hostId, tags }`、`{ type: 'device-open' | 'device-close', hostId, deviceId, tags, admit }` を待たずに呼ぶ。置き換わった古い制御用の接続の close では呼ばない。例外はつかんでログに出すだけ
- `RELAY_AUTHZ_MODULE=<絶対パス>` があれば、`node server.mjs` の起動口で `import()` し、そのモジュールの `createAuthz({ log, env: process.env })` の返り値を差し込みにする。読めない・`createAuthz` が無い・投げたときは理由を標準エラーに出して起動しない（exit 1）。`createRelay` を import して使う側はこの環境変数を見ない
- 差し込みがあっても `RELAY_ENROLL_SECRET` は必須のまま（`enrollOk` を見て通すかは差し込みが決める）

## 6. ホスト側（#13）

### 6.1 設定 › リモート

作り直し（2026-10-21、[ADR 0239](adr/0239-remote-single-permission.md)。モックは承認済み）。ページは「この PC へ」「ほかの PC へ」のタブに分ける（つなぐ向き）。右端の「＋」は、この PC へ では「端末を追加」（許可がオンのときだけ）、ほかの PC へ では「PC を追加」（コードを貼る）。ほかの PC へ はデスクトップ版のローカルの窓だけ（§7.4）。

- **この PC へ**: スイッチ「ほかの端末からの操作を許可する」1 つ（`settings.json` の `enabled`。端末の人の操作と、デスクトップ版の端末の AI からの依頼の両方。§4.5）。オフの間はスイッチだけを出す。オンで中継につながらないときだけ、強い字の「サーバーへの接続に失敗しました」
- オンのときは、Pleiad Plus が利用可能なら「Pleiad Plus（公式の中継）」のまとまりを出す。見出しの右の読み上げ名「Pleiad Plus でつなぐ」のスイッチは `plusConnect` を切り替える。ログイン・契約・接続の状態はまとまり内の一行に出し、Plus 経由の端末はスイッチがオフでも残す。自分の中継サーバーのまとまりは中継を設定していなくても出し（状態の一行が「未設定 · …」、見出しの右に「編集」）、`via: own` の端末だけを並べ、Plus の端末と同じく接続中でない行には「オフライン」を添える。
- 2 つのまとまりの見出しの下には、点つきの状態の一行（`.rm-st`。docs/design-system.md「状態の一行」）を出す（2026-10-21 承認）: 塗った点と「つながっています · <メール>」（自分の中継サーバーは「つながっています · <中継のホスト名>」）、輪の点と「オフ · スマホからは自分の中継サーバーでつながります」（Plus のスイッチを切っていて、自分の中継サーバーを設定しているとき。無ければ「オフ」）、回る印と「接続しています…」。自分の中継サーバーが未設定なら「未設定 · 「編集」で中継の URL と登録用の秘密を入れます」。Plus は上から順に当てはめ（`web/remote.mjs` の `plusRemoteLine`）、スイッチを切っているときは「サーバーへの接続に失敗しました」より「オフ」を出す（切ったのは人なので）。ログイン・契約・止まりの行はこれまでどおり押せる行か強い字の一行
- スイッチをキーボードで切り替えたあとは、操作の間に外れたフォーカスを同じスイッチへ戻す（`run()` が `data-fk` で探す）自分の中継サーバーの見出しの「編集」では、＋ の流れの つなぎ方 と同じ欄（中継の URL・登録用の秘密・ホスト名）をその場に出し、「やめる」「保存」（変えた欄だけ送る。秘密は空なら今の値を残す）。保存した URL か登録用の秘密があれば、右寄せの「中継の設定を消す」も出し、押すとその場で確かめ（「中継の URL と登録用の秘密を消しますか。…」。この中継の端末があれば「設定し直すまでつながりません（取り消しはしません）」を添える）と「やめる」「消す」に替わる。「消す」は `setRemoteSettings { relayUrl: '', enrollSecret: '' }` で両方を消し、状態の一行は「未設定 · …」に戻る。端末の記録は消さない。環境変数の値だけのときは出さない（画面から消せない）
- 行を押すと詳しい画面: 名前、つなぎ方・中継サーバー（ホスト名だけ）・追加した日・最後の接続、「取り消す」（その場の確認。この端末の AI から任された作業があれば「任された作業 N 件も止めます」を添える）
- 取り消された Pleiad Plus の PC の行も同じ詳しい画面を開き、「もう一度許可を依頼する」（この PC の新しい鍵で相手の PC の窓に確認コードを出し、許可されてから開く。許可の無いまま開かない）と「削除」を出す。取り消しの案内は新しいコードを貼る方法ではなく、この再申請を案内する（自分の中継の行は従来どおり）。
- ＋ の流れ（ダイアログ）: 端末を追加 は アプリを入れる › つなぎ方 › つなぐ の 3 段（2026-10-21 承認。「完了」の段は無くし、つなぐ の段のまま結果を出す）。つなぎ方では「Pleiad Plus」と「自分の中継サーバー」から選び、既定は Plus の契約中アカウントなら Plus、それ以外は自分の中継サーバー。Plus では確認コードを使わず、つなぐ の段にやることの一覧（`.rm-todo`。「スマホに Pleiad を入れる」「スマホの Pleiad で Pleiad Plus にログイン」）と、待っている一行（`.rm-live`。回る印と「スマホを待っています」）を出し、端末が一覧に加わるとその行が「<名> をつなぎました」に変わる。足は「戻る」と「閉じる」だけで、どちらも待っている間から押せる（「やめる」は置かない。閉じても、相手がログインすれば端末は加わる）。自分の中継サーバーは QR と確認コードの流れのまま、「許可する」のあと同じ段に「<名> をつなぎました」と「閉じる」を出す。Plus では中継の全権限に関する注意を出さない。PC を追加 の流れは 4 段のまま
- 許可のスイッチは中継の設定が無くても入れられる（設定が揃うまではつながらず、ペアリングも始められない）
- 承認のダイアログはどの画面にいても出る（承認待ちと同じく差し色の「承認を待っている」）。＋ の流れで待っている間は流れの中で聞く
- 画面は管理の面の上に置く `.rm-*`（`web/manage-panel.css`）。設定の状態はサーバー側（WS コマンド）に置くので、リモートの窓からも この PC へ は見える・触れる（全権限のため）
- 常駐の設定は 設定 › 全般 に置く（§6.3。アプリ情報・更新 から 2026-11-13 に移した）

QR の画像は `web/vendor/qrcode-generator.mjs`（kazuhikoarase/qrcode-generator 2.0.4、MIT。取得元と版はファイルの頭）を同梱して SVG に描く（誤り訂正 M、余白 4 マス、明暗テーマによらず白地 `--surface-qr` に濃い点 `--ink-qr`）。

画面（`web/remote.mjs`・`web/remote-hosts.mjs`・`web/remote-parts.mjs`、2026-10-21）: 上の通り。承認のダイアログは `<dialog>` のモーダルで、`remotePairing` の request（と開いたときの `remoteStatus` の承認待ち）で出す。既定の居場所は「拒否」、Esc では閉じない。承認待ちが消えたら（切れた・期限・ほかの画面で決めた）黙って閉じる。

WS コマンド（`core/protocol.mjs`）: `setRemoteDeviceAgent { id, stopAll? }`（human-only。`stopAll` はその端末から任された作業をすべて止める。ADR 0239）・`remoteStatus`・`setRemoteSettings { enabled?, relayUrl?, enrollSecret?, hostName?, plusConnect? }`・`remotePairingStart`（QR の文字列を返す）・`remotePairingCancel`・`remotePairingApprove { id }`・`remotePairingDeny { id }`・`remoteDevices`・`remoteRevoke { id }`。イベントは `remoteStatus { status }`（状態の丸ごと）と `remotePairing { phase, request?, device? }`。登録用の秘密・トークン・鍵は返さない。設定は `<data>/remote/settings.json`（秘密は `secrets.json`）。既定は無効で、有効にするまで鍵も作らない。`plus.connect`（Pleiad Plus でつなぐ）は既定でオン（2026-10-21 承認）。人がスイッチで決めた値には `plus.userSet: true` を付けて残し、印の無い古い値（以前の既定の `connect: false` を含む）はオンと読む（`core/remote/devices.mjs` の `settings()`）。

### 6.2 画面が離れたとき（#11 を参照）

全端末が切れて 60 秒たつとターンを止める打ち切り（`HOST_GRACE_MS` `core/server.mjs:543`）は、#11 で**既定を無効**（待ち続ける。`AGENT_HOST_GRACE_MS` を指定したときだけ効く）にする。
新しい接続への `ready` が全端末に配られる不具合（`wss.on("connection")` の `sendTo({ kind: P.READY … })`）も #11 で直す。スマホの再接続のたびにホストの画面が読み直されるのを防ぐため、リモートの前提になる。

### 6.3 ホストとして常駐する（推奨）

デスクトップ版は、リモートの常駐がオン、または有効なルーティンが 1 件以上あれば、窓を閉じてもホストを続ける。それ以外は `desktop/main.cjs` の `closeSafely` を通って終了する。リモート接続もルーティンも、ホストが動いている間だけ使える。

- **推奨: リモートを有効にしたら「窓を閉じてもホストを続ける」を既定でオン**にし、トレイ（macOS はメニューバー）に残す。トレイのメニュー: 状態（中継 · 接続中の端末 N · 実行中 N）、「Pleiad を開く」、「終了」（実行中なら今と同じ確認）
- **ルーティン**: 一時停止していないものが 1 件以上あれば、リモートの有効・無効や「窓を閉じてもホストを続ける」の設定にかかわらずトレイに残す。メニューとツールチップに「ルーティン N 件のために常駐しています」を添える。「終了」は従来どおりホストを終了し、ルーティンも止まる。
- 画面は 設定 › 全般 › 常駐（`web/resident-settings.mjs`。2026-10-21 に 設定 › リモートから アプリ情報・更新 へ、2026-11-13 に 全般 へ移した。リモートに限らずアプリ全体の動き方なので）: 「ウィンドウを閉じても動かし続ける（トレイに残す）」「サインイン時に Pleiad を起動する（ウィンドウは出さずに起動）」のスイッチと、「スリープ」の「作業中だけ防ぐ / 防がない」。デスクトップ版のホストだけに出す
- スリープ: リモートが有効な場合だけ「作業中だけ防ぐ（既定）/ 防がない」。作業中 = ターンが走っているか承認待ちがあるとき、`powerSaveBlocker.start('prevent-app-suspension')`。画面は消えてよい。以前あった「リモートが有効な間は防ぐ」（`'always'`）は 2026-10-21 に廃止した（何もしていない間も PC を起こし続け、電気代と熱の割に得るものが無い）。保存されていた `'always'` は読み込み時に `'working'` へ移して書き直す。ルーティンだけの常駐ではスリープを抑止しない（PC がスリープ中の予定は動かない）
- ログイン時の自動起動は任意（`app.setLoginItemSettings`）。既定はオフ。設定 › 全般 › 常駐の「サインイン時に Pleiad を起動する」と、設定 `launchAtLogin`（[ADR 0175](adr/0175-launch-at-login.md)、[desktop-releases.md](desktop-releases.md)）

実装（2026-09-23）: 設定は `<data>/remote/resident.json` の `{ keepRunning, sleep }`（`core/remote/resident.mjs`。既定 `true` / `'working'`）。WS コマンド `setRemoteResident { keepRunning?, sleep? }`、`RemoteStatus.resident = { available, keepRunning, sleep }`（`available` はデスクトップ版のホストのとき）。
サーバーは起動時と、リモートの状態・実行中の作業（`broadcastRunning`）・ルーティン（`routinesChanged`）が変わるたびに、parentPort で `{ type: 'resident', state: { remote, routines, keepRunning, sleep, working, running, waiting, devices, relay, locale } }` を送る（同じ内容は送らない）。`routines` は `botHost.opsDeps().routines.list()` のうち `paused: false` の件数。口が無い・0 件なら従来のリモートの条件だけで判断する。作業中 = `runningWork().count > 0`。
main は `desktop/resident.cjs`: トレイ（Windows・Linux は押すと窓を出す）、窓の close は `keepOnClose()` なら隠すだけ、リモートの常駐も有効なルーティンも無くなってトレイが消えるとき窓が隠れていれば出し直す、「終了」は窓を出してから `closeSafely`。トレイの文言は `web/locales/<言語>/desktop.json`。
- `npm start` のホストは窓が無いので、そのまま常駐と同じ。スリープ対策は OS の設定に任せる
- 理由: 常駐しないと、リモートの価値（外出先から続きを見る）がほぼ成り立たない。一方で勝手にスリープを止めるのは不意打ちなので、既定は「作業中だけ」

### 6.4 つながり（link）

ホストの接続口（`core/remote/connector.mjs`）は、中継への制御用の接続を「つながり（link）」の単位で持つ。`own`（自分の中継サーバー）と `plus`（Pleiad Plus の公式の中継。`setPlusProvider` で provider を差し込んだときだけ張る）の 2 つを同時に張れ、link ごとに状態（`disabled` / `connecting` / `connected` / `retrying` / `error`）・張り直しの間隔・ping・accept 待ちの接続を持つ。片方が落ちて張り直している間も、もう片方はそのまま動く。

link ごとの振る舞いは provider が決める:

```js
{
  name: 'own' | 'plus',
  ready(): boolean | { error },               // 張ってよいか。false → disabled、{ error } → error
  url(path): string,                          // '/v1/host' と '/v1/host/accept?conn=…' の行き先
  async headers(): object,                    // 制御・accept のたびに作る認証のヘッダー
  owns(device): boolean,                      // この端末をこのつながりで sync し・受け入れるか
  allowPairing: boolean,                      // ペアリングの incoming を受けるか
  onIncomingAdmit?(ctx): Promise<void>,       // incoming に admit: true があったとき（アカウントでの受け入れ）
  onClose?(code, reason): 'retry' | { error }, // 制御用の接続が切れたときの扱い（無ければ張り直し）
}
```

- 張ってよい link は、つなぐ試みがどこで失敗しても張り直しを続ける（名前解決・接続の拒否・Upgrade 前に切れる・中継の shutdown・101 でない応答・`headers()` の失敗）。止められるのは `ready()` が張れないと答えるか、`onClose` が `{ error }` を返したときだけ
- `sync` は link ごとに、その link が `owns` する端末だけを送る。`allow`・`notify` は端末の `via` の link へ、`revoke` は両方の link へ送る
- `incoming` の accept は届いた link の `url`・`headers` で張り、別の link の中継へは行かない
- `pairing` の incoming は `allowPairing` の無い link では 4401（`pairing`）で閉じる。届いた link が端末を `owns` していなければ 4401（`revoked`）で閉じる（own で登録した端末が plus から来ても、その逆でも受けない）
- `incoming { conn, admit: true }`（`deviceId` 無し）は provider の `onIncomingAdmit` へ渡す。無ければ 4401（`admit`）で閉じる
- ペアリングの入場券と審査の招待は `own` の link だけが扱う
- 端末の記録（devices.json）の `via` は `'own'` か `'plus'`（無いものは `'own'` とみなす。今のファイルはそのまま読める）。`plusUid` は `via: 'plus'` の端末を受け入れたアカウントの uid（状態には出さない）
- 「ほかの端末からの操作を許可する」が off なら全部の link を閉じる。`status()` の `links.<名>` に各 link の状態が出る（`connection` は `links.own` と同じもの）

plus の link の provider は `core/remote/plus-link.mjs` が作る（docs/plus.md「Plus のつながり」）。`enabled`・`signedIn`・`account.status === 'plus'`・`remote/settings.json` の `plus.connect`・この PC の登録（`core/plus/hosts.mjs`）が `registered`、の全部がそろったときだけ張り、行き先は `/v1/auth/config` の `urls.relay`、認証は `X-Pleiad-Host` と `X-Pleiad-Ticket`（張るたびに取る中継の券。accept は今の制御の接続と同じ券。券の無い前の版の api の間は `X-Pleiad-Account` の ID トークン）。`onIncomingAdmit` で、アカウントでの受け入れ（§3.4）を担う。条件が変わったときはサーバーが `refreshPlus()` で見直す（張っている間は何もしない。中継が `4401 'account'` で閉じたあとは、アカウントが Plus で使えると新しく分かるか条件がいったん崩れるまで ready() が error を返し、見直しでも張らない）。`status().plus` に `{ connect, link, host, devices }` を出す。`plusHostRebind`（人だけ）はホストの鍵を作り直して端末を全部取り消し、`onIdentity` で登録し直す。

## 7. デスクトップ版の端末（#14）

### 7.1 窓と保存領域

- **ホストごとに別の窓。** ローカルの窓とは混ぜない。同じホストを 2 度開いたら既存の窓を前に出す
- ホストごとに `session.fromPartition('persist:remote-<hostId>')`。Cookie はポートで分かれない（`127.0.0.1` 単位）ので、分けないとローカルの窓の `agent_host_token` と混ざる。localStorage（テーマ・開いていた会話など）もホストごとに分かれる。既読（完了の確認）はホスト側に持つので、どの窓・端末でも同じ（docs/design.md「完了・未確認」）
- 端末内プロキシは main プロセスで、ホストごとに `127.0.0.1` の空きポートで待ち受ける。ポートはホストごとに覚えて再利用する（localStorage はオリジン = ポート単位のため。ローカルの `desktop/server-port.cjs` と同じ理由）
- プロキシは起動ごとの乱数トークンを持ち、窓は `http://127.0.0.1:<p>/?token=<それ>` を開く。**プロキシの認証は今のサーバーと同じ形**（`?token=` か HttpOnly・SameSite=Strict の Cookie、`/ws` は `?token=`）なので、`web/` は変えずに済む。加えて `Host` が `127.0.0.1:<p>` 以外なら 403（DNS rebinding 対策）
- 同じ PC の別プロセスもループバックには届くが、トークンが無ければ 401。同じ利用者の悪意あるプロセスは対象外（その時点で保管庫も読める）

細部（実装 `core/remote/device*.mjs` で決めたこと）:

- プロキシの Cookie の名前は `pleiad_remote_token`（ローカルの `agent_host_token` と別。`?token=` が合った応答に付ける）。`?token=` と Cookie はホストへ送らない。ページ API への JSON POST にはこの Cookie が必要で、`Origin` があればプロキシ自身の origin と照らす。対応外の HTTP メソッドは 405、防火壁の RESET 3 は 403
- 端末の置き場（デスクトップは userData の下）: `secrets.json`（`core/secret-store.mjs`。端末の静的鍵 `deviceKey` と、ホストごとの中継用トークン `host:<hostId>`）、`hosts.json`（`{ hostId, hostName, label, relayUrl, hostPublicKey, deviceId, port, pairedAt, lastConnectedAt, revokedAt }`。秘密は入れない）。端末の静的鍵は 1 つで、すべてのホストに使う
- Electron の main は safeStorage を直接使える（`desktop/secret-bridge.cjs` の `safeStorageCipher`）。暗号化できない環境ではホストと同じく 0600 の平文
- ホストのサーバーは main に暗号化・復号を頼む（`core/secret-store.mjs` の `parentPortCipher`）。main が答えを返せない間（macOS でキーチェーンの確認を待っている）は、依頼を `SECRET_LOCKED`（`pending`）で失敗にして覚えず、平文にも落とさない。接続口は link を `locked` で止め、保存した許可と中継の URL は状態に出し、設定 › リモートのスイッチの下に理由を出す。後から main が答えたら（`onAvailable`）、`locked` の link を設定から読み直してつなぐ（再起動は要らない）。Plus のログインの保管も同じく読み直す

### 7.2 リモートの印（3 箇所。消せない）

1. **脇のいちばん下の行**（2026-11-09 承認。帯のバッジ「H1・塗りなし」から移した。ADR 0307。2026-12-01 から、上のアカウント行は無く、アカウントはアイコンの列の下の丸に移した。ADR 0384）: 脇のいちばん下に `⇄ リモート: desktop-home`（差しの青 `--ink-blue`、ホスト名は等幅、高さとホバーは脇の行と同じ、上に髪の線）の 1 行。常に出し、閉じるボタンは無い。押すとホストの接続情報（中継・つないだ時刻・「この窓を閉じる」）の小さな面が上向きに開く。つながっていない間だけ、行の右に弱い字で状態を添える（中継・ホストがオフラインでは面に「再試行」）。
   帯・脇の見出し・タイトル行はホストとまったく同じ構造（リモート専用の配置ルールは無い）。脇を畳んだ 52px のレールでは ⇄ を設定の上に置く（畳んだレールの左下の Pleiad Plus の丸は動かさない）。700px 以下（脇が引き出し）ではタイトルの下の行に「· ⇄ desktop-home」を出す（`.host-sub`。モバイル版の殻と同じ置き方）。どれも押すと同じ面が開く
   ずれの直し（2026-11-09 承認）: 脇が開いている間、左下の Plus の丸（`#sideAvatar`）は印の行（高さ 32px）の分だけ上げる（`bottom:40px`。畳んだレールでは最下部のまま）。添え字から開く面はその行の直下に出し、脇の行・レールから開く面は下端固定のままにする
2. **帯の色**: ~~リモートの窓は帯を `--fill-primary`~~（2026-09-23 にやめた。利用者の決定）。帯はローカルと同じ `--surface-0`（点のグリッド）で、脇を閉じても・プレビューを並べても変えない。
   窓のボタンの地と記号は、既存の `paintTitleBar`（`web/client.mjs`）が `.titlebar` の `--bar-end` と `--ink` を読んで `setTitleBar` で送る。画面が送るまでの一瞬は `desktop/remote-windows.cjs` の `REMOTE_BAR`（ローカルと同じ脇の面の色）。
   見分けは、差しの青の印（1）と、OS の窓タイトル・タスクバーの重ねアイコン（3）で行う。塗りの例外（design-system §2.3）は無くなった
3. **OS の窓タイトルとタスクバー**: `Pleiad — リモート: desktop-home`（`page-title-updated` を止めて main が付ける）。Windows はタスクバーのボタンに `setOverlayIcon`（⇄ の小さな印、説明「リモート」）。リモートの窓を閉じるとき（`close`）に `setOverlayIcon(null, '')` で外し、別のリモートの窓が開いていればそちらへ付け直し、最後のリモートの窓ならローカルの窓からも外す。macOS はタイトルと Dock メニューの窓の名前で見分ける

画面は preload から「リモートの窓であること」とホスト名を受け取って描く:

```js
// desktop/preload.cjs（リモートの窓）
window.plyRemote = { hostId, hostName, shell: 'desktop' }       // 画面は有無で html に .remote を付ける
window.plyDesktop = { platform, setTitleBar, notifyCompletion, onNotificationClick }  // chooseFolder・update は出さない
```

### 7.3 同じ PC を前提にした箇所の扱い

| 箇所 | 今 | リモートの窓では |
|---|---|---|
| フォルダー選択 `plyDesktop.chooseFolder`（`web/composer-controls.mjs:207`、`web/context.mjs:245,457`） | OS のダイアログで**手元の**パスを返す | preload で出さない。画面は既にブリッジの有無で分けているので、ブラウザー版と同じ `listDirs` の簡易ブラウザー（ホストのフォルダー）になる。コンテキストの「フォルダーを選ぶ…」は出ず、パスの入力と候補だけ |
| Claude のアカウントの認可（`web/claude-accounts.mjs` の `desktop()`） | デスクトップ版ならサーバーがホストの画面でブラウザーを開く | `desktop()` を「`plyDesktop` があり `plyRemote` が無い」に変える。端末側でリンクを開き、コードを貼り戻す（今のブラウザー版と同じ。戻り先がループバックではないのでリモートでも完了できる） |
| Claude CLI の `auth login`（`core/auth/claude-cli.mjs`）、Codex の ChatGPT ログイン（`core/backends/codex.mjs:1511`）、外部 MCP の OAuth（戻り先がホストの `127.0.0.1`。`core/mcp-oauth.mjs:12,64,185`）、Antigravity のログイン（`core/backends/index.mjs:120`） | 戻り先がホストのループバック・端末でしか受け取れない | **ホストの PC で済ませる。** リモートの窓（とモバイル）ではログインの操作の代わりに「このログインはホストの PC で行ってください。」の一文を出す（`plyRemote` の有無で分ける）。状態の表示（ログイン済み・未ログイン）はそのまま見える。ホストで待っているログインの［やめる］はリモートの窓でも押せる（URL・コマンドはホストの窓にだけ出す。ADR 0243） |
| アプリの更新 `plyDesktop.update`（`web/updates.mjs:12`） | 手元のアプリの更新 | 出さない（手元のアプリの更新はローカルの窓で）。「アプリ情報・更新」はホストの版（`ready.version`）を出し、「ホストの Pleiad の更新はホストで行います」 |
| 貼り付けた HTML の画像（https。[ADR 0141](adr/0141-rich-paste.md)） | ホストが取りに行く（WS の `attachImport`。画面の fetch は CORS で読めず、Electron の main はリモートの窓・モバイルでは使えない）。置き場・返す形は添付と同じ | そのまま。取りに行くのはホストの PC のネットワークから（公開アドレスの https だけ。ホストの LAN の内側へは届かない） |
| 完了通知 `plyDesktop.notifyCompletion`（`web/notifications.mjs:20`） | 手元の OS 通知 | そのまま使う。本文の頭にホスト名。押すとそのリモートの窓の会話を開く |
| 窓の枠 `web/index.html:20`（`desktop` の class） | `plyDesktop` の有無 | そのまま（リモートの窓も同じ枠）。`plyRemote` があれば `remote` の class も |
| `desktop/main.cjs:17` の `trusted()`・遷移（`:115`）・権限（`:121`）・帯の色（`:190`） | 窓 1 枚・オリジン 1 つの変数 | 窓ごとのオリジンの表に変える。IPC は送り元の窓のオリジンと照合する。リモートの窓からの `ply:choose-folder`・`ply:update` は拒否 |
| 窓を閉じるときの確認（`desktop/main.cjs` の `closeSafely`） | ローカルのサーバーに実行中を聞き、アプリを終える | リモートの窓を閉じても何も止めない（ホストは #11 で待ち続ける）。確認も出さない。アプリの終了はローカルの窓の規則のまま |
| エクスプローラーで表示・ブラウザーで開く（`hostCapabilities` の `osActions`、`core/os-open.mjs` の `isLocalRequest`） | ループバックからの接続なら許す | ホストの接続口がホストのサーバーへ張る `/ws` に `X-Forwarded-For` を付け（`core/remote/forward.mjs`）、ホストから見て「サーバーのある PC の画面」ではなくする。画面も `plyRemote` があれば出さない |
| `ws://` 固定（`web/client.mjs:3140`）・`crypto.randomUUID()`（`:3123`） | 平文の非ループバックで壊れる | ループバックなので壊れない（直さなくてよい。モバイルの保険は §8.3） |
| 1 ファイルの添付（上限 100MB） | 中身を 512 KiB の断片で送る（`attachStart` / `attachChunk` / `attachFinish`。フォルダーを送る口と同じ `core/folder-uploads.mjs`）。1 通で丸ごと送る `attachFile`（8MB まで）は古い画面のために残す | そのまま（1 通が 64 MiB の上限・端末内プロキシの溜めを超えない） |
| ファイルのダウンロード（`/local-file?download=1`） | ブラウザーの保存 | そのまま（Electron の保存ダイアログ）。取り出しはこれで足りる |
| 走っているツール・ターンの経過（`web/server-clock.mjs`） | サーバーが付けた時刻（`tool.start` の `at`・ターンの `startedAt`）から画面の時計で数える | 端末の時計はホストとずれうるので、接続ごとの `ready` の `now`（ホストの今の時刻）との差を覚えて補う。行き帰りの遅れの分だけ短く数えるが、秒の表示には効かない |

### 7.4 ホストへのつなぎ方

- **ほかのホストへは 設定 › リモート › ほかの PC へ**（`web/remote-hosts.mjs`。2026-10-21 に同梱の小さな窓 `desktop/remote-hosts.html` から主の窓へ移した。ADR 0239）: 一番上に、Plus にログインしていてクラウドのホストが見える人だけのまとまり「Pleiad Agent」（行の名前は「クラウド（Pleiad Agent）」）。行は詳しい画面へ進み、「開く」でほかの PC と同じ別の窓を開く。止まっていれば起こしてから開く。窓のバッジのホスト名は「クラウド」。名簿の外と、Plus にログインしていない人には、このまとまりを出さない。その下に、ペアリングしたホストをつなぎ方ごとのまとまり（「自分の中継サーバー」）で並べる。行は PC の絵と名前、つながらないときだけ弱い字の「オフライン」、取り消されたら「取り消されました」。行を押すと詳しい画面（つなぎ方・中継サーバー・追加した日・最後の接続、「開く」「名前を変える」「削除」）。＋ は「PC を追加」（ペアリングのコードを貼る → ホストの画面で承認してもらう間の確認コードと「やめる」）。資格情報を暗号化できない起動では末尾に一文。AI から任せるためのスイッチは無い（ホストの許可だけで任せられる。§4.5）。つながっているのに AI の依頼を受けない古いホストだけ、表の下に弱い字の「<ホスト> の Pleiad を更新すると使えます」
  - 守り: ペアリングと窓を開く口は、主の窓（信頼の種類 `local`）の preload の `plyDesktop.hosts`（`init / list / pair / cancelPair / open / openCloud / rename / remove / onCode / onChange / onOpen`）からだけ受ける。IPC の送り元は `desktop/window-trust.cjs` で確かめ、リモートの窓・ローカルのサーバーの設定と操作の一覧には置かない（端末の AI が `set_setting` で入れられないように）
  - ペアリング済みの行は、選ばれた経路の通信路の状態を表示する。Plus の台帳の在席情報（`plusOnline`）は、Plus のペアリング記録が無い PC の発見と表示に使う。「最後の接続」は通信路が接続したときに `core/remote/device.mjs` が `hosts.json` の `lastConnectedAt` に記録する。
  - 入口: 設定 › リモート の ほかの PC へ のタブ、Windows のジャンプリスト（`--remote-hosts` で起動 → 2 つ目の起動として受ける）、macOS の Dock のメニュー。どれも主の窓を前に出してこのタブを開かせる（`plyDesktop.hosts.onOpen`）
- リモートの窓の状態: 画面のバッジが `plyRemote.status()` と `onStatus` で状態を受け、状態を受け取るまでは「· 接続しています…」、つながっていない間は「リモート: desktop-home · ホストがオフライン」と添え（切れた一行も同じ理由の語。design-system.md「接続の状態」）、面に「再試行」（`plyRemote.retry()` = 待ちを飛ばして張り直す）。取り消されたら本体が窓を読み直し、下のプロキシの案内（取り消されました）を出す。読み込みそのものが失敗しているとき（最初の表示・読み直し）はプロキシの案内のページが 5 秒ごとに読み直してつなぎ次第画面に移る
- ホストがオフライン・取り消し済みなどで最初の読み込みができないときは、プロキシが小さな案内のページを返す（「この PC の Pleiad が起動していません。PC で Pleiad を開くと、自動でつながります。」「この端末はホストで取り消されました。もう一度ペアリングしてください。」）。中継の close code で分ける: 4401 取り消し・認証失敗、4404 ホストが居ない、それ以外は通信の失敗。
  状態は `connecting`・`connected`・`offline`（中継につながらない）・`host-offline`（4404・4408・ホストの GOAWAY `shutdown`）・`revoked`（4401・GOAWAY `revoked`・ホストの鍵が合わない）。案内のページは 503 で、取り消し以外は 5 秒ごとに読み直してつながり次第画面に移る

## 8. 手元のフォルダーを送る（#15）とモバイル版（#16）

### 8.1 手元から送る

- 手元のファイルを渡すのは添付と同じ種類の操作なので、**入口は添付（クリップ）のボタン**（2026-09-23 に作業フォルダーの面のタブから移した）。作業フォルダーの面（入力欄のチップ）はホストのフォルダーだけを扱う
- **添付の出どころ**（2026-09-23）: 出どころを選べる接続では、クリップで見出しを分けたメニューを開く。「**この端末から**」: ファイル…（デスクトップ版のリモートの窓だけ、フォルダーを送る… も）。「**ホストから** <ホスト名>」: ファイルを選ぶ… → 同じ面がホストのファイルの一覧（場所のパンくず・このフォルダーでの絞り込み・フォルダーとファイル・✓ で複数選択・「添付する（n）」）に替わり、ホストのパスのまま添付に積む（送らない。ファイルプレビューの「会話で使う」と同じ）。一覧はサーバーの `listDirs` の `{ files: true }`（名前・大きさ・更新時刻。パスの検めはフォルダーだけのときと同じ）。添付の札には出どころのアイコン（⇄ ホスト / 端末）
  - 選べる接続: デスクトップ版のリモートの窓・モバイル版の殻（`plyRemote`）と、ホストの画面ではないブラウザー（`hostCapabilities` の `osActions === false`。LAN などで別の PC から直接開いたもの）。2026-10-22 から、ホストの PC の窓・ホストで開いたブラウザーでも同じメニューを開く（ボタンは＋。ADR 0252）。`web/composer-layout.mjs` の `attachSources` は、添付の札に出どころのアイコンを付けるかと「フォルダーを送る…」を出すかに使う
  - 添付の件数の上限は無い（2026-09-23 に 20 件の上限を外した）。1 件は 100MB まで（断片で送る。§7.3 の表）
- 「フォルダーを送る…」: 手元の OS のフォルダーのダイアログ（`<input type="file" webkitdirectory>`。ブラウザーの機能で読むので同じ PC のブリッジは要らない）を出し、同じ面が下の送る流れに替わる。送っている途中にクリップを押すとメニューではなく進み具合を出す
- 選んだら送る前に: フォルダー名、**ファイル数と合計の大きさ**、除外（札。既定 `.git`・`node_modules`。× で外す、打って足す。変えると数と大きさを数え直す）、送り先（combo。既定はホストの `~/Pleiad/uploads/<フォルダー名>`、あれば `-2` を付けた新しいフォルダー。ホストの最近の作業フォルダーも候補）
- 送り先が既にあるフォルダーなら、送る前にその場の確認「`D:\work\site` には既にファイルがあります。同じ名前の 12 件を上書きします。」（上書きしない名前の一覧は折りたたみ）
- 「送る」（塗り）→ 進み具合: バー、`1,204 / 3,410 件 · 48.2 / 131 MB`、今のファイル名、「中断」。切れたら「接続が切れました。つながり次第、続きから送ります。」で止まり、再接続で自動で続ける。窓を閉じても、もう一度同じフォルダーを選べば続きから
- 送る前の面にチェックボックス「**送ったフォルダーを作業フォルダーにする**」（既定で入）
- 終わったら「送りました · 3,410 件」。入なら送り先が**その会話の作業フォルダー**になる（未送信の会話はその場で、送信済みの会話は「次のターンから適用」に入る。既存の `nextSettings.cwd`）。切ってあれば作業フォルダーは変えず、会話に「フォルダーをホストの <パス> に送りました。」と一行で知らせる
- 大きすぎるとき（2 万件超 または 2 GB 超）は送る前に一文で知らせ、除外を見直してもらう（送ることは止めない）
- **リモートの窓にフォルダーをドロップ**したら、その場に「添付する / 作業フォルダーとして送る」を聞く小さな面。「作業フォルダーとして送る」はクリップの面を送る流れで開く（チェックボックスは入）。ファイルだけのドロップは今までどおり添付（1 件 100MB まで）

サーバー側（新しい WS コマンド。ローカルの画面から使ってもよい、リモート専用ではない一般の口）:

| コマンド | 内容 |
|---|---|
| `uploadStart { name, dest?, files: [{ path, size, mtime }], overwrite }` | 送り先を決め（既定の置き場 `~/Pleiad/uploads/`）、`uploadId` と受け取り済みの位置（続きから送るため）を返す。同じ `name`・`files` の未完了があればそれを返す |
| `uploadChunk { uploadId, file, offset, data }` | base64 の 512 KiB。置き場の中の `.partial/<uploadId>/` に書き、`manifest.json` に受け取った位置を残す。画面は同時に 4 つまで投げる（応答が背圧になる） |
| `uploadFinish { uploadId }` | 大きさを確かめ、送り先へ移す（新しいフォルダーは rename 一回）。送り先のパスを返す |
| `uploadCancel { uploadId }` | 途中のものを捨てる。7 日たった `.partial` は起動時に掃除 |

パスは信用しない: 相対パスだけ、`..`・絶対パス・ドライブ名・Windows の予約名を拒否、区切り文字を揃え、送り先の外に出ないことを確かめる。シンボリックリンクは送らない（`webkitdirectory` は実体のファイルだけを返す）。

実装（`core/folder-uploads.mjs`・`web/folder-upload.mjs`、2026-09-23）で決めたこと:

- **下見の口 `uploadCheck { name, dest?, paths }`** を足した（送る前に「新しいフォルダーを作ります」/ 上書きの確認を出すため）。`{ dest, root, exists, inRoot, empty, conflicts, sample（先頭 20 件）, needsConfirm }`
- 置き場の既定は `~/Pleiad/uploads`（`AGENT_HOST_FOLDER_UPLOADS` で変えられる。試験はこれで使い捨ての場所へ）。途中のものは `<置き場>/.partial/<uploadId>/{manifest.json, tree/<相対パス>}`。`uploadId` は `name` と `files`（パス・大きさ・更新時刻）のハッシュなので、同じフォルダーを選び直せば同じ途中のものに当たる
- **受け取った位置は `tree` に置いたファイルの大きさそのもの**（断片は先頭から順に、位置を指定して書く。抜けのある断片は書かずに今の位置を返す）。`manifest.json` の位置は写しで、30 秒ごとに間引いて書く。サーバーを起動し直しても `uploadStart` を呼べば続きから
- 送り先の規則: 置き場の中なら新しいフォルダーを作ってよい。置き場の外は**既にあるフォルダーだけ**で、空でも確認（`needsConfirm`）を経る。空でない既存のフォルダーは置き場の中でも確認。置き場そのもの・`.partial`・ドライブの根・ファイルは送り先にできない。`~` はホストのホーム。送り先と置き場はどちらも実体（realpath）で比べるので、置き場の中のリンクが外を指せば外として扱う
- 既存のフォルダーへ移すときは、ファイルごとに親フォルダーの実体が送り先の中にあることを確かめる（中のジャンクション・シンボリックリンクを辿って外へ書かない）。同じ名前のフォルダーがあれば断る。新しいフォルダーは `tree` を rename 一回（別のドライブなどで失敗したらファイルごとに移す）
- 上限: 10 万件・合計 32 GiB・1 ファイル 16 GiB・相対パス 1024 字。空き容量（`fs.statfs`）が残りの分 + 64 MiB に足りなければ断る。大文字小文字だけが違う名前、ファイルとフォルダーが同じ名前になる組は断る（Windows・macOS で重なる）。途中のものは 20 個まで（超えたら古いものから捨てる）
- 断片は 512 KiB を約束し、受け側は倍まで受ける。同じ途中のものへの操作は順に行う（4 つ投げても同じファイルの断片が行き違わない）
- 画面: 手元のフォルダーは `<input type="file" webkitdirectory>` とドロップの `webkitGetAsEntry()`。どちらもブラウザー（Electron の描画側）の機能なので、ホストが配るページに同じ PC の口を足さない（`showDirectoryPicker` も動くが、権限の扱いが増えるわりに File が読めれば足りるので使わない）。除外は名前（`*`・`?` 可）でどの階層にも当たり、`/` を含めば先頭からのパス。切れたら「接続が切れました」で止め、`ready` で `uploadStart` から続ける。送り終えた先は、「作業フォルダーにする」が入なら送り始めたときの会話の作業フォルダーにする（開いている会話が変わっていれば、その会話へ `setTurnSettings` の `cwd`）
- 流量: 端末内プロキシ → 中継 → ホストで 50 MiB・2000 件を 4 つ投げて約 3 秒（16 MiB/s 前後。同じ PC の中継、base64 と JSON を含む）。中継は接続を切らず、窓の `/ws` もそのまま（`tests/unit/remote-upload.mjs`）。§11 の 6（バイナリにするか）は、この速さなら当面は要らない

### 8.2 モバイル版の殻

殻が持つのは**ホスト一覧・QR のペアリング・資格情報の保管・端末内プロキシだけ**。画面はホストが配る `web/` をそのまま全部（設定を含む）出す。

- 殻の画面（アプリに同梱。Capacitor の既定のオリジン）: ホスト一覧（名前・オンライン / オフライン / 確認中・最後に使った時刻）、「＋ ホストを追加」（カメラで QR → 「ホストの画面で承認してください · 確認コード 482 193」）、行の「…」（名前を変える・削除）。「＋ ホストを追加」の下に Pleiad Plus の入口（ログインと状態の知らせ、アカウントのシートへの丸）を出す（[docs/plus.md](plus.md)「Android」「iOS」）。Plus にログインしている間は同じアカウントの PC が QR 無しで並び、初回に開いたときも確認コードやホスト側の承認を求めない。自前の中継で追加したホストも同じ一覧に残る。購入・支払い・プラン・購入への誘導の入口はモバイルの殻（`shell: 'mobile'`）では両 OS とも出さない（[ADR 0263](adr/0263-accounts-and-hosted-relay.md) 決定 5）
- 1 台 1 行と開く経路（2026-10-21 承認。`remote-core` の `HostRoute`、JVM と Swift の試験つき）: Android も iOS も、同じ PC を自分の中継サーバーと Pleiad Plus の両方で組んでいても、ホスト一覧は 1 台 1 行。行をタップすると、Plus の一覧でその PC がオンラインなら Plus で、そうでなければ自分の中継サーバーで開く。すでにつながっている窓があるときは、その経路のまま開く。状態の行には「オンライン · Pleiad Plus」「オンライン · 自分の中継サーバー」のように、開く経路を出す。起動時に前回のホストを開き直すときは、前回開いた経路を使う（`ResumeStore` は経路も覚える）。その組み合わせが取り消されていたり消されていたりすれば、自分の中継サーバー、Plus の順に、残っている方で開く（通知から開くときも、開いている窓が無ければこの順）。Plus だけで組んだホストが自分の中継サーバーで開かれることはない。通知の回線は 1 台に 1 本で、自分の中継サーバーを優先し、無ければ Plus を使う。回線は、選んだ経路の資格情報だけを使う。iOS は通知の対象外（ADR 0086）なので、通知の回線の決まりは Android だけ
- ホストを選ぶと、殻がそのホストのプロキシを立てて WebView を `http://127.0.0.1:<p>/?token=…` へ移す。殻のプラグインのブリッジはホストの画面に入れない。代わりに小さなスクリプトで `window.plyRemote = { hostId, hostName, shell: 'mobile', backToHosts() }` だけを入れる（`backToHosts` はメッセージハンドラー経由。送り元がそのプロキシのオリジンの本体フレームのときだけ受ける）
- 今のホスト名（`⇄ desktop-home`）を出す。押すと `backToHosts()` でホスト一覧へ戻る。2026-09-23 から塗りは使わない（H1 配置・塗りなし）: 700px 以下はタイトルの下の差しの青の添え字、701px 以上（タブレット）は上端の帯（脇と同じ面）の左の「‹ ⇄ ホスト名」で、タイトル行は帯の右に上げる。「…」の中にも「ホスト一覧に戻る」
- WebView（`HostActivity`）は縦横のスクロールバーと端引きを切る（`isVerticalScrollBarEnabled`・`isHorizontalScrollBarEnabled` を false、`overScrollMode` を `OVER_SCROLL_NEVER`）。画面密度が小数（2.625 など）だとレイアウトビューポートが整数の CSS px に丸まり、WebView の実寸より 1〜2 物理 px 大きくなる。ページ（`html`・`body`）はスクロールしない作りなので、この差で WebView 自体のネイティブのバーが右端・下端に出て、画面ごとわずかに動くのを止める。会話などページの中のスクロールは Web 側のまま（`overscroll-behavior`。docs/design-system.md「狭い画面・タッチ」）
- 背面に回るとプロキシとチャネルは OS に止められる。前面に戻ったら張り直し、画面は既存の再接続で追いつく。承認待ちは #11 でホストが待ち続ける
- 暗号は iOS が CryptoKit（`Curve25519.KeyAgreement`・`AES.GCM`。Windows・Linux の手元の試験では同じ API の swift-crypto）、Android が標準の暗号（X25519 は `XDH`、AES-GCM は `javax.crypto` の `AES/GCM/NoPadding`）。どちらも §2.1 の試験ベクトルで Node の実装と突き合わせる。**Android の `XDH` は API 33 から**（developer.android.com の KeyAgreement / KeyFactory の表。当初 31 と書いたのは誤り）なので、最低の版を API 33（Android 13）にした（§11 の 3）
- 添付はクリップの「この端末から › ファイル…」（`#fileIn`。カメラも可）と「ホストから › ファイルを選ぶ…」（§8.1）。フォルダーの送信は出さない

### 8.3 アプリ内でローカルのプロキシを動かす制約（iOS / Android）

| | A 案: ループバックで待ち受ける（推奨） | B 案: スキームハンドラー + WebSocket の差し替え |
|---|---|---|
| 仕組み | Swift・Kotlin はソケットで `127.0.0.1:<p>` に小さな HTTP/1.1 + WebSocket のサーバーを置き、WebView はそこを開く（デスクトップと同じ） | iOS は `WKURLSchemeHandler`（`pleiad-host://<hostId>/`）、Android は `shouldInterceptRequest` で HTTP を横取りしてトンネルへ流す。WebSocket はスキームを通らないので、`window.WebSocket` を差し替える JS を入れ、ネイティブのトンネルへ橋渡しする |
| iOS | 前面にいる間は動く。背面で止まり、戻ったら同じポートで立て直す。ATS に `NSAllowsLocalNetworking`。ループバックは「ローカルネットワーク」の許可ダイアログの対象外 | 待ち受けるソケットが無い |
| Android | 9 以上は平文が既定で禁止なので、`network_security_config` で `127.0.0.1` と `localhost` だけ平文を許す | `shouldInterceptRequest` は要求の本文を渡さない（今の HTTP は GET だけなので当面は困らない） |
| secure context | `http://127.0.0.1` は仕様上「信頼できるオリジン」。Android の WebView（Chromium）は確実。WKWebView は実機で確かめる | 独自スキームが secure context と見なされるかは WebView 次第で、`crypto.randomUUID()` などが通らない恐れ |
| `web/` の変更 | 不要（デスクトップと同じ経路） | WebSocket の差し替え（接続・メッセージ・close・`bufferedAmount` の再現）と、それが壊れたときの切り分けが増える |
| 危険 | 同じ端末の他のアプリがループバックに届く → プロキシのトークンと `Host` の照合（§7.1）で守る | 他のアプリからは届かない |

**A 案を推奨する。** デスクトップと同じ仕組み・同じ試験で済み、`web/` に手を入れない。B 案は「他のアプリから届かない」利点はあるが、トークンで塞げる危険と引き換えに、WebSocket の再実装と secure context の不確かさを抱える。
A 案で WKWebView が `127.0.0.1` を secure context と見なさなかった場合に備え、`crypto.randomUUID()`（`web/client.mjs:3123`）には `crypto.getRandomValues` で作る代わりを置いておく（数行。ブラウザー版の LAN 利用でも効く）。それでも詰まる箇所が出たら B 案に切り替える（プロキシの内側 = トンネルとフレームはどちらの案でも同じ）。
iOS も A 案にした（2026-10-06、[ADR 0144](adr/0144-ios-remote-core-in-swift.md)）。背面で切れるのは中継への線で、これは B 案でも同じく切れるので差にならない。A 案で増えるのは、前面に戻ったときに同じポートで待ち受け直すことだけ。

実装（Android、2026-09-23、issue #16）:

- **端末側は Kotlin に移した**（`mobile/android/remote-core/`）。JS のモジュールをアプリの中で動かす案（nodejs-mobile・隠した WebView）は採らない。nodejs-mobile は Node 一式（ABI ごとに数十 MB）を抱え、プロセスに 1 つで作り直せず、Android 15 以降の 16 KB ページの要件を外の prebuild に頼ることになる。隠した WebView は `node:crypto`・`node:http`・`ws` の代わりが要り、待ち受けと中継への線はどのみちネイティブで、フレームごとに JS と行き来する糊の方が本体より大きくなる。iOS も Swift で書き直すので、重なるのは同じ量。取り決めのずれは共有のベクトルと、Node の中継・ホストとの往復の試験で押さえる
- 移したもの: `X25519.kt`（JCA の `XDH` だけ。生の鍵は noise.mjs と同じ PKCS#8 / SPKI の前置きで出し入れ。RFC 7748 のベクトルで確かめる）、`Noise.kt`、`Frames.kt`、`Channel.kt`（1 本のスレッドの `Loop` に閉じ込める。Node のイベントループの代わり）、`RelaySocket.kt`（OkHttp 4.12.0。届いた順に溜め、聞き手を付けてから流す）、`Pairing.kt`、`DeviceLink.kt`、`DeviceProxy.kt` + `WebSocketFrames.kt`（127.0.0.1 の HTTP/1.1 と RFC 6455 の小さなサーバー。認証・`Host` の照合・GET/HEAD だけ・案内のページはデスクトップと同じ。HTTP の応答はどれも `Connection: close`）、`RemoteDevice.kt`（`hosts.json` はデスクトップと同じ形、秘密は `secrets.bin` に封じる）
- 試験（`cd mobile/android && ./gradlew :remote-core:test`、JDK 17 以上。`mobile/node_modules` と `cap sync` の生成物が無い checkout・worktree では `:app` の設定評価が `cordova.variables.gradle` が無くて落ちるので `--configure-on-demand` を付ける。2026-10-01）: ベクトル（cacophony の IK / IKpsk2、Pleiad の導出、フレーム 17 例）、メモリの管でつないだチャネル（窓より大きい本文・大きい WebSocket のメッセージ）、**Node の本物の中継と fake のホストとの往復**（`InteropTest`。`mobile/scripts/fake-host.mjs` を子プロセスで立て、ペアリング・プロキシの認証と防火壁・`/ws` の `ready` とコマンド・900 KB のメッセージ・取り消しまで。`node` が無ければ飛ばす）。`npm test` の `mobile-shell` は plyRemote の形・平文の許可・版の固定・殻の辞書を見る
- 資格情報: `noBackupFilesDir/remote/`。秘密は Android Keystore の AES-256-GCM の鍵で封じる（`KeystoreCipher`）。Keystore の鍵はバックアップされないので `allowBackup=false` と data extraction rules でバックアップ・端末の移行から外す
- 平文: `network_security_config` で `127.0.0.1` と `localhost` だけ（ループバックのプロキシと、試験で `adb reverse` した中継。`localhost` は可視化を描く隔離の origin の 2 つ目の待ち受け、[ADR 0295](adr/0295-pleiad-page-origins.md) §5.3）。利用者の入れた CA は信じない
- 待ち受けのポート（2026-10-09）: `DeviceProxy.bindListener` が `reuseAddress = true` で前回のポートを取り直す（iOS の `SO_REUSEADDR` と同じ。付けないと、閉じた直後の再起動で TIME_WAIT が残り、別のポートに落ちてオリジンが変わり、`agent-host-current` などの localStorage が消えて新しい会話が開いていた）。それでも取れなければ 250 ms 置きに 6 回やり直し、それでもだめなら今まで通り空きポートへ落ちる
- 殻の画面（`mobile/www/`）: ホスト一覧（状態・最後に使った時刻・「…」で名前を変える / 削除）、「ホストを追加」（ML Kit の `scan()` で QR、カメラの許可を求め、Google のスキャナーのモジュールが無ければ入れ始める。貼り付けも可）、ペアリング中は確認コード 6 桁と「やめる」。`pleiad://pair?...` のリンク（端末のカメラで QR を開いたとき）でも開き、そのときとペアリング済みのホストのときは先に確かめる。文言は殻の辞書 `mobile/www/i18n.js`（ja / en）、ネイティブは失敗を決まったコードで返して殻が訳す
- ホストの窓（`HostActivity`）: Capacitor の入らない素の WebView で `http://127.0.0.1:<p>/?token=…` を開く。入れるのは `window.plyRemote` だけで、`WebViewCompat.addDocumentStartJavaScript` と `addWebMessageListener` をどちらもプロキシのオリジンに限り、受け口は本体フレームからのメッセージだけを受ける。形は `{ hostId, hostName, relay, device, shell: 'mobile', status(), onStatus(fn), retry(), backToHosts(), closeWindow(), setTheme(dark, { top, bottom }) }`（`closeWindow` = `backToHosts`。凍結し再定義できない。`setTheme` は画面の配色と上端・下端の地の色 `#rrggbb` を殻へ知らせる口）。帯のバッジはこれでデスクトップと同じ部品が動く
- 戻るボタン・画面端のスワイプ: まず画面に取り消せる `plyremote:back` のイベント（`window`）を投げる。web/ は開いている面を手前から 1 つ閉じる（ダイアログ → メニュー・浮く面 → ファイルのプレビュー・設定 → 引き出し。client.mjs の `watchShellBack`）。`preventDefault()` されなければアプリを背面へ回す（`moveTaskToBack`）。**ホスト一覧へは戻らない**（2026-09-24。戻るのはタイトルの下のホスト名と「…」の「ホスト一覧に戻る」だけ。スワイプのたびに一覧へ落ちて会話を開き直すのを避ける）。窓を離れたらその窓の持ち分を手放し、プロキシを閉じるのは最後の持ち主が離れたとき（下の項）。前面に戻ったとき `offline` / `host-offline` なら待たずに張り直す
- プロキシの持ち主は窓ごと（`RemoteDevice` のリース）: 同じホストの窓は 2 枚あり得る（通知から `pleiad://open?h=…` で開き直したときなど、片方が閉じる前にもう片方が開く）。`HostActivity` は `device.open(hostId, via, this)` で自分を持ち主として登録し、終わるときは `device.release(this)` で自分の持ち分だけを手放す。最後の持ち主が離れて初めてプロキシが閉じるので、終わりゆく古い窓の `close` が、開きゆく新しい窓がすでに掴んだプロキシを閉じて `ERR_EMPTY_RESPONSE` にすることはない（以前は `onDestroy` が `device.close(hostId)` を投げ、先後によってそうなっていた）。プロキシの表を触る操作（`open`・`release`・`close`・`remove`・`closeAll`・経路と状態の問い合わせ）はすべて `proxyLock` で直列にし、閉じる・張り直しの仕事はロックの中で待たない。`close`・`remove`・経路の切り替えは持ち主の有無にかかわらず閉じ、その窓の後から届く `release` は何もしない。読み込みが本体フレームの接続系エラー（`ERR_EMPTY_RESPONSE`・`ERR_CONNECTION_REFUSED` など `ERROR_CONNECT` 系）で落ちたときは、プロキシを開き直して（生存中なら再利用）1 回だけ読み直す。まだ画面に届いていない `&open=` は再読み込みの URL に付け直し、オリジンが変わったときは `plyRemote` の注入も新しいオリジンに張り直す
- 起動時に前回のホストを開く（2026-10-01）: ランチャーから起動したときは、ホスト一覧ではなく最後に使ったホストの窓を開く（一覧はその下に残る）。ホストの窓（`HostActivity`）を開いたら、そのホストの ID だけを `SharedPreferences`（`ResumeStore`）に覚える（秘密は含まない）。最後の会話は web/ の `agent-host-current`（localStorage）が復元するので、殻は会話を覚えない（プロキシのポートはホストごとに覚えているので、オリジンが変わらず localStorage が残る）。覚えたホストは次のとき**消す**: 「ホスト一覧に戻る」（`backToHosts` / `closeWindow`）、窓がまだ無いときの戻るボタン、ホストの削除、覚えたホストが未登録・取り消し済みと判ったとき。戻るボタンでの背面（`moveTaskToBack`）・OS による終了・最近使ったアプリからの消去では消さないので、次の起動でまた同じホストが開く。開くのは、画面が復元でない（`savedInstanceState == null`）・起動の intent が `ACTION_MAIN`（`pleiad://pair` のリンクでの起動ではない）・覚えたホストが登録済みで取り消されていない、のすべてを満たすときだけ（`remote-core` の `ResumePolicy`。JVM の試験つき）。それ以外は今までどおり一覧を出す。判定は `MainActivity.onCreate` の先頭、Capacitor の WebView を作る前に行って `HostActivity` を起こす。ランチャーの入口は `MainActivity` とは別の `LauncherActivity`（画面を持たない透過のトランポリン、`standard`）に分けてある（2026-10-20、[ADR 0237](adr/0237-android-launcher-trampoline.md)）。`singleTask` の殻を入口にすると、OS がタスクの上の画面（ホストの窓）を終了させてから `onNewIntent` に `ACTION_MAIN` を届けるので、アイコンを押すたびに窓が作り直されていた。入口が透過の画面なら、既存のタスクへのタップはそのタスクを前へ出すだけ（上に置かれた入口がすぐ閉じる）で、生きているホストの窓が最近使ったアプリから戻ったときと同じくそのまま出る。新しいタスクのときだけ入口は起動を `MainActivity` へ渡して閉じる（分岐は `ResumePolicy.launcherRoute`）。`MainActivity` は `singleTask` のままなので、`pleiad://pair`・`pleiad://open` のリンクは従来どおり既存のインスタンスの `onNewIntent`（または新規の `onCreate`）へ届く。殻へ `ACTION_MAIN` が届く経路（明示のコンポーネント起動）でも同じ判定でホストの窓を開き直す（`FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY` の付いた履歴からの復元は開き直さない。`ResumePolicy.isLauncherStart`）
- オフライン・取り消しの案内（`DeviceProxy.unavailablePage`）には「ホスト一覧に戻る」のボタンを置く（2026-10-01）。ホストがつながらないまま自動で開いた窓から一覧へ出る口が、これしか無いため。ボタンは `window.backToHosts`（ホストの窓が入れる。上の「ホストの窓」の項）があるときだけ出し、押すと一覧へ戻って覚えたホストも消す。案内のページはプロキシ自身が返す応答で CSP を付けていないので、インラインのスクリプトで足りる。5 秒ごとの再読み込みはそのまま（取り消し済みは再読み込みしない）。文言は `ProxyTexts.backToHosts()`（アプリは `strings.xml` の `remote_back_to_hosts`。画面の `remote.backToHosts` と同じ）
- 画面の端: 状態バー・ナビゲーションバー・切り欠きの下には画面を描かない（2026-09-24。それまでは edge-to-edge で web/ の `env(safe-area-inset-*)` に任せていたが、全面に重なる面（ファイルのプレビューなど）や WebView の版によって状態バーの時刻とタイトル・本文が重なった）。殻が WebView をバーとキーボードの分だけ内側に寄せ、insets を消費するので web/ の `env(safe-area-inset-*)` は 0 になる。バーには色だけを塗る: 状態バーは画面の上端の地の色、ナビゲーションバーと左右は下端の地の色（画面が `plyRemote.setTheme(dark, { top, bottom })` で知らせる。client.mjs の `paintShellTheme` が上端・下端の中ほどの要素の地の色を読み、脇・設定の開閉と幅の変化で送り直す）。記号の明暗も画面の配色に合わせる（初めは OS の明暗と紙の色。`HostActivity.applyBars`）。**殻の作り直しが要る**。`window.backToHosts` も `plyRemote.backToHosts` と同じものを入れる（web/remote-badge.mjs が両方を見る）
- 添付は WebView のファイル選択（`#fileIn`）。複数選択の返りは結果 intent の `clipData` に入り `getData()` は空なので、殻は `remote-core` の `PickedFiles` で読む（`FileChooserParams.parseResult` が `getData()` しか見ない WebView の版では複数選択がキャンセル扱いになった。2026-10）。複数選択の要求（`MODE_OPEN_MULTIPLE`）では `EXTRA_ALLOW_MULTIPLE` を殻が付け直す（`createIntent()` が付けない版がある）。ダウンロードは DownloadManager にプロキシの Cookie を付けて渡す。リンクと可視化の「広げる」は §8.5
- 版: Capacitor 8.5.2、@capacitor/app 8.1.1、@capacitor-mlkit/barcode-scanning 8.2.1、AGP 8.13.0、Gradle 8.14.3、Kotlin 2.2.21、OkHttp 4.12.0、compile / target 36、**minSdk 33**。アプリ ID `dev.pleiad.android`（iOS の Bundle ID は `dev.pleiad.app`。2026-10-23 に Android だけ変えた。`docs/android-releases.md`「Google Play」。デスクトップは `jp.ply.desktop`。ストアに出す前に揃えるか決める）

- ビルドと手元の確認: `cd mobile && npm ci && npx cap sync android && cd android && gradlew assembleDebug`（**JDK 21 以上**。Capacitor の `capacitor-android` が Java 21 でコンパイルするため、JDK 19 では「21は無効なソース・リリースです」で落ちる（2026-09-24）。`JAVA_HOME` を 21 以上に向けてから打つ。`local.properties` に `sdk.dir`）。`cap sync` を省くと `capacitor-cordova-android-plugins/cordova.variables.gradle` が無いと言って落ちる。Windows では `cap sync` が追跡中の `app/capacitor.build.gradle` と `capacitor.settings.gradle` を改行だけ書き換えるので、`git checkout --` で戻してからコミットする。本番の中継を使わずに確かめるなら `node mobile/scripts/fake-host.mjs --relay-port 8787` と `adb reverse tcp:8787 tcp:8787` で、端末の `http://127.0.0.1:8787` が手元の中継になる（出てくる `pleiad://pair?...` を `adb shell am start -a android.intent.action.VIEW -d '<それ>'` で渡すか貼り付ける）
  - 画面を押して確かめるときは、ホストの窓の WebView の DevTools の口を使う（2026-09-27）: `adb -s <serial> forward tcp:9333 localabstract:webview_devtools_remote_$(adb -s <serial> shell pidof dev.pleiad.app)` の後、`http://127.0.0.1:9333/json/list` の `webSocketDebuggerUrl` へ CDP でつなぎ、`Runtime.evaluate` で要素の位置を取って `Input.dispatchTouchEvent` で押す（押したことになるので `window.open` も通る）。外へ出たかは `adb logcat` の `START u0` と `dumpsys activity activities` の `topResumedActivity` で見る。`adb` は `-s` を付ける（一時的に「more than one device」で落ちる）。使ったスクリプトは `temporary/scripts/remote-links-*`
  - `fake-host.mjs` は標準入力が閉じると止まるので、バックグラウンドでは `tail -f /dev/null | node mobile/scripts/fake-host.mjs …` で立てる。先頭のコメントにある `login` のコマンドは無い。会話を作ってターンを流すスクリプトは、先に `authLogin { backend: 'fake' }` を送る（送らないと `runTurn` が返らない）

実装（iOS の第 1 段階、2026-10-06。[ADR 0144](adr/0144-ios-remote-core-in-swift.md)）:

- **端末側を Swift に移した**（`mobile/ios/remote-core/`。Swift Package `PleiadRemote`、iOS 16・macOS 13 以上）。Android の `remote-core` と 1 対 1: `X25519.swift`・`Noise.swift`・`Frames.swift`・`Channel.swift`・`Loop.swift`（直列の DispatchQueue。Kotlin の `Loop` の代わり）・`RelaySocket.swift`・`Pairing.swift`・`DeviceLink.swift`・`DeviceProxy.swift` + `WebSocketFrames.swift`・`Socket.swift`・`Policies.swift`（`LinkPolicy`・`ResumePolicy`）・`RemoteDevice.swift`。通知（`Notify*`）は移さない（iOS は通知の対象外。ADR 0086）ので、ホストの `ready` の `notify` は見ず、`notifyRegister` も送らない
- Android と違うところ:
  - 待ち受けは BSD ソケット（Windows は Winsock）で `127.0.0.1` だけ。POSIX では `SO_REUSEADDR` を付け、前面に戻ったときに TIME_WAIT が残っていても同じポートで待ち受け直せるようにする（Windows では付けない。ほかのプロセスが同じポートを取れてしまうため）
  - 中継への線は、Apple の上では `URLSessionWebSocketTask`（Cookie・キャッシュなし、転送は断る）。Apple 以外では `ws://` の IPv4 のループバックだけに張れる小さな RFC 6455 のクライアント（手元の試験のためだけ。書き込みが同期なので `bufferedAmount` は常に 0）
  - **前面に戻ったら**殻が `RemoteDevice.resumeForeground()` を呼ぶ。開いているプロキシを同じポートで待ち受け直し（iOS は止めたアプリの待ち受けのソケットを回収する）、中継への線を確かめる（`DeviceLink.checkNow`。「つながっている」のままなら PING を送り、3 秒で PONG が無ければすぐ張り直す。offline・host-offline はすぐ張り直す。revoked はそのまま）。ポートを移らざるを得なかったホストを返すので、殻はそのホストの窓を新しい `url` で読み直す
  - JSON は小さな自前の読み書き（`JSON.swift`。Darwin の NSNumber と Bool の取り違えなど、`JSONSerialization` の癖を避ける）。秘密（端末の静的鍵・中継用トークン）は 1 つの JSON にして `SecretVault` に預ける。試験は `FileVault`、殻は Keychain（[ADR 0174](adr/0174-ios-capacitor-shell.md)）。`hosts.json` は Android・デスクトップと同じ形
  - ペアリングで名乗る種類は `ios`（ホストの端末一覧では「iPhone」。iPad でも同じ）
- 試験（`cd mobile/ios/remote-core && swift test`）: ベクトル（RFC 7748、cacophony の IK / IKpsk2、Pleiad の導出、フレーム）、自前の JSON、メモリの管でつないだチャネル、`LinkPolicy`・`ResumePolicy`・案内のページ・QR とつなぎ先の URL（Android の試験と同じ例）、**Node の本物の中継と fake のホストとの往復**（`InteropTests`。Android の `InteropTest` と同じ筋書きに、`resumeForeground()` で同じポートに戻り Cookie がそのまま効くことを足した）と、`cleanLabel`・`normalizeRelayUrl` を同じ入力で `core/remote/pairing.mjs` と突き合わせる試験。往復の試験はルートの `npm ci`（worktree 内にも依存をインストールする）が要る。`node` が無ければ飛ばし、`PLEIAD_INTEROP=on` なら落とす（`off` なら飛ばす）
  - Windows: Swift の Windows 版の toolchain（`winget install --id Swift.Toolchain`。Visual Studio の C++ のビルドツールと Windows SDK が要る）で、swift-crypto を使って全部通る（2026-10-06、Swift 6.4.0。初回は BoringSSL のビルドで数分）。Git Bash から打つときは `SDKROOT`（ユーザーの環境変数にある）と toolchain・runtime の `usr/bin` を PATH に足す
  - macOS: `.github/workflows/ios-remote-core.yml`（`macos-15`・Xcode 16.4 に固定）が、CryptoKit・`URLSessionWebSocketTask`・Darwin のソケットの経路の `swift test` と、iOS シミュレーター向けのビルドを回す。`mobile/ios/**`・共有のベクトル・`fake-host.mjs`・`core/remote/**`・`relay/server.mjs` の変更で走る
- 待ち受けを閉じるときは、`accept` を 250 ms ずつの `poll` で待たせ、その区切りで閉じる（ブロックした `accept` の下でハンドルを解放すると、番号が次の待ち受けに使い回されて古い `accept` のループに渡る）。つないだソケットは、読み書き中のスレッドが居る間はハンドルを解放しない（`shutdown` で起こしてから、最後の使い手が閉じる）
- Android とのずれ（2026-10-06 に見つけた。Android 側は直していない）: Kotlin の `PairingCodec.cleanLabel` の `\s+` は java.util.regex の ASCII の空白だけなので、名前の中の U+3000・U+00A0 などの連なりを 1 つの空白に詰めない。Node（JS の `\s` は Unicode の空白）と Swift は詰める。ホストは届いた端末名を自分の `cleanLabel` で整え直すので、違いが残るのは Android の中で付けた名前（名前を変える）の表示だけ。また `DeviceProxy.bridge`（Kotlin）は、ローカルの WebSocket を閉じたあと、受け口を差し替えるまでの間に届いたホストのメッセージの窓を返さない（チャネル全体の窓が、張り直すまでその分だけ減る）。Swift は差し替えた後にもう一度残りを返す
- 第 2 段階（[ADR 0174](adr/0174-ios-capacitor-shell.md)）: `mobile/ios/App/` の Capacitor の殻（SPM）、Keychain の `SecretVault`、AVFoundation の QR、ホストの窓（WKWebView・`window.plyRemote`・シーンの前面復帰・一覧へ戻る）、ATS の `NSAllowsLocalNetworking` を実装。`ios-app.yml` が署名なしのシミュレーター向けビルド・単体試験を行う。TestFlight は秘密が揃った手動実行だけ進む雛形。登録後の設定・実機確認は [ios.md](ios.md)。WKWebView の secure context は実機での確認を残す（§11 の 4）

App Store の審査: 殻がホスト一覧・QR ペアリング・Keychain の保管・接続の案内を持つ「自分のホストのクライアント」として出す（中身の無い殻の扱いを避ける）。審査用に fake バックエンドで動くデモのホストと、ペアリング済みの状態を用意する。

### 8.4 スマホで全機能を使うための画面の手直し

`web/` の変更（`plyRemote` の有無ではなく画面の幅・入力の種類で効かせる。ブラウザー版の狭い窓にも効く）:

- **脇のスワイプ（承認済み（2026-10-23））**: 700px 以下では本文のどこからでも右へ引いて開き、開いた脇は左へ引いて閉じる。判定・追従・除外は [design-system.md「狭い画面・タッチ」](design-system.md#狭い画面タッチ2026-09-23) と [ADR 0262](adr/0262-open-sidebar-with-right-swipe.md)。Android は `systemGestures` から WebView の外側の余白を引いた領域を通知し、ページの `plyRemote.gestureInsets()` が現在の CSS px で `{ left, right, bottom }` を返す。回転などの領域変更も通知する。左右 24px・下端 28px と通知値の大きい方を開始対象から外し、通知のない殻・ブラウザーは既定の幅を使う。システムの「戻る」の除外領域は設定せず、`plyremote:back` も維持する。
- **脇の折りたたみ**: 700px 以下（`web/style.css:733`）で脇を会話の上に重ねる引き出しにし、会話・チャンネル・スレッドへ移ると閉じる（開閉・フィルター・「…」では閉じない）。開閉は今の `#openSidebar` / `#closeSidebar`
- **「…」ボタン**: 右クリック（`web/side.mjs:224,363,445,705`）とドラッグ（状態・グループへの移動）でしか届かない操作に、行・状態の見出し・グループの見出しの「…」を足し、同じメニューを開く。iOS は長押しで `contextmenu` が出ないため。`hover:none` では常に見せる。子メニューはタップで開く（`web/context-menu.mjs:76` はタッチでホバーを無視するので、`openSub` をタップで呼ぶ）。ホバーでしか見えないグループの ＋（`web/style.css:190`）も `hover:none` で常に見せる
- **入力欄の文字 16px 以上**: `pointer:coarse` のときだけ入力欄・検索・combo を 16px（`--fs` は 14px、`packages/design-tokens/tokens.css:78`）。iOS の自動拡大を防ぐ
- **画面下端**: `viewport-fit=cover` と `env(safe-area-inset-*)` を入力欄の下・上端の帯・引き出しに、高さは `100dvh`
- 会話の左の 72px の溝（`web/style.css:385-390`）を狭い画面で縮めるのは任意（筋と節の位置に効くので、見た目の確認をしてから）

実装（2026-09-23、#16 の web 側）: 上の通り。加えて、タイトル行の右端に「この会話の操作」の「…」（700px 以下とタッチ）、タッチの長押しで右クリックと同じメニュー（`web/long-press.mjs`。Android の OS の長押しと二重にならない）、指で開いた子メニューは入力欄にフォーカスしない、`crypto.randomUUID` の代わり（`web/dom.mjs` の `randomId`、§8.3）、モバイル版の殻の上端のホスト名の帯（`web/remote-badge.mjs` の `setupHostBar`。`plyRemote.backToHosts` か `window.backToHosts` を呼ぶ）。見た目の決まりは docs/design-system.md「狭い画面・タッチ」

起動と引き出しの手直し（2026-10-09、承認済み。モック `temporary/mockups/mobile-ux.html` の 02・04・05）:

- **前回の会話を開く**: ポートが同じでも localStorage に前回の会話が無いとき（ポートが変わった・消された）、`plyRemote.shell === 'mobile'` の殻の中だけは新しい会話ではなく**最後に動いた会話**を開く（`mostRecentSession`）。ブラウザー版・デスクトップ（遠隔の窓も）は今まで通り。前回の会話が一覧の件数の外でも、`loadSession` が通れば「ある」と見て開く（一覧に無いことで `startNew` に落とさない）
- **つなぎ中の見た目**: 前回の会話の題を `agent-host-current-title` に覚え、殻では「新しいセッション」ではなくその題と本文の骨組みを出す（`paintBootSkeleton`）。題は選んだ会話・題の変更のたびに書き直す
- **早取り**: `ready` の直後に、前回の会話の `loadSession` を一覧の取得と並べて送る（`startBootPrefetch`）。一覧が届いて会話があれば、その結果をそのまま使う（`sessionLoads` に載せるので二重に描かない）。一覧後の `backends`・`modes/models`・`running` は、互いに待たない分を並べて送る
- **脇のパネルは勝手に閉じない**: 起動・つなぎ直し・`?open=` の `select` / `startNew` は `keepDrawer` で引き出しを閉じない。行を押して選ぶ道だけが閉じる
- **一覧は 1 回だけ描く**: 会話とスレッドの両方が届くまで骨組み（`side.skeleton()`。`aria-busy`）を出し、揃ってから 1 回描く（片方だけで描いて後でもう一度描き替えない）
- **タップの反応**: 引き出しの開閉は `side-open` と `aria-expanded` だけをタップの中で切り替え、一覧の描き直し・背後の `inert`・フォーカスは次のフレームの後（`settleDrawer`）へ回す。開く動きは次のコマで始まる。Tab は開いている間は脇の中だけを巡り、読み上げの扱いも変えない。連打しても最後の状態に落ち着く（300 ms の安全の timer が rAF の止まった背面でも後始末を通す）


### 8.5 会話のブラウザーとリンク

リモートの端末でも、その会話の Chrome のタブを使う。Web・HTML はホストの Chrome の映像で見て、ファイル・フォルダー・git・プラグインは端末内の Pleiad のページで読む。ホストの localhost のリンクを端末自身の localhost に開き直さない。Chrome が無いホストでは、Web のリンクは端末の既定のブラウザーへ、ファイルなどは本体の iframe へ開く。

端末内のファイルのページは、本体と同じ出どころの `/_pleiad/` を使う。端末の Cookie で入り、ホストの本体の鍵は端末へ渡さない。ホストへの転送では入口が鍵を付け直す。URL に `?token=` を入れない。端末内の入口は GET・HEAD、Host・Cookie と `Sec-Fetch-Site` を検査する。`Sec-Fetch-Site` はホストの入口と同じく `same-origin`・`none` と、ヘッダーの無い要求だけを通し、`same-site`・`cross-site` は 403 で断る（Node・Android・iOS の端末内プロキシで同じ）。通した要求のこのヘッダーはホストへの転送にも付け、ホストの入口も同じ検査をする。ホスト側の規則は [会話のブラウザー](inapp-browser.md#pleiad-のページと認証) を参照。

隔離した HTML と可視化は、端末内にも別のリスナーを立てる。許すのは `/viz/` と `/f/` だけで、任意の URL やポートを中継しない。端末とホストの両方で転送先を検査し、本体の Cookie を隔離の入口へ渡さない。ページ内のポートは端末内の値へ置き換え、CSP も合わせる。

ホストの側の隔離の出どころはアプリごとの `<印>.localhost`（`core/isolated-origins.mjs`）だが、スマホへ渡す URL の名前は `localhost` にし、port は端末内の隔離リスナーの値にする。会話・右パネルの可視化 iframe、`pageOpen` の HTML・可視化の応答、`api/html-key`・`api/recent` に同じ原則を適用する。WebSocket の応答は対応する `pageOpen` の要求と照合し、ホストの隔離リスナーを指す `/f/`・`/viz/` の URL だけを変換する。外部 URL や本体の URL は変えない。端末内ではアプリ同士の保存は分かれないが、URL の鍵の検査は変わらない。Android・iOS の端末内の入口は `localhost:<p2>` の Host だけを受ける。応答の CSP に `http://*.localhost:<port>` が含まれるときも端末内の port に書き換える。

ページの返送量は、ファイルのページと API が 8 MiB、raw の取得と隔離の資源が 32 MiB までにする。ホストの接続口と端末内プロキシの両方で検査し、超えた応答は止める。暗号化したまま運ぶ中継サーバーは本文を解釈せず、既存のフレームの大きさと接続の認証を検査する。

Chrome の映像と入力は、既存の暗号化された WebSocket の道を使う。見る画面ごとに返事待ちの 1 枚だけを送り、古い映像を最新で置き換える。画質は 7 段で自動調整し、遅い端末がほかの端末を待たせない。映像だけの帯域の上限はまだ設けず、送信量を記録する（[ADR 0297](adr/0297-screencast-ack-paced-quality.md)）。

スマホの入力欄の上にはホスト名・アドレス・タブの数・⋮ の帯を出す。タブの数から縮小画像の一覧を開く。人が入力や移動でタブに触ったら、そのタブだけ人の操作にする。最後の操作から 60 秒で戻し、`hand_to_user` の依頼中と PC の窓を出している間は戻さない。「止める」は会話全体に効く。

スマホの文字は、ページの入力位置に重ねた透明な入力欄から直接送る。入力モード・確定キーと日本語の変換を合わせ、既存の値は写さない。パスワードの欄も `type=password` の欄から直接送り、打っている間だけパスワード管理・パスキーが使えない案内をキーボードの上に出す。キーボードの出入りではページの大きさを変えず、映像を手元で動かす。JavaScript の確認・選択肢・ファイルの選択はシートにする。端末で選んだファイルは 10 個・合計 8 MiB までホストへ送り、ホストのパスを返さない。

外で開く操作は URL のメニューから選ぶ。端末の既定のブラウザーには、資格情報を含まない http(s) の Web リンクだけを渡す。ホストのファイルを既定のアプリやエクスプローラー／Finder で開く操作は、リモートには出さない。可視化は認証した端末内の表示で読み、外部のブラウザーへ本体の鍵や Cookie を渡さない。

### 8.6 画面の殻を端末に持つ（2026-10-09、[ADR 0181](adr/0181-mobile-static-shell-cache.md)）

端末内プロキシは、ホストの `web/` の静的ファイル一式（画面の殻）をホストごとに 1 本の束で保存し、ページの読み込みのたびに版だけを確かめて、自分で返す。それまでは起動のたびに 243 本（4.4 MB）を 1 本ずつ中継の往復で取っていた。

- **ホストの口** `GET /static-bundle?have=<key>`（`core/static-bundle.mjs`）: ホストのトークンの確かめの後ろ（無ければ 401。§4.2 の接続口がトークンを差し込むのはほかの要求と同じ）。`have` が今の key なら 304（本文なし）、違えば 200 で束。応答の見出しは `x-pleiad-bundle-key`・`cache-control: no-store`・`vary: accept-encoding`。入れるのは静的ファイルの口が配るもののうち拡張子が MIME にあるもの全部と `/vendor/i18next.mjs`（PDF.js・可視化の写しなどは入れない）。`index.html` は配るときと同じ `pleiad-build` の置き換え済み。要求のたびに `web/` の大きさと更新時刻を見て、変わっていれば作り直す（`web/` をディスクから読み直す開発の流れでも、次の読み込みで新しい key）。今の `web/` で束は約 5.05 MB、gzip で約 1.44 MB。ふつうの静的ファイルの応答は変えない
- **束の形**（`core/remote/static-bundle.mjs`）: `"PLSB"` | u32（BE）の見出しの長さ | 見出しの JSON `{ format: 1, key, files: [{ path, type, size }] }` | 本文を files の順に。key は files の順に `"<path>\n<type>\n<size>\n"` と本文の SHA-256 の hex（中身から決まるので、版の番号に頼らない）。読む側は magic・見出し・パス（`/` で始まり英数字と `._-/`、`..` 無し）・type の改行・大きさ・余りのバイト・key を全部確かめ、1 つでも合わなければ使わない。上限は展開の前後とも 64 MiB
- **端末の保存**: `<端末の保存場所>/static/<hostId>.bin`（圧縮しない束。原子的に置き換える）。デスクトップ版の端末は `core/remote/device.mjs` の保存場所、Android は `noBackupFilesDir/remote/`、iOS は Application Support の `remote/`。ホストを削除すると消す。読み込んで確かめに通らないファイル（途中で切れた・壊れた）は使わず、`have=` を空にして取り直す
- **確かめる時**: `/` か `/index.html` の要求が来るたび、チャネルが ready になった後で 1 往復（`core/remote/static-cache.mjs`、`StaticCache.kt`、`StaticCache.swift`）。304 なら持っている束、200 なら新しい束を保存して使う。それ以外の静的ファイルの要求は直近の確かめの答えを待って使う（同時に来た要求は同じ 1 回を待つ）。オフラインの扱い（案内のページ）は今までと同じ
- **束から返すもの**: GET・HEAD で、クエリが `token` だけ（ほかのクエリがあれば流す）、パスが束にあるもの。トークン・`Host`・メソッドの照合はプロキシが先に行う（§7.1）。返すときの見出しは `content-type`・`content-length`・`connection: close` と、`token` のクエリが正しいときだけプロキシ自身の Cookie。ホストのトークンは端末に出ない。束に無いもの（`/ws`・API・PDF.js など）と、束が使えないときは今までどおりホストへ流す
- **古い版との組み合わせ**: 古いアプリは `/static-bundle` を呼ばないので今までどおり。古いホストは 404 を返すので、新しいアプリは保存せずに 1 本ずつ流す。どちらも遅いだけで動く。ホストを新しくした後の最初の読み込みで束を取り直し、`pleiad-build` の読み直し（docs/zero-downtime-update/design.md §8）もそのまま効く
- **転送の圧縮**: `/bulk/<id>`（§4.3 の大きい返事、ADR 0179）と同じ決まりにそろえる。要求の `accept-encoding` に gzip があればホストは gzip（水準 6）で縮めて `content-encoding: gzip` を付け、無ければ縮めない。縮めた本文は版ごとに 1 回だけ作る。接続口（`core/remote/forward.mjs`）は `accept-encoding` を通し `content-encoding` を返すので、圧縮の決まりは `/bulk/` と束で 1 つ。Node・Kotlin・Swift とも `accept-encoding: gzip` で取る（Swift は Compression に頼らない自前の inflate で戻すので、Windows・Linux の試験も gzip を通る。ADR 0181）。読む側は `content-encoding` が無い・`identity`・`gzip` 以外を使わず、展開も 64 MiB で止める
- デスクトップ版・ブラウザーの直のつなぎは束を使わない（ホストの静的ファイルの口のまま）。デスクトップ版のリモートの窓（`core/remote/device.mjs` のプロキシ）は束を使う
- 試験: `tests/unit/remote-static-bundle.mjs`（形・壊れた束・ホストの口の 304/200/401・作り直し・端末のプロキシで束から返す・古いホスト・古いアプリ・取り消し）、`StaticCacheTest`（Kotlin）・`StaticCacheTests`（Swift）と、両方の `InteropTest(s)`（Node の本物のホストの束を保存し、`index.html`・`client.mjs` が同じ中身で返り、ホストの削除で消える）

### 8.7 ブラウザーの殻とホストの画面

殻は `web/remote/` のブラウザー用部品を版を固定して配る。殻と各ホストの画面にはそれぞれ別のオリジンを使う。殻のオリジンから `mountBrowserHost({ iframe, hostOrigin, account, hostId, hostKey, relayUrl, name, getTickets, onStatus })` を呼ぶ。`account` はアカウントごとの保存領域を分ける識別子で、`hostKey` はホストの X25519 公開鍵。通信 Worker は、秘密鍵を取り出せない `CryptoKey` と固定したホスト公開鍵を、殻の IndexedDB にアカウント・ホストごとに保存する。`getTickets({ hostId, devicePub, origin, prove })` は券の発行と殻の認証を担当し、`prove(challenge)` で鍵の所持証明を得る。取得に失敗した場合は `{ error, retry }` を返せる。`onStatus` の `waiting` には表示用の `code` が入り、`stopped` には終了の `reason` が入る。ホストの表示を外すときは `mountBrowserHost` が返した `close()` を呼ぶ。

ホスト専用のオリジンの `/_pleiad-remote/loader` は殻から開く iframe を返す。そのページのモジュール `/_pleiad-remote/loader.mjs` から `startHostLoader({ shellOrigin, view, status })` を呼ぶ。`view` はその中に置く画面用 iframe。`/_pleiad-remote/` に `browser-loader.mjs`、`browser-service-worker.mjs`、`browser-wire.mjs`、`browser-recover.mjs`、`browser-static-bundle.mjs` を配り、Service Worker の応答に `Service-Worker-Allowed: /` を付ける。ローダーを埋め込める出どころは殻の正確なオリジンに制限する。ホスト側の公開 HTTP はこの起動用ファイルだけを配り、アプリの画面やファイルの要求にはアクセスを許さない。

ブラウザーの画面を開くたびに、ホスト専用オリジンの Service Worker が承認済みの接続を使って `/static-bundle?have=<保存済みの版>` を 1 回確かめる。版が同じなら 304 の後、§8.6 と同じ束から HTML・JavaScript・CSS などを返す。初回と更新時は gzip で取得し、対応するブラウザーでは `DecompressionStream` で展開する。束はホストのオリジン上でアカウント・ホスト・接続券のワークスペースごとに最新の 1 版を持つ。版と内容が合わないときは保存分を消して取り直し、束が使えなければ個別の要求に戻る。会話やファイルなどの動的な要求は、ホストの権限確認を通して毎回取得する（`no-store`）。 [ADR 0377](adr/0377-browser-remote-static-bundle.md)

ブラウザーの保存分は、接続の取り消しや接続の終端で画面の許可とともに取り消す。同じ接続でワークスペースが切り替わったときは以前のワークスペース分を消す。Plus の殻はログアウトの際、開いている接続を `close({ invalidate: true })` で閉じ、画面を閉じたホストも `clearBrowserHostCache({ hostOrigin, account, hostId })` で消す。権限変更を受けた際も同じ関数を呼べる。`onStatus` の `ready` に含まれる `workspace` を渡すと対象のワークスペースだけを消す。権限を再確認したうえで開き直すと、新しい接続で画面を取得する。

ホストと殻は別々に更新できる。どちらか一方が束に対応する前の版なら、画面は静的ファイルを 1 件ずつ取得する。`clearBrowserHostCache` と、開いている接続への `close({ invalidate: true })` は、削除を確認すると `true`、旧版のローダーが削除に未対応なら `false` を返す。削除の失敗や応答の期限切れはエラーになる。

Service Worker は、ローダーから渡された一回限りの目印で画面のタブを割り当てる。割り当てたタブのナビゲーションと同じオリジンの GET・HEAD を、タブ専用の `MessagePort` から暗号チャネルに流す。再読み込みで割り当てを引き継げない場合は、ローダーが画面のタブを照合し、新しい目印で開き直す。画面の `/ws` は同じチャネル上の仮想 WebSocket を使い、会話一覧などの脇を隠す。ダウンロードはチャネルでファイルを取得してからブラウザーの保存機能に渡す。ファイルの取得はホストのサイズ制限に従う。

ブラウザーの画面が切断中に接続を確かめると、Service Worker は `/auth-check` に 503 を返す。タブの割り当てが残っていれば再接続した経路を使う。Service Worker の更新などで割り当てが失われた場合は、ローダーに回復を頼み、接続の準備ができた時点で新しい目印を受け取って画面を開き直す。割り当てのない通常のタブは 403 で拒む。

承認済みの端末だけを開く操作では、殻は `mountBrowserHost` に `interactive: false` を渡せる。この場合、新しい鍵は PC に承認の窓を開かず、殻に `approval` を返す。初回の承認を受け付ける操作の既定値は `interactive: true`。

**ブラウザーの画面の構え（段 1）**は、1 つのホストを「土台」にし、ほかのホストを窓として重ねる。土台はクラウドのホスト（Pleiad Agent の環境）で、ページの会話・Bot・Pages・設定は土台に働く。PC のホストは窓ごとに別の接続を持ち（`createPlusHostTransport` の `openWindow(id, { frame, sessionId, onState })`。窓の iframe に 1 つの接続を満たす。返り値は `{ retry, approve, close, state }`）、最大 4 つまで開ける。前に出ていない窓も接続は保ち、描画だけを止める。閉じるのは接続を切るだけで、PC の作業は続く。開いている窓・位置・大きさ・最小化の状態は、アカウント（と組織）ごとに `pleiad.plusWindows.v1` へ残して、読み込み直しで戻す（それまでの「ホストを選んで読み込み直す」切り替えと `pleiad.plusHosts.v1` は無くなった）。クラウドを使えないアカウント（許可の一覧の外・クレジット切れ・止まっていて起動もできない）は、土台に今までの案内を出し、PC があれば最後に使った PC の窓を最大で自動で開く。窓の中の画面から `pleiad:open-cloud` を送ると、殻は窓を最小化して土台を前に出す（読み込み直さない）。見え方は docs/design-system.md「PC の窓」。

**ブラウザーで PC を使うワークスペース**は、Pleiad Plus にログインすると、設定 › リモートの「この PC へ」と「ほかの PC へ」の各 PC の設定ボタンから選べる。行の中の「この PC を使うワークスペース」で組織を選ぶと、そのワークスペースの実行場所に PC が加わる。既定は個人用だけで、組織が PC の利用を許可していない場合はチェック欄に理由が出る。選択を外すと、その組織のワークスペースからの次の接続や再接続は拒まれる。[ADR 0373](adr/0373-personal-pc-in-workspaces.md)

**ブラウザー接続の会話**は、PC が接続券で確認したワークスペースに属するものだけを一覧・表示・送信の対象とする。ブラウザーで新しく始めた会話はそのワークスペースに属する。これまでの会話と、PC の通常の画面から新しく始めた会話は個人用になる。PC を組織でも使えるようにしても、組織のブラウザーに個人用の会話は表示されない。殻はワークスペースを切り替えるときに前の接続を閉じ、選んだワークスペースの券で開き直す。

**タスクから会話を始めるとき**は、殻が選んだホストへの接続から `taskLink({ action: 'start', requestId }, { signal })` を呼ぶ。ホスト画面を表示する前の操作では、`mountBrowserHost` の `iframe` を省略できる。要求 ID はワークスペース側で発行し、再試行には同じ ID を使う。ホストは接続券のワークスペース、アカウント、ホストと、要求の権限を確認し、そのワークスペースに会話を一つ作って `{ sessionId }` を返す。

タスク連携の券を取る際、PC はログイン中の利用者と登録済みのホスト ID を照合する。クラウドのホストは、起動時の利用者・ワークスペース・自身の中継 ID を照合し、起動時の資格情報でクラウド用の券を要求する。 [ADR 0378](adr/0378-cloud-task-link-tickets.md)

**タスクから会話を開くとき**は、殻が `taskLink({ action: 'open', openRef }, { signal })` を呼ぶ。現在の接続と要求の権限をホストが再確認し、成功すると `{ sessionId }` を返す。殻はその会話をホストの画面で表示できる。ホストは会話の状態を短命の専用券で知らせる。通知にはホストの識別子、開くための参照、粗い状態、増加する版番号が含まれ、会話の題と本文はホストに置く。

**ブラウザー接続で使える範囲**は、ホストが受け入れの券から決め、`READY` の `browserAccess` で画面に知らせる（`core/remote/browser-workspace.mjs`、[ADR 0369](adr/0369-browser-remote-with-noise.md)）。

| 範囲 | 対象 | できること |
|---|---|---|
| `remote` | 個人のワークスペース。または、組織のクラウドホストにその組織のオーナー・管理者が接続した場合 | デスクトップ版・モバイル版のリモートと同じ命令。設定の読み書き、承認への答え、ファイルのプレビュー、画面の写し、worktree の確かめを含む |
| `conversation` | 上記以外。組織のメンバー、PC に共有した組織、役割を載せない券 | そのワークスペースの会話の一覧・表示・送信と、開いている会話の添付のダウンロード |

役割（`workspaceRole`）は、次の三つがそろったときだけ使う。
- ホストがクラウドホストとして起動している。
- 券がクラウドのホスト向けである。
- 券の組織が、ホストの起動時の組織と一致する。

PC は、組織の役割を載せた券でも `conversation` のままにする。ホストは、組織でない券や知らない役割を載せた券を受け入れで断る。

どちらの範囲でも次の制限は残る。
- ブラウザーの接続はホストの手元の接続として扱わない。OS の操作（コンピューターの操作・Chrome の接続）とホストだけの操作（§3.4）は使えない。
- 会話を指す命令は、その会話がワークスペースに属するかを確かめる。
- `conversation` の接続には、ホスト全体のイベント（`sessionId` の無い `running`・`sessionsChanged`・`settingsChanged` 等）と接続時の通知・Chrome の状態を送らない。`remote` の接続にはデスクトップのリモートと同じく流す（会話に属する通知・Chrome の状態はワークスペースの仕切りを通す）。

ブラウザーでは `/voice-ws` の音声通話と実行できる HTML のプレビューを利用できない。画面は制限の理由を表示し、ホストも対応する接続・プレビューを断る。隔離したページ用のオリジンと端末の AI からの委譲もブラウザー接続には開かない。

## 9. 安全についての考え

| 相手 | できること | 対策 |
|---|---|---|
| 中継（持ち主の不注意・乗っ取り） | 付随情報を見る・止める・偽のホストを名乗る | 中身は Noise で E2E。端末は QR で覚えたホストの公開鍵、ホストは端末一覧の公開鍵を照合するので、なりすましは失敗する。付随情報が見えることは受け入れる |
| 通り道の盗聴・改ざん | — | 中継までは TLS（HTTPS の逆プロキシ）、その内側も E2E。改ざんは AEAD で検出して切る |
| 他人が中継を使う | 帯域の横取り | 登録用の秘密・トークンのハッシュの照合・上限（§5.3） |
| QR の漏えい（写真・画面共有） | 5 分以内に先にペアリングする | 1 回きり・5 分で失効・**ホストでの承認**と確認コードの突き合わせ。審査の招待のコードは例外で、承認なしに使い回せる代わりに、審査専用のホスト（fake のバックエンドだけ・関所つき）にしか効かず、期限・台数・速さの上限と取り消しで絞る（§3.3） |
| 端末の紛失・盗難 | その端末からホストを全権限で操作 | ホストの端末一覧から取り消す（中継とホストの両方で弾く）。保管庫は端末のロック解除が前提。アプリ自体のロック（生体認証）は §11 |
| 端末の中の他のプロセス・ブラウザーの悪意あるページ | ループバックのプロキシを叩く | プロキシの乱数トークン、`Host` の照合、Cookie は SameSite=Strict・HttpOnly、`/ws` はクエリのトークン必須（今のサーバーと同じ守り） |
| リモートからエージェント用の内部口を叩く | 委譲・コンテキスト MCP を使う | 接続口が `/mcp/` を通さない。HTTP は GET/HEAD だけ |
| ホストの UI トークンの漏えい | — | トークンは接続口の外に出ない（差し込みと `Set-Cookie` の除去） |
| 端末の AI がホストへ仕事を頼む（§4.5） | 手元の委譲と同じ振る舞い: 子の承認モードは依頼元の会話に合わせる。依頼元が確認なしのモードなら、ホストの子も確認なしでホストの PC で動く | 両側とも既定オフ・入れるときの確かめ・出どころの印・任された作業の数・すべて止める・取り消しで止まる・端末ごとの上限・記録（`via: remote`）。任された会話は `host` を指定できない |
| 端末の AI が承認に答える | 答える道が無い | 承認の答えは、端末の画面（human）の WS から来たものだけを運ぶ。ホストは中継した承認の ID・受領証・1 回だけを照合する。`resolvePermission` は端末でもホストでも human-only |
| ホストの画面の XSS | リモートからも同じ被害（エージェント経由の任意コマンド） | 今と同じ前提。主画面に CSP を付けるのは別の改善として勧める |
| ブラウザーの殻の配信元（侵害） | 配られたプログラムがブラウザー内の鍵を使い、承認済みのブラウザーの範囲で操作する。範囲が `remote` ならリモートの端末と同じ | 新しい鍵は PC での 6 桁の承認が要る。鍵は取り出せない形で保存する。券は 60 秒・一回限りで、オリジン・端末の鍵・ホストに結び付ける。端末一覧から取り消せる。場所による制限とワークスペースの仕切りは残す。組織の役割はクラウドホストの自分の組織に対してだけ認める（§8.7、[ADR 0369](adr/0369-browser-remote-with-noise.md)） |

**全権限であることの意味**: ペアリングした端末は、承認モードの変更（Bypass を含む）、MCP の登録、秘密の差し替えまでホストの利用者と同じにできる。つまり端末を失くすことは、ホストの PC で任意のコマンドを実行されうることと同じ。端末一覧と取り消しを見つけやすい場所に置き、ペアリングの画面にもこの一文を出す。

### 9.1 審査モード（`AGENT_HOST_REVIEW=1`。[ADR 0172](adr/0172-play-review-access.md)）

Google Play の審査員に見せるホストは、全権限の端末を前提にした上の表の外で動かす。入るのも抜けるのも起動の環境変数だけで、設定の画面・操作の一覧（`/api/ops`・`ply_control`）・端末の命令からは変えられない。判定は `core/review-mode.mjs` の `isReviewMode()` 1 つ。

- **起動の条件**: 有効なバックエンドが fake だけで、データ置き場が空か、審査用の印（`review-data.json`）のあるもの。空なら印を作る。印の無い使用済みの置き場では起動しない（データ置き場のロックより前に止める）。
- **許可の一覧**: WS の命令は `COMMAND_PASS` だけを通し、操作の一覧は `OP_ALLOW`（`settings.set` は `SETTING_SET_ALLOW` のキーだけ）だけを見せて通す。ほかは `REVIEW_MODE` で断る。禁止の一覧にはしないので、載せ忘れは断る側に倒れる。`COMMAND_PASS` と `COMMAND_REFUSE` で protocol の全命令を振り分け、`tests/unit/review-mode.mjs` が過不足を突き合わせる。
- **作業フォルダー**: 会話の cwd は、データ置き場の中の空のフォルダー（`review-work`）1 つに固定する。フォルダーの一覧（`listDirs`）とファイルの表示（`inspectFile`）はその中に閉じる。
- **fake の台本**: `echo:`・`ask`・`ask-later`（約 20 秒待ってから承認を求める。通知を試す用）・`question`・`fail` だけ。`steps:`・`control:`・`computer:`・`browser:`・`context:`・`held:`・`bg-shell`・`term` などは台本として読まず、言葉をそのまま返す。
- **閉じる口**: エージェント向けの MCP（`/mcp/*`）・`/api/ops`・webhook・通話の音声は閉じる。画面では「端末を追加」を出さない（`hostCapabilities` の `reviewMode`）。

## 10. 検証

`npm test` で確かめる（LLM は呼ばない）。中継とトンネルは fake バックエンドのホストで、端末 → 中継 → ホストの往復（会話の送信・承認・ファイルの取得・再接続）を自動で確かめる。端末の AI からの委譲（§4.5）は、`tests/unit/remote-agent.mjs`（ホストの `/agent` の口: 許可・上限・委譲・状態・中継する承認と人の答え・経過の読み出しの絞り込みと許可・取り消しで止まる・防火壁）と `tests/unit/remote-agent-e2e.mjs`（端末のローカルのサーバー → main の橋 → 中継 → ホスト）で確かめる。

ブラウザーの共通ベクトルは `node tests/browser/remote-noise.mjs chromium firefox` で、ブラウザーからホストまでの接続は `node tests/browser/remote-browser.mjs chromium firefox` で確かめる。後者は参照中継と試験内のブラウザー用の入口を使い、承認、再読み込み、端末の取り消し、2 台のホスト、ファイルの送受信を検証する。Playwright の実行ファイルを指定するときは `PW_CHROMIUM`・`PW_FIREFOX` を使う。

## 11. 未決

1. ~~**リモートの帯の色**~~ 決定（2026-09-23）: 塗らない。帯はローカルと同じ面で、差しの青のバッジ・OS の窓タイトル・タスクバーの重ねアイコンで見分ける（§7.2）
2. ~~**QR を作る部品**~~ 決定（2026-09-23）: `web/vendor/qrcode-generator.mjs`（MIT）を同梱（§6.1）。読み取りはモバイルのネイティブ（Capacitor のバーコードのプラグイン）
3. ~~**Android の最低版**~~ 決定（2026-09-23）: **API 33（Android 13）以上**。X25519 を標準の `XDH` だけで済ませるため（`XDH` は API 33 から。31–32 のために自前の X25519 を持つ案は採らない。Tink も足さない）
4. **WKWebView と `127.0.0.1` の secure context**: 実機で確かめる（iOS の殻を作る第 2 段階で）。だめなら §8.3 の代わりの UUID、それでもだめなら B 案
5. ~~**通知**~~ 決定（2026-10-03）: FCM・APNs は使わず、Android のアプリが前面サービス（`remoteMessaging`）で中継へ軽い通知の線（§5.6）を保つ（[ADR 0086](adr/0086-notifications-through-relay.md)）。
   - 鍵: 端末が 32 バイトの通知鍵を作り、ペアリング済みの E2E の線の中で `notifyRegister { key, settings }` を送ってホストに登録する（設定を変えるたび・6 時間ごとにも登録し直す）。ホストは `ready` の `notify: 1` で対応を示し、無いホスト（古い版）には登録しない。鍵は秘密の置き場の `notify:<deviceId>`、設定・止めたか・最後に送った時刻は `devices.json` の端末の `notify`
   - 暗号: `blob = base64url(nonce 12 || AES-256-GCM(平文 512 バイト) || tag 16)`。平文は `u16(JSON の長さ) || JSON || 0 埋め` で、種類によらず同じ大きさ。AAD は `"pleiad-notify/1\n" + hostId + "\n" + deviceId`。JSON は `{ v: 1, seq, at, kind, hostId, host, session, title, id?, cancel? }`（`kind` は `approval`・`question`・`failed`・`done`・`scheduleMissed`（送信予定の時刻に Pleiad が動いていなかったので送らずに確かめを待っている）・`cancel`。`cancel` は `approval`（決着した）か `seen`（どこかで見た））。会話名とホスト名は収まるまで詰める。Node（`core/notify/crypto.mjs`）と Kotlin（`NotifyCrypto.kt`）は `tests/remote/notify-vectors.json` で突き合わせる
   - 判定（ホスト）: 種類・端末の設定・見ている会話（各画面の `presence`）・2 分より古い完了・30 秒未満のターンの完了で絞る（`docs/design.md`「通知」）。束ねる・上書きする・文面は端末が決める
   - 中継の寿命: 完了 2 分、返事待ち・失敗・取り消し 10 分
6. **送信の効率**: フォルダーの送信は base64 の WS コマンド（約 33% 増える）。バイナリのフレームにするかは、実際の速さを見てから
7. **モバイルのアプリのロック**（生体認証で殻を開く）を最初から入れるか
8. **端末ごとの記録・権限**: 画面の権限は当面全権限。入れるときは接続口が `X-Pleiad-Device` を付け、`store.recordChange` の `by` に端末を残す。端末の AI からの依頼も、ホストの許可 1 つで受ける（§4.5、ADR 0146・ADR 0239）。そのとき残す記録は `by: agent`・`via: remote`・`deviceId`
9. **ホストの静的鍵を作り直す**操作（漏えいを疑うとき）。全端末のペアリングし直しになるので、画面の置き場を決める
10. **帯域**: ~~全イベントを全端末に配る~~ 決定（2026-09-26）: 流れの出来事は各端末が開いている会話の分だけ送る（[ADR 0024](adr/0024-watch-open-session-stream.md)）。ターンの終わりとつなぎ直しの `loadSession` は増えた分だけになった（2026-09-29。[ADR 0062](adr/0062-incremental-session-load.md)）。会話を開くときの全量・画像の `dataUri` と、中継での圧縮は残っている（2 MB の会話は gzip で 2〜8 分の 1）
