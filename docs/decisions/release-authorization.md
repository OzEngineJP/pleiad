---
title: "先行版は許可した人の手動か、merge queue の全統合試験が緑の main の版から自動で出し、正式版は人が指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "出荷する変更の範囲と公開時期は配布担当者が判断する。"
---

## 決定

先行版（`X.Y.Z-beta.N`）は、`PLEIAD_RELEASE_ACTORS` の人の手動実行か、`Evaluation release gate` が merge queue の全統合試験で緑になった main の版を `github-actions[bot]` の `sha` 指定で起こしたときだけ作る。自動は最短 30 分おき（`PLEIAD_BETA_INTERVAL_MINUTES`、`PLEIAD_AUTO_BETA=off` で止める）。正式版の候補は同じ検査を通った main から `release/X.Y.Z` に切り出す。切った時点で main の β は次のパッチ番号に進める。番号は git だけで決め、正式版と α は人の指示でだけ出す。

## 理由

候補を固定しても main の取り込みを続けられる。β の番号を先に進めると、更新で古いデータ形式の正式版に戻らずに済む。

## 守り方

公開には対象コミットと全統合試験の合格コミットの一致が要る。β は merge_group の test.yml で全統合試験と test-summary の成功を確かめ、公開済みの版より新しいタグだけを App で作る。正式版は `scripts/release-bump.mjs --stable` で送り、タグと同じ番号のブランチの先頭で全統合試験を行う。公開後に原稿と版番号を main に戻す。
