---
title: "Pleiad の画面は機能ごとに React 19 に移行し、既存のホスト操作と Markdown 描画を共用する"
area: web
paths:
  - web/
  - tests/fixtures/react-legacy-dom-inventory.md
enforced_by:
  reason: "移行順序、既存部品を保つ期間と新しい仕組みを採用する時点は保守負担と利用への影響を見て決める"
---

## 決定

画面（web/）は機能ごとに React 19 へ段階的に移行する。移行中は、移行した画面と従来の画面が同じホスト通信（web/client-wire/）と自前の Markdown 描画を共用する。最後の段（段 6）は、移した箇所の旧描画と状態の写しを同じ変更で消し、次をすべて満たして終える。

- `web/ui/` の外で DOM を組み立てるのは、仕分け表で理由を書いたファイルだけ。
- 画面から直接呼ぶホスト命令は、渡された `ctx.cmd` も含めて 0 件。
- `react-ui-lint` が `web/` 全体を検査し、既存違反の基準は 0 件。

## 理由

画面を一度に作り直さず、移行の途中でも通常の利用経路を保ったまま、置き換える範囲を管理できる。

## 守り方

移行の段を進める PR では、置き換える機能の範囲と従来の部品を残す期間を画面の担当者が決め、`npm run compare:web` で基準版と操作の速さを比べて悪化がないことを確かめる。通信や Markdown 描画を React 側で二重に作らない。段 6 は全試験、`node scripts/release-ui-smoke.mjs --source`、各端末での起動、合流後の毎晩の `ui-perf` で確かめる。
