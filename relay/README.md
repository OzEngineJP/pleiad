# Pleiad の中継

端末（デスクトップ版・モバイル版）とホストの Pleiad をつなぐ中継サーバー。設計は [リモート接続と中継](../docs/specs/remote-relay.md)。

- 中身は端末とホストの間で暗号化されていて、中継は読めない。照合してバイト列を流すだけ
- ディスクに何も書かない。ホストがつなぐたびに端末一覧（トークンのハッシュ）を送り直す
- スマホへの通知も同じ中継で運ぶ（通知の線 `/v1/device/notify`。docs/specs/remote-relay.md）。ホストが端末ごとの鍵で暗号化した固定長の暗号文を deviceId 宛てに流し、端末が切れている間はメモリに短く（端末あたり 16 件・最大 15 分）溜めるだけ。中身は読めない
- 依存は `ws` だけ。`server.mjs` 1 ファイル
- 1 人（ホストの持ち主）の持ち物として動かす。開発者が運営し、アカウントで認可する公式の中継は [ADR 0263](../docs/adr/0263-accounts-and-hosted-relay.md)（提案）

## 動かす

```sh
npm ci --omit=dev
RELAY_ENROLL_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))") node server.mjs
curl http://127.0.0.1:8080/healthz   # ok
```

環境変数は [自前の中継の設定](../docs/specs/remote-relay.md#自前の中継の設定)のとおり。`RELAY_ENROLL_SECRET`（32 字以上）が無ければ起動しない。

## Docker で置く

中継は HTTP で待ち受ける。端末とホストは `https://` でしか中継を受け付けないので、前に HTTPS を終える逆プロキシ（Caddy・Traefik・nginx など）を置く。WebSocket を通す設定にする。

```sh
docker build -t pleiad-relay relay/
docker run -d --restart unless-stopped -p 127.0.0.1:8080:8080   -e RELAY_ENROLL_SECRET=<32 字以上のランダムな値> -e RELAY_TRUST_PROXY=1 pleiad-relay
```

- `RELAY_TRUST_PROXY=1` は逆プロキシの後ろに置くときだけ付ける（認証に失敗した接続元の IP を `X-Forwarded-For` から読む）
- 永続ストレージは要らない。台数は 1 台（状態をメモリに持つ）

## Pleiad につなぐ

ホストの Pleiad の 設定 › リモート で、中継の URL（`https://relay.<自分のドメイン>`）と `RELAY_ENROLL_SECRET` の値を入れて有効にする。
端末は「端末を追加」の QR（モバイル版）かコード（デスクトップ版の「ほかのホストにつなぐ」）でペアリングする。端末に秘密の値は要らない。
秘密の値を知っている人は誰でもこの中継にホストを登録できる。信頼できる人にだけ渡す。

## ブラウザーのアップグレード認可

認可モジュールは任意の `browserUpgrade({ route, headers })` を持てる。中継は WebSocket の
ハンドシェイク前に呼び、`headers` にはリクエストヘッダーの読み取り専用の写しを渡す。
`null` または `undefined` を同期的に返すと、既存の接続認可を使う。

- `/v1/device` を許可する場合は `{ protocol, hostId, tags? }` を返す。応答には提示された
  サブプロトコルのうち `protocol` だけを載せ、指定したホストの入場枠を使う。
- 拒否する場合は `{ status: 403 }` または `{ status: 503 }` を返す。`count: false` を
  指定すると 403 を接続元の認可失敗回数に加えない。
- 許可と拒否は Promise でも返せる。例外、不正な結果、`authzTimeoutMs` を超える判定は 503 になる。

`createRelay` の `admitWindowMs` はホストごとの入場回数を集計する時間幅で、既定値は 60 秒。

## 版を上げるとき

スマホへの通知（2026-10-03）は、この中継を新しい版にデプロイし直すまで届かない（古い中継は `/v1/device/notify` を 404 で断る）。会話・ペアリングは古い中継のままでも今までどおり使える。ホスト・アプリ・中継はどの順で新しくしてもよい（古い中継は知らない制御メッセージを無視し、古いホストには端末が通知鍵を登録しない）。

## 試験

リポジトリの根で `npm test -- relay`（`tests/unit/relay.mjs`）。
