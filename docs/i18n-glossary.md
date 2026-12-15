# 用語集（ja → en）

訳語と文脈別の使い分けは [用語データ](i18n-glossary.json) にまとめる。新しい語もそこに足す。

## 英語の書き方
- ボタン・見出し・メニュー・チップ: Sentence case（先頭だけ大文字）。末尾のピリオド無し。例 "Back to chat", "New session"
- 説明文・エラー文: 完全な文でピリオドあり。主語は省いてよい。利用者は "you"
- 日本語側の文体（常体・敬体の揺れ）は直さない。英語は平易で短く
- 固有名は訳さない: Pleiad, Claude Code, Codex, Antigravity, MCP, Skills, Opus/Sonnet/Haiku, Bypass, auto, Fast mode
- 件数は i18next の複数形（`_one` / `_other`）。"1 session" / "3 sessions"
- キーボード: "Ctrl+Enter" など表記はそのまま

## 訳語の追加と検査

日本語を `ja`、英訳を `en` に書く。使う場面や例外は `context` に残す。同じ場面で複数の訳を使えるときは `en` を配列にし、場面で訳が変わるときは行を分ける。

どの画面でも訳が一つに決まる語にだけ `"check": true` を付ける。`node tests/lint-i18n.mjs` は日本語の辞書の値がその語と完全に一致したとき、同じキーの英訳を大文字と小文字の違いを除いて照合する。複数形や文中の語は対象外。別の訳が必要になったら `check` を外し、使い分けを記す。
