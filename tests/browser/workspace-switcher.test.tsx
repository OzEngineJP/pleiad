// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { t } from '../../web/i18n.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { createWorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';
import { WorkspaceSwitcher } from '../../web/ui/workspace-pages/tree/WorkspaceSwitcher';
import { createWorkspaceSwitcher, type WorkspaceItem } from '../../web/ui/workspace-pages/workspaces';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

afterEach(cleanup);

const personal: WorkspaceItem = { id: 'me', name: 'Personal', kind: 'personal', role: 'owner', group: 'personal', writable: true };
const acme: WorkspaceItem = { id: 'acme', name: 'Acme', kind: 'organization', role: 'member', group: 'organization', writable: true };
const shared: WorkspaceItem = { id: 'ext', name: 'Partner', kind: 'organization', role: 'guest', group: 'shared', writable: false };

/** A host that keeps the choice, like the desktop relay does. */
function host(items: WorkspaceItem[], options: { current?: string; account?: string; reload?: boolean; failSelect?: boolean } = {}) {
  const state = { current: options.current ?? items[0]?.id ?? '', account: options.account ?? 'user-1' };
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'workspaces') return { key: `${state.account}:${state.current}`, current: state.current, email: 'user@example.com', items };
    if (operation === 'selectWorkspace') {
      if (options.failSelect) throw Object.assign(new Error('nope'), { code: 'FORBIDDEN' });
      if (options.reload) return { key: `${state.account}:${String(input.id)}`, current: String(input.id), reload: true };
      state.current = String(input.id);
      return { key: `${state.account}:${state.current}`, current: state.current };
    }
    throw new Error('unexpected ' + operation);
  });
  return { state, request, transport: { requestWorkspace: request } };
}

test('the store reads the host once per ask, and a host without workspaces (the local store) is unavailable', async () => {
  const local = createWorkspaceSwitcher({ requestWorkspace: async () => ({ key: 'local', current: '', items: [] }) });
  await local.refresh();
  expect(local.getState()).toMatchObject({ status: 'unavailable', items: [] });
  const { transport, request } = host([personal, acme]);
  const store = createWorkspaceSwitcher(transport);
  expect(store.getState().status).toBe('loading');
  await Promise.all([store.refresh(), store.refresh()]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(store.getState()).toMatchObject({ status: 'ready', current: 'me', email: 'user@example.com' });
  expect(store.scope.getSnapshot()).toBe(0);
});

test('choosing a workspace tells the host and advances the scope so the screen drops what it loaded', async () => {
  const { transport, request } = host([personal, acme]);
  const store = createWorkspaceSwitcher(transport);
  const scope = vi.fn();
  store.scope.subscribe(scope);
  await store.refresh();
  await store.select('me'); // already there: nothing to ask
  expect(request).toHaveBeenCalledTimes(1);
  await store.select('acme');
  expect(request).toHaveBeenCalledWith('selectWorkspace', { id: 'acme' });
  expect(store.getState().current).toBe('acme');
  expect(store.scope.getSnapshot()).toBe(1);
  expect(scope).toHaveBeenCalledTimes(1);
});

test('a failed switch keeps the workspace and says so; the browser (reload) leaves the scope to the new page', async () => {
  const failing = createWorkspaceSwitcher(host([personal, acme], { failSelect: true }).transport);
  await failing.refresh();
  await failing.select('acme');
  expect(failing.getState()).toMatchObject({ current: 'me', failed: true });
  expect(failing.scope.getSnapshot()).toBe(0);
  const browser = createWorkspaceSwitcher(host([personal, acme], { reload: true }).transport);
  await browser.refresh();
  await browser.select('acme');
  expect(browser.getState().current).toBe('me');
  expect(browser.scope.getSnapshot()).toBe(0);
});

test('another account or a lost workspace seen on a later ask advances the scope; the same one does not', async () => {
  const { transport, state } = host([personal, acme], { current: 'acme' });
  const store = createWorkspaceSwitcher(transport);
  await store.refresh();
  await store.refresh();
  expect(store.scope.getSnapshot()).toBe(0);
  state.current = 'me'; // the host fell back to the personal workspace (membership lost)
  await store.refresh();
  expect(store.getState().current).toBe('me');
  expect(store.scope.getSnapshot()).toBe(1);
  state.account = 'user-2';
  await store.refresh();
  expect(store.scope.getSnapshot()).toBe(2);
});

test('the first request of a client waits for the host to say which workspace it is in, later ones do not', async () => {
  const order: string[] = [];
  let answer!: () => void;
  const gate = new Promise<void>(resolve => { answer = resolve; });
  const transport = { requestWorkspace: vi.fn(async (operation: string) => {
    order.push(operation);
    if (operation === 'workspaces') { await gate; return { key: 'user-1:me', current: 'me', items: [personal, acme] }; }
    return [];
  }) };
  const client = createWorkspaceClient({} as never, transport as never);
  const first = client.request('listPages');
  await Promise.resolve();
  expect(order).toEqual(['workspaces']);           // the host is asked first; the list is not read from a workspace that may have changed
  answer();
  await first;
  expect(order).toEqual(['workspaces', 'listPages']);
  await client.request('listPages');
  expect(order).toEqual(['workspaces', 'listPages', 'listPages']);
});

test('a client without a scope of its own follows the workspace switcher', async () => {
  const { transport } = host([personal, acme]);
  const client = createWorkspaceClient({} as never, { ...transport, requestWorkspace: (operation, input) => transport.requestWorkspace(operation, input as Record<string, unknown>) } as never);
  expect(client.workspaces).toBeDefined();
  expect(client.scope).toBe(client.workspaces?.scope);
});

test('one workspace to choose from is a plain name with nothing to press; the personal one is named as the person\'s own pages', async () => {
  const store = createWorkspaceSwitcher(host([personal]).transport);
  render(<WorkspaceSwitcher switcher={store} />);
  await screen.findByText(t('workspacePages.pages.personalWorkspace'));
  expect(screen.queryByRole('button')).toBeNull();
  expect(document.querySelector('.wp-ws-mark')?.textContent).toBe('U'); // the account's first letter
});

test('the personal mark uses the chosen display name, and the email\'s letter when the host sends none or an invalid one', async () => {
  const markFor = async (displayName?: unknown) => {
    cleanup();
    const store = createWorkspaceSwitcher({ requestWorkspace: async () => ({ key: 'user-1:me', current: 'me', email: 'user@example.com',
      ...(displayName !== undefined && { displayName }), items: [personal] }) });
    render(<WorkspaceSwitcher switcher={store} />);
    await screen.findByText(t('workspacePages.pages.personalWorkspace'));
    return { mark: document.querySelector('.wp-ws-mark')?.textContent, name: store.getState().displayName };
  };
  expect(await markFor('hanako')).toEqual({ mark: 'H', name: 'hanako' });
  expect(await markFor('  花子 ')).toEqual({ mark: '花', name: '花子' });
  for (const bad of [undefined, '   ', 'a'.repeat(41), 42, null]) expect(await markFor(bad)).toEqual({ mark: 'U', name: undefined });
});

test('nothing is shown when the host has no workspaces to offer', async () => {
  const store = createWorkspaceSwitcher({ requestWorkspace: async () => ({ key: 'local', current: '', items: [] }) });
  const { container } = render(<WorkspaceSwitcher switcher={store} />);
  await act(async () => { await store.refresh(); });
  expect(container.innerHTML).toBe('');
});

/** jsdom's document is always visible; a test that needs it hidden says so, and the afterEach puts it back. */
const visibility = (state: DocumentVisibilityState) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });

test('an organization made while the screen stays open shows up when the person comes back to the window', async () => {
  const items = [personal];
  const { transport, request } = host(items);
  const store = createWorkspaceSwitcher(transport);
  render(<WorkspaceSwitcher switcher={store} />);
  await screen.findByText(t('workspacePages.pages.personalWorkspace'));
  expect(screen.queryByRole('button')).toBeNull();                // one workspace: a plain name
  items.push(acme);                                               // the organization is made elsewhere (the browser, another device)
  await act(async () => { fireEvent.focus(window); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole('button', { name: new RegExp(t('workspacePages.pages.personalWorkspace')) })).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Acme' })).toBeTruthy();
});

test('a screen that could not be listed at first (the host was not signed in yet) fills in when the window is focused again', async () => {
  let signedIn = false;
  const transport = { requestWorkspace: vi.fn(async () => {
    if (!signedIn) throw Object.assign(new Error('not signed in'), { code: 'UNAUTHENTICATED' });
    return { key: 'user-1:me', current: 'me', items: [personal, acme] };
  }) };
  const store = createWorkspaceSwitcher(transport);
  const { container } = render(<WorkspaceSwitcher switcher={store} />);
  await act(async () => { await store.ready(); });
  expect(store.getState().status).toBe('unavailable');
  expect(container.innerHTML).toBe('');
  signedIn = true;
  await act(async () => { fireEvent.focus(window); });
  expect(store.getState()).toMatchObject({ status: 'ready', current: 'me' });
  expect(await screen.findByRole('button', { name: new RegExp(t('workspacePages.pages.personalWorkspace')) })).toBeTruthy();
});

test('coming back to a hidden tab asks again, but a tab that is still hidden does not, and a list that was read stays when the host stops answering', async () => {
  const { transport, request } = host([personal, acme]);
  const store = createWorkspaceSwitcher(transport);
  render(<WorkspaceSwitcher switcher={store} />);
  await screen.findByRole('button');
  expect(request).toHaveBeenCalledTimes(1);
  visibility('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
  expect(request).toHaveBeenCalledTimes(1);
  visibility('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(2);
  request.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { fireEvent.focus(window); });
  expect(request).toHaveBeenCalledTimes(3);
  expect(store.getState()).toMatchObject({ status: 'ready', current: 'me' });
  expect(screen.getByRole('button', { name: new RegExp(t('workspacePages.pages.personalWorkspace')) })).toBeTruthy();
});

test('the screen stops listening to the window when it closes', async () => {
  const { transport, request } = host([personal, acme]);
  const store = createWorkspaceSwitcher(transport);
  const view = render(<WorkspaceSwitcher switcher={store} />);
  await screen.findByRole('button');
  view.unmount();
  await act(async () => { fireEvent.focus(window); document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(1);
});

test('several workspaces open a menu with personal, organizations and shared pages, the current one checked', async () => {
  const { transport } = host([personal, acme, shared]);
  const store = createWorkspaceSwitcher(transport);
  render(<WorkspaceSwitcher switcher={store} />);
  const button = await screen.findByRole('button', { name: new RegExp(t('workspacePages.pages.personalWorkspace')) });
  expect(button.getAttribute('aria-haspopup')).toBe('menu');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const menu = screen.getByRole('menu', { name: t('workspacePages.pages.workspace') });
  const labels = [...menu.querySelectorAll('[role="menuitemradio"] .lbl, .head')].map(node => node.textContent);
  expect(labels).toEqual([
    t('workspacePages.pages.workspaceGroup.personal'), t('workspacePages.pages.personalWorkspace'),
    t('workspacePages.pages.workspaceGroup.organization'), 'Acme',
    t('workspacePages.pages.workspaceGroup.shared'), 'Partner',
  ]);
  // every item carries the same initial square as the row: the account's letter for the personal one, the organization's for the others
  const marks = [...menu.querySelectorAll('[role="menuitemradio"] .wp-ws-mark')];
  expect(marks.map(node => node.textContent)).toEqual(['U', 'A', 'P']);
  expect(marks.every(node => node.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(within(menu).getByRole('menuitemradio', { name: t('workspacePages.pages.personalWorkspace') }).getAttribute('aria-checked')).toBe('true');
  expect(within(menu).getByRole('menuitemradio', { name: 'Acme' }).getAttribute('aria-checked')).toBe('false');
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Acme' })); });
  expect(store.getState().current).toBe('acme');
  expect(await screen.findByRole('button', { name: /Acme/ })).toBeTruthy();
  expect(document.querySelector('.wp-ws-mark')?.textContent).toBe('A');
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a switch that did not go through is announced', async () => {
  const store = createWorkspaceSwitcher(host([personal, acme], { failSelect: true }).transport);
  render(<WorkspaceSwitcher switcher={store} />);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(t('workspacePages.pages.personalWorkspace')) }));
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Acme' })); });
  expect((await screen.findByRole('alert')).textContent).toBe(t('workspacePages.pages.switchFailed'));
});

function reader(tenants: unknown[], current: string, href = 'https://plus.example/app?tenant=old&page=p1&view=v1&keep=1#pleiad/pages/p1') {
  const app = { loadSession: async () => ({ account: { uid: 'user-1', accountId: 'a-1', email: 'user@example.com', tenants }, tenant: { id: current } }) };
  const location = { href, assign: vi.fn() };
  return { reader: createPlusWorkspaceReader(app as never, { location }), location };
}
const memberships = [
  { id: 't-me', kind: 'personal', name: 'Personal', role: 'owner' },
  { id: 't-acme', kind: 'organization', name: 'Acme', role: 'admin' },
  { id: 't-ext', kind: 'organization', name: 'Partner', role: 'guest' },
];

test('the Plus browser reader lists the memberships it already has, grouped as the desktop relay does', async () => {
  const { reader: plus } = reader(memberships, 't-acme');
  expect(await plus.requestWorkspace('workspaces', {})).toEqual({
    key: 'user-1:t-acme', current: 't-acme', email: 'user@example.com',
    items: [
      { id: 't-me', name: 'Personal', kind: 'personal', role: 'owner', group: 'personal', writable: true },
      { id: 't-acme', name: 'Acme', kind: 'organization', role: 'admin', group: 'organization', writable: true },
      { id: 't-ext', name: 'Partner', kind: 'organization', role: 'guest', group: 'shared', writable: false },
    ],
  });
});

test('the Plus browser reader switches by loading the page again with ?workspace=, and refuses a workspace it does not know', async () => {
  const { reader: plus, location } = reader(memberships, 't-me');
  expect(await plus.requestWorkspace('selectWorkspace', { id: 't-acme' })).toEqual({ key: 'user-1:t-acme', current: 't-acme', reload: true });
  const url = new URL(location.assign.mock.calls[0][0]);
  expect(url.searchParams.get('workspace')).toBe('t-acme');
  expect([...url.searchParams.keys()].sort()).toEqual(['keep', 'workspace']);
  expect(url.hash).toBe('#pleiad/pages');
  await expect(plus.requestWorkspace('selectWorkspace', { id: 'stranger' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(location.assign).toHaveBeenCalledTimes(1);
});
