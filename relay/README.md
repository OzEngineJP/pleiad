# Pleiad の中継

端末（デスクトップ版・モバイル版）とホストの Pleiad をつなぐ中継サーバー。設計は [リモート接続と中継](../docs/specs/remote-relay.md)。

- 会話の中身は端末とホストの間で暗号化されていて、中継は読めない。照合してバイト列を流すだけ
- 保存先（`RELAY_DATA_DIR`）を決めると、チャットとスレッドの一覧の行と、端末の一覧（トークンのハッシュ）を保存する。止まっている PC の行も、端末に題と状態を出せる。**一覧の行（題・フォルダー名・状態・日時など）は暗号化の外で受け取るので、中継を動かしている人は読める**
- 保存先には、チャンネル・bot・記憶・ルーティン・bot の ToDo・状態の見出しの正本も置ける（`/v1/items/`）。**これも暗号化の外で受け取るので、中継を動かしている人は、記憶や指示の文を含む中身を読める**
- 保存先を決めなければ、ディスクに何も書かない。ホストがつなぐたびに端末の一覧を送り直す
- スマホへの通知も同じ中継で運ぶ（通知の線 `/v1/device/notify`。docs/specs/remote-relay.md）。ホストが端末ごとの鍵で暗号化した固定長の暗号文を deviceId 宛てに流し、端末が切れている間はメモリに短く（端末あたり 16 件・最大 15 分）溜めるだけ。中身は読めない
- ページと添付も保存先に置ける（`/v1/pages/`）。**中継の運営者はページと添付の中身も読める**
- 保存先を使う場合は Node.js 22.13 以降と `ws`・`yjs`、使わない場合は Node.js 20.19 以降と `ws` が要る
- 1 人（ホストの持ち主）の持ち物として動かす。開発者が運営し、アカウントで認可する公式の中継は （提案）

## 動かす

Docker を使わず保存先を有効にするときは、先にリポジトリの一番上で `npm ci` を実行する。ページで使う `core/` から `yjs` を読み込むため。次のコマンドは `relay/` で実行する。

```sh
npm ci --omit=dev
RELAY_ENROLL_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))") node server.mjs
curl http://127.0.0.1:8080/healthz   # ok
```

環境変数は [自前の中継の設定](../docs/specs/remote-relay.md)のとおり。`RELAY_ENROLL_SECRET`（32 字以上）が無ければ起動しない。

## Docker で置く

中継は HTTP で待ち受ける。端末とホストは `https://` でしか中継を受け付けないので、前に HTTPS を終える逆プロキシ（Caddy・Traefik・nginx など）を置く。WebSocket を通す設定にする。

```sh
docker build -f relay/Dockerfile -t pleiad-relay .
docker run -d --name pleiad-relay --restart unless-stopped -p 127.0.0.1:8080:8080 \
  -e RELAY_ENROLL_SECRET=<32 字以上のランダムな値> -e RELAY_TRUST_PROXY=1 \
  -e RELAY_DATA_DIR=/data -v pleiad-relay:/data pleiad-relay
```

- `RELAY_TRUST_PROXY=1` は逆プロキシの後ろに置くときだけ付ける（認証に失敗した接続元の IP を `X-Forwarded-For` から読む）
- `RELAY_DATA_DIR=/data` と `-v pleiad-relay:/data` は必ず一緒に付ける。ボリュームが無いと、コンテナを作り直した時に保存した一覧が消える。ホストのフォルダーを割り当てるなら、コンテナの利用者（uid 1000）が書けるようにする
- 台数は 1 台（つながりの状態をメモリに持つ）

## 保存した物

保存先には `relay.db`（一覧の行と端末の一覧）、`items.db`（正本）、`pages/`（ページの正本 `pages.db` と添付 `attachments/`）ができる。中継を止めてから、ボリュームごと写す。

```sh
docker stop pleiad-relay
docker run --rm -v pleiad-relay:/data -v "$PWD":/backup alpine tar czf /backup/pleiad-relay.tgz -C /data .
docker start pleiad-relay
```

戻すときも、止めてから `/data` を空にして `tar xzf /backup/pleiad-relay.tgz -C /data` で広げる。

- 行の正本はホストにある。保存先を失っても、ホストがつながれば行と持ち主の既読は送り直される。戻るまで一覧に出ないのは、止まっているホストの行だけ
- `items.db` は正本なので、ほかに元は無い。失うと戻せないので、定期的に写す。上限は中身の合計で 50 MB
- 合計の上限は `RELAY_MAX_ROW_BYTES`（既定 50 MB）。超えたら古い行から消し、動作中と返事待ちの行は残す
- 端末の取り消しは、ホストがつながっている時に効く。ホストが止まっている間は、その端末は最後に保存した一覧を読め、正本を読み書きできる。すぐに止めたいときは、中継を止めて `relay.db*` だけを消す（端末の一覧と行は、ホストがつながれば送り直される。`items.db*` は残す）
- 正本は持ち主に 1 つなので、端末はこの中継につながるどのホストのトークンでも全部を読み書きできる。端末を締め出すには、ペアリングしたすべてのホストで取り消す
- `RELAY_ENROLL_SECRET` を替えても、保存した物と端末の一覧は残る

## Pleiad につなぐ

ホストの Pleiad の 設定 › リモート で、中継の URL（`https://relay.<自分のドメイン>`）と `RELAY_ENROLL_SECRET` の値を入れて有効にする。
端末は「端末を追加」の QR（モバイル版）かコード（デスクトップ版の「ほかのホストにつなぐ」）でペアリングする。端末に秘密の値は要らない。
秘密の値を知っている人は誰でもこの中継にホストを登録でき、保存先があれば一覧の行を書き換え（題は読めない）、正本を全部読み書きできる。信頼できる人にだけ渡す。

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

Docker の更新では、**組み立て元を `relay/` からリポジトリの一番上に変更する**。ページの処理で `core/` と `web/` も使うため、以前のコマンドでは `Build from the repository root` と表示して止まる。

1. 今の保存先を上の手順で控える。
2. リポジトリの一番上で `docker build -f relay/Dockerfile -t pleiad-relay .` を実行する。自動配布の設定では組み立て元を `.`、Dockerfile を `relay/Dockerfile` にする。
3. 以前と同じ登録用の秘密・環境変数・ボリュームでコンテナを作り直す。`/healthz` と保存済みのデータを確認する。

保存先を設定していない場合、一覧の行・正本・ページの口は「保存先が無い」（501）と答える。起動のログの `rows` で、保存先が有効かが分かる。

スマホへの通知（2026-10-03）は、この中継を新しい版にデプロイし直すまで届かない（古い中継は `/v1/device/notify` を 404 で断る）。会話・ペアリングは古い中継のままでも今までどおり使える。ホスト・アプリ・中継はどの順で新しくしてもよい（古い中継は知らない制御メッセージを無視し、古いホストには端末が通知鍵を登録しない）。

## 試験

リポジトリの根で `npm test -- relay`（名前に `relay` を含む `tests/unit/` の試験。中継・一覧の行・正本）。

一覧の行の口の決まりは [`rows/contract.mjs`](rows/contract.mjs)、どの置き場にも流す共通の試験は [`rows/conformance.mjs`](rows/conformance.mjs) にある。ほかの置き場の実装は、`npm pack ./relay/rows` で作ったパッケージ（`@pleiad/rows`）を入れて同じ試験を流す。
正本も同じで、決まりは [`items/contract.mjs`](items/contract.mjs)、試験は [`items/conformance.mjs`](items/conformance.mjs)、パッケージは `@pleiad/items`（HTTP で呼ぶ [`items/client.mjs`](items/client.mjs) を含む）。
