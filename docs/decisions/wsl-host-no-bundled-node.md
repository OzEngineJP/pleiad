---
title: "WSL ホストは Windows 版の同梱物を写して WSL の Node.js で動かし、Node を配布物に入れない"
area: desktop
paths:
  - desktop/
enforced_by:
  reason: "WSL 側にどんな Node.js を入れるかは利用者の WSL の環境が決める。"
---

## 決定

WSL ホストのサーバーは、Windows 版の配布物（resources\app）から core・web・bin と pure JS の依存を WSL へ写して、WSL に利用者が入れた Node.js 22.16 以上で動かす。配布物に Linux 向けの Node.js を同梱しない。

## 理由

Windows 版の配布物に Linux の Node を足すと、macOS 版と同じ配り方を崩し、CPU の組み合わせごとに配布が増える。WSL で開発する人は Node を自分で入れていることが多く、無ければ案内で足せる。写す側は配布物の manifest で内容を固定しているので、同梱の Node が無くても版は狂わない。

## 守り方

PR を出す人は、WSL ホストに触れる変更で、Node が無いディストロで `no-node` と案内が出ること（起きないこと）を確かめる。Node の同梱を足す PR では、この決定を覆すとして削除する。
