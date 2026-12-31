import { markdownContent } from '../file-preview-content.mjs';
import { api, followPageLink, pageUrl, request } from './bridge.mjs';

const folder = path => path.replace(/[\\/]+/g, '/').replace(/\/[^/]*$/, '').toLowerCase();

// The shared renderer escapes the Markdown. Bind each link and action in the rendered article.
export function markdownForFile(file) {
  return async (article, source, loadAsset, signal) => {
    let bytes = 0;
    const note = await markdownContent(article, source, async path => {
      const asset = await loadAsset(path);
      bytes += asset.size;
      if (bytes > 8 * 1024 * 1024) throw new Error('resource-limit');
      return asset;
    }, signal, ({ path, line }) => pageUrl('file', path + (line ? `:${line}` : ''), { base:file.path }));
    if (signal.aborted) return note;
    for (const link of article.querySelectorAll('a[data-file-path]')) {
      const follow = event => followPageLink(event, link.href);
      link.addEventListener('click', follow);
      link.addEventListener('auxclick', follow);
    }
    for (const copy of article.querySelectorAll('md-code-copy')) copy.setAttribute('data-quiet', '');
    for (const dir of article.querySelectorAll('.file-where-dir')) if (folder(`${dir.title}/x`) === folder(file.path)) dir.remove();
    for (const menu of article.querySelectorAll('[data-file-menu]')) {
      let prepared = null;
      menu.addEventListener('pointerdown', event => {
        prepared = globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2)}`;
        request('file-menu', { path:menu.dataset.fileMenu, base:file.path, kind:'file', x:event.clientX, y:event.clientY, prepare:prepared, prepareOnly:true });
      });
      menu.addEventListener('keydown', () => { prepared = null; });
      menu.addEventListener('click', event => {
        request('file-menu', { path:menu.dataset.fileMenu, base:file.path, kind:'file', x:event.clientX, y:event.clientY, ...(prepared ? { prepare:prepared } : {}) });
        prepared = null;
      });
    }
    return note;
  };
}

/** @param {string} path @param {string} base @param {AbortSignal} signal */
export const readMarkdownAsset = (path, base, signal) => api('preview', { path, base, resource:'1' }, signal);
