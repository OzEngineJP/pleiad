---
title: "既定の指示は todos と route だけにし、外した既定は既存の設定からも一度だけ消す"
area: host
paths:
  - core/pleiad-instructions.mjs
  - core/prefs-migrations.mjs
  - core/server.mjs
enforced_by:
  reason: "製品の既定と、編集済みの利用者の設定を移行で消してよいかは、利用者への影響を見て人が決める。"
---

## 決定

既定の指示は「会話の ToDo」（todos）と、委譲先の自動選択に連動する route だけにする。前の版の既定 child・codexPolicy・ask は製品から外し、更新の最初の起動にアカウントの層とこの PC の層から一度だけ消す。編集していても残さない。自分で足した指示は残す。

## 理由

毎ターン入る既定の文を、使い続ける根拠のあるものだけに絞るため。設定に残ると、外したはずの指示が効き続ける。

## 守り方

廃止した項目を読まず、移行が編集済みの項目も一度だけ外し、todos・route・自分で足した指示を残すことを tests/unit/pleiad-skills.mjs・tests/unit/prefs-migrations.mjs・tests/unit/server-pleiad-skills.mjs が止める。Codex の拒否を検出して伝える仕組みは残す。
