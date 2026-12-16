---
title: "管理下のクラウドで Pleiad Agent を提供し、他社のエージェントは利用者が選んだ対応 PC で実行する"
area: host
paths:
  - core/
enforced_by:
  reason: "提供元、運用責任とクラウドで引き受ける範囲はテスト結果から決められない"
---

## 決定

管理下のクラウドホスト（`PLEIAD_KIND=cloud`）では Pleiad Agent だけを提供する。Pleiad Agent はクラウドホスト専用とし、PC では `PLEIAD_BACKENDS` で明示しても登録しない。他社のエージェントは、利用者が選んだ対応 PC のホストで実行する。

## 理由

運営が責任を持つ実行環境と、利用者が管理する PC の環境とで、提供する機能と責任の境界を分ける。

## 守り方

クラウドのホストで動かすエージェントや機能を増やす PR では、運営が引き受ける提供元・運用責任・費用を、製品と運用の担当者が判断する。許可するバックエンドの一覧は core/backends/host-policy.mjs にあり、tests/unit/managed-host.mjs が見る。
