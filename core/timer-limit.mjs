// setTimeout・setInterval が受ける最大の遅れ。タイマーを使う所はここから読む（同じ数を各所に写さない）。

/** setTimeout が受ける最大の遅れ（2^31−1 ms。約 24.8 日）。これを超える値と Infinity を、Node は 1 ms にする（黙って回り続ける）ので、長い待ちは Math.min でここに収める */
export const MAX_TIMER_MS = 2 ** 31 - 1;
