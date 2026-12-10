---
title: "脇のチャンネルは 1 行にし、スレッドはチャンネルの画面だけで見る"
area: web
paths:
  - web/side.mjs
  - web/channels-side.css
enforced_by:
  reason: "脇にスレッドを並べないことは、承認したモック（channel-timeline-ux）を見た人の判断。行の形は tests/unit/side-thread-status.mjs と tests/browser/channel-sidebar-layout.mjs が確かめる。"
---

## 決定

脇にはチャンネルを 1 つ 1 行で並べ、スレッド・状態・アーカイブの行は出さない。行は「#」・名前・集めた印・⋮ だけで、スレッドの状態とアーカイブはチャンネルの画面（投稿の ⋮ とボード）で変える。

## 理由

スレッドが増えると脇が長くなりチャンネルを探しにくい。状態ごとに並べて見るのはボードの役目で、脇と二重に持つと置き場所が割れる。

## 守り方

脇のチャンネルの下に行を足さない。チャンネルの中の様子は行の印 1 つに集める。
