---
title: リポジトリと検証
paths:
  - tests/
  - scripts/
  - docs/
---

## 検証の入口

試験ランナーは名前による選択、並列数の指定、分割実行を受け付け、結果と時間を集計する。通常の試験は実サービスを呼ばず、実際の接続先を確認する試験は一ターンで動かせる入口を使う。実行方法は [開発中の確かめ方](../dev-verification.md) を参照。

## 待ち時間の基準

`tests/lint-magic-numbers.mjs` が、core・desktop・relay・web の直書きの待ち時間（`setTimeout`・`setInterval` の数字の遅延、`Date.now() + 数`、`sleep(数)` などの待ち、再試行の回数）をファイルごとに数え、`docs/magic-number-limits.json` を超えると落とす。減るのは許し、`--update-baseline` で基準を下げる。行末か直前の `// wait: <理由>` は数えない。web の `setTimeout` は画面の演出を含むので数えない。

## main の更新

手元の main は origin/main に追いつく以外では動かさない。`.githooks/reference-transaction` が、origin/main に無いコミットへの更新を断る（`PLEIAD_MAIN_UPDATE=1` は版上げのスクリプト用）。

## 文書の配置

現行の動作を分野の仕様に置く。人の判断が必要な制約を決定台帳に置き、制約の理由と確認する観点を記す。置き場所、件数、サイズとローカル参照は文書検査が確かめる。分野ごとの決定の件数と仕様のバイト数は `docs/decision-limits.json` を上限として、超えたときだけ落とし、余裕を足した上げる先の値と要る trailer を示す。
