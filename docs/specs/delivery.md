---
title: 配布と更新
paths:
  - releases/
  - .github/workflows/
  - desktop/
---

## デスクトップの配布

main 向け PR の必須検査 test-summary で最新コミットの Devin Review の成功と全スレッドの未解決の【重大】がないことを確認する。通知障害時は検査開始とレビュー開始の遅い方から5分で警告して完了待ちだけを打ち切る。指摘は修正するか、対応しない理由を返信して閉じ、失敗した検査を再実行する。

通常版と先行版はデスクトップのリリース手順の版を使う。Microsoft Store 版ではパッケージ識別子と実行エイリアスを使い、データをパッケージ用の場所で管理する。既存の Windows アプリと区別した更新と問い合わせ先は [Microsoft Store の手順](../microsoft-store.md) に従う。更新の切り替えとデータ保護は [デスクトップの配布手順](../desktop-releases.md) を参照。

- デスクトップの通常版は Latest、先行版は Pre-release とし Android 版と公開先を分ける。
- main に入る変更はマージキュー（merge_group）で全統合試験と集計を通す。落ちた PR は main に入らずキューから外れ、落ちた job と suite の名前が PR に 1 回コメントされる（キューから外れてマージされていないことを確かめてから書く）。
- Evaluation release は正式版のタグで起動する。新しい先行版は main を選び、タグを空にして手動で開始するか、Evaluation release gate が merge queue の全統合試験で緑になった main の版に sha を付けて起動する。どちらも配布対象のコミットで全統合試験に合格したときだけ公開する。Android タグは対象外とする。
- Evaluation release の完了を受ける evaluation-release-retry は、GitHub の hosted runner を取得できなかった job だけの失敗を attempt 3 まで自動でやり直す。試験・署名・公証などの失敗が混ざるときはやり直さない。bot（GITHUB_TOKEN）の dispatch で始まった run は workflow_run を起こさないので、Evaluation release の最後の job `retry` が公開ジョブが成功しなかったときや公開後の失敗・取り消し時に evaluation-release-retry を dispatch で起こし、公開ジョブが成功して失敗・取り消しが無いときは `rearm`（やり直さずに終わるときは evaluation-release-retry）が Evaluation release gate を起こし直す。
- α は統合ブランチの `alpha-v` のタグを Pre-release で出し、選んだ利用者にだけ届ける。
- インストーラーとは別の版別実行場所にサーバーと保持役を置き、同梱した Node.js で動かす。
- 更新はロック・通常停止・通常起動を通り、データ形式の変更を扱う。

## モバイルの配布

配布ワークフローは検証を行い、署名とストアの認証を配布環境から取得する。現在の Android パッケージの公開・内部配布は [Android の配布手順](../android-releases.md) を使う。旧識別子は現在の配布対象外とする。iOS の TestFlight の流れは [iOS の配布手順](../ios.md) を参照。

- Android の APK・Google Play・iOS の TestFlight は main で手動実行し、配布するコミットの全統合試験と集計の合格を確認する。APK は独立したタグへ配布する。
- 配布番号はコミット数とパッケージの版から作り、既存タグは再発行しない。
