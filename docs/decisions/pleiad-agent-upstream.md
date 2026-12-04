---
title: "Pleiad Agent は procway-code の公開フォークとし、Pleiad 上で Claude Code 相当の操作を目指す"
area: host
paths:
  - core/
enforced_by:
  reason: "上流の採用、製品間の同等性、機能を提供できる時点は人が判断する"
---

## 決定

Pleiad Agent は procway-code から派生した公開フォーク（OzEngineJP/pleiad-agent）として自分で保守し、Pleiad 本体は固定したコミットで取り込む。目指す操作は Claude Code 相当とする。

## 理由

配布と実装を Pleiad 自身で管理でき、派生元の Apache License 2.0 の表示（NOTICE）も保てる。

## 守り方

pleiad-agent の取り込み先コミットを更新する PR や、上流の変更を取り込む PR では、NOTICE の派生元の表記とライセンスが残るか、Claude Code 相当の操作から外れる変更でないかを、Pleiad Agent の担当者が確かめる。
