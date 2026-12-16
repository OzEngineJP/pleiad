import { frameHash } from '../../frame-routes.mjs';
import { PLUS_APP_URL } from '../../message-link.mjs';
import type { Page } from './model';

/**
 * The address of a page link. Plus pages open in the Plus web app with their workspace; pages on this PC use this window's
 * address without its sign-in/token query, like a message link.
 */
export function pageLink(page: Pick<Page, 'id' | 'place'>, workspaceId?: string, location: Pick<Location, 'origin' | 'pathname'> = window.location) {
  const hash = frameHash({ area: 'pages', path: [page.id] });
  if (page.place !== 'pc' && workspaceId) return `${PLUS_APP_URL}?workspace=${encodeURIComponent(workspaceId)}${hash}`;
  return `${location.origin}${location.pathname}${hash}`;
}

/** Copies the page link and answers whether the clipboard accepted it. */
export async function copyPageLink(page: Pick<Page, 'id' | 'place'>, workspaceId?: string) {
  if (!navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(pageLink(page, workspaceId));
  return true;
}
