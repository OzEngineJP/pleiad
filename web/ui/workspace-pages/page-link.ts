import { frameHash } from '../../frame-routes.mjs';
import { PLUS_APP_URL } from '../../message-link.mjs';

/**
 * The address of a page link. With a workspace (a Plus page) it opens in the Plus web app; without one (a page kept elsewhere) it
 * uses this window's address without its sign-in/token query, like a message link.
 */
export function pageLink(pageId: string, workspaceId?: string, location: Pick<Location, 'origin' | 'pathname'> = window.location) {
  const hash = frameHash({ area: 'pages', path: [pageId] });
  if (workspaceId) return `${PLUS_APP_URL}?workspace=${encodeURIComponent(workspaceId)}${hash}`;
  return `${location.origin}${location.pathname}${hash}`;
}

/** Copies the page link and answers whether the clipboard accepted it. */
export async function copyPageLink(pageId: string, workspaceId?: string) {
  if (!navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(pageLink(pageId, workspaceId));
  return true;
}
