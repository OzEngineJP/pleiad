// 引用カードの本文（web/ui/history/MessageRefs.tsx）。普段の発言・投稿と同じ描き方に寄せる（カード専用の描き方は持たない）。
// - 自分の発言・あなたの投稿: web/user-message.mjs（添付をその位置に）。ただし吹き出しの 8 行の畳みは使わない（畳みはカード全体の共通の畳み web/fold.mjs）
// - ほかの返事・投稿: bot の返事と同じ Markdown。保存済みの可視化の参照の行は字で出さない（図は同じカードの下に描く）
// - 発言へのリンクは行き先の名前だけ（引用カードの中に引用カードを入れ子にしない）
import { renderAssistantMarkdown } from './render.mjs';
import { paintRepliedBody, paintUserBody, presentOf } from './user-message.mjs';

/**
 * @param {HTMLElement} node 本文を入れる枠
 * @param {{ text?: string, human?: boolean, attachments?: object[], references?: string[] }} value message-refs.mjs が引いた中身
 * @param {{ hostId?: string|null, sessionId?: string|null }} [media] 画像を読むホスト（引用元の会話。web/host-media.mjs。無ければ今開いている会話のホスト）
 */
export function paintQuoteBody(node, value, media = {}) {
  const text = value.text ?? '';
  const attachments = value.attachments ?? [];
  if (value.human) {
    paintUserBody(node, text, attachments.map(presentOf), { refs: 'names', fold: false, media });
    return;
  }
  paintRepliedBody(node, text, attachments, (source) => renderAssistantMarkdown(source, value.references, 'names'), media);
}
