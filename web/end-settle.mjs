// 末尾へ送り、高さが落ち着くまで末尾に合わせ直す部品。Chats（web/conversation-view.mjs）とチャンネルのスレッド（web/channels/thread.mjs）が共有する。
//
// 画面の外の発言は仮の高さで並び（content-visibility:auto。style.css・channels-thread.css）、末尾へ送ったあとに見えた分が本当の高さに伸びる。
// ツールのカードなども後から足される。1 回送るだけでは、伸びた分だけ末尾から外れる。
// 利用者がスクロールし始めたら（ホイール・タッチ・キー・ポインター）そこでやめる。
// 画像や添付はあとから読み込まれて行を伸ばす。合わせ直しが終わったあとに伸びても末尾から外れないよう、
// 末尾に居る間は高さの変化に付いていく（ResizeObserver。変わる前に末尾に居たときだけ。読み返している所は動かさない）。

/** 利用者が自分でスクロールし始めた合図 */
const USER_SCROLL = ["wheel", "touchstart", "keydown", "pointerdown"];

/**
 * @param {{ log: HTMLElement, atBottom: () => boolean, bottomPx?: number, calmFrames?: number, maxFrames?: number }} o
 *   log はスクロールする欄、atBottom は「末尾にいる」の判定。bottomPx は高さの変化に付いていくときに末尾と見なす距離（px。既定 40）。
 *   calmFrames: 高さが変わらないまま何コマ続いたら落ち着いたとみなすか（既定 3）。maxFrames: 合わせ直しを続ける上限のコマ数（既定 60）。
 *   スレッドの読み込みは、行が描かれて実寸に伸びるのが数コマ（実測で約 4 コマ・50ms）あとなので、長く待つ
 * @returns {{ scrollToEnd: () => void, cancel: () => void }}
 *   scrollToEnd は末尾へ送って合わせ直しを始める（重ねて呼べば前の分を止めて 1 本にする）、cancel は合わせ直しを止める
 *   （遡りで古い行を足す前など、末尾へ引き戻したくないとき）
 */
export function createEndSettle({ log, atBottom, bottomPx = 40, calmFrames = 3, maxFrames = 60 }) {
  let settling = null;

  // 末尾に居る間は、中身の高さの変化に付いていく。scrollTop は高さが変わっても動かないので、
  // 変わる前に末尾に居たかは前の高さと今の位置で分かる（変わる前の高さでの末尾からの距離が bottomPx 以内なら末尾に居た）。
  // 末尾に居たときだけ、描画の前に末尾へ合わせ直す。読み返している所は動かさない。合わせ直しの繰り返しを止めたあとも見張りは残る。
  // log の直接の子は高さが中身に従うので、中身のどこが伸びても子の変化として見える。
  let lastHeight = log.scrollHeight;
  const seen = new Set();
  let resize = null;
  function scan() {
    if (!resize) return;
    for (const child of log.children ?? []) if (!seen.has(child)) { seen.add(child); resize.observe(child); }
  }
  if (typeof ResizeObserver === "function") {
    resize = new ResizeObserver(() => {
      scan();
      const wasAway = lastHeight - log.scrollTop - log.clientHeight;
      lastHeight = log.scrollHeight;
      if (wasAway < bottomPx && log.scrollHeight - log.scrollTop - log.clientHeight > 1) log.scrollTop = log.scrollHeight;
    });
    scan();
  }

  function scrollToEnd() {
    settling?.abort();
    const run = settling = new AbortController();
    log.scrollTop = log.scrollHeight;
    for (const type of USER_SCROLL) log.addEventListener(type, () => run.abort(), { signal: run.signal, passive: true });
    let last = log.scrollHeight, lastTop = log.scrollTop, calm = 0, frames = 0;
    const tick = () => {
      if (run.signal.aborted) return;
      if (log.scrollTop < lastTop - 2) return run.abort();
      if (++frames > maxFrames) return run.abort();
      const height = log.scrollHeight;
      if (height !== last || !atBottom()) { log.scrollTop = height; last = height; calm = 0; }
      else if (++calm >= calmFrames) return run.abort();
      lastTop = log.scrollTop;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return { scrollToEnd, cancel: () => settling?.abort() };
}
