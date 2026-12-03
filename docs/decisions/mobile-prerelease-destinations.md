---
title: "Android は Play の内部テスト、iOS は TestFlight を main からの自動配布先にする"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "ワークフローは送信先を検査でき、公開範囲と配布を人が承認する段階の選択は運用判断になる。"
---

## 決定

Android は Play の内部テスト、iOS は TestFlight を main からの自動配布先にする。

## 理由

開発中のビルドを継続して試せる範囲に配布先を限る。

## 守り方

変更を確認するときは、ワークフローは送信先を検査でき、公開範囲と配布を人が承認する段階の選択は運用判断になる。
