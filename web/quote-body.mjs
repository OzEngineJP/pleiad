// 引用カードの本文（web/ui/history/MessageRefs.tsx）。普段の発言・投稿と同じ描き方に寄せる（カード専用の描き方は持たない）。
// - 自分の発言・あなたの投稿: web/user-message.mjs（添付をその位置に）。ただし吹き出しの 8 行の畳みは使わない（畳みはカード全体の共通の畳み web/fold.mjs）
// - ほかの返事・投稿: bot の返事と同じ Markdown。保存済みの可視化の参照の行は字で出さない（図は同じカードの下に描く）
// - 発言へのリンクは行き先の名前だけ（引用カードの中に引用カードを入れ子にしない）
import { renderAssistantMarkdown } from './render.mjs';
import { esc } from './md-render.mjs';
import { paintChecklist, setHostHtml } from './md-decorations.mjs';
import { blocksToMarkdown } from './message-refs.mjs';
import { paintRepliedBody, paintUserBody, presentOf } from './user-message.mjs';

/**
 * @param {HTMLElement} node 本文を入れる枠
 * @param {{ text?: string, human?: boolean, attachments?: object[], references?: string[] }} value message-refs.mjs が引いた中身
 * @param {{ hostId?: string|null, sessionId?: string|null }} [media] 画像を読むホスト（引用元の会話。web/host-media.mjs。無ければ今開いている会話のホスト）
 */
export function paintQuoteBody(node, value, media = {}) {
  // 引用した発言の本文を、会話の外の浮く面（あなた待ちの詳細など）へ出しても、ファイルのリンクを元の発言の会話・ホスト・時刻で解く。
  // web/file-preview.mjs はこの印を読む（引用カードが会話の中にあるときも、同じ決め方で上書きしない）
  node.dataset.fileContext = '';
  if (media.sessionId) node.dataset.fileSession = media.sessionId; else delete node.dataset.fileSession;
  if (media.hostId) node.dataset.fileHost = media.hostId; else delete node.dataset.fileHost;
  if (Number.isFinite(value.at)) node.dataset.fileAt = new Date(value.at).toISOString(); else delete node.dataset.fileAt;
  const text = value.text ?? '';
  const attachments = value.attachments ?? [];
  if (value.human) {
    paintUserBody(node, text, attachments.map(presentOf), { refs: 'names', fold: false, media });
    return;
  }
  paintRepliedBody(node, text, attachments, (source) => renderAssistantMarkdown(source, value.references, 'names', media.hostId), media);
}

/**
 * ページのカードの本文。ブロックを会話と同じ Markdown に直して同じ描き方（renderAssistantMarkdown。表・コード・✓/○ のチェックも同じ）で描く。
 * 画像は本文の中の元の位置に .ref-inimg で挟む（畳んだ間は高さ 0。開くと右の小さな画像と入れ替わる）。
 * 画像で区切られた前後は別々に Markdown にする（表・箇条書きは画像をまたがない）。
 * 読めた画像の src は paintPageImages（web/md-decorations.mjs）で入れる。ここでは置き場（src の無い img）まで作る
 * @param {HTMLElement} node 本文を入れる枠
 * @param {{ body?: object[], imageIds?: string[] }} value message-refs.mjs が読んだページ
 * @param {Record<string, string | null | undefined>} [images] もう分かっている画像（添付の id ごとの data: の URL）
 */
export function paintPageBody(node, value, images = {}) {
  let html = '';
  let run = [];
  const flush = () => {
    if (!run.length) return;
    html += renderAssistantMarkdown(blocksToMarkdown(run), []);
    run = [];
  };
  const inline = new Set(value.imageIds ?? []);
  for (const block of value.body ?? []) {
    const id = block?.type === 'image' ? block?.attrs?.attachmentId : null;
    if (!id || !inline.has(id)) { run.push(block); continue; }
    flush();
    const image = images[id];
    const src = image ? ` src="${esc(image)}"` : '';
    html += `<div class="ref-inimg"><div class="ref-inimg-in"><img data-ref-image="${esc(id)}"${src} alt="${esc(block?.attrs?.alt)}"></div></div>`;
  }
  flush();
  setHostHtml(node, html);
  paintChecklist(node);
}
