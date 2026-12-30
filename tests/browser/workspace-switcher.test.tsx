// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { mountPcAppHandoff } from '../../web/pc-app-handoff.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { WorkspaceRail } from '../../web/ui/frame/WorkspaceRail';
import { createWorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';
import { createWorkspaceSwitcher, type WorkspaceItem, type WorkspaceSwitcher } from '../../web/ui/workspace-pages/workspaces';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createTransport } from '../../web/transport.mjs';
import { workspaceList } from '../../core/plus/workspace-operations.mjs';
import { announceWorkspaceSwitch, wireWorkspaceReconnect } from '../../web/workspace-switch.mjs';
import { holdWorkspaceSwitch, resetWorkspaceSwitch, SWITCH_SETTLE_LIMIT_MS } from '../../web/workspace-switch-gate.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';

// The dictionaries are read from disk by the browser build; here the key stands for its text
const screenLanguage = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key, fmt: { dateTime: (value: string) => value }, get lang() { return screenLanguage.lang; } }));
vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));

afterEach(cleanup);

const personal: WorkspaceItem = { id: 'me', name: 'Personal', kind: 'personal', role: 'owner', group: 'personal', writable: true };
const acme: WorkspaceItem = { id: 'acme', name: 'Acme', kind: 'organization', role: 'member', group: 'organization', writable: true };
const shared: WorkspaceItem = { id: 'ext', name: 'Partner', kind: 'organization', role: 'guest', group: 'shared', writable: false };

/**
 * A host that keeps the choice, like the desktop relay does. A workspace it makes joins the list and becomes the current one.
 * payment: Plus wants a payment first, as the relay passes it on (FORBIDDEN not_plus). 'refuse' makes nothing; 'unpaid' makes the
 * organization, which then does not open (Plus with the organization's payment taken after it is made).
 */
function host(items: WorkspaceItem[], options: { current?: string; account?: string; reload?: boolean; failSelect?: boolean; failCreate?: boolean;
  payment?: 'refuse' | 'unpaid'; lastSessionId?: string; switchId?: number } = {}) {
  const state = { current: options.current ?? items[0]?.id ?? '', account: options.account ?? 'user-1' };
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'workspaces') return { key: `${state.account}:${state.current}`, current: state.current, email: 'user@example.com', items };
    if (operation === 'selectWorkspace') {
      if (options.failSelect) throw Object.assign(new Error('nope'), { code: 'FORBIDDEN' });
      if (options.reload) return { key: `${state.account}:${String(input.id)}`, current: String(input.id), reload: true };
      state.current = String(input.id);
      return { key: `${state.account}:${state.current}`, current: state.current, ...(options.lastSessionId ? { lastSessionId: options.lastSessionId } : {}),
        ...(options.switchId !== undefined ? { switchId: options.switchId } : {}) };
    }
    if (operation === 'createWorkspace') {
      if (options.failCreate) throw Object.assign(new Error('nope'), { code: 'FORBIDDEN' });
      const id = `made-${items.length}`;
      if (options.payment) {
        if (options.payment === 'unpaid') items.push({ id, name: String(input.name).trim(), kind: 'organization', role: 'owner', group: 'organization', writable: true });
        throw Object.assign(new Error('not_plus'), { code: 'FORBIDDEN' });
      }
      if (options.reload) return { key: `${state.account}:${id}`, current: id, reload: true };
      items.push({ id, name: String(input.name).trim(), kind: 'organization', role: 'owner', group: 'organization', writable: true });
      state.current = id;
      return { key: `${state.account}:${id}`, current: id };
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

test('a Japanese screen shows the Japanese name Plus gives a personal workspace; English, a row without one and organizations keep the name', async () => {
  // Plus の /session の tenants の形
  const tenants = [
    { id: 'me', kind: 'personal', own: true, role: 'owner', name: "Hanako's workspace", nameJa: 'Hanako のワークスペース' },
    { id: 'acme', kind: 'organization', role: 'member', name: 'Acme' },
    { id: 'taro', kind: 'personal', role: 'guest', name: "Taro's workspace" },
  ];
  for (const [lang, own] of [['ja', 'Hanako のワークスペース'], ['en', "Hanako's workspace"]] as const) {
    screenLanguage.lang = lang;
    const store = createWorkspaceSwitcher({ requestWorkspace: async () => workspaceList({ uid: 'user-1', tenants, current: 'me' }) });
    await store.refresh();
    expect(store.getState().items.map(item => item.name)).toEqual([own, 'Acme', "Taro's workspace"]);
  }
});

test('a local answer because Plus was unreachable is marked unreachable; one because Plus cannot be used is marked offline', async () => {
  const localAnswer = { key: 'local', current: 'me', items: [personal] };
  const store = (code: string) => createWorkspaceSwitcher({
    places: true,
    requestWorkspace: async (operation: string, input: Record<string, unknown> = {}) => {
      if (input.place === 'pc') return localAnswer;
      throw Object.assign(new Error(code), { code });
    },
  });
  const unreachable = store('UNAVAILABLE');
  await unreachable.refresh();
  expect(unreachable.getState()).toMatchObject({ status: 'ready', local: true, fallback: 'unreachable', current: 'me' });
  expect(unreachable.getState().items).toEqual([personal]);
  const offline = store('UNAUTHORIZED');
  await offline.refresh();
  expect(offline.getState()).toMatchObject({ status: 'ready', local: true, fallback: 'offline', current: 'me' });
});

test('Plus answering again after this PC stood in for the personal workspace keeps what the screen loaded; a team open there, or signing in, does not', async () => {
  const cases = [
    { failure: 'UNAVAILABLE', current: 'me', advances: 0 },
    { failure: 'UNAVAILABLE', current: 'acme', advances: 1 },
    { failure: 'UNAUTHORIZED', current: 'me', advances: 1 },
  ];
  for (const { failure, current, advances } of cases) {
    let down = true;
    const store = createWorkspaceSwitcher({
      places: true,
      requestWorkspace: async (_operation: string, input: Record<string, unknown> = {}) => {
        if (input.place === 'pc') return { key: 'local', current: 'personal', items: [{ ...personal, id: 'personal' }] };
        if (down) throw Object.assign(new Error(failure), { code: failure });
        return { key: `user-1:${current}`, current, items: [personal, acme] };
      },
    });
    await store.refresh();
    down = false;
    await store.refresh();
    expect(store.getState()).toMatchObject({ current, local: false });
    expect([failure, current, store.scope.getSnapshot()]).toEqual([failure, current, advances]);
  }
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

test('a real switch announces the workspace and the conversation to reopen; the browser reload and a stale answer do not', async () => {
  const heard: Array<{ workspaceId: string; lastSessionId: string | null; switchId?: number }> = [];
  const listen = (event: Event) => heard.push((event as CustomEvent).detail);
  document.addEventListener('pleiad:workspace-switched', listen);
  try {
    // The desktop relay answers with the conversation to reopen; the screen hears it once, after the switch
    const switched = createWorkspaceSwitcher(host([personal, acme], { lastSessionId: 'conv-acme', switchId: 7 }).transport);
    await switched.refresh();
    await switched.select('acme');
    expect(heard).toEqual([{ workspaceId: 'acme', lastSessionId: 'conv-acme', switchId: 7 }]);

    // The browser version loads the page again there: the screen is not told to drop anything in place
    heard.length = 0;
    const browser = createWorkspaceSwitcher(host([personal, acme], { reload: true }).transport);
    await browser.refresh();
    await browser.select('acme');
    expect(heard).toEqual([]);

    // Two switches at once: only the later one announces (the earlier answer comes back after it)
    heard.length = 0;
    const beta: WorkspaceItem = { ...acme, id: 'beta', name: 'Beta' };
    const settles = new Map<string, (value: unknown) => void>();
    const slow = createWorkspaceSwitcher({ requestWorkspace: (operation: string, input: Record<string, unknown> = {}) => {
      if (operation === 'workspaces') return Promise.resolve({ key: 'user-1:me', current: 'me', items: [personal, acme, beta] });
      return new Promise(resolve => settles.set(String(input.id), resolve));
    } });
    await slow.refresh();
    const toAcme = slow.select('acme');
    const toBeta = slow.select('beta');
    settles.get('beta')?.({ key: 'user-1:beta', current: 'beta', lastSessionId: 'conv-beta' });
    await toBeta;
    settles.get('acme')?.({ key: 'user-1:acme', current: 'acme', lastSessionId: 'conv-acme' });
    await toAcme;
    expect(heard).toEqual([{ workspaceId: 'beta', lastSessionId: 'conv-beta' }]);
  } finally {
    document.removeEventListener('pleiad:workspace-switched', listen);
  }
});

test('choosing again before the host answered keeps the later choice: an answer to an earlier one that comes back last is dropped', async () => {
  const beta: WorkspaceItem = { ...acme, id: 'beta', name: 'Beta' };
  /** A slow host: it keeps the choices in the order they came, and each answer comes back when the test says so */
  function slowHost() {
    let current = 'me';
    const answers = new Map<string, Array<(ok: boolean) => void>>();
    const request = vi.fn((operation: string, input: Record<string, unknown> = {}) => {
      if (operation === 'workspaces') return Promise.resolve({ key: `user-1:${current}`, current, items: [personal, acme, beta] });
      const id = String(input.id);
      current = id;
      return new Promise((resolve, reject) => answers.set(id, [...answers.get(id) ?? [], ok => ok
        ? resolve({ key: `user-1:${id}`, current: id }) : reject(Object.assign(new Error('nope'), { code: 'UNAVAILABLE' }))]));
    });
    const answer = (id: string, ok = true) => { for (const settle of answers.get(id) ?? []) settle(ok); answers.delete(id); };
    const selects = () => request.mock.calls.filter(([operation]) => operation === 'selectWorkspace').length;
    return { selects, answer, store: createWorkspaceSwitcher({ requestWorkspace: request }) };
  }

  // Acme, then Beta: Beta answers first, Acme's answer comes back after it
  const { answer, store } = slowHost();
  await store.refresh();
  const toAcme = store.select('acme');
  const toBeta = store.select('beta');
  answer('beta');
  await toBeta;
  expect(store.getState()).toMatchObject({ current: 'beta', failed: false });
  answer('acme');
  await toAcme;
  expect(store.getState()).toMatchObject({ current: 'beta', failed: false });
  expect(store.scope.getSnapshot()).toBe(1);
  await store.refresh();
  expect(store.getState().current).toBe('beta');
  expect(store.scope.getSnapshot()).toBe(1);

  // an earlier switch that fails after the later one went through does not say the switch failed
  const failing = slowHost();
  await failing.store.refresh();
  const first = failing.store.select('acme');
  const second = failing.store.select('beta');
  failing.answer('beta');
  await second;
  failing.answer('acme', false);
  await first;
  expect(failing.store.getState()).toMatchObject({ current: 'beta', failed: false });

  // choosing the one already asked for asks nothing more
  const twice = slowHost();
  await twice.store.refresh();
  const once = twice.store.select('acme');
  await twice.store.select('acme');
  expect(twice.selects()).toBe(1);
  twice.answer('acme');
  await once;
  expect(twice.store.getState().current).toBe('acme');

  // choosing the shown one while another switch is under way goes back to it
  const back = slowHost();
  await back.store.refresh();
  const away = back.store.select('acme');
  const stay = back.store.select('me');
  back.answer('me');
  await stay;
  back.answer('acme');
  await away;
  expect(back.store.getState()).toMatchObject({ current: 'me', failed: false });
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

test('making a workspace tells the host the name, moves there at once under the typed name, advances the scope and reads the list again', async () => {
  const { transport, request } = host([personal]);
  const store = createWorkspaceSwitcher(transport);
  await store.refresh();
  const seen: WorkspaceItem[][] = [];
  store.subscribe(() => { const state = store.getState(); if (state.current === 'made-1') seen.push(state.items); });
  await store.create(' Seamth ');
  expect(request).toHaveBeenCalledWith('createWorkspace', { name: ' Seamth ' });
  expect(store.scope.getSnapshot()).toBe(1);
  // before the host's list comes back, the new one is already in the list under the name typed, the person's to write in
  expect(seen[0].find(item => item.id === 'made-1')).toMatchObject({ name: 'Seamth', writable: true });
  await vi.waitFor(() => expect(request.mock.calls.map(([operation]) => operation)).toEqual(['workspaces', 'createWorkspace', 'workspaces']));
  await store.ready();
  expect(store.getState().items.map(item => item.id)).toEqual(['me', 'made-1']);
});

test('a workspace the host would not make throws for the dialog to say so and keeps the current one; the browser (reload) leaves the scope to the new page', async () => {
  const refused = createWorkspaceSwitcher(host([personal], { failCreate: true }).transport);
  await refused.refresh();
  await expect(refused.create('Seamth')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(refused.getState()).toMatchObject({ current: 'me', failed: false });
  expect(refused.scope.getSnapshot()).toBe(0);
  const silent = createWorkspaceSwitcher({ requestWorkspace: async (operation: string) => operation === 'workspaces'
    ? { key: 'user-1:me', current: 'me', items: [personal] } : {} });
  await silent.refresh();
  await expect(silent.create('Seamth')).rejects.toThrow();
  expect(silent.getState().current).toBe('me');
  const browser = createWorkspaceSwitcher(host([personal], { reload: true }).transport);
  await browser.refresh();
  await browser.create('Seamth');
  expect(browser.getState().current).toBe('me');
  expect(browser.scope.getSnapshot()).toBe(0);
});

test('Plus wanting a payment first is told apart, with the organization it made (if any) found by reading the list again', async () => {
  const refused = createWorkspaceSwitcher(host([personal], { payment: 'refuse' }).transport);
  await refused.refresh();
  const nothing = await refused.create('Seamth').catch(error => error);
  expect(nothing).toMatchObject({ code: 'FORBIDDEN', message: 'not_plus', payment: true });
  expect(nothing.made).toBeUndefined();
  const { transport, request } = host([personal, acme], { payment: 'unpaid' });
  const unpaid = createWorkspaceSwitcher(transport);
  await unpaid.refresh();
  await expect(unpaid.create('Seamth')).rejects.toMatchObject({ payment: true, made: 'made-2' });
  expect(request.mock.calls.map(([operation]) => operation)).toEqual(['workspaces', 'createWorkspace', 'workspaces']);
  // the person stays where they were; the new one is in the list (it opens once it is paid)
  expect(unpaid.getState()).toMatchObject({ current: 'me', failed: false });
  expect(unpaid.getState().items.map(item => item.id)).toEqual(['me', 'acme', 'made-2']);
  expect(unpaid.scope.getSnapshot()).toBe(0);
  // another refusal is not taken for one about a payment
  const other = createWorkspaceSwitcher(host([personal], { failCreate: true }).transport);
  await other.refresh();
  expect((await other.create('Seamth').catch(error => error)).payment).toBeUndefined();
});

/** jsdom has no modal dialog; the shared dialog only needs the open flag. */
beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

/** The frame's words: the key, with the values it fills in after it. */
const translate = (key: string, values?: Record<string, string | number>) => values ? `${key} ${Object.values(values).join(' ')}` : key;
// The short notice is the page's own toast area, handed in by the frame; here it is only seen being asked for
const notify = vi.fn();
const rail = (switcher: WorkspaceSwitcher, props: Partial<Parameters<typeof WorkspaceRail>[0]> = {}) =>
  render(<WorkspaceRail switcher={switcher} translate={translate} notify={notify} {...props} />);
const trigger = () => screen.findByRole('button', { name: /^app\.frame\.switchWorkspace / });

test('without a list to show (no switcher, the local store, a host not signed in) the rail has no workspace button', async () => {
  const { container } = render(<WorkspaceRail translate={translate} />);
  expect(container.innerHTML).toBe('');
  const store = createWorkspaceSwitcher({ requestWorkspace: async () => ({ key: 'local', current: '', items: [] }) });
  const view = rail(store);
  await act(async () => { await store.refresh(); });
  expect(view.container.innerHTML).toBe('');
});

test('one workspace still gets the button when Plus can add another one (the menu is where another one is added), named with the workspace and its initial', async () => {
  rail(createWorkspaceSwitcher(host([personal]).transport));
  const button = await trigger();
  expect(button.getAttribute('aria-label')).toBe('app.frame.switchWorkspace Personal');
  expect(button.getAttribute('title')).toBe('Personal');
  expect(button.getAttribute('aria-haspopup')).toBe('menu');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.textContent).toBe('U'); // the personal one carries the account's letter
});

test('the PC-only personal fallback hides the rail button, while an unreachable Plus keeps it', async () => {
  const localAnswer = { key: 'user-1:me', current: 'me', email: 'user@example.com', items: [personal] };
  const localTransport = (failureCode: string) => ({
    places: true,
    requestWorkspace: vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
      if (operation === 'workspaces' && input.place === 'pc') return localAnswer;
      if (operation === 'workspaces') throw Object.assign(new Error(failureCode), { code: failureCode });
      return [];
    }),
  });
  const offlineStore = createWorkspaceSwitcher(localTransport('UNAUTHORIZED'));
  const offlineView = rail(offlineStore);
  await act(async () => { await offlineStore.refresh(); });
  expect(offlineStore.getState()).toMatchObject({ status: 'ready', local: true, fallback: 'offline' });
  expect(offlineView.container.innerHTML).toBe('');

  cleanup();
  const unreachableStore = createWorkspaceSwitcher(localTransport('ECONNREFUSED'));
  rail(unreachableStore);
  await act(async () => { await unreachableStore.refresh(); });
  expect(unreachableStore.getState()).toMatchObject({ status: 'ready', local: true, fallback: 'unreachable' });
  expect(await trigger()).toBeTruthy();
});

test('the rail button comes back as soon as the workspace list gains a shared destination', async () => {
  let plusReachable = false;
  const transport = {
    places: true,
    requestWorkspace: vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
      if (operation !== 'workspaces') return [];
      if (input.place === 'pc') return { key: 'user-1:me', current: 'me', email: 'user@example.com', items: [personal] };
      if (!plusReachable) throw Object.assign(new Error('UNAUTHORIZED'), { code: 'UNAUTHORIZED' });
      return { key: 'user-1:me', current: 'me', email: 'user@example.com', items: [personal, shared] };
    }),
  };
  const store = createWorkspaceSwitcher(transport);
  const view = rail(store);
  await act(async () => { await store.refresh(); });
  expect(view.container.innerHTML).toBe('');
  plusReachable = true;
  await act(async () => { await store.refresh(); });
  expect(await trigger()).toBeTruthy();
  expect(store.getState().items.map(item => item.id)).toEqual(['me', 'ext']);
});

test('the personal mark uses the chosen display name, and the email\'s letter when the host sends none or an invalid one', async () => {
  const markFor = async (displayName?: unknown) => {
    cleanup();
    const store = createWorkspaceSwitcher({ requestWorkspace: async () => ({ key: 'user-1:me', current: 'me', email: 'user@example.com',
      ...(displayName !== undefined && { displayName }), items: [personal] }) });
    rail(store);
    return { mark: (await trigger()).textContent, name: store.getState().displayName };
  };
  expect(await markFor('hanako')).toEqual({ mark: 'H', name: 'hanako' });
  expect(await markFor('  花子 ')).toEqual({ mark: '花', name: '花子' });
  for (const bad of [undefined, '   ', 'a'.repeat(41), 42, null]) expect(await markFor(bad)).toEqual({ mark: 'U', name: undefined });
});

test('the menu lists every workspace with its initial, the current one checked, then the add entry; choosing one closes it and switches', async () => {
  const store = createWorkspaceSwitcher(host([personal, acme, shared]).transport);
  rail(store);
  const button = await trigger();
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const menu = screen.getByRole('menu', { name: 'app.frame.workspace' });
  expect(menu.classList.contains('workspace-menu')).toBe(true);
  const radios = within(menu).getAllByRole('menuitemradio');
  expect(radios.map(node => node.querySelector('.lbl')?.textContent)).toEqual(['Personal', 'Acme', 'Partner']);
  expect(radios.map(node => node.querySelector('.workspace-mark')?.textContent)).toEqual(['U', 'A', 'P']);
  expect(radios.map(node => node.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  expect(document.activeElement).toBe(radios[0]);                  // the current one takes the focus
  const items = [...menu.querySelectorAll('[role^="menuitem"]')];
  expect(items.at(-1)?.textContent).toBe('app.frame.addWorkspace'); // the add entry closes the list
  fireEvent.keyDown(radios[0], { key: 'ArrowUp' });
  expect(document.activeElement).toBe(items.at(-1));               // the arrows go round, the add entry included
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  expect(document.activeElement).toBe(radios[0]);
  expect(within(menu).queryByRole('button', { name: /閉じる|キャンセル/ })).toBeNull();
  await act(async () => { fireEvent.click(radios[1]); });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(store.getState().current).toBe('acme');
  expect((await trigger()).textContent).toBe('A');
});

test('ArrowLeft closes the menu that opened beside the rail', async () => {
  rail(createWorkspaceSwitcher(host([personal, acme]).transport));
  fireEvent.click(await trigger());
  fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0], { key: 'ArrowLeft' });
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a workspace scheduled for deletion says so in the menu', async () => {
  rail(createWorkspaceSwitcher(host([personal, { ...acme, deleteAt: '2026-12-31T00:00:00.000Z' }]).transport));
  fireEvent.click(await trigger());
  expect(screen.getByRole('menuitemradio', { name: /Acme/ }).querySelector('.hint')?.textContent).toBe('app.frame.scheduledForDeletion');
});

test('the own workspace after the contract ended says until when it can be read, not a deletion', async () => {
  rail(createWorkspaceSwitcher(host([{ ...personal, deleteAt: '2026-12-31T00:00:00.000Z' }, acme]).transport));
  fireEvent.click(await trigger());
  const hints = screen.getAllByRole('menuitemradio').map(item => item.querySelector('.hint')?.textContent);
  expect(hints).toEqual(['workspacePages.move.readOnlyUntil', undefined]);
});

test('a switch that did not go through is told in a short notice (the menu has closed)', async () => {
  notify.mockClear();
  rail(createWorkspaceSwitcher(host([personal, acme], { failSelect: true }).transport));
  fireEvent.click(await trigger());
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Acme' })); });
  expect(notify).toHaveBeenCalledWith('app.frame.switchWorkspaceFailed');
  expect(notify).toHaveBeenCalledTimes(1);
});

test('adding asks only for a name in the shared confirmation dialog (× and the create button), and switches to the new workspace', async () => {
  const items = [personal];
  const { transport, request } = host(items);
  const store = createWorkspaceSwitcher(transport);
  rail(store);
  fireEvent.click(await trigger());
  fireEvent.click(screen.getByRole('menuitem', { name: 'app.frame.addWorkspace' }));
  expect(screen.queryByRole('menu')).toBeNull();
  const dialog = screen.getByRole('dialog', { name: 'app.frame.addWorkspace' });
  expect(dialog.classList.contains('confirm-dialog')).toBe(true);
  const input = within(dialog).getByRole('textbox', { name: 'app.frame.workspaceName' });
  expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
  expect(input.getAttribute('maxlength')).toBe('100'); // Plus takes names up to 100 characters
  expect(within(dialog).getAllByRole('button').map(node => node.textContent || node.getAttribute('aria-label')))
    .toEqual(['dialog.close', 'app.frame.createWorkspace']);
  expect(within(dialog).getByRole('button', { name: 'app.frame.createWorkspace' })).toHaveProperty('disabled', true);
  fireEvent.change(input, { target: { value: '  Seamth ' } });
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.createWorkspace' })); });
  expect(request).toHaveBeenCalledWith('createWorkspace', { name: '  Seamth ' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(store.getState().current).toBe('made-1');
  expect((await trigger()).getAttribute('title')).toBe('Seamth');
});

test('a workspace that could not be made keeps the dialog open with the reason, and typing again clears it', async () => {
  rail(createWorkspaceSwitcher(host([personal], { failCreate: true }).transport));
  fireEvent.click(await trigger());
  fireEvent.click(screen.getByRole('menuitem', { name: 'app.frame.addWorkspace' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Seamth' } });
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.createWorkspace' })); });
  expect(within(dialog).getByRole('alert').textContent).toBe('app.frame.createWorkspaceFailed');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Seamth 2' } });
  expect(within(dialog).queryByRole('alert')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

/** Opens the add dialog and asks for a workspace named Seamth. */
async function ask() {
  fireEvent.click(await trigger());
  fireEvent.click(screen.getByRole('menuitem', { name: 'app.frame.addWorkspace' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' Seamth ' } });
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.createWorkspace' })); });
  return dialog;
}
test('a list returned after a local switch does not block the next switch from another window', async () => {
  const controller = new AbortController();
  const connected = wireWorkspaceReconnect({
    doc: document, signal: controller.signal, hold: () => () => {}, reconnectPeers() {}, reconnect() {},
  });
  const beta = { ...acme, id: 'beta', name: 'Beta' };
  const list = (current: string) => ({ current, items: [personal, acme, beta], key: 'user-1:' + current });
  const reading = Promise.withResolvers<unknown>();
  const requestWorkspace = vi.fn()
    .mockResolvedValueOnce(list(personal.id))
    .mockResolvedValueOnce({ ...list(acme.id), switchId: 1 })
    .mockReturnValueOnce(reading.promise)
    .mockResolvedValueOnce(list(beta.id));
  const store = createWorkspaceSwitcher({ requestWorkspace });
  const unsubscribe = store.subscribe(() => {});
  try {
    await store.refresh();
    const selecting = store.select(acme.id);
    await vi.waitFor(() => expect(store.getState().current).toBe(acme.id));
    connected({ switchId: 1, workspaceId: acme.id });
    await selecting;
    expect(requestWorkspace).toHaveBeenCalledTimes(3);
    reading.resolve(list(acme.id));
    await store.refresh();
    expect(store.getState().current).toBe(acme.id);
    connected({ switchId: 2, workspaceId: beta.id });
    expect(requestWorkspace).toHaveBeenCalledTimes(4);
    await store.refresh();
    expect(store.getState().current).toBe(beta.id);
    expect(requestWorkspace).toHaveBeenCalledTimes(4);
  } finally {
    unsubscribe();
    controller.abort();
    resetWorkspaceSwitch();
  }
});

test.each(['matching', 'stale', 'next'])('another window switches during a list read: %s', async scenario => {
  const controller = new AbortController();
  const connected = wireWorkspaceReconnect({
    doc: document, signal: controller.signal, hold: () => () => {}, reconnectPeers() {}, reconnect() {},
  });
  const list = (current: string, name: string) => ({
    key: 'user-1:' + current, current, items: [personal, { ...acme, name }],
  });
  const reading = Promise.withResolvers<unknown>();
  const requestWorkspace = vi.fn()
    .mockResolvedValueOnce(list(personal.id, 'Initial'))
    .mockReturnValueOnce(reading.promise);
  if (scenario === 'matching') requestWorkspace.mockRejectedValueOnce(new Error('temporary'));
  else requestWorkspace.mockResolvedValueOnce(list(scenario === 'next' ? personal.id : acme.id, 'Fresh'));
  const store = createWorkspaceSwitcher({ requestWorkspace });
  await store.refresh();
  const seen: string[] = [];
  const unsubscribe = store.subscribe(() => seen.push(store.getState().items[1].name));
  try {
    const pending = store.refresh();
    connected({ switchId: 1, workspaceId: acme.id });
    if (scenario === 'next') connected({ switchId: 2, workspaceId: personal.id });
    expect(requestWorkspace).toHaveBeenCalledTimes(2);
    reading.resolve(scenario === 'stale' ? list(personal.id, 'Stale') : list(acme.id, 'Matching'));
    await pending;
    expect(store.getState().current).toBe(scenario === 'next' ? personal.id : acme.id);
    expect(seen).toEqual([scenario === 'matching' ? 'Matching' : 'Fresh']);
    expect(requestWorkspace).toHaveBeenCalledTimes(scenario === 'matching' ? 2 : 3);
  } finally {
    unsubscribe();
    controller.abort();
  }
});

test.each(['success', 'close', 'timeout', 'superseded'])('creation closes before reconnect and handles %s', async failure => {
  resetWorkspaceSwitch();
  const controller = new AbortController();
  const transport = createTransport({ message: String, canSend: () => true });
  let socket: WebSocket;
  function attach() {
    socket = { close() {} } as WebSocket;
    transport.attach(socket, { open() {}, close: () => connected.disconnected() });
  }
  const connected = wireWorkspaceReconnect({
    doc: document, signal: controller.signal,
    hold(...args: Parameters<typeof holdWorkspaceSwitch>) {
      if (!vi.isFakeTimers()) vi.useFakeTimers();
      return holdWorkspaceSwitch(...args);
    },
    reconnectPeers() {}, reconnect() { transport.retire(); attach(); },
  });
  transport.subscribe(frame => { if (frame.kind === 'ready') connected(frame.workspaceSwitch); });
  const shown: string[] = [];
  document.addEventListener('pleiad:workspace-switched', event => {
    shown.push((event as CustomEvent).detail.workspaceId);
  }, { signal: controller.signal });
  try {
    notify.mockClear();
    const items = [personal];
    const fake = host(items);
    const reads = () => fake.request.mock.calls.filter(([op]) => op === 'workspaces').length;
    const store = createWorkspaceSwitcher(fake.transport);
    rail(store);
    await ask();
    expect(store.getState().current).toBe('made-1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    const ready = () => socket.onmessage!(new MessageEvent('message', { data: JSON.stringify({ kind: 'ready' }) }));
    if (failure === 'success') {
      const before = reads();
      await act(async () => { ready(); });
      expect(reads()).toBe(before + 1);
      return;
    }
    if (failure === 'superseded') {
      const previous = socket!;
      const change = { workspaceId: personal.id, switchId: 3 };
      fake.state.current = personal.id;
      await act(async () => {
        void announceWorkspaceSwitch(change);
        void announceWorkspaceSwitch(change);
        void announceWorkspaceSwitch({ workspaceId: 'made-1', switchId: 2 });
        previous.onclose!(new CloseEvent('close'));
        previous.onmessage!(new MessageEvent('message', { data: JSON.stringify({ kind: 'ready' }) }));
        socket.onmessage!(new MessageEvent('message', { data: JSON.stringify({ kind: 'ready', workspaceSwitch: change }) }));
        await vi.advanceTimersByTimeAsync(SWITCH_SETTLE_LIMIT_MS);
      });
      expect(transport.generation).toBe(2);
      expect(shown).toEqual([personal.id]);
      expect(store.getState().current).toBe(personal.id);
      expect(notify).not.toHaveBeenCalled();
      return;
    }
    if (failure === 'close') {
      await act(async () => { socket.onclose!(new CloseEvent('close')); });
      expect.soft(notify).toHaveBeenCalledTimes(1);
      attach();
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(SWITCH_SETTLE_LIMIT_MS + 1); });
    expect.soft(document.documentElement.dataset.wsVeil).toBe('chat');
    expect.soft(notify).toHaveBeenCalledWith('app.frame.switchWorkspaceFailed');
    expect.soft(notify).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([]);
    // 復帰前に始めた一覧は旧名のまま。復帰時の読み直しより遅れて返す。
    const old = Promise.withResolvers<void>();
    const snapshot = { key: 'user-1:made-1', current: 'made-1', items: [...items] };
    if (failure === 'timeout') {
      fake.request.mockImplementationOnce(async () => { await old.promise; return snapshot; });
      void store.refresh();
    }
    items[1] = { ...items[1], name: 'Renamed elsewhere' };
    const before = reads();
    await act(async () => {
      ready();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect.soft(reads()).toBe(before + 1);
    expect.soft(store.getState().items[1].name).toBe('Renamed elsewhere');
    await act(async () => { old.resolve(); });
    expect(store.getState().items[1].name).toBe('Renamed elsewhere');
    expect(shown).toEqual(['made-1']);
    expect(document.documentElement.dataset.wsVeil).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(1);
    await act(async () => {
      const next = store.select(personal.id);
      await Promise.resolve();
      ready();
      await next;
    });
    expect(store.getState().current).toBe(personal.id);
    expect(reads()).toBe(before + 2);
  } finally {
    controller.abort();
    transport.retire();
    resetWorkspaceSwitch();
    vi.useRealTimers();
  }
});

const buttons = (dialog: HTMLElement) => within(dialog).getAllByRole('button').map(node => node.textContent || node.getAttribute('aria-label'));

test('Plus wanting a payment first says so, and the one button then opens the personal payment page (where an organization is paid for first)', async () => {
  const plusSections = vi.fn(async () => undefined);
  rail(createWorkspaceSwitcher(host([personal], { payment: 'refuse' }).transport), { plusSections });
  const dialog = await ask();
  expect(within(dialog).getByRole('alert').textContent).toBe('app.frame.createWorkspaceNeedsPayment');
  expect(buttons(dialog)).toEqual(['dialog.close', 'app.frame.openPayments']);
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.openPayments' })); });
  expect(plusSections).toHaveBeenCalledWith('payment', 'personal', undefined);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('an organization Plus made but will not open until it is paid is named, and its own payment page opens', async () => {
  const plusSections = vi.fn(async () => undefined);
  const store = createWorkspaceSwitcher(host([personal], { payment: 'unpaid' }).transport);
  rail(store, { plusSections });
  const dialog = await ask();
  expect(within(dialog).getByRole('alert').textContent).toBe('app.frame.workspaceNeedsPayment Seamth');
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.openPayments' })); });
  expect(plusSections).toHaveBeenCalledWith('payment', 'organization', 'made-1');
  expect(store.getState().current).toBe('me');
});

test('a payment page that cannot be opened says so and keeps the dialog; without the host\'s entry the usual link opens; a new name goes back to creating', async () => {
  const plusSections = vi.fn(async () => { throw new Error('not an owner'); });
  rail(createWorkspaceSwitcher(host([personal], { payment: 'refuse' }).transport), { plusSections });
  let dialog = await ask();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.openPayments' })); });
  expect(within(dialog).getByRole('alert').textContent).toBe('app.frame.plusSettingUnavailable');
  expect(buttons(dialog)).toEqual(['dialog.close', 'app.frame.openPayments']);
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Seamth 2' } });
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(buttons(dialog)).toEqual(['dialog.close', 'app.frame.createWorkspace']);
  cleanup();
  const onExternal = vi.fn();
  rail(createWorkspaceSwitcher(host([personal], { payment: 'refuse' }).transport), { onExternal });
  dialog = await ask();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.openPayments' })); });
  expect(onExternal).toHaveBeenCalledWith('https://app.pleiad.dev/settings/billing');
  expect(screen.queryByRole('dialog')).toBeNull();
});

/** jsdom's document is always visible; a test that needs it hidden says so, and the afterEach puts it back. */
const visibility = (state: DocumentVisibilityState) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });

test('an organization made while the screen stays open shows up when the person comes back to the window', async () => {
  const items = [personal];
  const { transport, request } = host(items);
  rail(createWorkspaceSwitcher(transport));
  await trigger();
  items.push(acme);                                               // the organization is made elsewhere (the browser, another device)
  await act(async () => { fireEvent.focus(window); });
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(await trigger());
  expect(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Acme' })).toBeTruthy();
});

test('a rail that could not list at first (the host was not signed in yet) fills in when the window is focused again', async () => {
  let signedIn = false;
  const transport = { requestWorkspace: vi.fn(async () => {
    if (!signedIn) throw Object.assign(new Error('not signed in'), { code: 'UNAUTHENTICATED' });
    return { key: 'user-1:me', current: 'me', items: [personal, acme] };
  }) };
  const store = createWorkspaceSwitcher(transport);
  const { container } = rail(store);
  await act(async () => { await store.ready(); });
  expect(store.getState().status).toBe('unavailable');
  expect(container.innerHTML).toBe('');
  signedIn = true;
  await act(async () => { fireEvent.focus(window); });
  expect(store.getState()).toMatchObject({ status: 'ready', current: 'me' });
  expect(await trigger()).toBeTruthy();
});

test('a rail whose first ask failed (the remote link was not ready yet) asks again by itself, with no window event, and stops once answered', async () => {
  vi.useFakeTimers();
  try {
    let up = false;
    const request = vi.fn(async () => {
      if (!up) throw Object.assign(new Error('link not ready'), { code: 'UNAVAILABLE' });
      return { key: 'user-1:me', current: 'me', items: [personal, acme] };
    });
    const store = createWorkspaceSwitcher({ requestWorkspace: request });
    const { container } = rail(store);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(store.getState().status).toBe('unavailable');
    expect(container.innerHTML).toBe('');
    up = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(store.getState()).toMatchObject({ status: 'ready', current: 'me' });
    const asked = request.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(request).toHaveBeenCalledTimes(asked);
  } finally {
    vi.useRealTimers();
  }
});

test('coming back to a hidden tab asks again, but a tab that is still hidden does not, and a list that was read stays when the host stops answering', async () => {
  const { transport, request } = host([personal, acme]);
  const store = createWorkspaceSwitcher(transport);
  rail(store);
  await trigger();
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
  expect(await trigger()).toBeTruthy();
});

test('the rail stops listening to the window when it goes away', async () => {
  const { transport, request } = host([personal, acme]);
  const view = rail(createWorkspaceSwitcher(transport));
  await trigger();
  view.unmount();
  await act(async () => { fireEvent.focus(window); document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(1);
});

test('a rail that started while Plus was unreachable tries again when the network comes back (no window focus), and only new status writes use the recovered workspace', async () => {
  const localAnswer = { key: 'local', current: 'me', items: [personal] };
  let reachable = false;
  const transport = {
    places: true,
    requestWorkspace: vi.fn(async (_operation: string, input: Record<string, unknown> = {}) => {
      if (input.place === 'pc') return localAnswer;
      if (!reachable) throw Object.assign(new Error('unreachable'), { code: 'UNAVAILABLE' });
      return { key: 'user-1:acme', current: 'acme', email: 'user@example.com', items: [personal, acme] };
    }),
  };
  const store = createWorkspaceSwitcher(transport);
  const stop = watchCurrentWorkspace(store);
  try {
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const actions = createSidebarActions((command: string, args: Record<string, unknown>) => {
      calls.push({ command, args });
      return Promise.resolve({});
    });
    const view = rail(store);
    await act(async () => { await store.ready(); });
    expect(store.getState()).toMatchObject({ fallback: 'unreachable', current: 'me' });
    await act(async () => { await actions.createStatus('器'); });
    expect(calls).toEqual([{ command: 'createStatus', args: { status: '器' } }]);

    // 窓の focus ではなく、ネットワークの復帰だけで読み直して ready に戻る
    reachable = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(store.getState()).toMatchObject({ current: 'acme', fallback: undefined }));
    });
    // 復帰前の変更は送り直さず、次の変更だけを選択中の組織に送る。
    await act(async () => { await actions.createStatus('次'); });
    expect(calls).toEqual([
      { command: 'createStatus', args: { status: '器' } },
      { command: 'createStatus', args: { status: '次', workspaceId: 'acme' } },
    ]);
    view.unmount();
  } finally {
    stop();
  }
});

function reader(tenants: unknown[], current: string, href = 'https://plus.example/app?tenant=old&page=p1&view=v1&keep=1#pleiad/pages/p1',
  fetch: (path: string, init: RequestInit) => Promise<unknown> = async () => { throw new Error('no request expected'); }) {
  // the session is read once per page and kept (transport.mjs), so the same account object answers every ask
  const session = { account: { uid: 'user-1', accountId: 'a-1', email: 'user@example.com', csrf: 'csrf-1', tenants }, tenant: { id: current } };
  const app = { loadSession: async () => session };
  const location = { href, assign: vi.fn() };
  const send = vi.fn(fetch);
  return { reader: createPlusWorkspaceReader(app as never, { location, fetch: send as never }), location, send };
}
const memberships = [
  { id: 't-me', kind: 'personal', own: true, name: 'Personal', role: 'owner' },
  { id: 't-acme', kind: 'organization', name: 'Acme', role: 'admin' },
  { id: 't-ext', kind: 'organization', name: 'Partner', role: 'guest' },
];
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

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
  const launch = vi.fn();
  mountPcAppHandoff({
    location: Object.assign(url, { assign: launch }), document, storage: sessionStorage, show: () => () => {},
  })?.dispose();
  expect(launch).not.toHaveBeenCalled();
  await expect(plus.requestWorkspace('selectWorkspace', { id: 'stranger' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(location.assign).toHaveBeenCalledTimes(1);
});

test('the Plus browser reader makes a workspace through the session with its CSRF token, then loads the page again there', async () => {
  const made = { id: 't-new', kind: 'organization', name: 'Seamth', role: 'owner' };
  const { reader: plus, location, send } = reader(memberships, 't-me', undefined, async () => answer(200, { tenants: [...memberships, made] }));
  expect(await plus.requestWorkspace('createWorkspace', { name: '  Seamth ' })).toEqual({ key: 'user-1:t-new', current: 't-new', reload: true });
  const [path, init] = send.mock.calls[0];
  expect(path).toBe('/session/workspaces');
  expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': 'csrf-1' } });
  expect(JSON.parse(String(init.body))).toEqual({ name: 'Seamth' });
  // the new workspace is opened once before the page loads there (one made before its payment does not open)
  expect(send.mock.calls[1][0]).toBe('/session/tenants/t-new/workspace');
  expect(send.mock.calls[1][1]).toMatchObject({ method: 'POST', headers: { 'X-CSRF-Token': 'csrf-1' } });
  expect(new URL(location.assign.mock.calls[0][0]).searchParams.get('workspace')).toBe('t-new');
});

test('the Plus browser reader stays on the page when the new organization will not open until it is paid, and says why as the relay does', async () => {
  const made = { id: 't-new', kind: 'organization', name: 'Seamth', role: 'owner' };
  const { reader: plus, location } = reader(memberships, 't-me', undefined, async path => path === '/session/workspaces'
    ? answer(201, { tenants: [...memberships, made] }) : answer(403, { error: { code: 'not_plus', message: 'not plus' } }));
  await expect(plus.requestWorkspace('createWorkspace', { name: 'Seamth' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'not_plus' });
  expect(location.assign).not.toHaveBeenCalled();
  const refused = reader(memberships, 't-me', undefined, async () => answer(403, { error: { code: 'not_plus', message: 'not plus' } }));
  await expect(refused.reader.requestWorkspace('createWorkspace', { name: 'Seamth' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'not_plus' });
  expect(refused.send).toHaveBeenCalledTimes(1);
});

test('the Plus browser reader asks for no workspace without a name, and passes on Plus\'s refusal or a list without the new one', async () => {
  const blank = reader(memberships, 't-me');
  await expect(blank.reader.requestWorkspace('createWorkspace', { name: '   ' })).rejects.toMatchObject({ code: 'INVALID' });
  expect(blank.send).not.toHaveBeenCalled();
  const refused = reader(memberships, 't-me', undefined, async () => answer(403, { error: { code: 'FORBIDDEN', message: 'not allowed' } }));
  await expect(refused.reader.requestWorkspace('createWorkspace', { name: 'Seamth' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(refused.location.assign).not.toHaveBeenCalled();
  const lost = reader(memberships, 't-me', undefined, async () => answer(200, { tenants: memberships }));
  await expect(lost.reader.requestWorkspace('createWorkspace', { name: 'Seamth' })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(lost.location.assign).not.toHaveBeenCalled();
});
