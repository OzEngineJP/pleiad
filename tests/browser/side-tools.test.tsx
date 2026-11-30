// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { FilePreviewContent } from '../../web/ui/side-tools/FilePreviewContent';
import { GitDiffContent } from '../../web/ui/side-tools/GitDiffContent';
import { diffHTML } from '../../web/git-diff.mjs';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
afterEach(cleanup);

test('opens directory entries through the caller and keeps a source line selected', () => {
  const onOpen = vi.fn();
  const view = render(<FilePreviewContent file={{ kind: 'directory', name: 'src', path: '/src', items: [
    { kind: 'file', name: 'index.js', path: '/src/index.js', size: 3 },
  ] }} onOpen={onOpen} />);
  fireEvent.click(screen.getByRole('button', { name: /index.js/ }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: '/src/index.js' }), expect.any(HTMLElement));
  view.rerender(<FilePreviewContent file={{ kind: 'text', name: 'index.js', path: '/src/index.js', text: 'one\ntwo' }} line={2} />);
  expect(view.container.querySelector('.file-preview-line.on')?.textContent).toBe('2two');
});

test('zooms an image and resets the zoom on another image', () => {
  const file = { kind: 'image', name: 'a.png', path: '/a.png', mime: 'image/png', data: '' };
  const view = render(<FilePreviewContent file={file} />);
  fireEvent.click(screen.getByText('＋'));
  expect(screen.getByText('125%')).toBeTruthy();
  view.rerender(<FilePreviewContent file={{ ...file, name: 'b.png', path: '/b.png' }} />);
  expect(screen.getByText('100%')).toBeTruthy();
});

test('opens hidden Git lines and reports a failed diff', () => {
  const diff = { after: ['context', 'new'], hunks: [
    { oldStart: 2, newStart: 2, oldCount: 1, newCount: 1, lines: [{ t: '-', s: 'old' }, { t: '+', s: 'new' }] },
  ] };
  const view = render(<GitDiffContent diff={diff} formatDiff={diffHTML} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText('context')).toBeTruthy();
  view.rerender(<GitDiffContent diff={diff} failed formatDiff={diffHTML} />);
  expect(screen.queryByText('new')).toBeNull();
  expect(screen.getByRole('alert')).toBeTruthy();
});
