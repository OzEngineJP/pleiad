// 会話の末尾への追従（Chats の会話とチャンネルのスレッドが同じ部品を使う）。
// 画面の外の発言は仮の高さで並ぶ（content-visibility）ので、末尾へ送ったあとに見えた分が実寸に伸びて末尾から外れる。
// 数フレーム合わせ直し、落ち着いたらやめる。利用者がスクロールし始めたら（ホイール・タッチ・キー）すぐやめる。
// 画像や添付はあとから読み込まれて行を伸ばす。合わせ直しが終わったあとに伸びても末尾から外れないよう、
// 末尾に居る間は高さの変化に付いていく（ResizeObserver。変わる前に末尾に居たときだけ。読み返している所は動かさない）。
const STOP = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
const AT_BOTTOM = 40;   // 末尾と見なす距離（px）

/**
 * log をスクロールする会話欄として、末尾への追従を 2 つ作る。
 *   followBottom(ms) … 出来事のあと、ms の間だけ末尾に付いていく（重ねて呼ぶと期限を延ばす）
 *   scrollToEnd()    … 末尾へ送り、高さが落ち着くまで（既定は 3 コマ変わらない・最長 60 コマ）合わせ直す
 *   stop()           … どちらもやめる（会話を切り替える・閉じるとき）
 * 追従の繰り返しは 1 本ずつ。利用者が触れたらやめる
 */
export function createScrollFollow(log, { canFollow = () => true, atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < AT_BOTTOM, bottomPx = AT_BOTTOM, calmFrames = 3, maxFrames = 60 } = {}) {
  let following = null, settling = null;

  // 末尾に居る間は、中身の高さの変化に付いていく。scrollTop は高さが変わっても動かないので、
  // 変わる前に末尾に居たかは前の高さと今の位置で分かる（変わる前の高さでの末尾からの距離が bottomPx 以内なら末尾に居た）。
  // 末尾に居たときだけ末尾に合わせ直し、読み返している所は動かさない。高さが変わったときだけ動くので、追従を止めたあとも見張りは残る
  // （会話の切り替えで位置が戻るときも、末尾でなければ合わせ直さない。log の直接の子は高さが中身に従うので、中身のどこが伸びても子の変化として見える）
  // 前の末尾の位置は「前の高さ - 前の表示の高さ」。表示の高さ（clientHeight）も同じ瞬間に変わりうる（画面の幅や入力欄の高さが変わって
  // 会話欄が広がる・縮む）ので、今の clientHeight で引くと、末尾に居ても「前の末尾を越えた」ように見える。前に見たときの値で引く。
  // 見張るのは子だけなので、子が変わらずに clientHeight だけが変わると前に見た値は古いまま残る（末尾に居て clientHeight が伸びると、ブラウザーが scrollTop を詰める）。
  // その後で中身が伸びたときは、前の clientHeight では末尾から離れて見えるので、今の clientHeight で測った距離も見て、どちらかが末尾の内なら末尾に居たものとする
  let lastHeight = log.scrollHeight, lastClient = log.clientHeight;
  const seen = new Set();
  let resize = null;
  function scan() {
    if (!resize) return;
    for (const child of log.children ?? []) if (!seen.has(child)) { seen.add(child); resize.observe(child); }
  }
  if (typeof ResizeObserver === 'function') {
    resize = new ResizeObserver(() => {
      scan();
      const wasAway = lastHeight - log.scrollTop - lastClient;
      const wasAwayNow = lastHeight - log.scrollTop - log.clientHeight;
      lastHeight = log.scrollHeight;
      lastClient = log.clientHeight;
      // scrollTop は小数、scrollHeight・clientHeight は整数なので、末尾に居ても wasAway は -0.5 などになりうる。
      // 書き込む側の 1px 未満を見ない判定に合わせ、-1px までは末尾に居たものとして扱う。
      const wasAtEnd = (wasAway >= -1 && wasAway < bottomPx) || (wasAwayNow >= -1 && wasAwayNow < bottomPx);
      if (canFollow() && wasAtEnd && log.scrollHeight - log.scrollTop - log.clientHeight > 1) log.scrollTop = log.scrollHeight;
    });
    scan();
  }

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

  // 呼ぶ側が自分で位置を決めて中身を足したとき、次の高さの変化の知らせで末尾へ送らないようにする。
  // atEnd が false（読んでいる行を保った）なら、末尾の 40px 以内でも合わせ直さない
  function rememberHeight(atEnd = true) { lastHeight = atEnd ? log.scrollHeight : 0; lastClient = log.clientHeight; }

  return { followBottom, scrollToEnd, stop, rememberHeight };
}