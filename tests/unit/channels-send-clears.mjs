// チャンネル・スレッドの入力欄が、押した瞬間に送った字を消し、送れなかったら戻すことを本物の画面で確かめる（tests/browser/channels-send-clears.mjs）。
// 画面とサーバーを立てるので、B1_BROWSER_TEST=1 のときだけ流す（CI の ui の仕事は直接流す）
export const name = 'channels-send-clears';
export const title = 'チャンネル・スレッドの入力欄は送った瞬間に空になり、送れなければ字が戻る（本物の画面）';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  await import('../browser/channels-send-clears.mjs');
  t.ok('チャンネル・スレッドの入力欄は送った瞬間に空になり、送れなければ字が戻る', true);
}
