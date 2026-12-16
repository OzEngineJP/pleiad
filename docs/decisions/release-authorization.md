---
title: "先行版は許可した人の手動か、main の全統合試験が緑の版から自動で出し、正式版は人が指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "出荷する変更の範囲と公開時期は配布担当者が判断する。"
---

## 決定

先行版（`X.Y.Z-beta.N`）は、`PLEIAD_RELEASE_ACTORS` の人が main で `Evaluation release` をタグなしで手動実行するか、`Main integration` が緑になった版を `github-actions[bot]` が `sha` に指定して起こしたときだけ作る。番号は git だけで決める（`scripts/release-beta-base.json` の起点の番号 + 起点のタグからの first-parent の commit 数）。正式版と α は人の指示でだけ出す。

## 理由

全統合試験を main の先端で先に流し、緑の版だけを配ると、公開のたびの試験待ちが無くなり、壊れた main も公開前に気づく。

## 守り方

公開には対象コミットでの全統合試験と集計の成功、検証済みコミットの一致が必要。自動の起動は、`plan` と `source` が `Main integration` の成功した実行（main・同じリポジトリ・`verified` job の成功）を確かめ、緑の印が無い版は止める。bot の枝は緑の main の版しか公開できず、許可の一覧を弱めない。止めるのは `PLEIAD_AUTO_BETA=off`。タグは重複と公開済みの版を確認し、より新しい版だけ App で作る。正式版は人が `scripts/release-bump.mjs --stable` で出す。
