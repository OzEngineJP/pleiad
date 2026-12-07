---
title: "取り込み後に作業ツリーとブランチを片付ける前に、残作業と使用中のプロセスを確認する"
area: repository
paths:
  - AGENTS.md
enforced_by:
  reason: "利用中の作業や残すべき成果物は同じリポジトリの履歴だけから分からない。"
---

## 決定

取り込み後に worktree とブランチを片付ける（worktree は Pleiad の片付けか scripts/worktree-remove.mjs、ブランチは git branch -d。強制しない）前に、残作業と使用中のプロセスを確認する。素の git worktree remove・Remove-Item -Recurse・rm -rf で worktree を消さない。

## 理由

並行する作業や検証の結果を失わずに、作業場所を再利用できる。中にリンクが残ったまま消すと、Windows の Git はリンク先（本体の node_modules）の中身まで消す。

## 守り方

片付けの手順を変える PR では、レビューする人が、未コミットの変更と使用中のプロセスを確かめる手順が AGENTS.md の「作業の流れ」に残っているかを確かめる。
