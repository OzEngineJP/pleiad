---
title: "スレッドの題は、最初の返事の後に AI が 1 回だけ付ける。人の題は書き換えない"
area: host
paths:
  - core/channels/threads.mjs
  - core/bots/dispatch.mjs
enforced_by:
  reason: "動きは tests/unit/bot-dispatch.mjs、題の欄の規則は tests/unit/channels-threads-index.mjs が確かめる。"
---

## 決定

bot の最初の返事が見える投稿になったら、その会話から AI の題を 1 回だけ作ってスレッドの題にする（✦ ボタンと同じ処理）。出どころは `ThreadState.titleSource`（無い・`pending`・`auto`・`failed`・`human`）。

- 人が付けた・消した題は書き換えない。生成の最中に付けても、書く直前に確かめて残す。消したら根の投稿の題に戻り、付け直さない。
- 失敗・空の題は何も出さず、根の投稿の題のまま。繰り返さない。
- 「生成中」の文は足さない。データの版は上げない。

## 理由

根の投稿の頭だけでは、長い依頼のスレッドが見分けられない。人の題を AI が動かすと信頼を失う。

## 守り方

印の無い既存のスレッドは「前」として扱う。落ちた最中の `pending` は残り、AI の題は付かない。
