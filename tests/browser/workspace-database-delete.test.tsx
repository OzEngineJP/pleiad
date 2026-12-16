// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useDatabaseQuery } from '../../web/ui/workspace-pages/database/queries';
import { deleteWithUndo } from '../../web/ui/workspace-pages/delete-page';
import type { Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string, args?: { page?: string }) => args?.page ?? key }));
// The store pulls in the Markdown renderer, which watches the colour scheme as soon as it is loaded
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

afterEach(cleanup);

const item = (id: string, parentId: string | null, position: number): Page =>
  ({ id, parentId, position, title: id, kind: 'page', inline: false, generation: 1, revision: 0, createdAt: '', updatedAt: '' });

// A database  db  with the rows  r1, r2  (a row is a page under its database). The database screen reads its rows with queryRows.
function databaseServer() {
  const database: Page = { ...item('db', null, 0), kind: 'database' };
  const row = (id: string, position: number): Page => ({ ...item(id, 'db', position), kind: 'row' });
  const all = [database, row('r1', 0), { ...row('r2', 1), title: '  ' }];
  let pages = all;
  const request = vi.fn(async (operation: string, input: { id?: string }) => {
    if (operation === 'listPages') return pages;
    if (operation === 'queryRows') return pages.filter(page => page.kind === 'row');
    if (operation === 'deletePage') {
      pages = pages.filter(page => page.id !== input.id);
      return { deleted: true, deletionId: 'del-row', pageIds: [input.id] };
    }
    if (operation === 'restorePage') { pages = all; return { restored: true, pageIds: ['r1'], page: all[1] }; }
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request } as unknown as WorkspaceClient;
  return { request, store: createPagesStore(client) };
}

function Rows({ client }: { client: WorkspaceClient }) {
  const { data } = useDatabaseQuery<Page[]>(client, 'queryRows', {});
  return <output>{data ? data.map(page => page.id).join(',') : 'loading'}</output>;
}

test('deletes a database row like a page: the open row goes back to its database, the undo brings it back, and the database reads its rows again', async () => {
  const { request, store } = databaseServer();
  await store.loadTree();
  render(<Rows client={store.client} />);   // the database screens get the store's own client, not the one the store was built on
  await screen.findByText('r1,r2');

  let path: string[] = ['r1'];       // the row is open as a page of its own
  const open = vi.fn((next: string[]) => { path = next; });
  const notify = vi.fn();
  await deleteWithUndo({ store, id: 'r1', getPath: () => path, open, notify });
  expect(request).toHaveBeenCalledWith('deletePage', { id: 'r1', ifRevision: 0 });
  expect(open).toHaveBeenLastCalledWith(['db']);
  expect(notify).toHaveBeenLastCalledWith(expect.any(String), { label: expect.any(String), onClick: expect.any(Function) });
  await screen.findByText('r2');     // the table, board, list and calendar all read through this

  notify.mock.calls.at(-1)![1].onClick();
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('restorePage', { deletionId: 'del-row' }));
  await screen.findByText('r1,r2');
  await vi.waitFor(() => expect(open).toHaveBeenLastCalledWith(['r1']));
});

test('leaves the screen alone when a row is deleted from the database that stays open', async () => {
  const { store } = databaseServer();
  await store.loadTree();
  const open = vi.fn();
  const notify = vi.fn();
  await deleteWithUndo({ store, id: 'r2', getPath: () => ['db'], open, notify });
  expect(open).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][0]).toBe('workspacePages.actions.untitled');
  expect(notify.mock.calls[0][1]).toEqual({ label: expect.any(String), onClick: expect.any(Function) });
});
