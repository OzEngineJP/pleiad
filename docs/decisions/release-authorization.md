---
title: "配布担当者が版番号を指定し、公開のための push を指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "公開時期と版番号の妥当性には変更の評価と配布判断が要る。"
---

## 決定

版番号は配布担当者が決めて `scripts/release-bump.mjs` の引数で渡し、公開のための push（main とタグ）も担当者が指示する。CI はタグが push されたあとの検証と配布を進める。

## 理由

版の意味と公開する時期は、変更の内容と利用者への影響を見て決める判断で、自動では決められない。

## 守り方

リリースの手順やワークフローを変える PR では、版番号の決定とタグ・main の push を人が行う形が保たれているかを、配布担当者が確かめる（`scripts/release-bump.mjs` は既定では push しない）。
