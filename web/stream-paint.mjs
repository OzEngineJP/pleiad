// 流れている返事の描き方。毎コマ、本文の要素の innerHTML を全部入れ替えると、返事が伸びるほど
// スタイルとレイアウトの計算が増え、スマホ幅・CPU 4 倍では 30,000 字で主スレッドの 7 割以上が埋まった（長い返事の間、押しても絵が変わらない）。
// ここでは、ブロックごとの HTML 文字列を前回と比べ、最初に違ったブロックから後ろだけを差し替える。
// 確定したブロックの DOM は触らない（書きかけの最後のブロックだけが毎コマ変わる）。
// 結果の DOM は、全文を 1 回 innerHTML に入れたものと同じ（tests/unit/stream-paint.mjs が文面ごとに突き合わせる）。
import { renderAssistantStreamBlocks } from "./render.mjs";
import { hostMediaHtml } from "./host-media.mjs";
import { loadHostMedia } from "./md-decorations.mjs";

/** 本文の要素 → { entries: 入れてある { html, nodes }, cache: 確定したブロックの HTML } */
const states = new WeakMap();

/**
 * 本文の要素 target に、原文 raw を描く。target の中身はここだけが書く（最初の 1 回で空にする）。
 * @param {Element} target
 * @param {string} raw 返事の原文
 * @param {boolean} [final] 流れの終わり。最後のブロックもコピーの操作まで付けて確定させる
 * @param {(raw: string, cache: Map<string, string>, final: boolean) => string[]} [render] ブロックごとの HTML にする関数
 */
export function paintStream(target, raw, final = false, render = renderAssistantStreamBlocks, media = {}) {
  let state = states.get(target);
  if (!state) {
    state = { entries: [], cache: new Map() };
    states.set(target, state);
    target.textContent = "";
  }
  const { entries } = state;
  const blocks = render(raw, state.cache, final);
  let same = 0;
  while (same < entries.length && same < blocks.length && entries[same].html === blocks[same]) same++;
  if (same === entries.length && same === blocks.length) return;
  for (let i = entries.length - 1; i >= same; i--) for (const node of entries[i].nodes) node.remove();
  entries.length = same;
  // 本文の要素を文脈にして HTML から要素を作る（作った要素は本文と同じ文書のもの。custom element は、文書へ入れたときに普通に upgrade される）
  const range = target.ownerDocument.createRange();
  range.selectNodeContents(target);
  const added = [];
  for (let i = same; i < blocks.length; i++) {
    // ほかのホストの会話の画像は、その会話のホストから読む（web/host-media.mjs）。手元の画像は HTML ごと変わらない
    const html = hostMediaHtml(blocks[i], media);
    const fragment = range.createContextualFragment(html);
    if (html !== blocks[i]) loadHostMedia(fragment, media);
    const nodes = [...fragment.childNodes];
    added.push(...nodes);
    entries.push({ html: blocks[i], nodes });
  }
  target.append(...added);
}
