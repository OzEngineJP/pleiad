import { locate } from './EditableText';

/** The name of the highlight (see `::highlight(wp-link-target)` in pages.css) */
export const linkTargetName = 'wp-link-target';

type Part = { element: HTMLElement; from: number; to: number };

/**
 * Paints the text the link window is about while the focus is in the window's box (the browser drops the selection's colour then).
 * Only the look: the page's DOM and data are not touched. Returns the function that takes it away.
 */
export function showLinkTarget(parts: Part[]): () => void {
  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  if (!registry || typeof Highlight === 'undefined') return () => {};
  const ranges = parts.filter(part => part.element.isConnected).map(({ element, from, to }) => {
    const range = document.createRange();
    range.setStart(...locate(element, from));
    range.setEnd(...locate(element, to));
    return range;
  });
  const highlight = new Highlight(...ranges);
  registry.set(linkTargetName, highlight);
  return () => { if (registry.get(linkTargetName) === highlight) registry.delete(linkTargetName); };
}
