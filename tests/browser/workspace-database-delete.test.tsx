// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { DatabasePage } from '../../web/ui/workspace-pages/database/Database';
import { TrashBanner } from '../../web/ui/workspace-pages/TrashBanner';
import type { Database } from '../../web/ui/workspace-pages/database/model';
import { refreshDatabaseQueries, useDatabaseQuery } from '../../web/ui/workspace-pages/database/queries';
import { deleteWithUndo } from '../../web/ui/workspace-pages/delete-page';
import type { Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string, args?: { page?: string; count?: number }) => args?.page ? [args.page, args.count].filter(Boolean).join(' ') : key }));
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

test('the trash banner names the root and counts the whole subtree', () => {
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  render(<TrashBanner store={databaseServer().store} open={vi.fn()} deletion={{
    id: 'a', title: 'Root', kind: 'page', parentId: null, next: null, deletionId: 'd', pageIds: ['a', 'b', 'c'],
  }} />);
  fireEvent.click(screen.getByText('workspacePages.actions.deletePermanently'));
  expect(screen.getByRole('dialog').textContent).toContain('Root 3');
});

function table() {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  let database: Database = { id: 'db', revision: 1, properties: [
    { id: 'memo', kind: 'text', name: 'Memo' }, { id: 'status', kind: 'text', name: 'Status' },
  ], views: [{ id: 'table', kind: 'table', name: 'Table', settings: { groupBy: 'status', filters: [], sorts: [] } }] };
  const request = vi.fn(async (op: string, input: Record<string, unknown>) => {
    if (op === 'getDatabase') return database;
    if (op === 'getView') return { database, view: database.views[0], rows: [{ id: 'row', title: 'Item', values: {} }], relatedTitles: {},
      columns: database.properties.map(p => p.id), groups: ['A', 'B'].map(value => ({ value, rowIds: value === 'A' ? ['row'] : [] })) };
    if (op === 'saveDatabase') {
      database = { ...database, ...input, revision: database.revision + 1 };
      return database;
    }
    return {};
  });
  const client = { request };
  const mount = () => render(<DatabasePage databaseId="db" client={client} />);
  const header = async (name: string) => fireEvent.click((await screen.findByRole('columnheader', { name })).querySelector('.workspace-db-column')!);
  return { mount, header, current: () => database, request, client };
}

test('separate tabs can collapse different groups', async () => {
  localStorage.clear();
  const { mount } = table();
  const first = mount(), second = mount();
  fireEvent.click(await within(first.container).findByText('A'));
  fireEvent.click(await within(second.container).findByText('B'));
  const fresh = mount();
  await within(fresh.container).findByText('B');
  expect([...fresh.container.querySelectorAll('.workspace-db-group-toggle')].map(b => b.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
});

test('undoing column deletion keeps a later sort on another column', async () => {
  const { mount, header, current } = table();
  mount();
  await header('Memo');
  fireEvent.click(await screen.findByText('workspacePages.actions.delete'));
  await vi.waitFor(() => expect(current().properties.length).toBe(1));
  await header('Status');
  fireEvent.click(await screen.findByText('workspacePages.views.ascending'));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'workspacePages.views.sort' }).getAttribute('data-active')).toBe('true'));
  fireEvent.keyDown(document, { ctrlKey: true, key: 'z' });
  await vi.waitFor(() => expect(current().revision).toBe(4));
  expect(current().views[0].settings.sorts).toEqual([{ propertyId: 'status', direction: 'asc' }]);
});

test('undo stops consuming Ctrl+Z after another window restored the column', async () => {
  const { mount, header, current, client } = table();
  const original = current();
  mount();
  await header('Memo');
  fireEvent.click(await screen.findByText('workspacePages.actions.delete'));
  await vi.waitFor(() => expect(screen.queryByRole('columnheader', { name: 'Memo' })).toBeNull());
  await client.request('saveDatabase', { properties: original.properties });
  refreshDatabaseQueries(client);
  await screen.findByRole('columnheader', { name: 'Memo' });
  fireEvent.keyDown(document, { ctrlKey: true, key: 'z' });
  expect(fireEvent.keyDown(document, { ctrlKey: true, key: 'z' })).toBe(true);
});

test('undo remains available after a failed column restore', async () => {
  const { mount, header, current, request } = table();
  mount();
  await header('Memo');
  fireEvent.click(await screen.findByText('workspacePages.actions.delete'));
  await screen.findByRole('columnheader', { name: 'Status' });
  await vi.waitFor(() => expect(screen.queryByRole('columnheader', { name: 'Memo' })).toBeNull());
  request.mockRejectedValueOnce(new Error('restore failed'));
  fireEvent.keyDown(document, { ctrlKey: true, key: 'z' });
  await screen.findByText('restore failed');
  fireEvent.keyDown(document, { ctrlKey: true, key: 'z' });
  await vi.waitFor(() => expect(current().properties.length).toBe(2));
});

test('changing kind from the header opens the editor before saving', async () => {
  const { mount, header, current } = table();
  mount();
  await header('Memo');
  fireEvent.click(await screen.findByText('workspacePages.properties.type'));
  fireEvent.click(await screen.findByText('workspacePages.properties.select'));
  expect(current().revision).toBe(1);
  expect(await screen.findByDisplayValue('Memo')).toBeTruthy();
});
