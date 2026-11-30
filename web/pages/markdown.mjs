import { markdownContent } from '../file-preview-content.mjs';
import { api, followPageLink, pageUrl, request } from './bridge.mjs';

const folder = path => path.replace(/[\\/]+/g, '/').replace(/\/[^/]*$/, '').toLowerCase();

// The shared renderer escapes the Markdown. Bind each link and action in its detached article.
export function markdownForFile(file) {
  return async (source, loadAsset) => {
    let bytes = 0;
    const result = await markdownContent(source, async path => {
      const asset = await loadAsset(path);
      bytes += asset.size;
      if (bytes > 8 * 1024 * 1024) throw new Error('resource-limit');
      return asset;
    }, ({ path, line }) => pageUrl('file', path + (line ? `:${line}` : ''), { base:file.path }));
    for (const link of result.article.querySelectorAll('a[data-file-path]')) {
      const follow = event => followPageLink(event, link.href);
      link.addEventListener('click', follow);
      link.addEventListener('auxclick', follow);
    }
    for (const copy of result.article.querySelectorAll('.code-copy')) copy.addEventListener('click', () => {
      void navigator.clipboard.writeText(copy.closest('.code-block').querySelector('code').textContent).catch(() => {});
    });
    for (const dir of result.article.querySelectorAll('.file-where-dir')) if (folder(`${dir.title}/x`) === folder(file.path)) dir.remove();
    for (const menu of result.article.querySelectorAll('[data-file-menu]')) menu.addEventListener('click', event => {
      request('file-menu', { path:menu.dataset.fileMenu, base:file.path, kind:'file', x:event.clientX, y:event.clientY });
    });
    return result;
  };
}

/** @param {string} path @param {string} base @param {AbortSignal} signal */
export const readMarkdownAsset = (path, base, signal) => api('preview', { path, base, resource:'1' }, signal);
