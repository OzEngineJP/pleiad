// @vitest-environment jsdom
import { act, fireEvent, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { createSearchResultsPresentation } from '../../web/ui/conversation-support/SearchResults';
import { mountTodoControls } from '../../web/ui/conversation-support/TodoControls';
import { TaskChrome } from '../../web/ui/conversation-support/TaskChrome';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';

test('search results update through the shared store and call the current history target', () => {
  const host = document.createElement('div');
  const store = createUiStore();
  const open = vi.fn();
  const presentation = createSearchResultsPresentation(createRoot(host), store, () => [...host.querySelectorAll<HTMLElement>('.res')]);
  const result = { key: 'session-match', session: 'session-1', label: 'Match', heading: { text: 'Match' }, meta: [], open };
  act(() => { expect(presentation.draw([result], '')).toHaveLength(1); });
  expect(store.getState().sidebarSearch.rows[0]).toBe(result);
  const nextOpen = vi.fn();
  act(() => {
    const [row] = presentation.draw([{ ...result, open: nextOpen }], 'More');
    row.click();
  });
  expect(nextOpen).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(host.textContent).toBe('MatchMore');
  act(() => presentation.clear());
  expect(store.getState().sidebarSearch.rows).toEqual([]);
});

test('the ToDo controls preserve the edit form and flow controls in their original hosts', () => {
  const root = createRoot(document.createElement('div'));
  const form = document.createElement('div');
  const zoom = document.createElement('div');
  const fold = document.createElement('div');
  const empty = document.createElement('div');
  act(() => mountTodoControls(root, { add: form, zoom, fold, empty }, key => key));
  const input = form.querySelector<HTMLInputElement>('form input')!;
  expect(input.form?.className).toBe('td-add');
  expect(input.closest('.td-addclip')?.hasAttribute('inert')).toBe(true);
  expect(zoom.querySelectorAll('button')).toHaveLength(3);
  expect(fold.querySelector('button')?.hidden).toBe(true);
  expect(empty.querySelector('button')?.textContent).toBe('todo.add');
  act(() => root.unmount());
});

test('a delegated browser window targets the child and keeps its close button disabled while busy', () => {
  const open = vi.fn();
  const close = vi.fn();
  const row = { sessionId: 'child', windows: 1, profileName: '仕事', state: 'running' };
  const props = { open, close, t: (key: string) => key };
  const view = render(<TaskChrome row={row} busy {...props} />);
  const lookup = () => view.getByRole('button', { name: 'taskChrome.close' });
  fireEvent.click(lookup());
  expect(close).not.toHaveBeenCalled();
  const changed = { ...row, profileName: '個人', state: 'paused' };
  view.rerender(<TaskChrome row={changed} busy={false} {...props} />);
  view.getByText('個人');
  view.getByText('taskChrome.paused');
  fireEvent.click(view.getByRole('button', { name: 'taskChrome.view' }));
  fireEvent.click(lookup());
  expect(open).toHaveBeenCalledWith('child');
  expect(close).toHaveBeenCalledWith(changed, lookup());
  view.unmount();
});
