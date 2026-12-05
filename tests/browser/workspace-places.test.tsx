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

type Plus = 'ready' | 'loggedOut' | 'free';
/** A host that keeps pages on this PC and on Plus, and answers each when the request names it. */
function host(plus: Plus) {
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'listPages') {
      if (input.place === 'pc') return [page('pc-1', 'メモ（この PC）')];
      if (plus === 'loggedOut') throw refuse('UNAUTHORIZED');
      if (plus === 'free') throw refuse('FORBIDDEN', 'not_plus');
      return [page('plus-1', 'Plus のページ')];
    }
    if (operation === 'createPage') return { ...input, ...page(String(input.id), ''), place: input.place };
    throw new Error(`unexpected ${operation}`);
  });
  const client = { request, places: true } as unknown as WorkspaceClient;
  return { request, client, store: createPagesStore(client) };
}
/** Whether a page was asked to be made in the place (the request carries the place and the options after it). */
const created = (request: ReturnType<typeof host>['request'], place: string) =>
  request.mock.calls.some(([operation, input]) => operation === 'createPage' && input?.place === place);
const mount = async (plus: Plus, props: Partial<Parameters<typeof PageTree>[0]> = {}) => {
  const fake = host(plus);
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

test('the first new page asks where to keep it once, and remembers the answer', async () => {
  const { request } = await mount('ready');
  const create = () => screen.getByRole('button', { name: 'workspacePages.pages.create' });
  await act(async () => { fireEvent.click(create()); });
  const dialog = screen.getByRole('dialog', { name: 'workspacePages.places.choiceTitle' });
  expect(within(dialog).getByRole('button', { name: 'dialog.close' })).toBeTruthy();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /workspacePages\.places\.pc/ })); });
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
  expect(screen.queryByRole('dialog')).toBeNull();
  // asked once: the next one goes to the same place without a dialog
  request.mockClear();
  await act(async () => { fireEvent.click(create()); });
  expect(screen.queryByRole('dialog')).toBeNull();
  await vi.waitFor(() => expect(created(request, 'pc')).toBe(true));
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
