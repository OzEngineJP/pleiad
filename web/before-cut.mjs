// 文字列を切る前の伏せ字の口。送る時の伏せ字（core/secret-mask.mjs）は値と完全一致する部分だけを置き換えるので、
// 画面・リモートへ出る文字列を切る側は、切る直前に beforeCut を通す。
// 伏せる口は起きているサーバーが渡す（core/server.mjs）。渡していない所（画面・停止中の読み取り）では何もしない
let hide = null;
let generation = 0;

export function setBeforeCut(fn) { hide = fn; generation++; }

/** 伏せる値が変わった。切った結果を覚えている側は、世代（beforeCutGeneration）が違えば作り直す */
export const beforeCutGeneration = () => generation;

export const beforeCut = text => hide ? hide(text) : text;

/** 履歴の照合や長さの計算も、送信時と同じ JSON の形で伏せてから行う。 */
export function beforeCutValue(value) {
  if (!hide || value == null) return value;
  const json = JSON.stringify(value);
  const masked = hide(json);
  return masked === json ? value : JSON.parse(masked);
}
