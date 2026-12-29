// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets } from '../../web/ui/frame/AppFrame';
import { createDeviceSettings } from '../../web/ui/data/device-settings.mjs';
import { createUpdateSettings } from '../../web/ui/data/update-settings.mjs';
import { createSettingsConnection } from '../../web/ui/data/settings-connection.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function frame(desktopSettings: AppFrameProps['desktopSettings']) {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const props: AppFrameProps = {
    outlets, route: { area: 'chats', path: [] }, areas: [], settings: [], desktopSettings,
    plus: { available: true, connected: false, email: '', operator: false }, listOpen: true, narrow: false,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(),
  };
  const view = render(<AppFrame {...props} />);
  return (page?: string) => view.rerender(<AppFrame {...props} route={page ? { area: 'settings', path: page.split('/') } : props.route} />);
}

test('device settings read on entry and preserve resident, appearance, computer and voice operations', async () => {
  const listeners = new Set<(frame: unknown, generation: number) => void>();
  const emit = (event: unknown) => act(() => listeners.forEach(listener => listener({ kind: 'event', event }, 1)));
  const resident = { available: true, keepRunning: true, sleep: 'off' };
  const request = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'remoteStatus') return { resident };
    if (name === 'setRemoteResident') return { resident: { ...resident, ...args } };
    if (name === 'setPref' && args.key === 'computerUse') return { computerUse: args.value };
    if (name === 'invoke' && args.op === 'voice.status') return {
      settings: normalizeVoiceSettings({}), today: { callSeconds: 0 },
    };
    if (name === 'invoke' && args.op === 'apiKeys.list') return { keys: [] };
    return {};
  });
  const transport = { request, subscribe(listener: (frame: unknown, generation: number) => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } };
  const invalidate = () => {};
  const connection = createSettingsConnection({ ownHostId: () => 'a'.repeat(26), hostConnections: { hostConnection: () => transport }, transport, navigate: vi.fn(),
    accounts: { claude: { invalidate }, accounts: { invalidate }, endpoints: { invalidate } } as Parameters<typeof createSettingsConnection>[0]['accounts'],
  });
  const applyTheme = vi.fn();
  const setLogin = vi.fn(async enabled => ({ supported: true, enabled }));
  const device = createDeviceSettings({ transport: { request: connection.requestFor('voice'), subscribe: connection.subscribeFrames }, connection, initialLocale: { setting: 'auto', lang: 'ja' }, initialTheme: 'auto', applyTheme,
    loginItem: { get: async () => ({ supported: true, enabled: false }), set: setLogin },
  });
  await device.refreshResident();
  const remoteSource = createRemoteSettings({ request });
  const route = frame({ device, remote: remoteSource });
  expect(request.mock.calls.map(([name]) => name)).toEqual(['remoteStatus']);
  route('general');
  const launch = await screen.findByRole('switch', { name: 'settings.updates.resident.launchAtLogin' }, { timeout: 5000 });
  // 窓を閉じても続けるかは設定にしない（スイッチを出さない）
  expect(screen.queryByRole('switch', { name: 'settings.updates.resident.keepRunning' })).toBeNull();
  fireEvent.click(launch);
  expect(setLogin).toHaveBeenCalledWith(true);
  fireEvent.click(await screen.findByRole('button', { name: 'settings.appearance.theme.dark' }));
  expect(applyTheme).toHaveBeenCalledWith('dark');
  fireEvent.click(document.querySelector('[data-locale="en"]')!);
  expect(request).toHaveBeenCalledWith('setPref', { hostId: 'a'.repeat(26), key: 'locale', value: 'en' }, undefined);
  emit({ type: 'prefs', locale: { setting: 'en', lang: 'en' }, prefs: { computerUse: {
    alwaysAllowed: [{ id: 'exe:a.exe', kind: 'exe', name: 'A' }, { id: 'exe:b.exe', kind: 'exe', name: 'B' }],
  } } });
  route('access/computer');
  const list = await screen.findByRole('list', { name: 'settings.computer.allowedTitle' }, { timeout: 5000 });
  within(list).getAllByRole('button').forEach(button => fireEvent.click(button));
  await waitFor(() => expect(within(list).queryAllByRole('listitem')).toHaveLength(0));
  expect(await screen.findByRole('button', { name: /^apiKeys\.computer\.title:/ })).toBeDefined();
  route('voice');
  const language = await screen.findByRole('combobox', { name: 'voice.settings.models.language' });
  const voices = screen.getByRole('combobox', { name: 'voice.settings.models.voice' });
  expect(within(voices).getAllByRole('option')).toHaveLength(10);
  expect(screen.getByRole('link', { name: 'voice.settings.models.restrictions' }).getAttribute('href')).toContain('LICENSE#L174');
  const reply = await screen.findByRole('group', { name: 'apiKeys.call.title' });
  expect(within(reply).getByRole('button', { name: /^apiKeys\.choice\.label:/ })).toBeDefined();
  const choose = screen.getByRole('button', { name: 'apiKeys.call.choose' });
  const notice = choose.closest('[role="status"]')!;
  expect(notice.textContent).toContain('apiKeys.call.missing');
  expect(notice.compareDocumentPosition(language) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(choose);
  expect(document.activeElement).toBe(reply);
  fireEvent.change(language, { target: { value: 'en' } });
  expect(request).toHaveBeenCalledWith('invoke', { hostId: 'a'.repeat(26), op: 'settings.set', args: { key: 'voice', value: { language: 'en' } } }, undefined);
  route();
  remoteSource.dispose();
  device.dispose();
  connection.dispose();
  expect(listeners.size).toBe(0);
});

test('updater preserves release notes and confirms or cancels a restart from the lazy page', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '1.0.0', releases: [{ version: '1.0.0', title: 'Current release' }] }) })));
  const lock = vi.fn();
  const presentNotices = vi.fn();
  const downloaded = { phase: 'downloaded', enabled: true, version: '1.0.0', target: '2.0.0' };
  const update = vi.fn(async (name: string) => name === 'install' ? { ...downloaded, phase: 'installing' } : downloaded);
  const source = createUpdateSettings({ desktop: { update }, open: vi.fn(), hasUpdate: vi.fn(),
    lock, presentNotices, focusSettings: vi.fn(),
    rowsPrivacy: { openLink: vi.fn(), shown: vi.fn() },
  });
  const route = frame({ updates: source });
  await waitFor(() => expect(presentNotices.mock.lastCall?.[0].prompt.visible).toBe(true));
  route('about');
  const install = await screen.findByRole('button', { name: 'settings.updates.install' }, { timeout: 5000 });
  await waitFor(() => expect(presentNotices.mock.lastCall?.[0].prompt.visible).toBe(false));
  fireEvent.click(install);
  const confirm = screen.getByRole('button', { name: 'settings.updates.confirmInstall' });
  expect(document.activeElement).toBe(confirm);
  fireEvent.click(screen.getByRole('button', { name: 'settings.updates.later' }));
  expect(document.activeElement).toBe(install);
  const release = screen.getByRole('button', { name: /Current release/ });
  expect(release.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(release);
  expect(release.getAttribute('aria-expanded')).toBe('false');
  route();
  route('about');
  expect((await screen.findByRole('button', { name: /Current release/ })).getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'settings.updates.install' }));
  fireEvent.click(screen.getByRole('button', { name: 'settings.updates.confirmInstall' }));
  expect(update).toHaveBeenCalledWith('install', '2.0.0');
  await waitFor(() => expect(lock).toHaveBeenLastCalledWith(true));
  source.dispose();
}, 12000);

test('remote/Plus client keeps browser language in appearance settings when host locale is auto', () => {
  const meta = document.createElement('meta');
  meta.name = 'pleiad-plus-startup';
  document.head.appendChild(meta);
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, 'language');
  Object.defineProperty(navigator, 'language', { value: 'ja-JP', configurable: true });
  const listeners = new Set<(frame: unknown, generation: number) => void>();
  const transport = {
    request: vi.fn(async () => ({})),
    subscribe(listener: (frame: unknown, generation: number) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const invalidate = () => {};
  const connection = createSettingsConnection({ ownHostId: () => 'a'.repeat(26), hostConnections: { hostConnection: () => transport }, transport, navigate: vi.fn(),
    accounts: { claude: { invalidate }, accounts: { invalidate }, endpoints: { invalidate } } as Parameters<typeof createSettingsConnection>[0]['accounts'],
  });
  const device = createDeviceSettings({ transport: { request: connection.requestFor('voice'), subscribe: connection.subscribeFrames }, connection, initialLocale: { setting: 'auto', lang: 'ja' }, initialTheme: 'auto', applyTheme: vi.fn() });
  try {
    act(() => listeners.forEach(listener => listener({ kind: 'ready', locale: { setting: 'auto', lang: 'en', explicit: false } }, 1)));
    expect(device.appearance.getSnapshot().locale).toEqual({ setting: 'auto', lang: 'ja' });
    act(() => listeners.forEach(listener => listener({ kind: 'event', event: { type: 'prefs', prefs: {}, locale: { setting: 'en', lang: 'en', explicit: true } } }, 1)));
    expect(device.appearance.getSnapshot().locale).toEqual({ setting: 'en', lang: 'en' });
    act(() => listeners.forEach(listener => listener({ kind: 'event', event: { type: 'prefs', prefs: {}, locale: { setting: 'auto', lang: 'en', explicit: false } } }, 1)));
    expect(device.appearance.getSnapshot().locale).toEqual({ setting: 'auto', lang: 'ja' });
  } finally {
    device.dispose();
    connection.dispose();
    meta.remove();
    if (originalLanguage) Object.defineProperty(navigator, 'language', originalLanguage);
    else delete (navigator as unknown as { language?: string }).language;
  }
});
