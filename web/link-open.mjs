import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { readFrameRoute } from './frame-routes.mjs';
import { linkOrigin } from './message-link.mjs';
// Shared destination for external links from the app (conversation, work dialog, side panel documents) and preview frames.
// They always go to the default browser: on the desktop host screen through the shell (ply:open-external, which also
// takes http for localhost), elsewhere as a new tab. Pleiad's own pages open in the conversation's Chrome tab.
/** デスクトップ版のホストの画面か（殻が既定のブラウザーへ渡す口を持つ）。リモートの窓は持たない */
export const desktopHost = () => typeof window !== 'undefined' && typeof desktopBridge(window)?.openExternal === 'function' && !remoteBridge(window);

/** 既定のブラウザーで開く。http/https だけ（ユーザー名・パスワード付きは断る） */
export function openExternalLink(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  // The desktop window refuses new windows and only passes https on; the shell's open-external also takes http (localhost).
  if (desktopHost()) {
    Promise.resolve(desktopBridge(window).openExternal(parsed.href)).catch(() => {});
    return true;
  }
  const link = document.createElement('a');
  link.href = parsed.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
  return true;
}

/** 既定のメールアプリで開く。mailto: だけ（PC 版は殻が OS へ渡し、ブラウザー版はブラウザーに任せる） */
export function openMailLink(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'mailto:') return false;
  if (desktopHost()) {
    Promise.resolve(desktopBridge(window).openExternal(parsed.href)).catch(() => {});
    return true;
  }
  const link = document.createElement('a');
  link.href = parsed.href;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
  return true;
}

/**
 * ページの本文のリンク（link マークの href）を押したときの行き先。
 * app: 今の Pleiad の中の住所（#pleiad/…、同じ origin の住所）→ route。external: http/https。mail: mailto:。開けないものは null
 * @param {string} href
 * @param {{ href: string, origin: string }} here 今の住所
 * @returns {{ kind: 'app', route: { area: string, path: string[] }, hash: string } | { kind: 'external' | 'mail', url: string } | null}
 */
export function textLinkAction(href, here) {
  let url;
  try { url = new URL(href, here.href); } catch { return null; }
  if (url.protocol === 'mailto:') return { kind: 'mail', url: url.href };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const route = readFrameRoute(url.hash);
  if (route && linkOrigin(url, here.origin)) return { kind: 'app', route, hash: url.hash };
  return { kind: 'external', url: url.href };
}

/** アプリの中の外部リンク（http/https）。文中の URL・名前付きのリンク・取得の見出し。ファイルリンクは含まない（target が無い） */
export const APP_LINK = 'a.md-link[target="_blank"]';
export function appLinkOf(node) {
  const link = node?.closest?.(APP_LINK);
  return link && /^https?:\/\//i.test(link.getAttribute('href') || '') ? link : null;
}

export function handlePreviewLinkMessage(event) {
  if (event.data?.type !== 'pleiad-preview-open-link' || typeof event.data.url !== 'string' ||
      typeof event.data.newWindow !== 'boolean') return false;
  for (const frame of document.querySelectorAll('iframe.visualize-frame')) {
    if (frame.contentWindow === event.source) return openExternalLink(event.data.url);
  }
  return false;
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('message', handlePreviewLinkMessage);
  const conversationLink = event => {
    // Already handled (preventDefault called by another click handler)
    if (event.defaultPrevented) return null;
    return appLinkOf(event.target);
  };
  document.addEventListener('click', event => {
    const link = conversationLink(event);
    if (!link) return;
    event.preventDefault();
    openExternalLink(link.href);
  });
  // Middle click fires auxclick, not click
  document.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    const link = conversationLink(event);
    if (!link) return;
    event.preventDefault();
    openExternalLink(link.href);
  });
}
