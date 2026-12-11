// 投稿のホバーの帯（.post-tools）を、スクロールの入れ物（流れの .ch-log・スレッドの .th-log）の上端で欠けさせない。
// 帯は投稿の上端から 12px はみ出す（web/channels-feed.css）。入れ物の上端に投稿が付いていると、はみ出した分が入れ物に切られる
// （一番上の投稿。2026-12-11 の不具合）。触れた・焦点が来た時に測り、欠ける分だけ帯を下げる（--tools-drop。投稿の枠に置くので、描き直しても残る）。
// 欠けない投稿は何もしない（帯の位置は今のまま）。

const SCROLLER = '.ch-log, .th-log';
const GAP = 2;   // 入れ物の上端と帯の間（px）
/** 投稿の枠 → 今の帯（描き直すたびに帯は作り直されるので、最後に渡されたもの） */
const toolsOf = new WeakMap();

/** 帯が欠ける分を測って下げる。欠けなければ外す */
function fit(root) {
  const tools = toolsOf.get(root);
  const scroller = root.closest(SCROLLER);
  if (!tools?.isConnected || !scroller) return;
  root.style.removeProperty('--tools-drop');
  const edge = scroller.getBoundingClientRect().top + scroller.clientTop;
  const top = tools.getBoundingClientRect().top;
  const over = edge - top;
  if (over <= 0) return;
  const frame = root.getBoundingClientRect();
  // 下げるのは、はみ出した分（投稿の上端の上）を投稿の上端の内側に入れるまで。上端が入れ物より上に隠れた投稿で、見えている上端まで
  // 追って下げると、帯が本文や表示（可視化の［広げる］など右上の道具）に重なって押せなくなる（2026-12-11）。そうした投稿の帯は隠れたまま
  const rise = Math.max(0, frame.top - top);
  // 下げても投稿の中に収める（低い投稿で帯が下へ抜けない）
  const room = Math.max(0, frame.bottom - tools.getBoundingClientRect().bottom);
  root.style.setProperty('--tools-drop', `${Math.round(Math.min(over + GAP, rise + GAP, room))}px`);
}

/**
 * 投稿の枠に、帯を収める測りを付ける（受け口は 1 つの枠に 1 回。帯は描き直すたびに差し替える）
 * @param {HTMLElement} root .post
 * @param {HTMLElement} tools root の中の .post-tools
 */
export function fitToolsOnHover(root, tools) {
  const wired = toolsOf.has(root);
  toolsOf.set(root, tools);
  if (wired) return;
  root.addEventListener('pointerenter', () => fit(root));
  root.addEventListener('focusin', () => fit(root));
}
