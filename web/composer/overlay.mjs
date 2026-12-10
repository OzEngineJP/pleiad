// 履歴に重ねた入力欄の高さと、丸い入力欄の上端を測る共通の仕掛け。
// 高さは履歴の末尾の余白（--composer-h）に、丸い入力欄の上端はグラデーションの位置（--composer-pill-top）に使う。
// 字の欄が伸びる・添付の札・帯の出入りで変わる。末尾にいたら、伸びた分だけ末尾に合わせ直す（最後の行を入力欄の後ろに隠さない）

/**
 * @param {object} o
 * @param {HTMLElement} o.frame 履歴の入れ物（--composer-h を置く要素。チャンネルの流れは画面の根）
 * @param {HTMLElement} o.composer 重ねた入力欄の form
 * @param {HTMLElement} o.pill 丸い入力欄（.cbox）
 * @param {HTMLElement} o.log スクロールする履歴
 * @param {() => boolean} o.atBottom 末尾にいるか
 * @param {(px:number) => void} [o.onHeight] 高さが変わったとき（末尾の判定をずらす部品へ渡す）
 */
export function watchComposerOverlay({ frame, composer, pill, log, atBottom, onHeight }) {
  let height = -1;
  let pillTop = -1;
  const write = () => {
    const stick = atBottom();
    const nextHeight = Math.ceil(composer.offsetHeight);
    const box = composer.getBoundingClientRect();
    const nextPillTop = box.height ? Math.ceil(pill.getBoundingClientRect().top - box.top) : 0;
    const heightChanged = nextHeight !== height;
    const pillChanged = nextPillTop !== pillTop;
    if (heightChanged) {
      height = nextHeight;
      frame.style.setProperty('--composer-h', `${nextHeight}px`);
      onHeight?.(nextHeight);
    }
    if (pillChanged) {
      pillTop = nextPillTop;
      composer.style.setProperty('--composer-pill-top', `${nextPillTop}px`);
    }
    if ((heightChanged || pillChanged) && stick) log.scrollTop = log.scrollHeight;
  };
  const observer = new ResizeObserver(write);
  observer.observe(composer);
  observer.observe(pill);
  write();
  return () => observer.disconnect();
}
