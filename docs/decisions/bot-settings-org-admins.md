---
title: "組織の bot は誰が頼んでも同じ道具を使い、作成・設定・削除は owner・admin だけ"
area: host
paths:
  - core/ops/workspace-scope.mjs
  - core/plus/org-roles.mjs
enforced_by:
  reason: "bot の権限は組織の運用の判断。管理の関所は tests/unit/shared-host.mjs が確かめる。"
---

## 決定

組織の bot のターンで使える道具（モード・作業フォルダー・秘密情報・Chrome・コンピューター操作）は頼んだ人で変えず、ワークスペースで決める。組織のワークスペースの bot を作る・変える・消す op は、ホストのオーナーも含めて、Plus の名簿で owner・admin の人とその人のターンの AI だけに通し、ほかは `ORG_ADMIN_ONLY` で断る（名簿が読めないときも）。個人のワークスペースの bot は名簿を見ない。

## 理由

人ごとに道具が変わると同じ bot が違う動きをする。bot は全員が呼ぶ道具なので管理は組織の管理者に絞る。ホストのオーナーだけを例外にすると、組織の役割と食い違い、分岐も増える。

## 守り方

actor で断るのは PC 全体の設定と bot の管理だけ。bots の op は、呼ぶ・見るだけのものだけ `BOT_USE_OPS` に入れる。
