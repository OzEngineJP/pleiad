---
title: "先行版は許可した人が main から手動で出し、正式版は人が指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "出荷する変更の範囲と公開時期は配布担当者が判断する。"
---

## 決定

先行版（`X.Y.Z-beta.N`）は、`PLEIAD_RELEASE_ACTORS` に明記した人が main で `Evaluation release` をタグなしで手動実行したときだけ作る。版の commit は作らず、番号は git だけで決める（`scripts/release-beta-base.json` の起点の番号 + 起点のタグからの first-parent の commit 数）。正式版（`X.Y.Z`）と α は、人の指示でだけ出す。

## 理由

main への取り込みと公開の時期を分けると、未公開の変更をまとめて配布できる。配布担当者が対象を選び、全統合試験は選んだ版に対して実行する。

## 守り方

`plan` が最後の公開からの出荷差分を確認する。差分がなければ試験とビルドを省く。公開には対象コミットでの全統合試験と集計の成功、検証済みコミットの一致が必要。先行版はタグの重複と公開済みの版を確認し、より新しい版だけ App でタグを作る。正式版は人が `scripts/release-bump.mjs` に版と `--stable` を指定する。
