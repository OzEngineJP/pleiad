// トークン数の短い書き方（範囲の欄 web/ui/components/RangeField.tsx と使用量の表示が共有する。DOM は持たない）。

/** 5000 → 5k、1000000 → 1M、187500 → 187.5k、それ以外の端数は 3 桁区切り */
export function formatTokens(n) {
  if (n >= 1e6 && n % 1e5 === 0) return `${n / 1e6}M`;
  if (n % 1000 === 0) return `${n / 1000}k`;
  if (n % 100 === 0) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

/** 200000・200,000・200k・0.2M を整数にする（, _ 空白は無視）。整数にならなければ NaN */
export function parseTokens(text) {
  const m = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(String(text).replace(/[,_\s]/g, ''));
  if (!m) return NaN;
  const n = Number(m[1]) * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1), r = Math.round(n);
  return Math.abs(n - r) < 1e-6 ? r : NaN;
}
