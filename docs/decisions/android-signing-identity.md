---
title: "Google Play が端末へ配るアプリと直接配布の APK は同じアプリ署名鍵で署名する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "Google Play 側の鍵の選択と変更は配布管理者が行う。"
---

## 決定

Google Play が端末へ配るアプリと直接配布の APK は、同じアプリ署名鍵で署名する。Play へ上げる AAB の署名には、別のアップロード鍵を使える。

## 理由

どちらの配布元から入れた端末も入れ直さずに更新でき、データを引き継げる。アップロード鍵は失くしても Play に再設定を頼める。

## 守り方

署名鍵やアプリ ID を変える PR では、配布管理者が、Play Console のアプリ署名鍵の SHA-256 が `PLEIAD_ANDROID_CERT_SHA256` と APK の署名に一致し、入っている端末が上書き更新できるままかを確かめる。
