---
title: "Android は Play の内部テスト、iOS は TestFlight を手動実行時の既定の配布先にする"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "ワークフローは送信先を検査でき、公開範囲と配布を人が承認する段階の選択は運用判断になる。"
---

## 決定

main への取り込みでは配布しない。全統合試験と集計を通したコミットを手動で配布するときのストアの既定の配布先は、Android が Google Play の内部テスト、iOS が TestFlight に限る。Play の製品版・ベータのトラックへは自動で配らない。

## 理由

開発中のビルドを、限られたテスターが継続して試せる範囲にだけ出し、一般向けの公開は人の手で行う。

## 守り方

android-play.yml・android-release.yml・ios-testflight.yml の送信先やトラックを変える PR では、自動で届く範囲が内部テストと TestFlight より広がらないかを、配布担当者が確かめる。広げるときは、公開を人が承認する段階を残す。
