// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets, type FrameSectionProps } from '../../web/ui/frame/AppFrame';
import { createInputSettings, createNotificationSettings } from '../../web/ui/data/desktop-settings.mjs';
import { createSettingsConnection } from '../../web/ui/data/settings-connection.mjs';
import { createBrowserSettings } from '../../web/ui/data/browser-settings.mjs';
import { createPlusSettings } from '../../web/plus-settings-source.mjs';
import { createUsageSource } from '../../web/usage-source.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function renderFrame(changes: Partial<AppFrameProps> = {}) {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const props: AppFrameProps = {
    outlets, route: { area: 'chats', path: [] }, areas: [], settings: [],
    plus: { available: true, connected: false, email: '', operator: false }, listOpen: true, narrow: true,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(), ...changes,
  };
  const view = render(<AppFrame {...props} />);
  return { props, update: (state: Partial<AppFrameProps>) => view.rerender(<AppFrame {...props} {...state} />) };
}

test('the rail uses one Tab stop and arrows move focus before activation', () => {
  const { props } = renderFrame();
  const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
  expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  fireEvent.keyDown(tabs[0], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  expect(props.onNavigate).not.toHaveBeenCalled();
  fireEvent.click(tabs[1]);
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'channels', path: [] });
});

test('the Plus page reads only after opening and uses the shared account source', async () => {
  const status = { signedIn: true, account: { email: 'person@example.invalid', status: 'free' }, host: { state: 'taken' } };
  const request = vi.fn(async (command: string) => command === 'plusStatus' ? status : null);
  const source = createPlusSettings({ request });
  const subscribe = source.subscribe;
  const unsubscribe = vi.fn();
  source.subscribe = listener => { const stop = subscribe(listener); return () => { stop(); unsubscribe(); }; };
  const { props, update } = renderFrame({
    desktopSettings: { plus: { source, openExternal: vi.fn() } } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.nav.plus' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'account', path: ['plus'] });
  expect(request).not.toHaveBeenCalled();
  update({ route: { area: 'account', path: ['plus'] } });
  expect(await screen.findByText('person@example.invalid', {}, { timeout: 5000 })).toBeDefined();
  expect(request).toHaveBeenCalledWith('plusStatus', { refresh: true });
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.rebind' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'settings.plus.cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.rebindYes' }));
  expect(request).toHaveBeenCalledWith('plusHostRebind');
  await act(async () => {});
  update({ route: { area: 'chats', path: [] } });
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('context tables mount inside their page and release host updates on close', async () => {
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() { disconnect(); } });
  const stop = vi.fn();
  const subscribe = vi.fn(() => stop);
  const request = vi.fn(async (command: string) => {
    if (command === 'contextScopes') return { places: [] };
    if (command === 'invoke') return { json: '{}', claude: 'pleiad mcp' };
    return new Promise(() => {});
  });
  const { props, update } = renderFrame({
    desktopSettings: { context: { request, subscribe, showMenu: vi.fn() } } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.nav.context' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'settings', path: ['context'] });
  expect(subscribe).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['context', 'D:/demo'] } });
  const tab = async (id: string) => waitFor(() => {
    const item = props.outlets.settingsBody.querySelector(`#cx-tab-${id}`);
    if (!item) throw new Error(`Context tab not mounted: ${id}`);
    return item;
  }, { timeout: 5000 });
  const hooks = await tab('hooks');
  fireEvent.click(hooks);
  expect(hooks.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(await tab('mcp'));
  expect(await screen.findByRole('button', { name: 'settings.updates.copyMcpJson' })).toBeDefined();
  expect(request).toHaveBeenCalledWith('contextSettings', { cwd: 'D:/demo' });
  expect(subscribe).toHaveBeenCalledOnce();
  update({ route: { area: 'chats', path: [] } });
  expect(stop).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalled();
  expect(props.outlets.settingsBody.querySelector('#contextPanel')).toBeNull();
  localStorage.removeItem('ply-context-tab');
});

test('remote settings fetch on open and still accept pairing requests after the body closes', async () => {
  const status = { enabled: true, connection: { state: 'connected' }, pairing: { requests: [] }, devices: [] };
  const request = vi.fn(async (command: string) => command === 'remoteStatus' ? status : { available: true });
  const source = createRemoteSettings({ request });
  source.setHostScreen(true);
  try {
    const { props, update } = renderFrame({ desktopSettings: { remote: source } });
    expect(request).not.toHaveBeenCalled();
    expect(props.outlets.settingsBody.querySelector('#remotePanel')).toBeNull();
    expect(document.getElementById('remotePairDialog')).toBeNull();
    update({ route: { area: 'settings', path: ['remote'] } });
    await waitFor(() => expect(props.outlets.settingsBody.querySelector('#remotePanel [data-fk="add"]')).not.toBeNull(), { timeout: 5000 });
    expect(request).toHaveBeenCalledWith('remoteStatus');
    update({ route: { area: 'chats', path: [] } });
    expect(props.outlets.settingsBody.querySelector('#remotePanel')).toBeNull();
    const dialog = document.querySelector<HTMLDialogElement>('#remotePairDialog')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    source.event({ type: 'remotePairing', phase: 'request', request: { id: 'request-1', name: 'Test phone', code: '234567' } });
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('.rm-dialog-code')?.textContent).toBe('234 567');
  } finally {
    source.dispose();
  }
  expect(document.getElementById('remotePairDialog')).toBeNull();
});

test('a pairing request can be shown without ever opening the remote page', async () => {
  const request = vi.fn();
  const source = createRemoteSettings({ request });
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, 'showModal');
  Object.defineProperty(prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true; },
  });
  try {
    source.setHostScreen(true);
    expect(document.getElementById('remotePairDialog')).toBeNull();
    source.event({ type: 'remotePairing', phase: 'request', request: { id: 'first', name: 'Test phone', code: '234567' } });
    await waitFor(() => expect(document.querySelector('#remotePairDialog[open] .rm-dialog-code')?.textContent).toBe('234 567'), { timeout: 5000 });
    expect(request).not.toHaveBeenCalled();
  } finally {
    source.dispose();
    if (original) Object.defineProperty(prototype, 'showModal', original);
    else Reflect.deleteProperty(prototype, 'showModal');
  }
});

test('the agent settings route attaches the requested agent and rechecks without a legacy button', async () => {
  const detach = vi.fn();
  const openAgent = vi.fn();
  const subscribe = vi.fn(() => detach);
  const agent = { id: 'codex', label: 'Codex' };
  const presentation = {
    read: () => ({ backends: [agent], auth: new Map([[agent.id, { cliPath: 'codex', installed: true }]]),
      authNote: new Map(), logoutNote: new Map(), authUrl: new Map() }),
    subscribe, openAgent, rowAgent: (backend: typeof agent) => backend,
    agentRows: {
      plan: () => ({}),
      build: () => {
        const row = document.createElement('div');
        row.innerHTML = '<div class="ar2-a"></div>';
        return row;
      },
    },
    isRemote: () => false, askConnLists: vi.fn(), connCounts: vi.fn(), checkAuthNow: vi.fn(),
    askLogout: vi.fn(), toggleAgentConn: vi.fn(), connPanel: vi.fn(), authLinks: vi.fn(), authUrlBox: vi.fn(),
    parkConnPanels: vi.fn(), restoreConnPanels: vi.fn(), restoreConnFocus: vi.fn(), closeAgentConns: vi.fn(),
    focusTargets: {},
  };
  const recheck = vi.fn().mockRejectedValueOnce(new Error('Check failed'));
  const { update } = renderFrame({ desktopSettings: { setup: { presentation, recheck } } });
  expect(subscribe).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['setup', 'codex'] } });
  const button = await screen.findByRole('button', { name: 'settings.agents.recheck' });
  expect(openAgent).toHaveBeenCalledWith('codex', document.getElementById('authSec'));
  expect(document.querySelector('#authSec [data-agent="codex"] .agent-meta')?.textContent).toBe('codex');
  fireEvent.click(button);
  expect(await screen.findByText('Check failed')).toBeDefined();
  update({ route: { area: 'chats', path: [] } });
  expect(detach).toHaveBeenCalledOnce();
});

test('API keys are read on open and their event callback stops after leaving the page', async () => {
  let notify: (event: object) => void = () => {};
  const stop = vi.fn();
  const subscribe = vi.fn(listener => { notify = listener; return stop; });
  const request = vi.fn(async (_command: string, params: { op: string }) => params.op === 'apiKeys.list'
    ? { keys: [{ id: 'key', label: 'Local provider', provider: 'custom', uses: [] }] }
    : { items: [], keyUses: {} });
  const { props, update } = renderFrame({ desktopSettings: { apiKeys: { request, subscribe } } });
  expect(request).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['apiKeys'] } });
  const region = await screen.findByRole('region', { name: 'settings.nav.apiKeys' });
  expect(await within(region).findByText('Local provider')).toBeDefined();
  expect(props.outlets.settingsBody.querySelectorAll('#apiKeysPanel')).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => notify({ type: 'secretsChanged' }));
  expect(request).toHaveBeenCalledTimes(4);
  update({ route: { area: 'chats', path: [] } });
  expect(stop).toHaveBeenCalledOnce();
  notify({ type: 'secretsChanged' });
  expect(request).toHaveBeenCalledTimes(4);
});

test('the registered list and body share the route and the list can close the narrow drawer', () => {
  const { props } = renderFrame({
    route: { area: 'pages', path: ['first'] },
    areas: [{ id: 'pages', label: 'Pages', icon: null,
      List: ({ navigate, closeList }: FrameSectionProps) => <button onClick={() => { navigate(['second']); closeList(); }}>Open second</button>,
      Body: ({ path }: FrameSectionProps) => <p>{path[0]}</p>,
    }],
  });
  expect(screen.getByRole('tabpanel').textContent).toContain('first');
  fireEvent.click(screen.getByRole('button', { name: 'Open second' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'pages', path: ['second'] });
  expect(props.onListChange).toHaveBeenCalledWith(false);
});

test('organization and billing depend on Plus and billing uses the shared external link handler', () => {
  const { props, update } = renderFrame({ route: { area: 'account', path: ['billing'] } });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  expect(within(menu).queryByRole('button', { name: 'app.frame.consumption' })).toBeNull();
  expect(within(menu).queryByRole('button', { name: 'app.frame.organization' })).toBeNull();
  update({ plus: { available: true, connected: true, email: 'test@example.invalid', operator: false } });
  expect(within(menu).getByRole('button', { name: 'app.frame.organization' })).toBeDefined();
  expect(within(menu).queryByRole('button', { name: 'app.frame.operator' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'app.frame.openBilling' }));
  expect(props.onExternal).toHaveBeenCalledWith('https://app.pleiad.dev/settings/billing');
});

test('settings keep their destinations and separate personal billing from organization billing', () => {
  const settings = [
    { id: 'general', label: 'General', group: 'application' },
    { id: 'browser', label: 'Browser', group: 'application' },
    { id: 'plus', label: 'Plus', group: 'application' },
    { id: 'organization-billing', label: 'app.frame.consumption', group: 'organization' },
    { id: 'integrations', label: 'app.frame.connections', group: 'organization' },
  ] as const;
  const plus = { available: true, connected: true, email: 'test@example.invalid', operator: true,
    settings: { organizationName: 'Production team', personalBilling: true, organizationBilling: true } };
  const route = { area: 'settings', path: ['setup'] };
  const { props, update } = renderFrame({ route, settings, plus });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  const headings = within(menu).getAllByRole('heading');
  expect(headings.map(heading => heading.textContent)).toEqual([
    'app.frame.profile', 'app.frame.account', 'Production team', 'app.frame.application', 'app.frame.management',
  ]);
  const groups = headings.map(heading => within(heading.parentElement!));
  const [, account, organization, app, operator] = groups;
  const personalBilling = account.getByRole('button', { name: 'app.frame.consumption' });
  const organizationBilling = organization.getByRole('button', { name: 'app.frame.consumption' });
  expect(account.getAllByRole('button').map(button => button.id)).toEqual(['local-accountTab', 'billingTab']);
  expect(organization.getAllByRole('button').map(button => button.id)).toEqual([
    'organizationTab', 'organization-billingTab', 'integrationsTab',
  ]);
  fireEvent.click(personalBilling);
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'account', path: ['billing'] });
  fireEvent.click(organizationBilling);
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'account', path: ['organization-billing'] });
  fireEvent.click(organization.getByRole('button', { name: 'app.frame.connections' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'account', path: ['integrations'] });
  expect(operator.getByRole('button', { name: 'app.frame.operator' })).toBeDefined();
  expect(app.getByRole('button', { name: 'settings.nav.usage' })).toBeDefined();
  expect(app.getByRole('button', { name: 'settings.nav.remote' })).toBeDefined();
  const agents = app.getByRole('button', { name: 'settings.nav.agents', pressed: true });
  expect(agents.querySelector('svg')?.getAttribute('class')).toBe('i');
  expect(agents.querySelector('svg [fill]')).toBeNull();
  expect(within(menu).getAllByRole('button').map(button => button.id)).toEqual(settingsPages.map(([, button]) => button));

  update({ route, settings: settings.slice(0, 3), plus: { ...plus, settings: {
    organizationName: '', personalBilling: true, organizationBilling: false,
  } } });
  expect(within(menu).getAllByRole('button', { name: 'app.frame.consumption' })).toHaveLength(1);
  expect(within(menu).queryByRole('button', { name: 'app.frame.connections' })).toBeNull();
});

test('the current settings body survives frame updates and unmounts when leaving the page', async () => {
  const route = { area: 'settings' as const, path: ['setup'] };
  const loadBody = vi.fn(async () => () => <input aria-label="Connection name" />);
  const { props, update } = renderFrame({
    route, settings: [{ id: 'setup', group: 'application', label: 'Agents', loadBody }],
  });
  const input = await screen.findByRole('textbox', { name: 'Connection name' });
  fireEvent.change(input, { target: { value: 'Connection status from the settings controller' } });
  update({ listOpen: false, route });
  expect(screen.getByRole('textbox', { name: 'Connection name' })).toBe(input);
  expect((input as HTMLInputElement).value).toBe('Connection status from the settings controller');
  expect(loadBody).toHaveBeenCalledOnce();
  update({ listOpen: false, route: { area: 'settings', path: ['appearance'] } });
  expect(props.outlets.settingsBody.querySelector('#setupPanel')).toBeNull();
});

test('a registered desktop setting loads by route and ignores a result after leaving', async () => {
  let finish!: (component: () => React.JSX.Element) => void;
  const loadBody = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(() => <p>Current input settings</p>);
  const { props, update } = renderFrame({
    settings: [{ id: 'input', label: 'Input', group: 'application', loadBody }],
  });
  expect(screen.getByRole('button', { name: 'Input' }).getAttribute('aria-controls')).toBe('inputPanel');
  expect(loadBody).not.toHaveBeenCalled();
  expect(props.outlets.settingsBody.querySelector('#authSec')).toBeNull();
  const input = { area: 'settings', path: ['input'] };
  update({ route: input });
  expect(loadBody).toHaveBeenCalledTimes(1);
  update({ route: { area: 'chats', path: [] } });
  await act(() => finish(() => <p>Stale input settings</p>));
  expect(screen.queryByText('Stale input settings')).toBeNull();
  update({ route: input });
  expect(await screen.findByText('Current input settings')).toBeDefined();
  expect(props.outlets.settingsBody.querySelector('#inputPanel')?.textContent).toBe('Current input settings');
});

test('a failed setting body can retry without leaving the route', async () => {
  const loadBody = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(() => <p>Registered API key list</p>);
  renderFrame({
    route: { area: 'settings', path: ['apiKeys'] },
    settings: [{ id: 'apiKeys', label: 'API keys', group: 'application', loadBody }],
  });
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'pending.retry' }));
  expect(await screen.findByText('Registered API key list')).toBeDefined();
});

function settingsHost(navigate = vi.fn()) {
  const listeners = new Set<(frame: unknown, generation: number) => void>();
  const request = vi.fn();
  const accounts = {
    claude: { get: vi.fn(), invalidate: vi.fn() },
    accounts: { get: vi.fn(), invalidate: vi.fn() },
    endpoints: { get: vi.fn(), invalidate: vi.fn() },
  };
  const transport = {
    request,
    subscribe(listener: (frame: unknown, generation: number) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const connection = createSettingsConnection({ transport, accounts, navigate });
  return {
    connection, request, navigate, accounts, listeners, transport,
    receive(frame: object, generation = 2) {
      for (const listener of listeners) listener(frame, generation);
    },
    emit(event: object, generation = 2) {
      this.receive({ kind: 'event', event }, generation);
    },
  };
}

test('settings connection operations work without a mounted page and release their event subscription', async () => {
  const host = settingsHost();
  const event = vi.fn();
  const stop = host.connection.subscribe(event);
  host.connection.openSettings('setup', ['codex']);
  expect(host.navigate).toHaveBeenCalledWith({ area: 'settings', path: ['setup', 'codex'] });
  host.connection.openSettings('plus');
  expect(host.navigate).toHaveBeenCalledWith({ area: 'account', path: ['plus'] });
  host.connection.openPreviewSettings();
  expect(host.navigate).toHaveBeenCalledWith({ area: 'settings', path: ['browser', 'confirmation'] });
  host.connection.listAgentAccounts('codex', { force: true });
  expect(host.accounts.accounts.get).toHaveBeenCalledWith('codex', { force: true });
  host.emit({ type: 'remotePairing', phase: 'request', request: { id: 'pair' } });
  expect(event).toHaveBeenCalledWith({ type: 'remotePairing', phase: 'request', request: { id: 'pair' } }, 2);
  host.emit({ type: 'auth', backend: 'codex' });
  expect(event).toHaveBeenLastCalledWith({ type: 'auth', backend: 'codex' }, 2);
  host.emit({ type: 'plusStatus' });
  expect(event).toHaveBeenLastCalledWith({ type: 'plusStatus' }, 2);
  await host.connection.operations.startPairing();
  await host.connection.operations.answerPairing('pair', true);
  await host.connection.operations.answerPairing('another', false);
  await host.connection.operations.cancelPairing();
  await host.connection.operations.revokeDevice('device');
  expect(host.request.mock.calls).toEqual([
    ['remotePairingStart'], ['remotePairingApprove', { id: 'pair' }], ['remotePairingDeny', { id: 'another' }],
    ['remotePairingCancel'], ['remoteRevoke', { id: 'device' }],
  ]);
  stop();
  host.emit({ type: 'auth' }, 3);
  expect(event).toHaveBeenCalledTimes(3);
  host.connection.dispose();
  expect(host.listeners.size).toBe(0);
});

test('startup reads verified endpoints and invalidates the account caches without a settings page', async () => {
  const host = settingsHost();
  const status = { agents: [{ id: 'codex' }], seen: true };
  const auth = new Map([['codex', { installed: true, loggedIn: false }]]);
  const capabilities = () => ({ compatEndpoints: true });
  host.request.mockResolvedValue(status);
  try {
    host.accounts.endpoints.get.mockResolvedValueOnce({ endpoints: [{ agent: 'codex', verifiedAt: 1 }] });
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: null });
    host.emit({ type: 'compatEndpointsChanged' });
    expect(host.accounts.endpoints.invalidate).toHaveBeenCalledOnce();
    host.accounts.endpoints.get.mockResolvedValueOnce({ endpoints: [] });
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: 'none' });
    host.accounts.endpoints.get.mockRejectedValueOnce(new Error('offline'));
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: null });
    host.emit({ type: 'agentAccountsChanged', backend: 'codex' });
    expect(host.accounts.accounts.invalidate).toHaveBeenCalledWith('codex');
    host.receive({ kind: 'ready' }, 3);
    expect(host.accounts.claude.invalidate).toHaveBeenCalledOnce();
    expect(host.accounts.accounts.invalidate).toHaveBeenLastCalledWith();
    expect(host.accounts.endpoints.invalidate).toHaveBeenCalledTimes(2);
  } finally { host.connection.dispose(); }
});

test('input reads changes while closed, shows rejected writes, and keeps one settings body', async () => {
  const host = settingsHost();
  const input = createInputSettings(host.connection, { prefs: {}, backends: [] });
  try {
    const { props, update } = renderFrame({ desktopSettings: { input } });
    expect(props.outlets.settingsBody.querySelector('#inputPanel')).toBeNull();
    expect(props.outlets.settingsBody.querySelector('#apiKeysPanel')).toBeNull();
    act(() => host.emit({ type: 'prefs', prefs: { composerHistoryRecall: false } }));
    update({ route: { area: 'settings', path: ['input'] } });
    const control = await screen.findByRole('switch', { name: 'settings.input.historyRecall.title' });
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(props.outlets.settingsBody.querySelectorAll('#inputPanel')).toHaveLength(1);
    let reject!: (error: Error) => void;
    host.request.mockImplementationOnce(() => new Promise((_, rejectWrite) => { reject = rejectWrite; }));
    fireEvent.click(control);
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(host.request).toHaveBeenCalledWith('setPref', { key: 'composer.historyRecall', value: true });
    await act(() => reject(Object.assign(new Error('server rejected write'), { commandRejected: true })));
    expect(control.getAttribute('aria-checked')).toBe('false');
    const panel = screen.getByRole('region', { name: 'settings.nav.input' });
    expect(within(panel).getByRole('status').textContent).toBe('settings.input.saveFailed');
  } finally {
    input.dispose();
    host.connection.dispose();
  }
  expect(host.listeners.size).toBe(0);
});

test('notification rendering keeps a newer event when a pending refresh returns', async () => {
  const host = settingsHost();
  const onPc = vi.fn();
  let reply!: (status: object) => void;
  host.request.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  const notifications = createNotificationSettings(host.connection, onPc);
  try {
    renderFrame({ route: { area: 'settings', path: ['notify'] }, desktopSettings: { notifications } });
    const on = { pc: { done: true, reply: true, failed: true }, devices: [], relayConnected: true };
    const off = { ...on, pc: { ...on.pc, done: false } };
    const [done] = await screen.findAllByRole('switch');
    await waitFor(() => expect(host.request).toHaveBeenCalledWith('notifyStatus'));
    act(() => host.emit({ type: 'notifyStatus', status: off }));
    await act(() => reply(on));
    expect(done.getAttribute('aria-checked')).toBe('false');
    expect(onPc.mock.calls).toEqual([[off.pc]]);
    host.request.mockResolvedValueOnce(on);
    fireEvent.click(done);
    await act(async () => {});
    expect(host.request).toHaveBeenCalledWith('setNotifyPc', { done: true });
    expect(done.getAttribute('aria-checked')).toBe('true');
  } finally {
    notifications.dispose();
    host.connection.dispose();
  }
});

test('usage reads the shared source only after opening the page and unsubscribes on close', async () => {
  const result = {
    label: 'Codex usage', quota: { windows: [{ label: 'Weekly window', usedPercent: 30 }] },
    local: { error: 'Local usage unavailable' },
  };
  const readUsage = vi.fn().mockResolvedValue(result);
  const request = vi.fn().mockResolvedValue({ ...result, quota: { windows: [{ label: 'Refreshed window', usedPercent: 40 }] } });
  const source = createUsageSource(request, { readUsage });
  const stop = vi.fn();
  const originalOnResult = source.onResult;
  vi.spyOn(source, 'onResult').mockImplementation(listener => {
    const unsubscribe = originalOnResult(listener);
    return () => { unsubscribe(); stop(); };
  });
  const endpoints = vi.fn().mockResolvedValue([]);
  try {
    const { props, update } = renderFrame({
      desktopSettings: { usage: { source, backends: [{ id: 'codex', label: 'Codex' }], endpoints } } });
    expect(props.outlets.settingsBody.querySelector('#usagePanel')).toBeNull();
    expect(readUsage).not.toHaveBeenCalled();
    update({ route: { area: 'settings', path: ['usage'] } });
    expect(await screen.findByText('Weekly window')).toBeDefined();
    expect(source.get('codex')).toEqual(result);
    expect(readUsage).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'settings.usage.refresh' }));
    expect(await screen.findByText('Refreshed window')).toBeDefined();
    expect(request).toHaveBeenCalledWith('invoke', { op: 'delegation.usageRefresh', args: { backend: 'codex' } });
    update({ route: { area: 'chats', path: [] } });
    expect(screen.queryByText('Refreshed window')).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
    expect(source.get('codex').quota.windows[0].label).toBe('Refreshed window');
  } finally { source.dispose(); }
});

test('the browser confirmation route focuses permissions and saves through the host', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  const origin = 'https://preview.example.invalid';
  try {
    const { props, update } = renderFrame({
      desktopSettings: { browser: { source, available: false, getAgentLabel: id => id } } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.nav.browser' }));
    expect(props.onNavigate).toHaveBeenCalledWith({ area: 'settings', path: ['browser'] });
    expect(props.outlets.settingsBody.querySelector('#browserPanel')).toBeNull();
    act(() => host.emit({ type: 'prefs', prefs: { confirmExternalLoads: true, externalSitePermissions: [{ origin, mode: 'ask' }] } }));
    expect(host.request).not.toHaveBeenCalled();
    update({ route: { area: 'settings', path: ['browser', 'confirmation'] } });
    const allowed = await screen.findByRole('heading', { name: 'settings.browser.confirm.sites' });
    expect(document.activeElement).toBe(allowed);
    expect(screen.queryByRole('switch', { name: 'settings.browser.confirm.agent' })).toBeNull();
    const group = screen.getByRole('group', { name: origin });
    host.request.mockResolvedValueOnce({ confirmExternalLoads: true, externalSitePermissions: [{ origin, mode: 'always' }] });
    const button = within(group).getByRole('button', { name: 'settings.browser.confirm.always' });
    await act(async () => { fireEvent.click(button); });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(host.request).toHaveBeenCalledWith('setPref', { key: 'externalSitePermissions', value: [{ origin, mode: 'always' }] });
  } finally { source.dispose(); host.connection.dispose(); }
  expect(host.listeners.size).toBe(0);
});

test('desktop browser settings follow Chrome events, refresh profiles on reconnect, and stop on close', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  const profiles = [{ browser: 'chrome', dir: 'Default', name: 'Work' }];
  host.request.mockImplementation(async (command: string) => {
    if (command === 'chromeStatus') return { state: 'off' };
    if (command === 'invoke') return { profiles };
  });
  try {
    const { update } = renderFrame({
      desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    act(() => source.receiveHost('available'));
    expect(host.request).not.toHaveBeenCalled();
    update({ route: { area: 'settings', path: ['browser'] } });
    const connect = await screen.findByRole('button', { name: 'settings.browser.agentBrowser.off.connect' });
    fireEvent.click(connect);
    expect(host.request).toHaveBeenCalledWith('chromeConnect');
    act(() => host.emit({ type: 'chromeBrowser', state: 'connected', product: 'Chrome/146' }));
    expect(await screen.findByRole('button', { name: 'settings.browser.agentBrowser.connected.disconnect' })).toBeDefined();
    expect(await screen.findByText('Work')).toBeDefined();
    const requests = (command: string) => host.request.mock.calls.filter(call => call[0] === command).length;
    expect(requests('invoke')).toBe(2);
    await act(async () => source.receiveHost('available'));
    expect(requests('chromeStatus')).toBe(2);
    expect(requests('invoke')).toBe(3);
    update({ route: { area: 'chats', path: [] } });
    act(() => host.emit({ type: 'chromeBrowser', state: 'connected' }));
    expect(requests('invoke')).toBe(3);
  } finally { source.dispose(); host.connection.dispose(); }
});
