---
title: "PC の既定の一覧で Plus にサインインした人に Pleiad Agent を提供する"
area: host
paths:
  - core/backends/
  - web/composer/
enforced_by:
  reason: "PC 利用者に既定で提供するエージェントと、その利用条件は製品の判断で決める"
---

## 決定

PC のエージェント一覧を環境変数で指定していない場合、Pleiad Plus にサインインすると Pleiad Agent を選べる。未サインインの間も会話のエージェント一覧には非活性で表示する。状態は再起動なしで反映する。

## 理由

Plus 経由のモデルを使える人が、環境変数を設定する手順なしで Pleiad Agent を選べるようにする。

## 守り方

環境変数 `PLEIAD_BACKENDS`（旧名 `AGENT_HOST_BACKENDS`）で明示したエージェント一覧を優先する。管理下のクラウドで提供する範囲は [管理下のクラウドの決定](managed-host-agent-scope.md) に従う。PC の既定表示で増えるエージェントは自動委譲の段に加えない。既定と明示の一覧、サインインとサインアウト、自動委譲の候補は `tests/unit/backend-registry.mjs` で確かめる。
