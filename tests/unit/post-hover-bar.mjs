// チャンネルのスレッドの投稿に触れたときの帯（.post-tools。リアクション・返信などのボタン）が、上の投稿の下に隠れないこと。
//   1. 画面の外の投稿はこれまでどおり省く（content-visibility:auto・仮の高さ）ので、長いスレッドの描画は遅くならない
//   2. 触れている・焦点がある投稿だけは省かずに描く（content-visibility:visible）。帯は投稿の上端から 12px はみ出すので、
//      paint containment のままだと上の投稿に切られて押せない
// 帯の位置は web/channels-feed.css、省く規則は web/channels-thread.css。実際の当たり判定は tests/browser/post-hover-bar.mjs
import fs from 'node:fs';

export const name = 'post-hover-bar';
export const title = 'スレッドの投稿の帯は、触れている・焦点がある間は content-visibility を外して上の投稿より手前に出る（省くのは画面外の投稿だけ）';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const rule = (css, selector) => {
  const at = css.indexOf(selector);
  if (at < 0) return null;
  const open = css.indexOf('{', at), close = css.indexOf('}', open);
  return open < 0 || close < 0 ? null : { selector, body: css.slice(open + 1, close), at };
};

export default async function (t) {
  const thread = read('../../web/channels-thread.css');
  const feed = read('../../web/channels-feed.css');

  const base = rule(thread, '#chThread .th-log .post{');
  t.ok('画面の外の投稿は省く（content-visibility:auto・仮の高さ 96px）', Boolean(base) && /content-visibility:\s*auto/.test(base.body) && /contain-intrinsic-size:\s*auto 96px/.test(base.body));

  const hover = rule(thread, '#chThread .th-log .post:is(:hover,:focus-within){');
  t.ok('触れている・焦点がある投稿は省かずに描く（content-visibility:visible）', Boolean(hover) && /content-visibility:\s*visible/.test(hover.body), hover?.body);
  t.ok('その規則は省く規則の後（同じ強さなら後が勝つ）', Boolean(base && hover) && hover.at > base.at);

  const tools = rule(feed, '.post-tools{');
  t.ok('帯は投稿の上端から 12px はみ出す（top:-12px）ので、描画の閉じ込めがあると切られる', Boolean(tools) && /top:\s*(?:calc\(\s*)?-12px/.test(tools.body), tools?.body);
}