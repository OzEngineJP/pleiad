// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { PageTree } from '../../web/ui/workspace-pages/tree/PageTree';
import { SearchPalette } from '../../web/ui/workspace-pages/SearchPalette';
import { pageLink } from '../../web/ui/workspace-pages/page-link';
import type { Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key,
}));

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(cleanup);

const page = (id: string, title: string, parentId: string | null = null, position = 0): Page => ({
  id, parentId, title, kind: 'page', inline: false, position, generation: 0, revision: 0, createdAt: '', updatedAt: '',
});

function host() {
  const pages = [page('a', '企画', null, 0), page('b', '議事録', 'a', 0)];
  const trash = [{ deletionId: 'del-1', pageId: 'z', title: '古いメモ', kind: 'page', parentId: null, position: 0, pageIds: ['z'], deletedAt: '2026-01-01' }];
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return pages;
    if (operation === 'search') return [{ pageId: 'b', blockId: null, title: '議事録', text: '議事録', source: 'title' }];
    if (operation === 'listTrash') return trash;
    if (operation === 'restorePage') return { pageIds: ['z'], page: page('z', '古いメモ') };
    if (operation === 'updatePage') return { ...pages[0], ...input };
    throw new Error(`unexpected ${operation}`);
  });
  const store = createPagesStore({ request } as unknown as WorkspaceClient);
  return { request, store };
}

test('the page search window finds a page by typing, moves with the arrow keys and opens with Enter', async () => {
  const { store, request } = host();
  await store.loadTree();
  const open = vi.fn();
  const onClose = vi.fn();
  render(<SearchPalette store={store} open={open} onClose={onClose} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: '議' } });
  await waitFor(() => expect(request).toHaveBeenCalledWith('search', { text: '議' }, expect.anything()));
  const hit = await screen.findByRole('option', { name: /議事録/ });
  expect(hit.getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['b']);
  expect(store.getState().focusTitle).toBe('b');
  expect(onClose).toHaveBeenCalled();
});

test('the tree has one search entry that asks the palette to open, and no inline search field', async () => {
  const { store } = host();
  const onOpenSearch = vi.fn();
  render(<PageTree store={store} path={[]} open={() => {}} onOpenSearch={onOpenSearch} />);
  await act(async () => { await store.loadTree(); });
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /workspacePages.pages.search/ }));
  expect(onOpenSearch).toHaveBeenCalledTimes(1);
});

test('F2 renames a row in place and hides its menu and add buttons while naming', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const row = screen.getByRole('treeitem', { name: '企画' });
  expect(within(row).getAllByRole('button', { name: /workspacePages.pages.pageMore/ }).length).toBeGreaterThan(0);
  fireEvent.keyDown(row, { key: 'F2' });
  const field = await within(row).findByRole('textbox', { name: 'workspacePages.actions.rename' });
  expect((field as HTMLInputElement).value).toBe('企画');
  // 名前を変えている行には、その行の「…」と「＋」を出さない（子の行には出る）
  const own = row.querySelector(':scope > .wp-tree-row')!;
  expect(own.querySelector('.wp-tree-more')).toBeNull();
  expect(own.querySelector('.wp-tree-add')).toBeNull();
  fireEvent.change(field, { target: { value: '新しい企画' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(request).toHaveBeenCalledWith('updatePage', expect.objectContaining({ title: '新しい企画' })));
});

test('Esc while renaming leaves the title as it was', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  const row = screen.getByRole('treeitem', { name: '企画' });
  fireEvent.keyDown(row, { key: 'F2' });
  const field = await within(row).findByRole('textbox', { name: 'workspacePages.actions.rename' });
  fireEvent.change(field, { target: { value: '消える' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(within(row).queryByRole('textbox')).toBeNull();
  expect(request).not.toHaveBeenCalledWith('updatePage', expect.anything());
});

test('the trash list reads the deleted pages and restores one from its row', async () => {
  const { store, request } = host();
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  const entry = (await screen.findByText('古いメモ')).closest('.wp-trash-item') as HTMLElement;
  expect(request).toHaveBeenCalledWith('listTrash', {});
  fireEvent.click(within(entry).getByRole('button', { name: 'workspacePages.pages.restore' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('restorePage', { deletionId: 'del-1' }));
  await waitFor(() => expect(screen.queryByText('古いメモ')).toBeNull());
});

test.each([
  ['Plus refuses a parent whose earlier-trashed children are still in the trash: the sentence says why and what to do next',
    Object.assign(new Error('page_has_children'), { code: 'CONFLICT', status: 409 }), 'workspacePages.pages.purgeHasChildren'],
  ['any other refusal keeps the general sentence',
    Object.assign(new Error('other_reason'), { code: 'CONFLICT', status: 409 }), 'workspacePages.actions.failed'],
])('permanent delete from the trash list: %s', async (_name, refusal, text) => {
  const { store, request } = host();
  const notify = vi.fn();
  const answer = request.getMockImplementation()!;
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'purgeTrash') throw refusal;
    return answer(operation, input);
  });
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} notify={notify} />);
  await act(async () => { await store.loadTree(); });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  const entry = (await screen.findByText('古いメモ')).closest('.wp-trash-item') as HTMLElement;
  fireEvent.click(within(entry).getByRole('button', { name: 'workspacePages.actions.deletePermanently' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.actions.deletePermanently' }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith(text));
  expect(screen.getByText('古いメモ')).toBeTruthy();
});

test('when the organization trash cannot be read, the PC list stays and only that place gets one line', async () => {
  const { store, request } = host();
  request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [page('a', '企画')];
    if (operation === 'listTrash') {
      if (input.place === 'plus') throw new Error('unsupported');
      return [{ deletionId: 'del-pc', pageId: 'z', title: '古いメモ', kind: 'page', parentId: null, position: 0, pageIds: ['z'], deletedAt: '2026-01-01' }];
    }
    throw new Error(`unexpected ${operation}`);
  });
  render(<PageTree store={store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await store.loadTree(); });
  act(() => store.setState({ placeStates: { pc: true, plus: 'ready' } }));
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.trash.title' }));
  expect(await screen.findByText('古いメモ')).toBeTruthy();
  const lines = await screen.findAllByRole('status');
  expect(lines.some(line => line.textContent?.startsWith('workspacePages.trash.placeLoadFailed'))).toBe(true);
  expect(screen.queryByText('workspacePages.trash.loadFailed')).toBeNull();
});

test('choosing a hit inside the body goes to that paragraph and leaves the title alone; a title hit focuses the title', async () => {
  const { store, request } = host();
  await store.loadTree();
  const open = vi.fn();
  request.mockImplementation(async (operation: string) => operation === 'search'
    ? [{ pageId: 'b', blockId: 'blk-1', title: '議事録', text: '段落の文', source: 'body' }] : []);
  render(<SearchPalette store={store} open={open} onClose={() => {}} />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: '段' } });
  await screen.findByRole('option');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(open).toHaveBeenCalledWith(['b', 'blk-1']);
  expect(store.getState().focusTitle).toBeUndefined();
});

test('a page link is the Plus app address with the workspace for a Plus page, and this window address for a page on this PC', () => {
  const here = { origin: 'http://127.0.0.1:4000', pathname: '/' };
  expect(pageLink({ id: 'p1', place: 'pc' }, 'ws-1', here)).toBe('http://127.0.0.1:4000/#pleiad/pages/p1');
  expect(pageLink({ id: 'p1', place: 'plus' }, 'ws-1', here)).toMatch(/\?workspace=ws-1#pleiad\/pages\/p1$/);
  expect(pageLink({ id: 'p1', place: 'pc' }, 'ws-1', here)).not.toMatch(/token|reason/);
});
