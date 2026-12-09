---
title: "人の発言ごとに、関係する記憶を最大 3 件渡す（始めに渡したものは重ねない）。検索は語の OR で、関連の強い順"
area: host
paths:
  - core/memory/tail.mjs
  - core/memory/index.mjs
  - core/memory/service.mjs
enforced_by:
  reason: "何件をどの形で渡すかは、bot の答えを見た人の判断。件数・重ねない・語の OR と並びは tests/unit/memory-tail.mjs と tests/unit/memory-index.mjs が確かめる。"
---

## 決定

人の発言ごとに、その発言に関係する記憶を最大 3 件、事実のメモ（指示ではない）として渡す。会話の始めに渡した記憶（`delivered`、最大 400）は重ねない。検索は語ごとの OR で、関連の強い順に返す。

## 理由

始めに渡す記憶だけだと、場面に合う事実と置き場所を見つけられない。AND 検索は語が 1 つ違うだけで 0 件になる。

## 守り方

渡した記憶と検索で返した記憶は、使った時刻を残す（忘却の数え直しに使う）。
