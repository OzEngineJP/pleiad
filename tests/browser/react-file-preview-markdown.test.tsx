// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { markdownContent } from '../../web/file-preview-content.mjs';
import { FilePreviewContent, type FilePreviewContentProps } from '../../web/ui/side-tools/FilePreviewContent';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string, values?: { alt?: string }) => values?.alt ? `${values.alt} (${key})` : key }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const asset = { kind: 'image', size: 1, mime: 'image/png', data: 'AQ==' };
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; });

function preview(props: Omit<FilePreviewContentProps, 'file'> & { file?: FilePreviewContentProps['file'] }) {
  const host = document.createElement('div');
  const root = createRoot(host);
  document.body.append(host);
  const render = async (text: string, path = '/repo/note.md') => {
    await act(async () => root.render(<FilePreviewContent {...props} renderMarkdown={markdownContent}
      file={{ kind: 'markdown', name: 'note.md', path, text }} />));
  };
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  return { host, render };
}

test('Markdown previews defer local images and report resources they cannot display', async () => {
  let resolve!: (value: typeof asset) => void;
  const loadAsset = vi.fn((path: string) => path === './plot.png'
    ? new Promise<typeof asset>(done => { resolve = done; }) : Promise.reject(new Error('missing')));
  const onNote = vi.fn(), onDocumentRead = vi.fn();
  const { host, render } = preview({ loadAsset, onNote, onDocumentRead });
  await render('# Notes\n\n![plot](./plot.png) ![missing](./missing.png) ![remote](https://example.test/image.png)');
  const article = host.querySelector('article')!;
  const plot = article.querySelector('img')!;
  expect(article.querySelector('h1')?.textContent).toBe('Notes');
  expect(article.closest('[hidden]')).not.toBeNull();
  expect(plot.getAttribute('src')).toBeNull();
  expect(loadAsset.mock.calls).toHaveLength(1);
  expect(loadAsset).toHaveBeenCalledWith('./plot.png', '/repo/note.md', expect.any(AbortSignal));
  await act(async () => resolve(asset));
  expect(article.closest('[hidden]')).toBeNull();
  expect(plot.getAttribute('src')).toBe('data:image/png;base64,AQ==');
  expect(article.querySelectorAll('img')).toHaveLength(2);
  expect(article.querySelectorAll('img')[1]?.getAttribute('alt')).toContain('unavailableAlt');
  expect(onNote).toHaveBeenCalledWith('filePreview.someImages');
  expect(onDocumentRead).toHaveBeenCalledTimes(1);
});

test('switching files aborts image loading and ignores the previous preview response', async () => {
  let resolve!: (value: typeof asset) => void;
  const loadAsset = vi.fn((_path: string, _base: string, _signal: AbortSignal) => new Promise<typeof asset>(done => { resolve = done; }));
  const onDocumentRead = vi.fn();
  const { host, render } = preview({ loadAsset, onDocumentRead });
  await render('![plot](./plot.png)');
  const originalImage = host.querySelector('img')!;
  await render('# New file', '/repo/another.md');
  expect(loadAsset.mock.calls[0][2].aborted).toBe(true);
  await act(async () => resolve(asset));
  expect(originalImage.getAttribute('src')).toBeNull();
  expect(host.querySelector('h1')?.textContent).toBe('New file');
  expect(onDocumentRead).toHaveBeenCalledTimes(1);
});
