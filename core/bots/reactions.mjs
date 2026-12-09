// bot の投稿に付いたリアクションの包みに入れる部品。dispatch.onReacted が使う。SDK も DOM も import しない純粋な部品。
// 起こすかどうかは絵文字・投稿の中身では決めない（人のリアクションはすべて起こす。docs/decisions/human-reaction-wakes-bot.md）。
//
//   excerpt(text, max) … 包みに入れる投稿の書き出し（1 行に畳んで max 文字まで）

/** 投稿の書き出し（改行を空白に畳む）。長ければ max 文字で切って … */
export function excerpt(text, max = 200) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}
