---
title: "ルーティンが立てたスレッドの会話は、人が立てたスレッドの会話と同じに扱う（予約・ToDo・末尾の知らせ）"
area: host
paths:
  - core/channels/types.mjs
  - core/ops/brain.mjs
  - core/bots/todo-scope.mjs
  - core/bots/dispatch.mjs
  - core/schema-migration.mjs
enforced_by:
  reason: "どの会話を同じに扱うかは、会話の使い方を見た人の判断。判定の真理値表・ToDo の持ち主・移行は tests/unit/routine-thread-parity.mjs、予約は tests/unit/brain-wake-conversations.mjs が確かめる。"
---

## 決定

チャンネルのスレッドにいる bot の会話は、ルーティンが立てても人が立てても同じに扱う。判定は `isChannelThreadConversation`（スレッドのみ）と `isThreadOrDmConversation`（DM も）の 2 つに置き、`kind === 'thread'` で分けない。予約（`brain.wakeAdd`）・bot の ToDo と「ほかのスレッド」の末尾の知らせ・心拍の流れの記録・ToDo の持ち主（bot とスレッド）・チャンネル削除で消す持ち主がこれを使う。形式 8 で、ルーティンのスレッドの会話ごとの ToDo を移した。

## 理由

ルーティンのスレッドでも、人が返事をすると同じ会話・同じモードで答える。出どころで分けると見え方が割れる。

## 守り方

スレッドの無い会話（試しの実行・心拍・記憶の整理）は外す。モード同期の省略と記憶・Webhook の `taint` は、ルーティンの安全のため残す。
