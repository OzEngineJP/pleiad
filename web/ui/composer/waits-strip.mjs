// 入力欄の上の段（.context-strip）に「あなた待ち」の札が出ているか。段ごと出すかを決める側（web/context-strip.mjs・
// web/ui/channels/ChannelComposer.tsx）が読む。札は web/ui/composer/WaitsBar.tsx が段の頭に入れ、出すと決めた時点で段に data-waits="1" を立てる
// （消える動きの途中は立っていない）。何も読み込まない（束ねた側とそうでない側の両方から読む）。

/** @param {HTMLElement | null | undefined} strip */
export const waitsInStrip = (strip) => strip?.dataset.waits === '1';
