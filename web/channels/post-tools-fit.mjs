// 投稿のホバーの帯（.post-tools）を、スクロールの入れ物（流れの .ch-log・スレッドの .th-log）の上端で欠けさせない。
// 帯は投稿の上端から 12px はみ出す（web/channels-feed.css）。入れ物の上端に投稿が付いていると、はみ出した分が入れ物に切られる
// （一番上の投稿。2026-12-11 の不具合）。触れた・焦点が来た時に測り、欠ける分だけ帯を下げる（--tools-drop。投稿の枠に置くので、描き直しても残る）。
// 欠けない投稿は何もしない（帯の位置は今のまま）。

const SCROLLER = '.ch-log, .th-log';
const GAP = 2;   // 入れ物の上端と帯の間（px）
const wired = new WeakSet();

/** 帯が欠ける分を測って下げる。欠けなければ外す */
function fit(root) {
  const tools = root.querySelector(':scope > .post-tools');
  const scroller = root.closest(SCROLLER);
  if (!tools || !scroller) return;
  root.style.removeProperty('--tools-drop');
  const edge = scroller.getBoundingClientRect().top + scroller.clientTop;
  const over = edge - tools.getBoundingClientRect().top;
  if (over <= 0) return;
  // 下げても投稿の中に収める（低い投稿で帯が下へ抜けない）
  const room = Math.max(0, root.getBoundingClientRect().bottom - tools.getBoundingClientRect().bottom);
  root.style.setProperty('--tools-drop', `${Math.round(Math.min(over + GAP, room))}px`);
}

/**
 * 投稿の枠に、帯を収める測りを付ける（1 つの枠に 1 回）
 * @param {HTMLElement} root .post
 */
export function fitToolsOnHover(root) {
  if (wired.has(root)) return;
  wired.add(root);
  root.addEventListener('pointerenter', () => fit(root));
  root.addEventListener('focusin', () => fit(root));
}
