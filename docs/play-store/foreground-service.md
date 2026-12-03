# Android の前面サービスと通知

Pleiad の使い方（[ADR 0086](../adr/0086-notifications-through-relay.md)）: PC（ホスト）の Pleiad で動くエージェントが、承認・質問への返事を待っている、失敗した、終わった、という短い知らせを、PC から利用者のスマートフォンへ中継を通して送る。利用者は、PC で始めた作業のやり取りを、席を離れてスマートフォンで続ける。

## 実装

| 項目 | 内容 | 場所 |
|---|---|---|
| 種類と権限 | `foregroundServiceType="remoteMessaging"`、`FOREGROUND_SERVICE`・`FOREGROUND_SERVICE_REMOTE_MESSAGING` | `mobile/android/app/src/main/AndroidManifest.xml` |
| 動く間 | 利用者がアプリの「通知」で「この端末に知らせる」をオンにしている間だけ。オフにすると止まる | `NotifyService.sync`・`NotifyControl` |
| 始まり | 利用者がオンにしたとき（アプリが前面）・アプリを開いたとき・端末の再起動とアプリの更新の後（`BOOT_COMPLETED`・`MY_PACKAGE_REPLACED`） | `MainActivity`・`BootReceiver` |
| すること | ペアリングしたホストごとに、中継へ WebSocket を 1 本保ち、暗号化された知らせを受けて復号し、端末の通知にする。画面（WebView）は起こさない | `NotifyHub`・`NotifyLine`・`NotifyPresenter` |
| 軽さ | 知らせが来るまで何も流れない。WebSocket の ping は 4 分ごと。切れたら 5 秒から 5 分まで間を延ばして張り直す。ネットワークが戻ったらすぐ張り直す | `NotifyLine`（`pingMs = 240_000`、`Backoff(5_000, 300_000, …)`） |
| 常駐の通知 | 重要度が最小のチャンネル「接続」に 1 行（「Pleiad · 通知を受け取っています」）。音・振動なし | `NotifyService.onStartCommand` |
| 止められたとき | 中継は端末が切れている間、暗号化した知らせを端末あたり 16 件・最大 15 分までメモリに溜め、つながったら渡す | `relay/server.mjs`（`notifyQueueMax`・`notifyMaxTtlMs`） |

`dataSync` にしないのは、Android がそれを 24 時間に 6 時間までしか動かさないため。FCM を使わない理由は ADR 0086（利用者が自分で立てた中継から送るには、配布元の送信用の資格情報を配るか、配布元が送り口のサーバーを置く必要がある）。差し戻されたときの案は [ADR 0143](../adr/0143-play-foreground-service-fallback.md)。
