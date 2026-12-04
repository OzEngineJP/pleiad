---
title: "署名とストアへの公開に使う秘密情報は、GitHub のリリース用 Environment にだけ登録する"
area: delivery
paths:
  - releases/
enforced_by:
  reason: "ワークフローの試験からは GitHub の管理画面にある秘密情報の実際の格納先を確認できない。"
---

## 決定

署名とストアへの公開に使う秘密情報（Android の keystore、Windows・macOS の証明書、App Store Connect のキーなど）は、Repository Secrets ではなく GitHub の Environment `release` にだけ登録する。

## 理由

リポジトリに書ける人全員に公開の資格を渡さず、秘密を使える経路をリリースの実行だけに絞る。

## 守り方

署名やストアの秘密を足す・移す PR では、登録先が Environment `release` のままで Repository Secrets に置かれていないかを、配布管理者が GitHub の設定画面で確かめる。ワークフローの試験からは、実際の格納先は見えない。
