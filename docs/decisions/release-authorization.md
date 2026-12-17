---
title: "先行版は許可した人の手動か、merge queue の全統合試験が緑の main の版から自動で出し、正式版は人が指示する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "出荷する変更の範囲と公開時期は配布担当者が判断する。"
---

## 決定

先行版（`X.Y.Z-beta.N`）は、`PLEIAD_RELEASE_ACTORS` の人の手動実行か、`Evaluation release gate` が merge queue の全統合試験で緑になった main の版を `github-actions[bot]` の `sha` 指定で起こしたときだけ作る。自動は最短 30 分おき（`PLEIAD_BETA_INTERVAL_MINUTES`、`PLEIAD_AUTO_BETA=off` で止める）。番号は git だけで決め、正式版と α は人の指示でだけ出す。

## 理由

全統合試験を main に入る前の merge_group で流し、緑の版だけを main に入れて配ると、main が赤にならず公開の試験待ちも無くなる。落ちた PR はキューから外れる。

## 守り方

公開には対象コミットの全統合試験と集計の成功、検証済みコミットの一致が要る。自動の起動は `plan` と `source` が merge_group の成功した test.yml の実行（全統合試験の job と test-summary の成功）を確かめ、緑の印が無い版は止める。止めるのは `PLEIAD_AUTO_BETA=off`。タグは重複と公開済みの版を確認し、より新しい版だけ App で作る。正式版は人が `scripts/release-bump.mjs --stable` で出す。
