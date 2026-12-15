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

`release` を使う処理を追加・変更する PR では、配布管理者が GitHub の Settings → Environments で main と `v*` タグだけを許していることを確認する。α の前に `scripts/release-alpha-guard.mjs` が `alpha-v*` と `integ/*` の ruleset を調べる。

Windows の自動 β は、署名なしの場合だけ、秘密を持たない読み取り専用の `merge_group` で事前生成できる。main が取り込み前と同じ生成定義・依存関係、同じコミットの専用ジョブの初回成功、GitHub の生成物 ID・ハッシュ、版・前回タグ・原稿・同梱情報を照合する。間に合わない場合や不一致は従来どおり作る。署名には使わず、配布前の検査は省かない。
