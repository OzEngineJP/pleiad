---
title: "夜の整理は、ラベルの無い既存の記憶も見直す。人が書いた行は AI が書き換えず消さない"
area: host
paths:
  - core/memory/learn.mjs
  - core/memory/sort.mjs
  - core/memory/service.mjs
enforced_by:
  reason: "どの記憶を AI の見直しに任せるかは、記憶を預けた人の判断。対象・上限・人の行の扱いは tests/unit/memory-learn.mjs と tests/unit/memory-sort.mjs が確かめる。"
---

## 決定

夜の整理（`sortNight`）は、整理が入っている bot の、`use` の無い記憶を 1 晩に 500 件まで見直し、ラベルを付ける。移行の仕組み・版の記録・1 度きりの知らせは作らず、毎晩の整理に乗せる。本文を書き直すには、保存した出どころの検査を通す（`service.edit` の `verified`）。出どころの会話が無ければラベルだけを付け直す。人が書いた行は AI が書き換えも消しもせず、置き換えの行を足す。

## 理由

別の移行を作ると、止まったときの扱いと版の管理が増える。毎晩の整理は止まっても次の夜に続きから進められる。

## 守り方

見直しは読む対象を整理が入っている bot に限り、ラベルが付いた記憶は再び見ない。取り消し（`sortUndo`）は段を元に戻す。
