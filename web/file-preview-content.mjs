import { renderMarkdown } from './md-render.mjs';
import { fileReference } from './file-reference.mjs';
import { t } from './i18n.mjs';

/** 読み込めなかった画像の代わりの文字（alt）。「名前（表示できません）」 */
const unavailableAlt = alt => t('filePreview.unavailableAlt', { alt });

/** 原文の表示で一度に出す行数の上限（これを超える原文は切り出して、その旨を注意に出す） */
export const SOURCE_LINE_LIMIT = 5000;
/** 原文が切り出される長さか（JSON の木が読めないとき、「JSON として読めない」で切り出しの注意を上書きしないため） */
export const sourceTruncated = text => text.split(/\r?\n/).length > SOURCE_LINE_LIMIT;

/** 原文の描画・指定行への移動・行コメントで同じ範囲を使う。末尾には絶対行番号がない。
 * @param {string} text
 * @param {number | null | undefined} line
 * @param {'head' | 'tail' | undefined} partial
 * @param {boolean | undefined} pageLayout
 */
export function sourceWindow(text, line, partial, pageLayout) {
  const lines = text.split(/\r?\n/);
  if (partial && !lines.at(-1) && lines.length > 1) lines.pop();
  const tail = partial === 'tail';
  const outside = partial && line && (tail || line > lines.length);
  const selectedLine = outside ? undefined : pageLayout && line ? Math.max(1, Math.min(line, lines.length)) : line;
  const start = tail ? Math.max(0, lines.length - SOURCE_LINE_LIMIT) : Math.max(0, Math.min(lines.length - SOURCE_LINE_LIMIT, (selectedLine || 1) - SOURCE_LINE_LIMIT / 2));
  const end = Math.min(lines.length, start + SOURCE_LINE_LIMIT);
  return { lines, tail, outside, selectedLine, start, end };
}

/** CSV/TSV with escaped quotes, delimiters and newlines inside quoted cells. */
export function parseTable(text, delimiter = ',', maxRows = 501, maxColumns = 100, partial = false) {
  const rows = []; let row = [], cell = '', quoted = false, truncated = false;
  const pushCell = () => { if (row.length < maxColumns) row.push(cell); else truncated = true; cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && c === delimiter) pushCell();
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      pushCell(); rows.push(row); row = [];
      if (rows.length >= maxRows && i < text.length - 1) { truncated = true; break; }
    } else cell += c;
  }
  if (rows.length < maxRows && (cell || row.length)) {
    if (partial && quoted) truncated = true;
    else { pushCell(); rows.push(row); }
  }
  return { rows, truncated };
}

const dataUrl = file => `data:${file.mime};base64,${file.data}`;

/** @param {HTMLElement} article @param {string} text
 * @param {(path: string) => Promise<{kind: string, size: number, mime: string, data: string}>} loadAsset
 * @param {AbortSignal} signal @param {NonNullable<Parameters<typeof renderMarkdown>[1]>['fileHref']} [fileHref] */
export async function markdownContent(article, text, loadAsset, signal, fileHref) {
  const range = article.ownerDocument.createRange();
  range.selectNodeContents(article);
  const html = renderMarkdown(text, { t, fileHref, mermaid: !fileHref, deferImages: true });
  article.textContent = '';
  article.append(range.createContextualFragment(html));
  let missingImage = false;
  let count = 0;
  for (const img of article.querySelectorAll('img[data-preview-image]')) {
    if (signal.aborted) break;
    const raw = img.getAttribute('data-preview-image'); img.removeAttribute('data-preview-image');
    try {
      if (++count > 24) throw new Error('resource');
      const file = await loadAsset(fileReference(raw)?.path || raw);
      if (file.kind !== 'image' || file.size > 4 * 1024 * 1024) throw new Error('image');
      if (!signal.aborted) img.src = dataUrl(file);
    } catch { if (!signal.aborted) { img.alt = unavailableAlt(img.alt); missingImage = true; } }
  }
  return missingImage ? t('filePreview.someImages') : '';
}
