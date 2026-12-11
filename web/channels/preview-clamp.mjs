// 流れの根の投稿の先見せ（docs/design-system.md「チャンネルの流れ」）。本文を約 3 行で切り、下端を透明へ溶かす（.post-body.preview.cut）。
// 3 行より前に画像・コード・表・引用が来たら、その塊を 1 行強だけ見せて切る（3.5 行まで）。切った本文を押すとスレッドを開く。
// 測るのは並べた後（幅で行数が変わるので、幅が変わったら測り直す）。

const BLOCK = 'pre, table, blockquote, img, video, iframe, figure, .att-image, .code-block, .md-table';
const DEPTH = 4;
const LINES = 3;
const BLOCK_LINES = 3.5;
const BLOCK_PEEK = 1.25;   // 塊の頭を見せる行数
const PRE_PAD = 12;        // コードの枠の上の余白（1 行目の字まで）

/** 文書の順で最初の塊（浅い所だけ見る） */
function firstBlock(node, depth = 0) {
  for (const child of node.children) {
    if (child.matches(BLOCK)) return child;
    if (depth < DEPTH) {
      const inner = firstBlock(child, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

function measure(body) {
  if (!body.isConnected || !body.clientWidth) return;
  const style = getComputedStyle(body);
  const lh = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6;
  let limit = lh * LINES;
  const block = firstBlock(body);
  if (block) {
    const top = block.getBoundingClientRect().top - body.getBoundingClientRect().top;
    if (top < limit) limit = Math.min(lh * BLOCK_LINES, top + lh * BLOCK_PEEK + (block.tagName === 'PRE' ? PRE_PAD : 0));
  }
  const cut = body.scrollHeight > limit + 2;
  body.classList.toggle('cut', cut);
  if (cut) body.style.setProperty('--preview-h', `${Math.round(limit)}px`);
  else body.style.removeProperty('--preview-h');
}

const widths = new WeakMap();
const observer = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
  for (const entry of entries) {
    const body = entry.target;
    if (!body.isConnected) { observer.unobserve(body); continue; }
    const width = Math.round(entry.contentRect.width);
    if (widths.get(body) === width) continue;
    widths.set(body, width);
    measure(body);
  }
}) : null;

const INTERACTIVE = 'a, button, img, video, iframe, input, summary, .present';

/**
 * 本文で押し、同じ投稿の枠の中で離したら開く（click ではなく離した時で決める）。
 * 返事が届くと根の投稿は描き直され、押している間に本文の要素が入れ替わる。押した要素が外れると Chromium は click を出さないので、
 * click で待つと取りこぼす（2026-12-11 の不具合: 返事が続くスレッドの根で、溶けた所を押しても開かない）。
 * @param {HTMLElement} body
 * @param {PointerEvent} event
 * @param {() => void} open
 */
function arm(body, event, open) {
  if (event.button !== 0 || !body.classList.contains('cut')) return;
  if (event.target.closest?.(INTERACTIVE)) return;
  const frame = body.closest('.post');
  if (!frame) return;
  const release = (e) => {
    disarm();
    if (!frame.contains(e.target) || e.target.closest?.(INTERACTIVE)) return;
    // 字を選んだ（なぞった）ときは開かない
    if (String(window.getSelection?.() ?? '')) return;
    open();
  };
  // 長押し（web/long-press.mjs・Android の OS の長押し）で contextmenu が来たら、投稿のメニューが開くので、離しても開かない
  const disarm = () => {
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', disarm, true);
    window.removeEventListener('contextmenu', disarm, true);
  };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', disarm, true);
  window.addEventListener('contextmenu', disarm, true);
}

/**
 * 本文を先見せにする。open は切った本文を押したときに呼ぶ（リンク・画像・ボタン・選んだ字の上は除く）
 * @param {HTMLElement} body .post-body
 * @param {() => void} open
 */
export function clampPreview(body, open) {
  body.classList.add('preview');
  body.addEventListener('pointerdown', (event) => arm(body, event, open));
  if (observer) observer.observe(body);
  else requestAnimationFrame(() => measure(body));
}
