---
title: "GitHub のリリース環境は main とリリースタグからの配備に限る"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "テストはワークフローの指定を読めるが、GitHub 側で有効な環境の許可範囲は運用側で照合する必要がある。"
---

## 決定

署名やストアの資格情報を使うリリース用の GitHub Environment（`release`）は、main ブランチと `v*` のリリースタグからの実行だけに許す。α は main からの手動実行に限り、origin の `integ/*` にあるコミットだけを作る。

## 理由

任意のブランチの変更から署名鍵やストアの資格情報を使えると、ブランチに書ける人全員が公開できてしまう。

## 守り方

自動先行版は、秘密も書き込み権限もない Windows 試験が保存した Electron の ZIP だけ再利用する。main で同じリポジトリ・コミットの `.github/workflows/test.yml` の成功（main 向け `merge_group`）を照合し、版・CPU 別の SHA-256 を依存パッケージと照らす。不一致・欠落なら公式から取得する。アプリの生成・署名・公証・公開は main に限る。

`release` を使うワークフローの追加・変更時は、配布管理者が GitHub の Environments で main と `v*` タグだけを許す設定を確認する。α の配布前に `scripts/release-alpha-guard.mjs` が `alpha-v*` タグと `integ/*` ブランチの ruleset を確認する。
