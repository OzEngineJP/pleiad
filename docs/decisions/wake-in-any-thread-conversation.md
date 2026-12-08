---
title: "予約（brain.wakeAdd）は、ルーティンが立てたスレッドも人が立てたスレッドと同じに作れる"
area: host
paths:
  - core/brain/inner.mjs
  - core/ops/brain.mjs
  - core/bots/sessions.mjs
enforced_by:
  reason: "どの会話から予約を作れるかは、会話の使い方を見た人の判断で決める。スレッドの有無での分け方は tests/unit/brain-wake-conversations.mjs と tests/unit/brain-wakes-server.mjs が確かめる。"
---

## 決定

予約（`brain.wakeAdd`・`wakeList`・`wakeCancel`・気がかりの `wakeOn` の判断）は、スレッドか DM のある bot の会話なら、スレッドをルーティンが立てたか人が立てたかに関わらず同じに扱う。スレッドの無い会話（投稿しないルーティンの試しの実行・心拍・記憶の整理）と人の画面・組み込みの bot は、これまでどおり `WAKE_CONVERSATION` で断る。判断は述語 `canWakeIn`（`core/brain/inner.mjs`）1 つに置き、操作の入口と bot への案内文が同じものを見る。

## 理由

ルーティンのスレッドでも、人が返事をすると bot は同じ会話・同じモードで答える。予約はその会話を後で続けるだけで、新しい権限を足さない。出どころで断ると、予約の呼び出しと人への返事が別の会話に分かれる。

## 守り方

起きる先は予約を作った会話そのもの（モード・`taint`・権限は人の返事と同じ）。別の会話へ起こす道は足さない。
