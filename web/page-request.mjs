// iframe のページからの頼み（pleiad:page-request）の検査。右パネル・スマホ・プレビューの窓が同じものを使う。

const REQUESTS = new Set(['file-menu', 'use-file', 'use-text', 'jump', 'commit', 'worktree', 'open-viz', 'mermaid']);
/** Mermaid の図にする原文の長さの上限（頼み全体の上限 65536 に収める） */
export const MERMAID_SOURCE_MAX = 60000;
const VIZ_TEXT = value => typeof value === 'string' && value.length <= 2000 ? value : undefined;
/** open-viz・file-menu に乗る可視化の情報は未信頼入力: 形と長さを検査し、束の印は 64 hex のものだけ通す */
function vizOf(value) {
  if (value == null || typeof value !== 'object') return undefined;
  const hash = /^[0-9a-f]{64}$/.test(value.hash ?? '') ? value.hash : undefined;
  if (!hash) return undefined;
  const viz = { hash };
  const entry = VIZ_TEXT(value.entry); if (entry) viz.entry = entry;
  const title = VIZ_TEXT(value.title); if (title) viz.title = title;
  return viz;
}
/** iframe のページからの頼み（pleiad:page-request）を検査して返す。通さないものは null。スマホの端末内のページ（web/browser-unify.mjs）も使う */
export function pageRequestOf(message, sessionId) {
  const request = message?.request;
  if (message?.type !== 'pleiad:page-request' || !request || !REQUESTS.has(request.type) || request.sessionId !== sessionId) return null;
  try { if (JSON.stringify(message).length > 65536) return null; } catch { return null; }
  const viz = vizOf(request.viz);
  const hasPath = typeof request.path === 'string' && request.path && request.path.length <= 8192;
  // use-file は従来どおり有効なパスが必須。file-menu は可視化の行（元パスの記録が無いもの）だけ viz でよい
  if (request.type === 'use-file' && !hasPath) return null;
  if (request.type === 'file-menu' && !hasPath && !viz) return null;
  if (request.type === 'file-menu' && (!['file', 'directory'].includes(request.kind ?? 'file') ||
      !Number.isFinite(request.x) || !Number.isFinite(request.y))) return null;
  if (request.type === 'open-viz' && !viz) return null;
  // mermaid: 図にするのはホスト（ページの CSP では描けない）。原文は文字だけ、結果は requestId へ返す
  if (request.type === 'mermaid' && (typeof request.source !== 'string' || request.source.length > MERMAID_SOURCE_MAX
    || typeof request.requestId !== 'string')) return null;
  if (!hasPath) delete request.path;
  if (viz) request.viz = viz; else delete request.viz;
  request.missing = request.missing === true;
  if ('prepare' in request) {
    const token = typeof request.prepare === 'string' && request.prepare.length <= 128;
    if (!token) delete request.prepare;
  }
  if (request.prepareOnly === true && typeof request.prepare === 'string') request.prepareOnly = true;
  else delete request.prepareOnly;
  return request;
}

/**
 * iframe のページの中のリンク（pleiad:page-open。web/pages/bridge.mjs の followPageLink。最近のファイル・フォルダーの一覧など）を検査し、
 * 移ってよい URL を返す。通すのは同じ origin で、そのタブの会話の読み取り専用ページ（/_pleiad/s/<会話>/…）だけ。ほかは null。
 * プレビューの窓（web/ui/preview-window）が使う
 */
export function pageLinkOf(message, sessionId, origin) {
  if (message?.type !== 'pleiad:page-open' || typeof sessionId !== 'string' || !sessionId || message.sessionId !== sessionId) return null;
  if (typeof message.url !== 'string' || message.url.length > 8192) return null;
  let url;
  try { url = new URL(message.url, origin); } catch { return null; }
  if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith(`/_pleiad/s/${encodeURIComponent(sessionId)}/`)) return null;
  return url.href;
}

/** ページの中の点（file-menu の x・y）を、iframe の箱の中に収めて画面の点へ直す */
export function framePoint(request, rect) {
  return request.type === 'file-menu' ? { ...request,
    x: rect.left + Math.max(0, Math.min(rect.width, request.x)),
    y: rect.top + Math.max(0, Math.min(rect.height, request.y)) } : { ...request };
}
