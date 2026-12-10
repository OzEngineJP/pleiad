// 引用カードの本文（web/ui/history/MessageRefs.tsx）。普段の発言・投稿と同じ描き方に寄せる（カード専用の描き方は持たない）。
// - 自分の発言・あなたの投稿: web/user-message.mjs（添付をその位置に）。ただし吹き出しの 8 行の畳みは使わない（畳みはカード全体の共通の畳み web/fold.mjs）
// - ほかの返事・投稿: bot の返事と同じ Markdown。保存済みの可視化の参照の行は字で出さない（図は同じカードの下に描く）
// - 発言へのリンクは行き先の名前だけ（引用カードの中に引用カードを入れ子にしない）
import { renderAssistantMarkdown } from './render.mjs';
import { attachedBodyHtml, paintUserBody, presentOf } from './user-message.mjs';

/**
 * @param {HTMLElement} node 本文を入れる枠
 * @param {{ text?: string, human?: boolean, attachments?: object[], references?: string[] }} value message-refs.mjs が引いた中身
 */
export function paintQuoteBody(node, value) {
  const text = value.text ?? '';
  const attachments = value.attachments ?? [];
  if (value.human) {
    paintUserBody(node, text, attachments.map(presentOf), { refs: 'names', fold: false });
    return;
  }
  node.classList.remove('md-user');
  const render = (source) => renderAssistantMarkdown(source, value.references, 'names');
  node.innerHTML = attachments.length ? attachedBodyHtml(text, attachments, render) : render(text);
}
