// 文字列を切る前の伏せ字の口。送る時の伏せ字（core/secret-mask.mjs）は値と完全一致する部分だけを置き換えるので、
// 画面・リモートへ出る文字列を切る側は、切る直前に beforeCut を通す。
// 伏せる口は起きているサーバーが渡す（core/server.mjs）。渡していない所（画面・停止中の読み取り）では何もしない
let hide = text => text;
let generation = 0;

export function setBeforeCut(fn) { hide = fn ?? (text => text); beforeCutChanged(); }

/** 伏せる値が変わった。切った結果を覚えている側は、世代（beforeCutGeneration）が違えば作り直す */
export function beforeCutChanged() { generation++; }
export const beforeCutGeneration = () => generation;

export const beforeCut = text => hide(text);
