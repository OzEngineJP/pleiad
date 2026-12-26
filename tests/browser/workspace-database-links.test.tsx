// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createPagesArea } from '../../web/ui/workspace-pages';
import { DatabaseBlock, DatabasePage } from '../../web/ui/workspace-pages/database';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));
vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), t: (key: string) => key,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  Reflect.deleteProperty(navigator, 'clipboard');
  history.replaceState(null, '', '/');
});

const parent = { id: 'parent', title: '準備', kind: 'page', parentId: null };
const page = { id: 'db', title: '案件', kind: 'database', parentId: parent.id };
const view = { id: 'table', name: '表', kind: 'table', settings: { filters: [], sorts: [] } };
const properties = [{ id: 'project', kind: 'relation', name: '関連', multiple: true }, { id: 'url', kind: 'url', name: '資料' }];
const rows = ['原稿', '公開'].map((title, i) => ({
  id: 'row' + i, title, version: 1, values: { project: { value: ['p1', 'hidden', 'p2'] }, url: { value: 'https://example.com/' + i } },
}));
const relatedTitles = { p1: '設計', p2: '実装' };

function mount(start: string, pending?: string) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let embedded: unknown;
  const request = vi.fn(async (op: string, args: { id?: string } = {}) => {
    const { id } = args;
    const database = { id: page.id, properties, views: [view] };
    if (op === pending) return new Promise(() => {});
    if (op === 'capabilities') return { sharing: true };
    if (op === 'listPages') return [parent, page];
    if (op === 'listComments') return [];
    if (op === 'createDatabase') {
      const { blockId } = args as { blockId: string };
      embedded = { type: 'databaseView', attrs: { blockId, databaseId: id, viewId: blockId, display: 'inline' } };
      return { page: { ...page, id, title: '', inline: true } };
    }
    // 親のページは、作ったデータベースを本文に埋め込んだ形で返る。
    if (op === 'getPage' && id === parent.id) return { ...parent, blocks: embedded ? [embedded] : [] };
    if (op === 'getDatabase') return { ...database, id };
    if (op === 'getView' || op === 'resolveView') return { database, view, columns: ['title', 'project', 'url'], rows, relatedTitles, groups: [] };
    const row = rows.find(item => item.id === id);
    if (op === 'getRow') return { ...row, relatedTitles };
    if (op === 'getPage') return row
      ? { ...row, access: 1, kind: 'row', parentId: page.id,
        blocks: [{ type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text: '行の本文' }] }] }
      : { ...page, id, blocks: [] };
    throw new Error(op);
  });
  const workspaceState = { items: [], current: 'demo' };
  const { Body, List } = createPagesArea({ client: { request, workspaces: { getState: () => workspaceState, subscribe: () => () => {} } } as unknown as WorkspaceClient, DatabaseBlock, DatabasePage, openPolicy() {} });
  function Pages() {
    const [path, navigate] = useState<readonly string[]>([start]);
    const props = { active: true, path, navigate, closeList() {} };
    return <><List {...props} /><main data-page={path[0]}><Body {...props} /></main></>;
  }
  render(<Pages />);
  return screen.getByRole('main');
}

test('a database inserted in a page stays in the page: its table and name field show in place', async () => {
  const main = mount('parent');
  await screen.findAllByLabelText('workspacePages.editor.addBlock');
  // the "+" at the end of the page (the ones before it belong to each block)
  fireEvent.click(screen.getAllByLabelText('workspacePages.editor.addBlock').at(-1)!);
  fireEvent.click(await screen.findByText('workspacePages.database.title'));
  // 子のページへは移らず、親のページの中に埋め込まれる
  const table = await within(main).findByRole('table');
  expect(main.dataset.page).toBe('parent');
  expect(table.closest('.workspace-db')).toBeTruthy();
  expect(within(main).getByRole('tab').textContent).toContain('表');
  expect(document.activeElement).toBe(within(main).getByLabelText('workspacePages.database.name'));
});

test('a listed database and successive row panels render without waiting for the page body', async () => {
  const main = mount('db', 'getPage');
  await within(main).findByRole('table');
  expect(main.querySelector('header strong')?.textContent).toBe(parent.title);
  for (const row of rows) {
    fireEvent.click(main.querySelector(`[data-row-id="${row.id}"] .workspace-db-row-actions button`)!);
    const panel = within(within(main).getByRole('complementary'));
    expect(panel.getByDisplayValue(row.title)).toBeTruthy();
    expect(panel.getByRole('link', { name: '設計' }).getAttribute('href')).toBe('#pleiad/pages/p1');
    expect(panel.getByRole('link', { name: '実装' }).getAttribute('href')).toBe('#pleiad/pages/p2');
    expect(panel.getAllByRole('link')).toHaveLength(3);
  }
});

test('a URL opens through the desktop bridge and the rest of the cell still edits it', async () => {
  const openExternal = vi.fn();
  vi.stubGlobal('pleiadDesktop', { openExternal });
  const table = within(await within(mount('db')).findByRole('table'));
  const url = rows[0].values.url.value;
  const link = table.getByRole('link', { name: url });
  fireEvent.click(link);
  expect(openExternal).toHaveBeenCalledWith(url);
  expect(screen.queryByRole('dialog')).toBeNull();
  // A URL is text: the rest of the cell edits it in place (an input in the cell, no dialog)
  const cell = link.closest('td')!;
  fireEvent.click(within(cell).getByRole('button'));
  expect(await within(cell).findByDisplayValue(url)).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('sharing and expanding use the row address, and returning keeps the panel', async () => {
  history.replaceState(null, '', '/?workspace=demo&token=omit#pleiad/pages/db');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const main = mount('db', 'getRow');
  await within(main).findByRole('table');
  fireEvent.click(main.querySelector('.workspace-db-row-actions button')!);
  const panel = within(within(main).getByRole('complementary'));
  fireEvent.click(await panel.findByText('workspacePages.sharing.title'));
  fireEvent.click(await screen.findByText('workspacePages.sharing.copyLink'));
  // the address bar shows the database (and a sign-in token); the link is the row page's own, at the Plus address
  expect(writeText).toHaveBeenCalledWith('https://app.pleiad.dev/?workspace=demo#pleiad/pages/row0');
  fireEvent.click(panel.getByLabelText('workspacePages.database.openRowFull'));
  expect(main.dataset.page).toBe('row0');
  fireEvent.click(panel.getByLabelText('workspacePages.database.moveRowToSide'));
  expect(main.dataset.page).toBe('db');
  expect(panel.getByDisplayValue('原稿')).toBeTruthy();
});

test('the ⠿ menu of a table row copies the row page link', async () => {
  history.replaceState(null, '', '/?workspace=demo&token=omit#pleiad/pages/db');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const main = mount('db');
  await within(main).findByRole('table');
  fireEvent.click(main.querySelector('[data-reorder-dimension="row"][data-reorder-id="row1"]')!);
  fireEvent.click(await screen.findByText('workspacePages.sharing.copyLink'));
  // not the address bar (the database, a sign-in token): the second row page's own link at the Plus address
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('https://app.pleiad.dev/?workspace=demo#pleiad/pages/row1'));
  expect(writeText).toHaveBeenCalledTimes(1);
});

test('a direct row link shows its properties and its body together', async () => {
  const main = mount('row1');
  const row = within(await within(main).findByRole('dialog'));
  expect(await row.findByDisplayValue('公開')).toBeTruthy();
  expect(row.getByRole('link', { name: 'https://example.com/1' })).toBeTruthy();
  expect(row.getByText('行の本文')).toBeTruthy();
  fireEvent.click(row.getByLabelText('workspacePages.database.moveRowToSide'));
  expect(main.dataset.page).toBe('db');
  expect(await within(main).findByRole('complementary')).toBeTruthy();
});

test('a link from before a move opens as the page it is now: the address and the edits use the new id', async () => {
  const moved = { id: 'new-id', title: '移った後', kind: 'page', parentId: null, access: 2, revision: 3, generation: 0,
    blocks: [{ type: 'paragraph', attrs: { blockId: 'b' }, content: [{ type: 'text', text: '本文' }] }] };
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  // The host answers the old id with the page it is now (core/workspace-data/moved.mjs)
  const request = vi.fn(async (op: string, args: { id?: string } = {}) => {
    if (op === 'capabilities') return {};
    if (op === 'listPages') return [moved];
    if (op === 'listComments') return [];
    if (op === 'getPage') return moved;
    if (op === 'updatePage') return { ...moved, ...args };
    throw new Error(op);
  });
  const addresses: [readonly string[], unknown][] = [];
  const { Body } = createPagesArea({ client: { request } as unknown as WorkspaceClient, openPolicy() {} });
  function Pages() {
    const [path, setPath] = useState<readonly string[]>(['old-id', 'b']);
    const navigate = (next: string[], target?: unknown) => { addresses.push([next, target]); setPath(next); };
    return <main data-page={path[0]}><Body active path={path} navigate={navigate} closeList={() => {}} /></main>;
  }
  render(<Pages />);
  const title = await screen.findByDisplayValue('移った後');
  expect(screen.getByRole('main').dataset.page).toBe('new-id');
  // The old address is replaced, not kept in the history: going back does not land on it again
  expect(addresses).toEqual([[['new-id', 'b'], { replace: true }]]);
  fireEvent.change(title, { target: { value: '直した題' } });
  fireEvent.blur(title);
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('updatePage', expect.objectContaining({ id: 'new-id' }), undefined));
  expect(request.mock.calls.filter(([op]) => op !== 'getPage').every(([, args]) => args?.id !== 'old-id')).toBe(true);
});

