// 会話内の可視化を、列の幅（760px）を越えて横に広げる（docs/design-system.md「可視化を広げる」）。
//
// 広げた先は、列の入れ物（LANE。style.css の「列」）の padding の箱の 4px 内側。
// Chats は発言の中身（#thread .mw-body）で、時間の線の右から本文の領域の右端まで。可視化があるときは overflow:clip の外へ 5px だけ見せる
// （style.css の .mw-body:has(.present-visualization.visualize-seamless)）。
// チャンネルのスレッドは投稿の列（.col-lane。web/channels-thread.css）で、時間の線が無いので欄の左端から地図の筋の手前まで。
// 広げたかどうかは覚えない（描き直すと元の幅）。Esc でも戻る。動きは margin の --dur-slow / --ease-organic
// （動きを減らす設定では tokens.css が 0ms にするので、すぐ切り替わる）。
const INSET = 4;
/** 列の入れ物。style.css の :is(.col-lane,#thread .mw-body) と同じ（［広げる］を出す条件もこれ） */
export const LANE = '.col-lane, #thread .mw-body';

/** 広げた枠の左右の margin。親の内容の箱を基準に測るので、動きの途中に測っても同じ値になる */
function margins(card) {
  const body = card.closest(LANE), parent = card.parentElement;
  if (!body || !parent) return null;
  const b = body.getBoundingClientRect(), p = parent.getBoundingClientRect(), ps = getComputedStyle(parent);
  const left = p.left + parent.clientLeft + parseFloat(ps.paddingLeft);
  const right = p.left + parent.clientLeft + parent.clientWidth - parseFloat(ps.paddingRight);
  return { left: Math.min(0, b.left + INSET - left), right: Math.min(0, right - (b.right - INSET)) };
}

/** 列の外側の箱に合わせて広げ、解除時に計測と Escape キーの監視を終える。 */
export function observeWideCard(card, onClose) {
  const owner = card.ownerDocument;
  const place = () => {
    const m = margins(card);
    if (!m) return;
    card.style.setProperty('--widen-l', `${m.left}px`);
    card.style.setProperty('--widen-r', `${m.right}px`);
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    // 入力欄や開いている面の Esc は横取りしない。フォーカスが枠の中か、どこにも無いときだけ戻す
    const at = owner.activeElement;
    if (at && at !== owner.body && !card.contains(at)) return;
    e.preventDefault();
    onClose();
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(card.closest(LANE) ?? card, { box: 'border-box' });
  owner.addEventListener('keydown', onKey);
  return () => {
    observer.disconnect();
    owner.removeEventListener('keydown', onKey);
  };
}
