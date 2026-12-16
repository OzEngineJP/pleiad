// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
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
const root = path.resolve(__dirname, '../..');
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const page = (id: string, title: string): Page => ({
  id, parentId: null, title, kind: 'page', inline: false, position: 0, generation: 0, revision: 0,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const refuse = (code: string, message = code) => Object.assign(new Error(message), { code });

type Plus = 'ready' | 'loggedOut' | 'free' | 'unavailable';
/** The place the host remembers for new pages: one value in the host, which every screen of it reads and writes. */
type Remembered = { value: 'pc' | 'plus' | null };
/** A host that keeps pages on this PC and on Plus, and answers each when the request names it. */
function host(plus: Plus, remembered: Remembered = { value: null }, extra: Record<string, unknown> = {}) {
  let plusDeleted = false;
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'defaultPlace') {
      if (input.value !== undefined) remembered.value = input.value as Remembered['value'];
      return { value: remembered.value };
    }
    if (operation === 'listPages') {
      if (input.place === 'pc') return [page('pc-1', 'メモ（この PC）')];
      if (plus === 'loggedOut') throw refuse('UNAUTHORIZED');
      if (plus === 'free') throw refuse('FORBIDDEN', 'not_plus');
      if (plus === 'unavailable') throw refuse('UNAVAILABLE');
      return plusDeleted ? [] : [page('plus-1', 'Plus のページ')];
    }
    if (operation === 'deletePage' && input.id === 'plus-1') {
      plusDeleted = true;
      return { deleted: true, deletionId: 'removed', pageIds: [input.id] };
    }
    if (operation === 'createPage') return { ...input, ...page(String(input.id), ''), place: input.place };
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request, places: true, ...extra } as unknown as WorkspaceClient;
  return { request, client, store: createPagesStore(client) };
}
/** Whether a page was asked to be made in the place (the request carries the place and the options after it). */
const created = (request: ReturnType<typeof host>['request'], place: string) =>
  request.mock.calls.some(([operation, input]) => operation === 'createPage' && input?.place === place);
const mount = async (plus: Plus, props: Partial<Parameters<typeof PageTree>[0]> = {}, remembered?: Remembered) => {
  const fake = host(plus, remembered);
  render(<PageTree store={fake.store} path={[]} open={() => {}} {...props} />);
  await act(async () => { await fake.store.loadTree(); });
  return fake;
};

test('the list keeps each page with the place it is kept in, and asks Plus only when it can be used', async () => {
  const { store } = await mount('ready');
  expect(store.getState().placeStates).toEqual({ pc: true, plus: 'ready' });
  expect(store.getState().pages.map(item => [item.id, item.place])).toEqual([['pc-1', 'pc'], ['plus-1', 'plus']]);
  expect(store.placeOf('pc-1')).toBe('pc');
});

test('signed out, this PC has its section and Plus is only a link to the guide', async () => {
  const { store } = await mount('loggedOut');
  expect(store.getState().placeStates).toEqual({ pc: true, plus: 'loggedOut' });
  const pc = screen.getByRole('region', { name: 'workspacePages.places.pc' });
  expect(within(pc).getByText('メモ（この PC）')).toBeTruthy();
  // no list of Plus pages, no add button for it, and no shared pages
  expect(screen.queryByText('Plus のページ')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'workspacePages.places.addTo' })).toHaveLength(1);
  expect(screen.queryByRole('region', { name: 'workspacePages.places.shared' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.places.guideLink' }));
  const guide = screen.getByRole('dialog', { name: 'workspacePages.places.guideTitle' });
  // three rows with a line each, closed by the ✖ and no text close button
  expect(within(guide).getAllByRole('listitem')).toHaveLength(3);
  for (const key of ['sync', 'share', 'team']) {
    expect(within(guide).getByText(`workspacePages.places.guide.${key}`)).toBeTruthy();
    expect(within(guide).getByText(`workspacePages.places.guide.${key}Hint`)).toBeTruthy();
  }
  expect(within(guide).getByRole('button', { name: 'dialog.close' })).toBeTruthy();
  expect(within(guide).queryByRole('button', { name: /cancel|キャンセル|閉じる/i })).toBeNull();
  // without the host's sign-in and payment entrances the guide shows no button for them
  expect(within(guide).queryByRole('button', { name: 'settings.remote.groups.plusLogin' })).toBeNull();
});

test('the guide offers the sign-in only to someone signed out, and the payment page to both', async () => {
  const signIn = vi.fn();
  const billing = vi.fn();
  await mount('loggedOut', { entrance: { signIn, billing } });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.places.guideLink' }));
  fireEvent.click(screen.getByRole('button', { name: 'settings.remote.groups.plusLogin' }));
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup();
  await mount('free', { entrance: { signIn, billing } });
  fireEvent.click(screen.getByRole('button', { name: 'workspacePages.places.guideLink' }));
  expect(screen.queryByRole('button', { name: 'settings.remote.groups.plusLogin' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.getPlus' }));
  expect(billing).toHaveBeenCalledTimes(1);
});

test('with Plus ready both sections have their own add button, and a page made from one goes to that place', async () => {
  const { request } = await mount('ready');
  expect(screen.getByRole('region', { name: 'workspacePages.places.plus' })).toBeTruthy();
  const adds = screen.getAllByRole('button', { name: 'workspacePages.places.addTo' });
  expect(adds).toHaveLength(2);
  await act(async () => { fireEvent.click(adds[0]); });
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
  await act(async () => { fireEvent.click(adds[1]); });
  await vi.waitFor(() => expect(created(request, 'plus')).toBe(true));
  // asking for the place is only for the "new page" at the top, so neither add button asked
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('the first new page asks where to keep it once, and the host remembers the answer', async () => {
  const remembered: Remembered = { value: null };
  const { request } = await mount('ready', {}, remembered);
  const create = () => screen.getByRole('button', { name: 'workspacePages.pages.create' });
  await act(async () => { fireEvent.click(create()); });
  const dialog = screen.getByRole('dialog', { name: 'workspacePages.places.choiceTitle' });
  expect(within(dialog).getByRole('button', { name: 'dialog.close' })).toBeTruthy();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /workspacePages\.places\.pc/ })); });
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
  expect(screen.queryByRole('dialog')).toBeNull();
  // the answer is written to the host (not kept in this browser), where the AI's default reads it too
  expect(remembered.value).toBe('pc');
  expect(window.localStorage.length).toBe(0);
  // asked once: the next one goes to the same place without a dialog
  request.mockClear();
  await act(async () => { fireEvent.click(create()); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
});

test('a place the host already remembers is used without asking, also by another screen of the same host', async () => {
  const remembered: Remembered = { value: 'plus' };
  const { request } = await mount('ready', {}, remembered);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(created(request, 'plus')).toBe(true));
  // a screen of another device reads the same value from the host: a new store with an empty browser has it too
  cleanup();
  window.localStorage.clear();
  remembered.value = 'pc';
  const other = await mount('ready', {}, remembered);
  expect(other.store.getState().defaultPlace).toBe('pc');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(created(other.request, 'pc')).toBe(true));
});

test('a host that cannot keep the place still works: the choice holds until the screen reloads, then it asks again', async () => {
  const fake = host('ready');
  fake.request.mockImplementation(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'defaultPlace') throw refuse('NOT_FOUND');
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return input.place === 'pc' ? [page('pc-1', 'メモ（この PC）')] : [page('plus-1', 'Plus のページ')];
    if (operation === 'createPage') return { ...input, ...page(String(input.id), ''), place: input.place };
    throw new Error(`unexpected ${operation}`);
  });
  render(<PageTree store={fake.store} path={[]} open={() => {}} />);
  await act(async () => { await fake.store.loadTree(); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /workspacePages\.places\.pc/ })); });
  await vi.waitFor(() => expect(created(fake.request, 'pc')).toBe(true));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(screen.queryByRole('dialog')).toBeNull();
  // a screen opened later reads nothing from this host, so it asks again
  cleanup();
  const later = createPagesStore(fake.client);
  render(<PageTree store={later} path={[]} open={() => {}} />);
  await act(async () => { await later.loadTree(); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(screen.getByRole('dialog', { name: 'workspacePages.places.choiceTitle' })).toBeTruthy();
});

test('when Plus cannot be reached it says so in the Plus section instead of dropping it, with a retry and no add button', async () => {
  const { request, store } = await mount('unavailable');
  expect(store.getState().placeStates).toEqual({ pc: true, plus: 'unavailable' });
  const plus = screen.getByRole('region', { name: 'workspacePages.places.plus' });
  expect(within(plus).getByRole('status').textContent).toContain('workspacePages.places.unavailable');
  expect(within(plus).queryByRole('button', { name: 'workspacePages.places.addTo' })).toBeNull();
  // this PC's pages and add button stay
  expect(within(screen.getByRole('region', { name: 'workspacePages.places.pc' })).getByText('メモ（この PC）')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'workspacePages.places.addTo' })).toHaveLength(1);
  // the retry asks Plus again
  const before = request.mock.calls.filter(([operation, input]) => operation === 'listPages' && input?.place === 'plus').length;
  await act(async () => { fireEvent.click(within(plus).getByRole('button', { name: 'workspacePages.actions.retry' })); });
  await vi.waitFor(() => expect(request.mock.calls.filter(([operation, input]) => operation === 'listPages' && input?.place === 'plus').length).toBeGreaterThan(before));
});

test('when Plus cannot be reached, the shared workspaces line says so too', async () => {
  const requestWorkspace = vi.fn(async () => ({ key: 'k', current: 'personal', items: [
    { id: 'personal', name: 'taro', kind: 'personal', group: 'personal' }] }));
  const workspaces = createWorkspaceSwitcher({ requestWorkspace, places: true });
  await workspaces.refresh();
  const fake = host('unavailable', undefined, { workspaces });
  render(<PageTree store={fake.store} path={[]} open={() => {}} />);
  await act(async () => { await fake.store.loadTree(); });
  const shared = screen.getByRole('region', { name: 'workspacePages.places.shared' });
  expect(within(shared).getByRole('status').textContent).toContain('workspacePages.places.unavailable');
});

test('the shared section is named for what its rows are: workspaces shared with me', async () => {
  const locale = JSON.parse(readFileSync(path.join(root, 'web/locales/ja/ui.json'), 'utf8'));
  const english = JSON.parse(readFileSync(path.join(root, 'web/locales/en/ui.json'), 'utf8'));
  expect(locale.workspacePages.places.shared).toBe('共有されたワークスペース');
  expect(english.workspacePages.places.shared).toBe('Workspaces shared with me');
});

test('a new page does not silently go to this PC while Plus cannot be reached: Plus is shown but cannot be picked', async () => {
  const remembered: Remembered = { value: 'plus' };
  const { request, store } = await mount('unavailable', {}, remembered);
  // the default stays Plus; the screen never falls back to this PC by itself
  expect(store.getState().defaultPlace).toBe('plus');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(created(request, 'pc')).toBe(false);
  expect(created(request, 'plus')).toBe(false);
  const dialog = screen.getByRole('dialog', { name: 'workspacePages.places.choiceTitle' });
  const plus = within(dialog).getByRole('button', { name: /workspacePages\.places\.plus/ }) as HTMLButtonElement;
  expect(plus.disabled).toBe(true);
  expect(within(dialog).getByText('workspacePages.places.plusUnreachableReason')).toBeTruthy();
  fireEvent.click(plus);
  expect(created(request, 'plus')).toBe(false);
  // this PC only when the person says so, and that choice is not remembered (it was made for the outage)
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /workspacePages\.places\.pc/ })); });
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
  expect(remembered.value).toBe('plus');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('while Plus cannot be reached with nothing remembered, the choice also asks and offers only this PC', async () => {
  const { request } = await mount('unavailable');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(created(request, 'pc')).toBe(false);
  expect((within(screen.getByRole('dialog')).getByRole('button', { name: /workspacePages\.places\.plus/ }) as HTMLButtonElement).disabled).toBe(true);
});

test('the AI and the screen read one default: a screen choice is what the host answers to everyone', async () => {
  const remembered: Remembered = { value: null };
  await mount('ready', {}, remembered);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /workspacePages\.places\.plus/ })); });
  // the host's single value (the one `workspace.listWorkspaces` returns as defaultPlace and the AI's parentless create reads)
  await vi.waitFor(() => expect(remembered.value).toBe('plus'));
});

const doomed = async (props: Partial<Parameters<typeof PageTree>[0]>) => {
  const requestWorkspace = vi.fn(async () => ({ key: 'k', current: 'org-1', items: [
    { id: 'personal', name: 'taro', kind: 'personal', group: 'personal' },
    { id: 'org-1', name: 'Seamth', kind: 'organization', group: 'organization', deleteAt: '2026-12-31T00:00:00.000Z' }] }));
  const workspaces = createWorkspaceSwitcher({ requestWorkspace, places: true });
  await workspaces.refresh();
  const request = vi.fn(async (operation: string) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') return [{ ...page('team-1', 'チームのページ'), access: 2 }];
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request, places: true, workspaces } as unknown as WorkspaceClient;
  const store = createPagesStore(client);
  render(<PageTree store={store} path={[]} open={() => {}} {...props} />);
  await act(async () => { await store.loadTree(); });
  return store;
};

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
  const fake = host('ready', undefined, { readOnly: true });
  render(<PageTree store={fake.store} path={[]} open={() => {}} onDelete={vi.fn()} onShare={vi.fn()} />);
  await act(async () => { await fake.store.loadTree(); });
  expect(screen.getByText('Plus のページ')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /workspacePages\.pages\.pageMore/ })).toBeNull();
  fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'Plus のページ' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('button', { name: 'workspacePages.pages.create' })).toBeNull();
});

test('personal billing grace allows only confirmed Plus page deletion and cancel keeps the page', async () => {
  const { store } = host('ready', undefined, { readOnly: true });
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
  expect(screen.getByText('メモ（この PC）')).toBeTruthy();
});

test('with write access the ⋯ menu offers delete (and share on a Plus page), so the read-only cases above are the permission and not a missing button', async () => {
  const fake = host('ready');
  const onDelete = vi.fn();
  render(<PageTree store={fake.store} path={[]} open={() => {}} onDelete={onDelete} onShare={vi.fn()} />);
  await act(async () => { await fake.store.loadTree(); });
  fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'メモ（この PC）' }));
  expect(screen.getByRole('menuitem', { name: 'workspacePages.actions.moveToTrash' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'workspacePages.sharing.title' })).toBeNull();
});

test('a page of this PC opened by its address before the list was read waits for the list and is asked of this PC, not refused by Plus', async () => {
  let listed!: () => void;
  const listing = new Promise<void>(resolve => { listed = resolve; });
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities' || operation === 'listComments') return [];
    if (operation === 'defaultPlace') return { value: null };
    if (operation === 'listPages') {
      // The app was just started on the page's link: the list answers after the page was asked for
      await listing;
      return input.place === 'pc' ? [page('pc-1', 'メモ（この PC）')] : [page('plus-1', 'Plus のページ')];
    }
    if (operation === 'getPage') {
      // Without a place the host asks Plus, which does not have this PC's page
      if (input.place !== 'pc' || input.id !== 'pc-1') throw refuse('FORBIDDEN');
      return { ...page('pc-1', 'メモ（この PC）'), blocks: [{ type: 'paragraph', attrs: { blockId: 'b1' }, content: [{ type: 'text', text: '本文' }] }] };
    }
    throw new Error(`unexpected ${operation}`);
  });
  const store = createPagesStore({ request, places: true } as unknown as WorkspaceClient);
  const opened = store.openPage('pc-1');
  void store.loadTree();
  listed();
  await opened;
  expect(store.getState().errors['pc-1']).toBeUndefined();
  expect(store.getState().docs['pc-1']?.title).toBe('メモ（この PC）');
  expect(request.mock.calls.filter(([operation]) => operation === 'getPage').map(([, input]) => input?.place)).toEqual(['pc']);
});

test('signed out, the new page goes to this PC without asking', async () => {
  const { request } = await mount('loggedOut');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'workspacePages.pages.create' })); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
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
