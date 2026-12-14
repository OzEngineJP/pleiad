---
title: "先行版は main に入った出荷物の変更ごとに自動で出し、正式版は人が指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "正式版の公開判断と、自動の先行版を止めるかの判断には人の評価が要る。"
---

## 決定

先行版（`X.Y.Z-beta.N`）は、main への push が出荷物を変えたとき、人を待たずに `Evaluation release` が公開する。版の commit は作らず、番号は git だけで決める（`scripts/release-beta-base.json` の起点の番号 + 起点のタグからの first-parent の commit 数）。正式版（`X.Y.Z`）と α は、これまでどおり人の指示でだけ出す。

## 理由

先行版は main の変更を早く届けるためのもので、公開の判断は main に入れる時点で済んでいる。人の手を待つと、検証済みの変更が届くまでが長くなる。正式版は利用者への影響と時期を見て決める判断が残る。

## 守り方

`plan` ジョブ（`scripts/release-version.mjs`）が出荷物の変更と番号を決め、ci-gate の緑・タグの重複・同じかより新しい版が公開済みでないことを確かめる。外れたときは何も出さずに終わる。起動は main への push だけで、タグは `GITHUB_TOKEN` で作る。正式版は `scripts/release-bump.mjs` で人が版を指定し、`--stable` を付けたときだけ出せる。リリースの手順やワークフローを変える PR では、この境目を配布担当者が確かめる。
