---
title: "Google Play が端末へ配るアプリと直接配布の APK は同じアプリ署名鍵で署名する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "Google Play 側の鍵の選択と変更は配布管理者が行う。"
---

## 決定

Google Play が端末へ配るアプリと直接配布の APK は同じアプリ署名鍵で署名する。ストアへのアップロードには専用の鍵を使える。

## 理由

配布元を切り替えても既存のアプリとデータを引き継げる。アップロード用の鍵は別に管理できる。

## 守り方

変更を確認するときは、Google Play 側の鍵の選択と変更は配布管理者が行う。
