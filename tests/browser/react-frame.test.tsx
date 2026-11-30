// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets, type FrameSectionProps } from '../../web/ui/frame/AppFrame';
import { createInputSettings, createNotificationSettings } from '../../web/ui/data/desktop-settings.mjs';
import { createSettingsConnection } from '../../web/ui/data/settings-connection.mjs';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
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
  expect(within(menu).queryByRole('button', { name: 'app.frame.billing' })).toBeNull();
  expect(within(menu).queryByRole('button', { name: 'app.frame.organization' })).toBeNull();
  update({ plus: { available: true, connected: true, email: 'test@example.invalid', operator: false } });
  expect(within(menu).getByRole('button', { name: 'app.frame.organization' })).toBeDefined();
  expect(within(menu).queryByRole('button', { name: 'app.frame.operator' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'app.frame.openBilling' }));
  expect(props.onExternal).toHaveBeenCalledWith('https://app.pleiad.dev/settings/billing');
});

test('existing settings keep their controller state when the frame changes', () => {
  const { props, update } = renderFrame({ legacyNativeTabs: true, route: { area: 'settings', path: ['setup'] } });
  const settings = props.outlets.settingsBody.querySelector('#setupPanel')!;
  const auth = settings.querySelector('#authSec')!;
  auth.textContent = 'Connection status from the settings controller';
  update({ listOpen: false, route: { area: 'settings', path: ['appearance'] } });
  expect(props.outlets.settingsBody.querySelector('#setupPanel')).toBe(settings);
  expect(auth.textContent).toBe('Connection status from the settings controller');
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
    connection, request, navigate, accounts, listeners,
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
    const { props, update } = renderFrame({ legacyNativeTabs: true, desktopSettings: { input } });
    expect(props.outlets.settingsBody.querySelector('#inputPanel')).toBeNull();
    expect(props.outlets.settingsBody.querySelector('#apiKeysPanel')).not.toBeNull();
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
    expect(host.request).toHaveBeenCalledWith('notifyStatus');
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
