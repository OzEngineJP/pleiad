// 自分の発言の描画。
//
// 本文は Markdown（web/render.mjs の renderMarkdown と同じ描画）。本文の中の `[添付] パス` の行のうち、この発言に結び付いた
// human の present（web/timeline.mjs の attachmentMessageIndex / buildItems）とパスが一致するものだけを、その位置で添付の表示
// （画像は縮小、ほかのファイルは札）に置き換える。コードブロックの中の印・一致しないパスは消さない。
// 印が末尾にまとまっている古い形式の発言は位置を推測せず、同じ部品で本文の後ろに並べる（結び付いたのに印の無い present も末尾）。
//
// 出すのはエスケープ済みの HTML 文字列（userBodyHtml）。描いたあとの操作は会話の側の委譲で受ける
// （画像の拡大は .msg-att-zoom の click、ファイルの札は今までのファイルリンク）。
import { t } from './i18n.mjs';
import { renderMarkdownBlocks, codeFenceMask, plainTextHtml, presentImg } from './render.mjs';
import { fileReference, baseName } from './file-reference.mjs';
import { ATTACHMENT_LINE, normalizeAttachmentPath } from './timeline.mjs';
import { openAttachmentList } from './attachment-list.mjs';
import { mountFold } from './fold.mjs';
import { pendingImageHtml, hydrateFrames } from './attachment-frame.mjs';
import { isLazy, needsPress, presentBodyUrl, presentFileInfo, presentFileUrl } from './present-lazy.mjs';
import { setHostHtml } from './md-decorations.mjs';
import { detailOfWhere, isRefLabel, parseCommentBlock } from './comment-text.mjs';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

/** 見せる行数の目安と、畳む側がこれより少なければ畳まない行数 */
export const FOLD_LINES = 8;
const FOLD_MIN_HIDDEN = 3;

/** 添付の名前。新しい記録は captionParams.name、無い過去の記録は保存された見出し「添付: 名前」から、それも無ければパスの末尾 */
export const attachmentName = p =>
  p?.captionParams?.name || String(p?.caption ?? '').replace(/^添付:\s*/, '') || baseName(String(p?.path ?? ''));

/** 画像の src。画像でない・載せられない（大きすぎて中身を外した）ものは、ホストが配る /local-file か null */
export function attachmentImageSrc(p) {
  if (p?.kind !== 'image') return null;
  // 原本の情報を持つ添付（新しい記録）は原本の URL を直に読む。大きいものは札にする（押すと右パネルで開く）
  if (presentFileInfo(p)) return needsPress(p) ? null : presentImg(presentFileUrl(p) ?? p.path);
  // 本文が印のままの添付は、<img> が本文の URL を直に読む
  return presentImg(isLazy(p, 'dataUri') ? presentBodyUrl(p, 'dataUri') : p.dataUri ?? p.path);
}

/**
 * 本文を、文字の区間と添付に分ける。
 * @param {string} text 送った本文（原文）
 * @param {object[]} presents この発言に結び付いた human の present（path を持つ）
 * @returns {{ type: 'text', text: string } | { type: 'attachment', present: object, trailing: boolean }[]}
 */
export function placeAttachments(text, presents = []) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const fenced = codeFenceMask(lines);
  const pool = new Map();
  for (const p of presents) {
    if (!p?.path) continue;
    const key = normalizeAttachmentPath(p.path);
    pool.set(key, [...(pool.get(key) ?? []), p]);
  }
  const placed = new Set();
  const segments = [];
  let buf = [];
  const flush = () => { if (buf.length) segments.push({ type: 'text', text: buf.join('\n') }); buf = []; };
  lines.forEach((line, i) => {
    const mark = fenced[i] ? null : ATTACHMENT_LINE.exec(line.trim());
    const present = mark ? pool.get(normalizeAttachmentPath(mark[1]))?.shift() : null;
    if (!present) { buf.push(line); return; }
    flush();
    placed.add(present);
    segments.push({ type: 'attachment', present, trailing: false });
  });
  flush();
  for (const p of presents) if (p?.path && !placed.has(p)) segments.push({ type: 'attachment', present: p, trailing: true });
  return segments;
}

/** 添付 1 件の HTML。画像は縮小と名前、ほかは札。画像に出来ないもの（中身を外した・壊れた）は札にする。入力欄の添付（web/md-editor.mjs）も同じ部品 */
export function attachmentHtml(p) {
  const name = attachmentName(p), path = String(p.path ?? '');
  const ref = path ? fileReference(path) : null;
  const src = attachmentImageSrc(p);
  // 送った直後の仮の画像は、パスの字を出さず枠から始める（読み込みは paintUserBody の hydrateFrames）
  if (src && p.provisional) return pendingImageHtml({ name, src, path: ref ? path : '', width: p.width, height: p.height });
  if (src) {
    const label = esc(t('chat.attach.enlarge', { name }));
    return `<figure class="msg-att msg-att-img"><button type="button" class="msg-att-zoom" aria-label="${label}" title="${label}">` +
      `<img src="${esc(src)}" alt="${esc(name)}"${ref ? ` data-file-path="${esc(path)}"` : ''} loading="lazy"></button>` +
      `<figcaption>${esc(name)}</figcaption></figure>`;
  }
  // 札の頭の ▧ はファイルリンクの共通の飾り（web/file-preview.css）。名前を押すと右パネルで開く
  const inner = `<span>${esc(name)}</span>`;
  return ref
    ? `<a class="md-link file-link msg-att msg-att-file" href="/local-file?path=${encodeURIComponent(ref.path)}" data-file-path="${esc(ref.path)}" title="${esc(path)}">${inner}</a>`
    : `<span class="msg-att msg-att-file" title="${esc(path)}">${inner}</span>`;
}

/**
 * 本文の並び: { kind: 'md', html, lines } と、間に本文の無い添付のまとまり { kind: 'atts', items }。
 * refs は発言へのリンクの引用カードを置くか（発言 1 件で同じ Set を渡し、カードの数と重なりを発言で数える）
 */
export function bodyUnits(segments, refs = false, refHostId) {
  const units = [];
  for (const seg of segments) {
    if (seg.type === 'text') {
      for (const b of renderMarkdownBlocks(seg.text, refs, refHostId)) units.push({ kind: 'md', html: b.html, lines: b.lines });
      continue;
    }
    const last = units.at(-1);
    if (last?.kind === 'atts') last.items.push(seg.present);
    else units.push({ kind: 'atts', items: [seg.present] });
  }
  return units;
}

/**
 * 畳む位置（見せる単位の数）。畳まないなら -1。
 * 本文の見た目の行数が limit に届くまでを見せ、直前の段落に付いた添付のまとまりは切り離さない。まだ添付が 1 つも見えていなければ、
 * limit 行以内に最初の添付のまとまりがあるときはそこまで見せる。畳む側の本文が FOLD_MIN_HIDDEN 行に満たなければ畳まない
 */
export function foldIndex(units, limit = FOLD_LINES) {
  const total = units.reduce((n, u) => n + (u.kind === 'md' ? u.lines : 0), 0);
  if (total <= limit) return -1;
  let lines = 0, i = 0, seenAtts = false;
  while (i < units.length && lines < limit) {
    if (units[i].kind === 'md') lines += units[i].lines; else seenAtts = true;
    i++;
  }
  if (units[i]?.kind === 'atts') { i++; seenAtts = true; }
  if (!seenAtts) {
    let extra = 0, j = i;
    while (j < units.length && units[j].kind !== 'atts') { extra += units[j].lines; j++; }
    if (j < units.length && extra <= limit) i = j + 1;
  }
  if (i >= units.length) return -1;
  const hidden = units.slice(i).reduce((n, u) => n + (u.kind === 'md' ? u.lines : 0), 0);
  return hidden >= FOLD_MIN_HIDDEN ? i : -1;
}

const unitHtml = u => (u.kind === 'md' ? u.html : `<div class="msg-atts">${u.items.map(attachmentHtml).join('')}</div>`);

/**
 * 送った発言の末尾のコメントと書き込みの塊（web/comment-text.mjs）を、ファイルごとのカードにする（モック 03 の .pv-sent-c）。
 * 見出しはファイルリンク（押すと右パネルで開く。今までのファイルリンクの委譲）。行は番号・ひとこと（コードの行・動画の時刻・PDF のページだけは短く添える）。
 * 場所の言葉と割合は出さない（AI へ送る文には残っている）。書き込みはファイルごとにコメントの後ろ（一覧・束と同じ並び）で、種類（線・四角）を出す
 */
export function sentCommentsHtml(comments, inks = []) {
  // パスの後ろの「添付の画像 N」は見出しのリンクには含めない（パスの無いものは指し方の名前のまま）。
  // パスのあるファイルは、添付の番号の有無で同じファイルの行が別のカードにならないよう、番号を外したパスでまとめる
  const attachedTail = /(?:・添付の画像 \d+| · attached image \d+)$/;
  const groupKey = path => isRefLabel(path) ? path : path.replace(attachedTail, '');
  const groups = new Map();
  const add = (path, row) => { const key = groupKey(path); groups.set(key, [...(groups.get(key) ?? []), row]); };
  for (const c of comments) add(c.path, { type: 'comment', ...c });
  for (const k of inks) add(k.path, { type: 'ink', ...k });
  const label = esc(t('preview.comment.sent'));
  return [...groups].map(([path, rows]) => {
    const ref = path && !isRefLabel(path) ? fileReference(path) : null;
    const name = esc(path ? baseName(path) : label);
    const head = ref
      ? `<a class="md-link file-link" href="/local-file?path=${encodeURIComponent(ref.path)}" data-file-path="${esc(ref.path)}" title="${esc(path)}"><span>${name}</span></a>`
      : `<span>${name}</span>`;
    const items = rows.map(row => {
      const detail = detailOfWhere(row.where);
      const extra = detail ? `<span class="pv-wh">${esc(detail)}</span>` : '';
      return row.type === 'comment'
        ? `<div class="pv-c-row"><span class="pv-tag">${esc(row.n)}</span>` +
          (row.text ? `<span class="pv-tx">${esc(row.text)}</span>` : `<span class="pv-tx pv-tx-none">${esc(t('preview.comment.noText'))}</span>`) +
          extra + `</div>`
        : `<div class="pv-c-row ink"><span class="pv-kd">${esc(row.kind === 'rect' ? t('preview.tool.rect') : t('preview.edit.line'))}</span>` +
          extra + `</div>`;
    }).join('');
    return `<div class="pv-sent-c" role="group" aria-label="${label}"><div class="pv-hd">${head}</div>${items}</div>`;
  }).join('');
}

/**
 * 自分の発言の本文を HTML にする。
 * @param {string} text 送った本文（原文）
 * @param {object[]} presents この発言に結び付いた human の present
 * @param {{ markdown?: boolean, refs?: boolean | 'names' | Set<string>, fold?: boolean, refHostId?: string | null }} opts markdown: false は今までの平文（委譲の子の会話を読む面）。添付も置き換えない。
 * refs は発言へのリンクを行き先の名前と引用カードにするか（web/ui/history/MessageRefs.tsx）
 * @returns {{ html: string, attachments: number, placed: number, folded: boolean }} placed は本文の中の印を置き換えた数。
 * 畳むときは、畳む側を .fold-rest に入れる（畳みの部品は paintUserBody が付ける。web/fold.mjs）
 */
export function userBodyHtml(text, presents = [], { markdown = true, refs = false, fold = true, refHostId } = {}) {
  if (!markdown) return { html: plainTextHtml(text), attachments: 0, placed: 0, folded: false };
  const sent = parseCommentBlock(text);
  const segments = placeAttachments(sent.text, presents);
  const units = bodyUnits(segments, refs === 'names' ? refs : refs && (refs instanceof Set ? refs : new Set()), refHostId);
  // fold: false は吹き出しの 8 行の畳みを使わない（引用カードは共通の畳み web/fold.mjs に全体を任せる）
  const cut = fold ? foldIndex(units) : -1;
  const shown = cut < 0 ? units : units.slice(0, cut);
  // コメントと書き込みのカードは本文の後ろ。畳むときは畳む側の末尾（畳みの部品は .fold-rest のすぐ後ろに付く）
  const cards = sent.comments.length || sent.inks.length ? sentCommentsHtml(sent.comments, sent.inks) : '';
  let html = shown.map(unitHtml).join('');
  html += cut >= 0 ? `<div class="fold-rest">${units.slice(cut).map(unitHtml).join('')}${cards}</div>` : cards;
  const attachments = segments.filter(s => s.type === 'attachment');
  return { html, attachments: attachments.length, placed: attachments.filter(s => !s.trailing).length, folded: cut >= 0 };
}

/** 投稿の添付（Post.attachments）を、札・画像の描き方の部品（attachmentHtml）が読む形にする */
export const presentOf = (a) => ({ kind: a.kind === 'image' ? 'image' : 'file', path: a.path, captionParams: { name: a.name }, size: a.size, origin: a.origin });

/**
 * 添付つきの投稿の本文の HTML。本文の `[添付] パス` の行は、その位置で添付（画像は縮小、ほかは札）に置き換わる（Chats の自分の発言と同じ。
 * placeAttachments）。印の無い添付は本文の後ろに並ぶ。文字の区間は renderMarkdown（bot の返事と同じ描き方）
 * @param {string} text 投稿の本文（原文）
 * @param {object[]} attachments Post.attachments
 * @param {(text: string) => string} renderMarkdown エスケープ済みの HTML を返す
 */
export function attachedBodyHtml(text, attachments, renderMarkdown) {
  let html = '', run = [];
  const flush = () => { if (run.length) html += `<div class="msg-atts">${run.map(attachmentHtml).join('')}</div>`; run = []; };
  for (const seg of placeAttachments(text, attachments.map(presentOf))) {
    if (seg.type === 'attachment') { run.push(seg.present); continue; }
    flush();
    if (seg.text.trim()) html += renderMarkdown(seg.text);
  }
  flush();
  return html;
}

/** 吹き出し（.body）に自分の発言を描く。原文は dataset.raw に持つ（履歴との突き合わせ・添付の突き合わせが読む） */
export function paintUserBody(body, text, presents = [], { markdown = true, refs = true, fold = true, media = {} } = {}) {
  const r = userBodyHtml(text, presents, { markdown, refs, fold, refHostId: media.hostId });
  body.fold?.destroy();
  mountUserBody(body, r, media);
  body.dataset.raw = String(text ?? '');
  body.classList.toggle('md-user', markdown);
  return r;
}

/**
 * 返事・投稿（人以外）の本文を、添付をその位置に置いて描く（引用カードが使う。吹き出しの畳みは使わない）。書き込みは自分の発言と同じ口
 * @param {HTMLElement} body @param {string} text @param {object[]} attachments Post.attachments
 * @param {(text: string) => string} render エスケープ済みの HTML を返す
 * @param {{ hostId?: string|null, sessionId?: string|null }} [media] 画像を読むホスト（web/host-media.mjs。無ければ今開いている会話のホスト）
 */
export function paintRepliedBody(body, text, attachments, render, media = {}) {
  body.fold?.destroy();
  mountUserBody(body, { html: attachments.length ? attachedBodyHtml(text, attachments, render) : render(text), folded: false }, media);
  body.classList.remove('md-user');
}

/**
 * ほかのホストの会話の添付の画像は、その会話のホストから読む（setHostHtml）。手元はこれまでどおり innerHTML
 * @param {HTMLElement} body @param {{html: string, folded: boolean}} content @param {{ hostId?: string|null, sessionId?: string|null }} media
 */
function mountUserBody(body, { html, folded }, media = {}) {
  setHostHtml(body, folded ? html + '<history-fold-controls class="fold-controls"></history-fold-controls>' : html, media);
  if (folded) {
    const controls = body.lastElementChild;
    const rest = controls.previousElementSibling;
    controls.fold = mountFold(body, rest);
  }
  hydrateFrames(body);
}

/** 一覧の面の 1 行にする */
export function attachmentListItem(p, index) {
  const src = attachmentImageSrc(p);
  const bytes = p.dataUri ? Math.floor((String(p.dataUri).length - String(p.dataUri).indexOf(',') - 1) * 3 / 4)
    : p.lazy?.dataUri ? Math.floor(p.lazy.dataUri * 3 / 4) : null;
  return {
    id: String(index), kind: src ? 'image' : 'file', name: attachmentName(p), path: String(p.path ?? ''),
    thumb: src, size: Number.isFinite(p.size) ? p.size : bytes && bytes > 0 ? bytes : null, origin: p.origin ?? null,
    status: p.origin === 'host' ? t('chat.attachList.byPath') : t('chat.attachList.sent'),
  };
}

export function showAttachmentList(anchor, presents, items, { openItem, copyPath, media = {} }) {
  return openAttachmentList({
    anchor, title: t('chat.attachList.count', { count: presents.length }), items, media,
    actions: item => [
      { label: t('chat.attachList.open'), run: () => openItem?.(item, presents[Number(item.id)]) },
      { label: t('chat.attachList.copyPath'), run: () => copyPath?.(item.path) },
    ],
  });
}
