// 人が上へ巻いたかの見張り。会話の欄（history-pane）と、作業の詳細のサブエージェントの筋（work-detail）で共通。
// 手前の発言は、人が上へ巻いたときだけ読む。開いた直後や描き足した後に、窓が短くて先頭に近いだけでは読まない
// （読むと、開いた直後に古い行が上に足され、重い描き足しが最新の表示と重なる）。
// 上への操作（ホイール・指・上へのキー・スクロールバーを掴んで上へ）で立て、末尾まで戻ったとき・reset で下ろす

/** 人がこの面を触って（スクロールバー・キー）からこの間に上へ動いたスクロールだけを、人の操作と数える */
const HAND_MS = 1000;

/**
 * scroller への上への操作を見張る。操作とスクロールのたびに check を呼ぶ（読むかは呼ぶ側が pulled を見て決める。
 * 巻けない短い窓では scroll が来ないので、操作のときにも呼ぶ）。atBottom は末尾にいるか。signal で外す
 */
export function watchPullUp(scroller, { check, atBottom, signal }) {
  let pulled = false;
  let lastTop = 0;
  let handAt = -Infinity;
  let touchY = null;
  const pull = () => { pulled = true; check(); };
  const watch = { passive: true, signal };
  scroller.addEventListener('scroll', () => {
    const top = scroller.scrollTop;
    if (top < lastTop && performance.now() - handAt < HAND_MS) pulled = true;
    else if (top > lastTop && atBottom()) pulled = false;
    lastTop = top;
    check();
  }, watch);
  scroller.addEventListener('wheel', (e) => { if (e.deltaY < 0) pull(); }, watch);
  scroller.addEventListener('touchstart', (e) => { touchY = e.touches?.[0]?.clientY ?? null; }, watch);
  scroller.addEventListener('touchmove', (e) => {
    const y = e.touches?.[0]?.clientY;
    if (touchY !== null && y > touchY + 4) pull();   // 指を下へ動かすと、上の行が出てくる
  }, watch);
  scroller.addEventListener('pointerdown', (e) => { if (e.target === scroller) handAt = performance.now(); }, watch);   // スクロールバーは scroller 自身に当たる
  scroller.addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') handAt = performance.now();
  }, watch);
  return {
    get pulled() { return pulled; },
    /** 描き直した・別の会話を開いた: 人が上へ巻くまで手前を読まない */
    reset() { pulled = false; lastTop = 0; },
  };
}
