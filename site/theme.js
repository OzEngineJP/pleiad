// 描く前に色のテーマを決める（チラつきを防ぐため、head で同期に読む）。トップのページだけが読む（/plus/ と /download/ は明るいまま）
// ?theme=light|dark → 前に選んだ値（localStorage の pl-theme）→ OS の設定。切り替えのボタンは main.js
(function () {
  var root = document.documentElement;
  var pick = function (v) { return v === 'light' || v === 'dark' ? v : null; };
  var saved = null;
  try { saved = localStorage.getItem('pl-theme'); } catch (e) { /* 保存できない環境では OS に合わせる */ }
  var theme = pick(new URLSearchParams(location.search).get('theme')) || pick(saved)
    || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.setAttribute('data-theme', theme);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#0d0e13' : '#f5f6fa';
})();
