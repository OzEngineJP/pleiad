// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { WorkDialog } from '../../web/ui/conversation-support/WorkDialog';

vi.mock('../../web/i18n.mjs', async () => {
  const { default: { dialog } } = await import('../../web/locales/ja/ui.json');
  return { t: (key: string) => key === 'dialog.work.openListWaiting' ? dialog.work.openListWaiting : dialog.work.openList };
});

afterEach(cleanup);

test('work dialog list controls open, close and announce waiting work', () => {
  const setFolded = vi.fn();
  const props = { close: vi.fn(), setFolded,
    labels: { openListTitle: '開く', closeListTitle: '閉じる', closeList: '一覧を閉じる', list: '一覧' } };
  const view = render(<WorkDialog {...props} />);
  const openList = view.getByRole('button', { name: '一覧を開く' });
  const closeList = view.getByRole('button', { name: '一覧を閉じる' });
  view.rerender(<WorkDialog {...props} waiting />);
  view.rerender(<WorkDialog {...props} waiting />);
  expect(view.getByRole('button', { name: '一覧を開く（承認待ちあり）' })).toBe(openList);
  expect(openList.querySelectorAll('.side-mark')).toHaveLength(1);
  const mark = openList.querySelector('.side-mark');
  expect(mark?.getAttribute('aria-hidden')).toBe('true');
  expect(mark?.getAttribute('data-kind')).toBe('wait');
  expect(mark?.textContent).toBe('');
  fireEvent.click(closeList);
  fireEvent.click(openList);
  expect(setFolded.mock.calls).toEqual([[true], [false]]);
  expect(openList.contains(mark)).toBe(true);
  view.rerender(<WorkDialog {...props} />);
  expect(view.getByRole('button', { name: '一覧を開く' })).toBe(openList);
  expect(openList.querySelector('.side-mark')).toBeNull();
});
