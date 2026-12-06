// コンテキストの画面の小さな部品（DOM を使わない部分）。
//   - 開始時と今の差分（行単位）
import { lineDiff } from '../../web/line-diff.mjs';
import { estimateTokens } from '../../web/token-estimate.mjs';

export const name = 'context-ui';
export const title = 'この会話のコンテキストの差分・トークン数の見積もり';

export default function (t) {
  // トークン数の見積もり（設定の画面とサーバーで同じ数）
  t.ok('英数字は 4 文字で 1、それ以外は 1 文字で 1', estimateTokens('abcdefgh') === 2 && estimateTokens('日本語') === 3 && estimateTokens('') === 0 && estimateTokens('ab 日本') === 3);

  const ops = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  t.ok('変わった行だけ − / + にする', ops.map(o => o.t + o.s).join('|') === ' a|-b|+B| c| d|+e', ops.map(o => o.t + o.s).join('|'));
  t.ok('同じなら全部そのまま', lineDiff('x\ny', 'x\ny').every(o => o.t === ' '));
  const big = Array.from({ length: 1500 }, (_, i) => `line ${i}`);
  const large = lineDiff(big.join('\n'), big.map((l, i) => i === 700 ? 'changed' : l).join('\n'));
  t.ok('長いファイルでも前後の一致を落として比べる', large.filter(o => o.t !== ' ').length === 2);
  const huge = lineDiff(Array.from({ length: 1200 }, (_, i) => `a${i}`).join('\n'), Array.from({ length: 1200 }, (_, i) => `b${i}`).join('\n'));
  t.ok('大きすぎるときは削除と追加の塊にする（固まらない）', huge.length === 2400 && huge[0].t === '-' && huge[2399].t === '+');
}
