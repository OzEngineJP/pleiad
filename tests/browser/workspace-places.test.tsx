// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { PageTree } from '../../web/ui/workspace-pages/tree/PageTree';
import type { Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';
import { createWorkspaceSwitcher } from '../../web/ui/workspace-pages/workspaces';

vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string) => key,
}));

/** jsdom has no modal dialog; the shared dialog only needs the open flag. */
beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const page = (id: string, title: string): Page => ({
  id, parentId: null, title, kind: 'page', inline: false, position: 0, generation: 0, revision: 0,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const refuse = (code: string, message = code) => Object.assign(new Error(message), { code });

function host(kind: 'this-pc' | 'server' | 'plus', readOnly = false) {
  const data = { pc: [page('pc-1', 'メモ（この PC）')], plus: [page('plus-1', 'Plus のページ')], server: [page('server-1', 'リスト')] };
  const status = { current: { kind }, left: [{ id: 'old', contents: { pages: data.pc.length } }] };
  const location = vi.fn(async () => status);
  const request = vi.fn(async (op: string, input: Record<string, unknown>) => {
    const list = data[input.place as keyof typeof data];
    if (op === 'capabilities') return {};
    if (op === 'listPages') return [...list];
    if (op === 'getPage') return { ...list[0], blocks: [] };
    if (op === 'listTrash' || op === 'listComments') return [];
    if (op === 'deletePage') return { deleted: true, deletionId: 'd', pageIds: [list.pop()!.id] };
    if (op === 'createPage') return page(String(input.id), '');
    throw new Error(op);
  });
  const client = { request, places: true, readOnly } as unknown as WorkspaceClient;
  return { store: createPagesStore(client, location), client, data, request, location, status };
}

test.each(['this-pc', 'plus', 'server'] as const)('only %s is listed and receives new pages, without asking', async kind => {
  const { store, request, data, status, location } = host(kind);
  const key = kind === 'this-pc' ? 'pc' : kind;
  const open = vi.fn();
  render(<PageTree store={store} path={[]} open={open} />);
  await act(async () => { await store.loadTree(); });
  expect(screen.getAllByRole('tree')).toHaveLength(1);
  expect(screen.getAllByRole('treeitem')).toHaveLength(1);
  expect(screen.getByText(data[key][0].title)).toBeTruthy();
  if (kind === 'plus') {
    expect(screen.queryByText(data.pc[0].title)).toBeNull();
    expect(status.left[0].contents.pages).toBe(1);
  }
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(open).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
  await store.listTrash();
  expect(request.mock.calls.some(([op]) => op === 'createPage')).toBe(true);
  expect(request.mock.calls.every(([, input]) => input.place === key)).toBe(true);
  expect(location).toHaveBeenCalledOnce();
});

test('changing place while a page is being created keeps the pending save and refreshes the list', async () => {
  const { store, request, status, data } = host('this-pc');
  await store.loadTree();
  let finish!: () => void;
  request.mockImplementationOnce(() => new Promise<Page>(resolve => { finish = () => resolve(page('draft', 'draft')); }));
  const draft = store.create(null);
  await vi.waitFor(() => expect(finish).toBeDefined());
  status.current.kind = 'server';
  await store.refreshLocation();
  expect(store.getState().pages.map(item => item.id)).toEqual([data.server[0].id, draft.id]);
  finish();
  await draft.saved;
  await store.listTrash();
  expect(request.mock.calls.at(-1)?.[1].place).toBe('server');
});

test('failed location read neither lists nor writes to a fallback', async () => {
  const { client, request } = host('plus');
  const store = createPagesStore(client, async () => { throw refuse('UNAVAILABLE'); });
  await store.loadTree();
  expect(store.getState().treeError).toBeTruthy();
  await expect(store.client.request('createPage', {})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

test('a disconnected server never sends an edit to another place', async () => {
  const { client, request } = host('server');
  const store = createPagesStore(client, async () => ({ current: { kind: 'server', link: 'down' } }));
  await expect(store.client.request('createPage', {})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

test('a direct link opened while the storage is down loads once it is back, without the old error', async () => {
  const { client, location } = host('plus');
  const current = { kind: 'plus' as const, link: 'down' };
  location.mockImplementation(async () => ({ current, left: [] }));
  const store = createPagesStore(Object.assign(client, { live: {} as WorkspaceClient['live'] }), location);
  await Promise.all([store.loadTree(), store.openPage('plus-1')]);
  // Nothing was written: the body says the read failed, not that a change was lost
  expect(store.getState().errors['plus-1']).toBe('settings.plus.loadFailed');
  current.link = 'ok';
  await store.refreshLocation();
  await vi.waitFor(() => expect(store.getState().docs['plus-1']?.title).toBe('Plus のページ'));
  expect(store.getState().errors['plus-1']).toBeUndefined();
  store.closePage('plus-1');
});

test('the same place coming back rereads a failed list and failed open page', async () => {
  const { store, request } = host('plus');
  const working = request.getMockImplementation()!;
  await store.loadTree();
  await store.openPage('plus-1');
  expect(store.getState().docs['plus-1']).toBeTruthy();
  request.mockImplementation(async (op: string) => {
    if (op === 'listPages' || op === 'getPage') throw new Error('connection lost');
    if (op === 'listComments') return [];
    throw new Error(op);
  });
  await store.loadTree();
  await store.openPage('plus-1');
  expect(store.getState().treeError).toBe('workspacePages.pages.listLoadFailed');
  expect(store.getState().errors['plus-1']).toBe('settings.plus.loadFailed');
  request.mockImplementation(working);
  request.mockClear();
  await store.refreshLocation();
  await vi.waitFor(() => expect(store.getState().docs['plus-1']?.title).toBe('Plus のページ'));
  expect(store.getState().treeError).toBeUndefined();
  expect(store.getState().errors['plus-1']).toBeUndefined();
  expect(request.mock.calls.filter(([op]) => op === 'listPages')).toHaveLength(1);
  expect(request.mock.calls.filter(([op]) => op === 'getPage')).toHaveLength(1);
});

test('a page whose read was refused also comes back when the same place recovers', async () => {
  const { store, request } = host('plus');
  const working = request.getMockImplementation()!;
  await store.openPage('plus-1');
  request.mockImplementation(async (op: string) => {
    if (op === 'getPage') throw refuse('FORBIDDEN');
    if (op === 'listComments') return [];
    throw new Error(op);
  });
  await store.openPage('plus-1');
  expect(store.getState().errors['plus-1']).toBe('workspacePages.pages.unavailable');
  request.mockImplementation(working);
  await store.refreshLocation();
  await vi.waitFor(() => expect(store.getState().docs['plus-1']?.title).toBe('Plus のページ'));
  expect(store.getState().errors['plus-1']).toBeUndefined();
});

test('a change that could not be saved keeps saying so, also when the page is opened again', async () => {
  const { store, request } = host('this-pc');
  await store.openPage('pc-1');
  request.mockImplementation(async () => { throw new Error('connection lost'); });
  void store.insert('pc-1', { type: 'paragraph' }).saved;
  await vi.waitFor(() => expect(store.getState().errors['pc-1']).toBe('workspacePages.pages.saveFailed'));
  await store.openPage('pc-1');
  expect(store.getState().errors['pc-1']).toBe('workspacePages.pages.saveFailed');
  const calls = request.mock.calls.length;
  await store.refreshLocation();
  expect(store.getState().errors['pc-1']).toBe('workspacePages.pages.saveFailed');
  expect(request.mock.calls.length).toBe(calls);
});

test('a direct link waits for the location and never probes Plus for a local page', async () => {
  const { store, request } = host('this-pc');
  await store.openPage('pc-1');
  expect(store.getState().docs['pc-1'].title).toBe('メモ（この PC）');
  expect(request.mock.calls.map(([op, input]) => [op, input.place])).toEqual([['getPage', 'pc']]);
});

const doomed = async (props: Partial<Parameters<typeof PageTree>[0]>, current = 'org-1') => {
  const requestWorkspace = vi.fn(async () => ({ key: 'k', current, items: [
    { id: 'personal', name: 'taro', kind: 'personal', group: 'personal', ...(current === 'personal' && { deleteAt: '2026-12-31T00:00:00.000Z' }) },
    { id: 'org-1', name: 'Seamth', kind: 'organization', group: 'organization', deleteAt: '2026-12-31T00:00:00.000Z' }] }));
  const workspaces = createWorkspaceSwitcher({ requestWorkspace, places: true });
  await workspaces.refresh();
  const request = vi.fn(async (operation: string) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [{ ...page('team-1', 'チームのページ'), access: 2 }];
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request, places: true, workspaces } as unknown as WorkspaceClient;
  const store = createPagesStore(client, async () => ({ current: { kind: 'plus', link: 'ok' } }));
  render(<PageTree store={store} path={[]} open={() => {}} {...props} />);
  await act(async () => { await store.loadTree(); });
  return store;
};

test('the own workspace after the contract ended shows no entrance for writing and says nothing about a deletion', async () => {
  await doomed({ onDelete: vi.fn(), onShare: vi.fn() }, 'personal');
  expect(screen.getByText('チームのページ')).toBeTruthy();
  expect(screen.getByText('workspacePages.move.readOnlyUntil')).toBeTruthy();
  expect(screen.queryByText('workspacePages.pages.scheduledNote')).toBeNull();
  for (const name of ['pageMore', 'create', 'addChild']) expect(screen.queryByRole('button', { name: 'workspacePages.pages.' + name })).toBeNull();
});

test('a workspace scheduled for deletion shows no delete, share, add or ⋯ (writes are refused there)', async () => {
  await doomed({ onDelete: vi.fn(), onShare: vi.fn() });
  expect(screen.getByText('チームのページ')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'workspacePages.pages.pageMore' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'workspacePages.pages.create' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'workspacePages.pages.addChild' })).toBeNull();
  fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'チームのページ' }));
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a read-only client shows no delete or share even when the caller offers them', async () => {
  const fake = host('plus', true);
  render(<PageTree store={fake.store} path={[]} open={() => {}} onDelete={vi.fn()} onShare={vi.fn()} />);
  await act(async () => { await fake.store.loadTree(); });
  expect(screen.getByText('Plus のページ')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /workspacePages\.pages\.pageMore/ })).toBeNull();
  fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'Plus のページ' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('button', { name: 'workspacePages.pages.create' })).toBeNull();
});

test('personal billing grace allows only confirmed Plus page deletion and cancel keeps the page', async () => {
  const { store } = host('plus', true);
  const onDelete = vi.fn((id: string) => store.deletePage(id));
  render(<PageTree store={store} path={[]} open={() => {}} personalCleanup onDelete={onDelete} onShare={vi.fn()} />);
  await act(async () => { await store.loadTree(); });
  const ask = () => {
    fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'Plus のページ' }));
    expect(screen.queryByRole('menuitem', { name: 'workspacePages.sharing.title' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'workspacePages.actions.moveToTrash' }));
    return screen.getByRole('dialog', { name: 'workspacePages.pages.confirmPermanentDelete' });
  };
  fireEvent(ask(), new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
  const dialog = ask();
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.actions.delete' })); });
  expect(onDelete).toHaveBeenCalledWith('plus-1');
  expect(screen.queryByText('Plus のページ')).toBeNull();
  expect(screen.queryByText('メモ（この PC）')).toBeNull();
});

test('with write access the ⋯ menu offers delete (and share on a Plus page), so the read-only cases above are the permission and not a missing button', async () => {
  const fake = host('this-pc');
  const onDelete = vi.fn();
  render(<PageTree store={fake.store} path={[]} open={() => {}} onDelete={onDelete} onShare={vi.fn()} />);
  await act(async () => { await fake.store.loadTree(); });
  fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'メモ（この PC）' }));
  expect(screen.getByRole('menuitem', { name: 'workspacePages.actions.moveToTrash' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'workspacePages.sharing.title' })).toBeNull();
});

test('in a team workspace the list is Plus only, even when the first read comes before the workspace answer', async () => {
  const requestWorkspace = vi.fn(async (operation: string) => {
    if (operation !== 'workspaces') throw new Error(`unexpected ${operation}`);
    return { key: 'k', current: 'org-1', items: [
      { id: 'personal', name: 'taro', kind: 'personal', group: 'personal' },
      { id: 'org-1', name: 'Seamth', kind: 'organization', group: 'organization' }] };
  });
  const workspaces = createWorkspaceSwitcher({ requestWorkspace, places: true });
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return input.place === 'pc' ? [page('pc-1', 'メモ（この PC）')] : [page('team-1', 'チームのページ')];
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request, places: true, workspaces } as unknown as WorkspaceClient;
  const store = createPagesStore(client);
  render(<PageTree store={store} path={[]} open={() => {}} />);
  await act(async () => { await store.loadTree(); });
  expect(request.mock.calls.some(([operation, input]) => operation === 'listPages' && input?.place === 'pc')).toBe(false);
  expect(store.getState().pages.map(item => item.id)).toEqual(['team-1']);
  expect(screen.queryByRole('region', { name: 'workspacePages.places.pc' })).toBeNull();
});

test('without a login the host still answers one personal workspace named for this PC, and the rail has nothing to add to', async () => {
  const requestWorkspace = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation !== 'workspaces') throw new Error(`unexpected ${operation}`);
    if (input.place !== 'pc') throw refuse('UNAUTHORIZED');
    return { key: 'pc', current: 'personal', items: [{ id: 'personal', name: "taro's workspace", kind: 'personal', group: 'personal' }] };
  });
  const switcher = createWorkspaceSwitcher({ requestWorkspace, places: true });
  await switcher.refresh();
  expect(switcher.getState()).toMatchObject({ status: 'ready', local: true, current: 'personal' });
  expect(switcher.getState().items.map(item => item.name)).toEqual(["taro's workspace"]);
  // a host that cannot place pages on this PC keeps its old answer: nothing to show
  const plain = createWorkspaceSwitcher({ requestWorkspace: async () => { throw refuse('UNAUTHORIZED'); } });
  await plain.refresh();
  expect(plain.getState().status).not.toBe('ready');
});
