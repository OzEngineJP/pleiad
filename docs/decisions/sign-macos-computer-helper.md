---
title: "画面操作用の補助実行ファイルを Pleiad アプリに同梱し、アプリと同じ Apple Developer Team ID で署名する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "署名主体を変える場合は macOS の許可の引き継ぎを署名済みの実機で評価する必要がある。"
---

## 決定

画面操作用の補助実行ファイルを Pleiad アプリに同梱し、アプリと同じ Apple Developer Team ID で署名する。

## 理由

配布版の更新で利用者が与えた画面収録とアクセシビリティの許可を引き継げるようにする。

## 守り方

変更を確認するときは、署名主体を変える場合は macOS の許可の引き継ぎを署名済みの実機で評価する必要がある。
