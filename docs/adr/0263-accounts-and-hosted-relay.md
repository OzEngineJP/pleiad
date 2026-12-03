# 0263 アカウントと公式の中継（Pleiad Plus）

購入経路については [ADR 0380](0380-plus-in-app-billing.md) で決定 5 を更新した。iOS と Android は各ストアのアプリ内課金を使う。

- 状態: 提案（2026-10-10）
- 関連: [ADR 0013](0013-remote-via-relay-with-noise.md)（中継と Noise）・[ADR 0086](0086-notifications-through-relay.md)（中継の通知の線）・[ADR 0172](0172-play-review-access.md)（Play の審査）・[ADR 0174](0174-ios-capacitor-shell.md)（iOS の殻）・[docs/remote.md](../remote.md) §1・§3.4・§5・§9・[site/privacy/](../../site/privacy/index.html)・[ADR 0155](0155-api-keys-in-one-place.md)（送ることへの同意の考え）

## 状況

### 今の作り

リモートは、利用者が自分で立てた中継（`relay/server.mjs`）を通す（ADR 0013、remote.md §5）。

- ホストの認証は `hostAuth` 1 つで、`Authorization: Bearer <RELAY_ENROLL_SECRET>` が合えば通す。`X-Pleiad-Host` の `hostId` は**ホストの名乗りのまま**で、鍵を持っていることは中継では確かめない（なりすましは端末が Noise の IK でホストの公開鍵を照合して防ぐ。中継にできるのは、同じ `hostId` の制御接続を置き換えて 4409 で前のものを閉じることまで）。
- 端末は、ホストが `sync`・`allow` で登録した中継用トークンのハッシュとの照合だけで通る。中継は端末が誰のものかを知らない。
- 状態はメモリだけ（§5.2）。上限は全体で 8 ホスト（`RELAY_MAX_HOSTS`）・ホストあたり 16 端末。レプリカは 1。
- 「中継は 1 人（ホストの持ち主）の持ち物」（§5.4）、「複数の利用者で 1 台の中継を共有すること」はやらない（§1）。登録用の秘密を他人と共有すると、帯域と上限を分け合う。
- 開発者は何も受け取らない。データセーフティもプライバシーポリシーも「開発者が受け取るデータは無い・アカウントを作る機能は無い」を前提に書いてある。

### 何が困るか

- 使い始めるには、利用者が中継のサーバー（TLS の終端つき）を立てて、登録用の秘密をホストに入れる必要がある。PC の Pleiad を入れただけでは外からつなげない。Play のクローズドテスト（12 人・14 日。ADR 0142）のテスターにも、この手間を求めることになる。
- 開発者が中継を立てて配るには、今の作りでは登録用の秘密を全員に配るしかない。秘密を持つ誰もが任意の `hostId` を名乗って他人のホストの制御接続を置き換えられ（4409）、上限は全体で分け合い、誰が使っているかも、止める単位も無い。
- 将来、PC を持たない人に、クラウドでエージェントを動かす形（以下「クラウド実行」）を出すには、利用者を識別し、課金する仕組みが要る。

### この ADR が覆す前提

| 今の前提 | 場所 | この ADR の後 |
|---|---|---|
| 中継は 1 人の持ち物。複数の利用者で共有しない | remote.md §1・§5.4 | 開発者が運営する**公式の中継**は、アカウントで分けて多くの利用者が共有する。自分の中継（今のもの）は 1 人の持ち物のまま残す |
| 中継に要るのは登録用の秘密 1 つ | remote.md §3.1・§5.1、`hostAuth` | 中継の認可を差し替えられるようにし、公式の中継はアカウント（Pleiad Plus の ID トークン）で認可する。自分の中継は登録用の秘密のまま |
| `hostId` は名乗りでよい | `hostAuth` | 公式の中継では、ホストが `hostId` の鍵を持つことを証明し、`hostId` をアカウントに束ねる |
| 中継が知るのは識別子・ハッシュ・付随情報 | remote.md §3.4 | 公式の中継の運営者は、それに加えてアカウント（メール・識別子）・接続元の IP・時刻・量・課金の状態を知る。中身・鍵は今までどおり知らない（決定の「E2E を壊さない約束」） |
| 第三者のアカウントを挟まない | ADR 0013「採らなかった案」 | 公式の中継は運営者のサービスと Pleiad Plus のアカウントを挟む。ただし**選べる道**で、自分の中継を使えば今までどおり挟まない |
| 配布元が何も運用しなくてよい | ADR 0086「理由」 | 公式の中継は開発者が運用する。通知の運び方（前面サービスの線・端末ごとの鍵の暗号文・FCM を使わない）は変えない |
| 開発者が受け取るデータは無い。アカウントを作る機能は無い | site/privacy | 公式の中継とアカウントについて、受け取るものが増え、アプリの中にアカウントの作成と削除が入る |

変えないもの: Noise（IK / IKpsk2）・自分の中継での QR のペアリング（ホストの公開鍵を QR で直接渡す）とホストでの承認・確認コード・ホストの接続口の防火壁（§4.2）・端末は全権限（§9）・審査モード（ADR 0172）。公式の中継（Plus）での鍵の信頼の形は変わる（決定 1）。

### 外部の条件（2026-10-10 に原文を開いて確かめた）

**Apple**（[App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)）

- 4.2.7 Remote Desktop Clients: 「If your remote desktop app acts as a mirror of specific software or services rather than a generic mirror of the host device, it must comply with the following: (a) The app must only connect to a user-owned host device that is a personal computer or dedicated game console owned by the user, and both the host device and client must be connected on a local and LAN-based network. … (c) All account creation and management must be initiated from the host device. … (e) Thin clients for cloud-based apps are not appropriate for the App Store.」
  Pleiad のアプリはホストが配る画面（`web/`）を映すので、「特定のソフトを映すリモートアプリ」と読まれると、(a) の LAN の中だけ・(c) のアカウントはホストから・(e) のクラウドの薄いクライアントは不可、のどれにも当たる。リモート（中継越し）も、端末でのログインも、クラウド実行も成り立たない。
- 4.8 Login Services: 「Apps that use a third-party or social login service (such as … Google Sign-In …) to set up or authenticate the user's primary account with the app must also offer as an equivalent option another login service with the following features: the login service limits data collection to the user's name and email address; … allows users to keep their email address private …; … does not collect interactions with your app for advertising purposes without consent.」（Sign in with Apple がこれに当たる）
- 5.1.1(v) Account Sign-In: 「If your app supports account creation, you must also offer account deletion within the app.」
- 3.1.3(f) Free Stand-alone Apps: 「Free apps acting as a stand-alone companion to a paid web based tool (i.e. VoIP, Cloud Storage, Email Services, Web Hosting) do not need to use in-app purchase, provided there is no purchasing inside the app, or calls to action for purchase outside of the app.」
- [Payment options on the App Store in Japan](https://developer.apple.com/support/payment-options-on-the-app-store-in-japan): iOS 26.2 以降、日本で配るアプリは代わりの決済やアプリの外の購入への誘導（リンクの有無によらず）を出せるが、StoreKit External Purchases or Offers Entitlement と、そのための事業条件が要る。3.1.3(f) の道（アプリに購入も誘導も置かない）ならこれを使わない。

**Google Play**

- [Payments](https://support.google.com/googleplay/android-developer/answer/9858738)（Play Console Help）: Play で配るアプリで、アプリの機能やサービスへのアクセスに支払いを求める・受けるものは、3・8・9 節に当たらない限り Play の課金を使う。例に「cloud software and services」がある。さらに、アプリの中の WebView・ボタン・リンク・メッセージ・広告・そのほかの誘導と、「account creation or sign-up flows」を含むアプリの中の流れで、Play の課金以外の支払いへ導いてはならない。
- [Understanding Google Play's app account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111): 「If your app allows users to create an account from within your app, our User data policy requires that it must also allow users to request for their account to be deleted.」アプリの中の削除の道と、データセーフティの削除の質問への回答が要る。

## 案

### A. ログインをどこで求めるか（公式の中継を使うとき）

| 案 | 中身 | 中継の認可・不正対策 | 失効・課金 | アプリと審査 | クラウド実行へのつながり |
|---|---|---|---|---|---|
| (a) ログイン無し | 公式の中継の登録用の秘密（か招待コード）を配る | 秘密を持つ誰でも任意の `hostId` を名乗れる。誰が使っているか分からず、止める単位が無い | 課金の単位が無い | 変わらない | 無い |
| (b) ホストだけ | PC の Pleiad でログインし、中継はホストのアカウントで認可する。端末は今までどおりホストが登録したトークンで通す | ホストの単位では止められる。端末が誰のものかは分からない（有料のホスト 1 台に、他人の端末を 16 台つなげる） | ホストのアカウントで止めると、そのホストの端末はまとめて切れる | アプリにログインもアカウントの作成も削除も要らない。4.8・5.1.1(v)・Play の削除の要件に当たらない。4.2.7(c)（アカウントはホストから）とも合う | クラウド実行は PC が無いので、端末でのログインがいずれ要る。そこで作り直す |
| (c) **両方** | PC と端末の両方でログインする。中継は、ホストと端末が同じアカウント（または招待された人）かを確かめる | ホストと端末の両方を、アカウントで認可・計量・停止できる。トークンが漏れても、別のアカウントの端末は通らない | 失効したアカウントの線を、中継が両側で閉じる | アプリにログイン・Sign in with Apple（iOS）・アカウントの削除・審査用のテストアカウントが要る。「自分のサーバーのクライアント」として出す必要が強まる（4.2.7(c) と読まれないこと） | 端末のログインがそのままクラウド実行の入口になる |

案の差は「中継を誰に使わせるか」の確かさと、アプリに入る手間。鍵の信頼の形は決定 1 で定めた（自分の中継は QR のまま、公式の中継はアカウントの台帳を信頼）。

### B. 認証の仕組み

| 候補 | ログインの手段 | アプリ・デスクトップへの入れ方 | サーバーでの検証 | 費用・縛り |
|---|---|---|---|---|
| **Firebase Authentication** | Google・GitHub・Apple・メール（リンク・パスワード）が揃う | Android・iOS はネイティブの SDK か Web の流れ。デスクトップは外部ブラウザーを使う流れを自分で組む | ID トークン（JWT）を Google の公開鍵で検証するだけ。中継に依存を足さずに Node の `crypto` で書ける | Google のサービスに縛られる。料金は未確認。運営者のほかのサービスと同じアカウントを使える |
| Auth0・Clerk などの専業 | 揃う | SDK あり | JWT の検証 | 月額が利用者数で増える |
| Supabase Auth | 揃う | SDK あり | JWT の検証 | DB と一緒に使う前提が強い |
| 自前（メールのリンク・パスキー） | 足すたびに作る | すべて作る | 自分で署名 | 作る・守る手間が最も大きい。Sign in with Apple なども自分で |
| 運営者の別のサービスの GitHub OAuth をそのまま使う | GitHub だけ | — | — | GitHub を持たない人が使えない。4.8 のために Apple も要る |

## 決定

1. **公式の中継を使うときは、PC（ホスト）とスマホ（端末）の両方でログインを必須にする（案 A の (c)）。鍵の信頼は、自分の中継と公式の中継で分ける（2026-10-21 に「ペアリングは QR のまま」から改めた）。**
   - 自分の中継（登録用の秘密）: QR のペアリング・ホストでの承認・確認コードのまま。QR がホストの公開鍵を直接渡すので、運営のサーバーは鍵を仲介しない。E2E の信頼は今のまま（ADR 0013）。ログインは要らない。
   - 公式の中継（Plus）: 同じアカウントでログインした端末を、鍵の照合なしで信頼する（アカウントの台帳を信頼する。Tailscale の既定と同じ考え）。運営者が技術的には鍵を差し替えられることは影響に書く。端末ごとに鍵を照合する確認は、あとから利用者が選んで有効にできる機能として足せる（Tailnet Lock の考え）。
   - Plus のつながりはアカウント単位。設定 › リモートの Pleiad Plus のまとまりの見出しのトグルが ON なら、同じアカウントのどの端末からでもつなげる。端末ごとの ON / OFF は無い。
   - ログインの役目は、誰が公式の中継を使えるかの**認可**と、**課金・計量・不正対策の単位**だけ。ホストの画面の権限（全権限）にも、端末の承認にも使わない。
   - 中継は、ホストと端末が同じアカウント（または、そのアカウントが招待した人）であることを確かめてから通す。
2. **認証は Pleiad Plus のアカウント**（Firebase Authentication の ID トークン。手段は Google・Apple）。
   - どのプロジェクトのトークンを受けるか、更新に使う値、ログインの URL は、クライアントが起動時に `GET https://api.pleiad.dev/v1/auth/config` から読む（アプリに焼き込まない）。
   - デスクトップは外のブラウザー + ループバック + PKCE（RFC 8252 §7.3）。Android は Custom Tabs + App Links（予備に `pleiad://auth`）。アプリに Firebase の SDK を入れない。
   - アプリの中と Web にアカウントを削除する道を置く（Apple 5.1.1(v)・Play の要件）。
5. **モバイルのサインインと購入**: 両プラットフォームで同じサインインとアカウント管理を提供する。アプリ内の購入・復元・契約管理は [ADR 0380](0380-plus-in-app-billing.md) に従う。
7. **Pleiad Plus で出すもの**（2026-10-21 に決めた）。
   - Remote（公式の中継）
   - 委譲先の自動選択を、利用者が OpenRouter のキーを持たなくても使える形で
   - 設定・スキル・指示ファイルの同期（E2E。「秘密情報と変数」は対象外。運営側が秘密を預かる危険と責任を負わないため）
   - 通話をキー無しで（月ごとのクレジットの上限つき。自動選択と通話で共通の 1 つの上限）
   - 委譲先の自動選択と通話を Plus を通して使うと、依頼文・音声が運営者のサーバーを通る（中継の E2E とは違う）。Plus を選ぶことを送ることへの同意とし（ADR 0155 と同じ考え）、プライバシーポリシーに書く。

### 公式の中継の認可の形

- **中継の認可の差し込み口**: `relay/server.mjs` の `hostAuth` と端末の照合を、差し替えられる認可の口にする。既定は今の登録用の秘密（振る舞いを変えない）。公式の中継は、Pleiad Plus が「アカウントの認可」を差す。
- **ホスト**: 制御用の接続で、Pleiad Plus の ID トークンを渡し、`hostId` の鍵を持つことを証明する（例: 中継が出す使い捨ての値に、ホストの静的鍵と中継の一時鍵の X25519 から導いた鍵で HMAC を付ける。ホストは公開鍵も送り、中継は `hostId` = その公開鍵のハッシュであることを確かめる）。初めての `hostId` は証明したアカウントに束ね、ほかのアカウントからは名乗れなくする（4409 での置き換えも同じアカウントだけ）。
- **端末**: `/v1/device` と `/v1/device/notify` に、今の中継用トークンに加えて ID トークンを渡す。中継は、端末のアカウントがホストのアカウントか、そのアカウントが招待した人かを確かめる。ペアリングの接続（入場券）にも ID トークンを求める。ID トークンは 1 時間で切れるので、長く張る通知の線は張り直すときに新しいものを渡す（張っている間は切らない）。Plus では、同じアカウントでログインした端末はホストの鍵を照合せず、アカウントの台帳で信頼する（決定 1）。
- **閉じ方**: アカウントの停止・削除・契約の失効では、中継がそのアカウントの線（ホストの制御・データ・端末・通知）を **4401** で閉じる。理由に `account` を付け、新しいホスト・端末は「取り消された」と見分けて「ログインし直す・アカウントを確かめる」を出す（ペアリングは消さない）。古いアプリは 4401 を取り消しとして張り直しを止める。
- **上限と計量**: 全体で 8 ホストの上限は、公式の中継ではアカウントごとの上限（ホスト数・端末数・同時接続・量）に替える。計量はアカウントごとの接続の時間と量（バイト）の合計だけ。
- **E2E を壊さない約束**: 運営（Pleiad Plus・公式の中継）は、ホストと端末の鍵・ホストの UI トークン・ペアリングの秘密・psk・会話の中身・通知の中身を受け取らない。受け取るのは、アカウント（メール・識別子・ログインの手段）・`hostId`・`deviceId`・トークンと入場券のハッシュ・接続元の IP・時刻・量・課金の状態だけ。中継は今までどおり中身を読めず、ディスクに書かない（台帳は Pleiad Plus が持つ）。委譲先の自動選択と通話を Plus で使うときは、これに加えて依頼文・音声が運営者のサーバーを通る（決定 7）。設定・スキル・指示ファイルの同期は E2E の暗号文として運び、運営は中身を読めない。同期を使うときに運営が受け取るのは、暗号文・包んだ鍵・項目の ID・大きさ・時刻だけ（暗号化と復号は PC の中だけで行い、鍵は渡さない）。「秘密情報と変数」は同期しない。

## 理由

- **両方でログイン**: ホストだけ（b）だと、中継は端末が誰のものか分からず、有料のホスト 1 台に他人の端末をつなぐ使い方を止められない。課金と不正対策の単位は「人」なので、端末もアカウントに束ねる。クラウド実行には PC が無く、端末のログインがいずれ要る。先に入れておけば、作り直さずに段階 2 へ進める。
- **自分の中継ではペアリングを QR のままにする**: 運営のサーバーに鍵を仲介させると、運営（とその乗っ取り）が偽のホストの鍵を渡せるようになり、ADR 0013 の「中継の持ち主の不注意や乗っ取りでも、中身となりすましは守られる」が崩れる。自分の中継はログインを使わないので、このままが保たれる。
- **Plus ではアカウントの台帳を信頼する**: 両方でのログインを必須にしたので、台帳を信頼しても端末が誰のものかは分かり、QR の読み取りと確認コードの手間を省ける。代わりに、運営者（と台帳を書き換えた者）は技術的にはホストの鍵を差し替えられる。Tailscale が既定で台帳を信頼し、Tailnet Lock で照合を足せるのと同じ考えで、照合はあとから利用者が選べる機能として足せる。
- **Pleiad Plus に改める**: 「Cloud」は計算やデータを預かる大きなサービスを思わせるが、中身は手元のアプリに便利な機能を足す月額の追加。中継（Remote）だけでなく自動選択・同期・通話も載るので、Remote の呼び分けだけでは誤解を残す。
- **`hostId` の鍵の所有を証明する**: 今は登録用の秘密を持つ人が少ない前提で名乗りを許している。公式の中継では多くの人が登録するので、名乗りのままだと他人のホストの制御接続を置き換えて止められる。
- **Pleiad Plus のアカウント**: 運営者のほかのサービスと同じアカウントを使い、利用者に別のアカウントを作らせない。ログインの手段は Google・Apple で、4.8 に要る Apple も揃う。
- **自分の中継を残す**: Pleiad は Apache-2.0 で、第三者を挟まないことを選べるのが ADR 0013 の約束だった。公式の中継は手間を省く道として足し、置き換えない。

## 影響

- **本体で必ず変えるもの**（公開の Pleiad）
  - 中継: 認可の差し込み口、閉じる理由 `account`、アカウントごとの上限と計量の口。既定（登録用の秘密）の振る舞いは変えない。
  - ホストの資格情報（`core/remote/connector.mjs`）: 中継の種類（自分 / 公式）・ID トークンと更新トークン（secret-store）・鍵の所有の証明。
  - 設定 › リモート（`web/remote.mjs`）: 「この PC へ」「ほかの PC へ」のタブの下に、まとまりを「Pleiad Plus」と「自分の中継サーバー」の 2 つに分ける。Pleiad Plus のまとまりの見出しの行にトグルがあり、ON なら同じアカウントの端末が自動で並ぶ（アカウント単位。端末ごとの ON / OFF は無い）。自分の中継サーバーでは今の URL と登録用の秘密。未ログインのとき、Plus のまとまりにはログインの入口が 1 つだけある。
  - 設定 › Pleiad Plus: ログインとアカウント（メール・プラン・ログアウト・アカウントを管理）を置く。
  - 端末（Android・iOS・デスクトップ版の端末）: ログインの画面・アカウントの削除・中継への ID トークン・4401 の `account` の見分け。QR の中継が公式かどうかで、ログインを求めるかを決める。公式（Plus）では、同じアカウントの端末を鍵の照合なしで信頼する。
  - 伏せ字（`core/ops/redact.mjs`）: ID トークン・更新トークン・アカウントの資格情報を、操作の一覧（`ply_control`・CLI）と画面への返り・ログに出さない。今の `enrollSecret` と同じく、返さないのが先で、伏せ字は最後の網。
- **開発者が受け取るデータが増える**: アカウントのメール・識別子・ログインの手段・接続元の IP・時刻・量・課金の状態。委譲先の自動選択と通話を Plus で使ったときは、依頼文・音声が運営者のサーバーを通る。
  - Plus ではアカウントの台帳で鍵を信頼するため、運営者（と台帳を書き換えた者）は技術的にはホストの鍵を差し替えて、端末を偽のホストにつなげられる。自分の中継（QR・確認コード）の道ではこの危険は無い。
  - データの扱いは[プライバシーポリシー](https://pleiad.dev/privacy/)に記載する。
- remote.md §1（共有しない）・§5.4（1 人の持ち物）に、この ADR への参照を足した。仕様の書き換えは実装のときに行う。


## 実装の分け方

1. **中継の認可の差し込み口**（公開）: `relay/server.mjs` のホストの認証・端末の照合・上限を、差し替えられる口に分ける。既定は今の登録用の秘密で、振る舞いを変えない（今の `tests/unit/relay.mjs` がそのまま通ること）。閉じる理由 `account` を足す。試験: 既定の口で今の試験が通る、試験用の差し込み（偽のアカウント）で、通す・断る・4401 `account` で閉じる。
2. **`hostId` の鍵の所有の証明**（公開）: 中継の使い捨ての値への証明を、中継（差し込み口から使う）とホストの接続口（`core/remote/connector.mjs`）に足す。自分の中継では求めない。試験: 鍵を持たないホストが他人の `hostId` を名乗れない、同じアカウントだけが置き換えられる。
4. **ホストのログイン**（公開）: デスクトップの外部ブラウザーでのログイン（ループバック + PKCE）、ID トークンと更新トークンを secret-store に置く、制御用の接続で ID トークンと所有の証明を渡す、設定 › リモートの「Pleiad Plus」と「自分の中継サーバー」のまとまり、設定 › Pleiad Plus のログインとアカウント、伏せ字（`redact.mjs`）。`npm start` のホストのログインの形もここで決める。
5. **端末のログイン**（公開）: Android・iOS のアプリのログイン画面（Google・Apple。外のブラウザーの流れ（決定 2）。Android は Custom Tabs、iOS は ASWebAuthenticationSession。戻りは `pleiad://auth`、OAuth の `client` は `android`・`ios`）、`/v1/device`・`/v1/device/notify`・ペアリングに ID トークンを渡す、ID トークンの更新と通知の線の張り直し、4401 `account` の見分け、アプリの中のアカウントの削除、自分の中継のホストではログインを求めない。デスクトップ版の端末も同じ。ログインと接続は両 OS で提供する（購入は決定 5）。
6. **失効と上限**（公開と非公開）: アカウントの停止・削除で、中継がそのアカウントのすべての線を 4401 `account` で閉じる。アカウントごとの上限を超えたら 4429。試験: 停止したアカウントのホストと端末が両方切れ、ペアリングは残り、ログインし直すと戻る。
