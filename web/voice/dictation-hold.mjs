// 録音中は入力欄を縮めない（整えた文で行が減るたびに、読んでいる文が下へ動くのを防ぐ。承認済み 2026-12-28）。
// 保つ高さは --dic-hold に置く（web/style.css の入力欄の min-height が読む。欄の上限 max-height は超えない）。

/**
 * @param {HTMLElement & { value: string }} prompt 入力欄
 * @param {() => unknown} target 欄がいま向いている会話
 */
export function holdHeight(prompt, target) {
  let held = 0, filling = false, place = null;
  function apply() {
    const max = parseFloat(prompt.style.maxHeight) || Infinity;
    if (held) prompt.style.setProperty('--dic-hold', `${Math.min(held, max)}px`);
    else prompt.style.removeProperty('--dic-hold');
  }
  function release() { held = 0; filling = false; apply(); }
  /** 保った余白を除いた、中身だけの高さ（min-height を外して測ると、会話のスクロールが動く） */
  function content() {
    const range = document.createRange();
    range.selectNodeContents(prompt);
    const bottom = range.getBoundingClientRect?.().bottom ?? 0;
    return bottom - prompt.getBoundingClientRect().top + prompt.scrollTop + (parseFloat(getComputedStyle(prompt).paddingBottom) || 0);
  }
  /** 中身が変わった。埋まる・空になる（送った）・別の会話になったら、保つのをやめる */
  function check() {
    if (filling && (!prompt.value || target() !== place || content() >= prompt.offsetHeight - 1)) release();
  }
  return {
    /** いまの高さより縮めない（録音中の書き込みのたび） */
    keep() { filling = false; place = target(); held = Math.max(held, prompt.offsetHeight); apply(); },
    /** 打つ・変換で止めた後。書いた文が余白を埋めるか送信するまで縮めない */
    untilFilled() { filling = true; check(); },
    release, check,
    /** 画面の高さが変わり、欄の上限が変わった */
    resize: apply,
  };
}
