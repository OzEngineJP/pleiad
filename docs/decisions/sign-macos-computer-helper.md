---
title: "画面操作用の補助実行ファイルを Pleiad アプリに同梱し、アプリと同じ Apple Developer Team ID で署名する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "署名主体を変える場合は macOS の許可の引き継ぎを署名済みの実機で評価する必要がある。"
---

## 決定

画面操作用の補助実行ファイル（pleiad-computer-helper）を Pleiad アプリの Contents/Helpers に同梱し、アプリと同じ Apple Developer Team ID で署名する。

## 理由

配布版を更新しても、利用者が与えた画面収録とアクセシビリティの許可を引き継げる。

## 守り方

署名の主体や補助実行ファイルの置き場所を変える PR では、署名済みの実機で旧版から更新し、macOS の画面収録とアクセシビリティの許可が引き継がれるかを配布担当者が確かめる。
