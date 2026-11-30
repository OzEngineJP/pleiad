// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { createSearchResultsPresentation } from '../../web/ui/conversation-support/SearchResults';
import { mountTodoControls } from '../../web/ui/conversation-support/TodoControls';
import { TaskChrome } from '../../web/ui/conversation-support/TaskChrome';
import { mountRoutingFailure, openRoutingRetry, showRoutingCandidates } from '../../web/ui/conversation-support/RoutingRetry';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';

test('failed delegation keeps the candidate list expanded when model names arrive', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const draw = mountRoutingFailure(root);
  const open = vi.fn();
  const view = {
    groups: [{ id: 'quota_full', title: 'Usage limit', description: 'Weekly limit reached', action: { label: 'Open usage', run: open } }],
    candidates: [{ id: 'codex:model', tier: 'Tier 2', name: 'model', reason: 'Weekly 100%', accounts: ['Work account'] }],
    title: 'Candidates',
    empty: '',
  };
  act(() => draw(view));
  fireEvent.click(host.querySelector('button')!);
  expect(open).toHaveBeenCalledOnce();
  const details = host.querySelector('details')!;
  expect(details.open).toBe(false);
  details.open = true;
  act(() => draw({ ...view, candidates: [{ ...view.candidates[0], name: 'Model name' }] }));
  expect(host.querySelector('details')).toBe(details);
  expect(details.open).toBe(true);
  expect(details.textContent).toContain('Model name');
  expect(details.textContent).toContain('Work account');
  act(() => root.unmount());
});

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

test('delegation candidates render and the selected retry can be approved without stopping the original', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const icon = () => document.createElement('span');
  const original = { index: 1, used: true, name: 'Original', state: 'Used', icon: icon(), notes: ['Routing reason'] };
  act(() => showRoutingCandidates(root, [original]));
  expect(host.textContent).toContain('OriginalUsedRouting reason');
  act(() => root.unmount());

  const trigger = document.createElement('button');
  document.body.append(trigger);
  vi.spyOn(trigger, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
  trigger.focus();
  const menu = createRoot(document.createDocumentFragment());
  const run = vi.fn().mockResolvedValueOnce({ confirm: { level: 'higher' } }).mockResolvedValueOnce({ task: 'new task' });
  const close = vi.fn();
  act(() => { openRoutingRetry(menu, trigger, {
    t: key => key, run, close, running: true,
    choices: [
      { id: 'first', name: 'First candidate', detail: 'First model', icon: icon() },
      { id: 'second', name: 'Second candidate', detail: 'Second model', icon: icon() },
    ],
  }); });
  fireEvent.click(screen.getByRole('radio', { name: /Second candidate/ }));
  fireEvent.click(screen.getByRole('button', { name: 'routing.retry.keepAndRun' }));
  fireEvent.click(await screen.findByRole('button', { name: 'routing.retry.approve' }));
  await waitFor(() => expect(close).toHaveBeenCalledWith({ task: 'new task' }));
  expect(run.mock.calls).toEqual([[{ candidate: 'second', stop: false }], [{ candidate: 'second', stop: false, approved: true }]]);
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});
