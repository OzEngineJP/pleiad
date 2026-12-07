// スレッドを開いた直後の位置を本物の画面で確かめる（tests/browser/thread-open-latest.mjs）。
// 画面とサーバーを立てるので、B1_BROWSER_TEST=1 のときだけ流す（CI の ui の仕事は直接流す）
export const name = 'thread-open-latest';
export const title = 'スレッドを開くと一番下（最新の投稿）から始まる（本物の画面）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  await import('../browser/thread-open-latest.mjs');
  t.ok('スレッドを開くと一番下（最新の投稿）から始まる', true);
}