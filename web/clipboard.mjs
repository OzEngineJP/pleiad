// 字をクリップボードへ写す所は 1 つ。画面のコピーは全部ここを通り、写せたかを見てから ✓ を出す。

/**
 * 写せたら true、写せなければ false（投げない。知らせるのは呼び手）。
 * navigator.clipboard は、指の操作の中でも断られることがあり（Android の WebView 117 以下）、http の画面には無い。
 * そのときは、昔からある execCommand('copy') でやり直す
 * @param {unknown} text
 * @param {Document} [doc] 押した画面の文書（別の窓に出した面は、その窓の文書）
 * @returns {Promise<boolean>}
 */
export async function writeClipboard(text, doc = globalThis.document) {
  const value = String(text ?? '');
  const other = doc === globalThis.document ? null : doc?.defaultView?.navigator;
  try {
    await (other ?? navigator).clipboard.writeText(value);
    return true;
  } catch { return copySelected(value, doc); }
}

/** 画面に見えない欄へ入れて選び、ブラウザーの「コピー」を呼ぶ。人の選択とフォーカスは戻す */
function copySelected(value, doc) {
  try {
    const focused = doc.activeElement, selection = doc.getSelection();
    const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, i) => selection.getRangeAt(i));
    const area = doc.createElement('textarea');
    area.value = value;
    area.readOnly = true;   // ソフトキーボードを出さない
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    // モーダルの外はフォーカスを受けないので、開いているダイアログの中に置く
    ([...doc.querySelectorAll('dialog[open]')].at(-1) ?? doc.body).append(area);
    area.focus({ preventScroll: true });
    area.select();
    const copied = doc.execCommand('copy');
    area.remove();
    focused?.focus?.({ preventScroll: true });
    if (!focused?.matches?.('input, textarea')) {   // 入力欄の選択は、フォーカスと一緒に戻る
      selection?.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    return Boolean(copied);
  } catch { return false; }
}
