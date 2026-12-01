// 画面が読む辞書の名前空間（web/locales/<言語>/<名前空間>.json）。web/i18n.mjs が読み込む名前空間の唯一の定義。
// agent・server・desktop の辞書は core・desktop・CLI がディスクから読むもので、画面は読まない。
// Plus へ配る静的な束（core/static-bundle-omit.mjs）はここに無い辞書を入れない。
// pages・tabs・control はブラウザーの一本化（ADR 0294〜0297）の文言
export const NAMESPACES = ['ui', 'channels', 'pages', 'tabs', 'control'];
