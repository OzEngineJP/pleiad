// スレッドと空間モデルを本物の画面で確かめる（tests/browser/thread-deck.mjs が tests/browser/thread-deck.cjs を流す）。
// 画面とサーバーを立てるので、B1_BROWSER_TEST=1 のときだけ流す（夜間の CI の ui-thread-deck は直接流す）
export const name = 'thread-deck-browser';
export const title = 'スレッドと空間モデルの描画・動き・下書きが本物の画面で通る';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  await import('../browser/thread-deck.mjs');
  t.ok('スレッドと空間モデルの描画・動き・下書きが本物の画面で通る', true);
}
