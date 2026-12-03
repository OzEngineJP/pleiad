---
title: デザイントークンの仕様
paths:
  - packages/design-tokens/
---
## 編集と生成

[編集元の CSS](../../packages/design-tokens/tokens.css) を変更し、リポジトリのルートで `node scripts/generate-design-tokens.mjs` を実行する。生成ファイルは編集元と同じコミットに含める。[生成の試験](../../tests/unit/design-tokens.mjs) が一致を確認する。

## 配布

ホストは自身の版の CSS を `/tokens.css` で配る。モバイルの接続先一覧と公開サイトは、生成した CSS を静的ファイルに含める。公開サイトの生成物はライト配色を持つ。

パッケージ `@pleiad/design-tokens` は CSS と [JSON](../../packages/design-tokens/tokens.json) を提供する。JSON の `default` と `dark` は、通常幅で動きを減らさないときの全トークンを持つ。キーは CSS 変数名で、値は参照先を解決した CSS の文字列になる。画面幅と動きを減らす設定への追従は CSS が担う。別リポジトリでは公開コミットを固定してパッケージを取得する。npm レジストリへの公開は行わない。
