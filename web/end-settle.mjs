// 末尾へ送り、高さが落ち着くまで末尾に合わせ直す部品。Chats（web/conversation-view.mjs）とチャンネルのスレッド（web/channels/thread.mjs）が共有する。
//
// 画面の外の発言は仮の高さで並び（content-visibility:auto。style.css・channels-thread.css）、末尾へ送ったあとに見えた分が本当の高さに伸びる。
// ツールのカードなども後から足される。1 回送るだけでは、伸びた分だけ末尾から外れる。
// 利用者がスクロールし始めたら（ホイール・タッチ・キー・ポインター）そこでやめる。

/** 利用者が自分でスクロールし始めた合図 */
const USER_SCROLL = ["wheel", "touchstart", "keydown", "pointerdown"];

/**
 * @param {{ log: HTMLElement, atBottom: () => boolean, calmFrames?: number, maxFrames?: number }} o
 *   log はスクロールする欄、atBottom は「末尾にいる」の判定。
 *   calmFrames: 高さが変わらないまま何コマ続いたら落ち着いたとみなすか（既定 3）。maxFrames: 合わせ直しを続ける上限のコマ数（既定 60）。
 *   スレッドの読み込みは、行が描かれて実寸に伸びるのが数コマ（実測で約 4 コマ・50ms）あとなので、長く待つ
 * @returns {{ scrollToEnd: () => void, cancel: () => void }}
 *   scrollToEnd は末尾へ送って合わせ直しを始める（重ねて呼べば前の分を止めて 1 本にする）、cancel は合わせ直しを止める
 *   （遡りで古い行を足す前など、末尾へ引き戻したくないとき）
 */
export function createEndSettle({ log, atBottom, calmFrames = 3, maxFrames = 60 }) {
  let settling = null;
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
