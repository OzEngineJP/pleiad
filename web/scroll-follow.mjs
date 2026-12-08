// 会話の末尾への追従（Chats の会話とチャンネルのスレッドが同じ部品を使う）。
// 画面の外の発言は仮の高さで並ぶ（content-visibility）ので、末尾へ送ったあとに見えた分が実寸に伸びて末尾から外れる。
// 数フレーム合わせ直し、落ち着いたらやめる。利用者がスクロールし始めたら（ホイール・タッチ・キー）すぐやめる。
const STOP = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
const AT_BOTTOM = 40;   // 末尾と見なす距離（px）

/**
 * log をスクロールする会話欄として、末尾への追従を 2 つ作る。
 *   followBottom(ms) … 出来事のあと、ms の間だけ末尾に付いていく（重ねて呼ぶと期限を延ばす）
 *   scrollToEnd()    … 末尾へ送り、高さが落ち着くまで（既定は 3 コマ変わらない・最長 60 コマ）合わせ直す
 *   stop()           … どちらもやめる（会話を切り替える・閉じるとき）
 * 追従の繰り返しは 1 本ずつ。利用者が触れたらやめる
 */
export function createScrollFollow(log, { atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < AT_BOTTOM, calmFrames = 3, maxFrames = 60 } = {}) {
  let following = null, settling = null;

  /**
   * 会話の下端に付いていく（行が伸びて高さが変わる間も、読んでいた下端に居続ける）。
   * 追従している間に利用者がスクロールし始めたら（ホイール・タッチ・キー）、重なって呼ばれた分も含めてやめる。
   * 末尾へ戻れば（atBottom）次の出来事からまた付いていく。呼び出しが重なっても追従の繰り返しは 1 本、操作の見張りも 1 組で、終わったら外す
   */
  function followBottom(ms = 320) {
    const end = performance.now() + ms;
    if (following) {
      following.end = Math.max(following.end, end);
      log.scrollTop = log.scrollHeight;
      return;
    }
    const run = new AbortController();
    const state = following = { end, run };
    run.signal.addEventListener('abort', () => { if (following === state) following = null; });
    for (const type of STOP) log.addEventListener(type, () => run.abort(), { signal: run.signal, passive: true });
    let lastTop = log.scrollTop;
    const tick = () => {
      if (run.signal.aborted) return;
      if (log.scrollTop < lastTop - 2) return run.abort();
      log.scrollTop = log.scrollHeight;
      lastTop = log.scrollTop;
      if (performance.now() < state.end) requestAnimationFrame(tick);
      else run.abort();
    };
    tick();
  }

  /**
   * 末尾へ送り、高さが落ち着くまで末尾に合わせ直す。利用者がスクロールし始めたら（ホイール・タッチ・キー）そこでやめる
   */
  function scrollToEnd() {
    settling?.abort();
    const run = settling = new AbortController();
    run.signal.addEventListener('abort', () => { if (settling === run) settling = null; });
    log.scrollTop = log.scrollHeight;
    for (const type of STOP) log.addEventListener(type, () => run.abort(), { signal: run.signal, passive: true });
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

  function stop() { following?.run.abort(); settling?.abort(); }

  return { followBottom, scrollToEnd, stop };
}