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

`release` を使うワークフローを足す・変える PR では、GitHub の Settings の Environments で、許可された参照が main と `v*` タグだけのままかを配布管理者が実際に確かめる。ワークフローの記述は試験で読めるが、GitHub 側の設定はリポジトリから確認できない。`alpha-v*` のタグと `integ/*` のブランチの ruleset は、`scripts/release-alpha-guard.mjs` が α を出す前に読んで確かめる。
