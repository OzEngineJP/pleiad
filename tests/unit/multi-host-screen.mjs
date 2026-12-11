// ホストのサーバー 2 台と画面 1 つで、ほかのホストの会話・チャンネルがそのホストへ届き、手元のサーバーに触れないことを本物の画面で確かめる（tests/browser/multi-host-screen.mjs・#427）。
// 画面とサーバー 2 台を立てるので、B1_BROWSER_TEST=1 のときだけ流す（CI の ui の仕事は直接流す）
export const name = 'multi-host-screen';
export const title = 'ホスト 2 台と画面 1 つ: ほかのホストの会話・チャンネルはそのホストへ届き、手元に触れない（本物の画面）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  await import('../browser/multi-host-screen.mjs');
  t.ok('ほかのホストの会話・チャンネルはそのホストへ届き、手元に触れない（直っていない所は XFAIL）', true);
}
