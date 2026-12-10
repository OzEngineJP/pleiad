// 投稿の編集・削除を本物の画面で確かめる（tests/browser/channels-edit-delete.mjs）。
// 画面とサーバーを立てるので、B1_BROWSER_TEST=1 のときだけ流す（CI の ui の仕事は直接流す）
export const name = 'channels-edit-delete';
export const title = '投稿の編集・削除（本物の画面）: 自分の投稿は直せて消せる・bot の投稿は消すだけ・編集済みの印・元に戻す・6 秒後に送る';
export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') { t.note('Set B1_BROWSER_TEST=1 for the real-page Playwright checks.'); return; }
  await import('../browser/channels-edit-delete.mjs');
  t.ok('投稿の編集・削除が本物の画面で動く', true);
}
