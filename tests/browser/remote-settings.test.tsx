// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { RemoteSettings } from '../../web/ui/frame/settings/RemoteSettings';
import { mountRemoteApproval } from '../../web/ui/frame/settings/RemoteApproval';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(' ')}` : key,
  fmt: { dateTime: (value: string) => String(value) },
}));

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(() => { cleanup(); document.body.replaceChildren(); });

const t = (key: string, values?: Record<string, string | number>) => values ? `${key} ${Object.values(values).join(' ')}` : key;

const base = {
  enabled: true, configured: true, relayUrl: 'https://relay.example.test', hasEnrollSecret: true, hostName: 'Test PC',
  connection: { state: 'connected' }, pairing: { requests: [] }, plus: { connect: false }, revoked: [],
  devices: [{ id: 'd1', name: 'Test phone', platform: 'android', via: 'own', connected: true }],
};

function open(status: object = base, hostScreen = true) {
  const request = vi.fn(async (command: string, args?: unknown) => {
    if (command === 'remoteStatus') return status;
    if (command === 'plusStatus') return { available: false };
    if (command === 'setRemoteSettings') return { ...status, ...(args as object) };
    if (command === 'remoteRevoke') return { ...base, devices: [] };
    return status;
  });
  const source = createRemoteSettings({ request });
  source.setHostScreen(hostScreen);
  render(<RemoteSettings source={source} t={t} />);
  return { request, source };
}

test('the relay list shows the own relay with its devices and an add button', async () => {
  const { request } = open();
  expect(await screen.findByText('relay.example.test')).toBeDefined();
  expect(request).toHaveBeenCalledWith('remoteStatus');
  expect(screen.getByText('Test phone')).toBeDefined();
  expect(screen.getByText('settings.remote.relays.online')).toBeDefined();
  expect(screen.getByRole('button', { name: 'settings.remote.relays.add' })).toBeDefined();
  expect(screen.getByRole('switch', { name: 'settings.remote.allow' }).getAttribute('aria-checked')).toBe('true');
});

test('a device on a phone screen has no host-only controls', async () => {
  open(base, false);
  await screen.findByText('relay.example.test');
  expect(screen.queryByRole('button', { name: 'settings.remote.relays.add' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'settings.remote.addDevice' })).toBeNull();
  expect(screen.getByRole('switch', { name: 'settings.remote.allow' })).toHaveProperty('disabled', true);
});

test('removing a device asks first, names the device and then revokes it', async () => {
  const { request } = open();
  await screen.findByText('Test phone');
  const row = screen.getByText('Test phone').closest('.setting-row') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'settings.remote.relays.detach' }));
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.relays.removeDeviceTitle' });
  expect(within(dialog).getByText(/settings\.remote\.relays\.removeDevice Test phone/)).toBeDefined();
  expect(within(dialog).queryByRole('button', { name: /キャンセル|やめる/ })).toBeNull();
  expect(request).not.toHaveBeenCalledWith('remoteRevoke', expect.anything());
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.remote.relays.detach' })); });
  expect(request).toHaveBeenCalledWith('remoteRevoke', { id: 'd1' });
});

test('the add popup lists Pleiad Plus and the own relay and saves a new own relay', async () => {
  const { request } = open({ ...base, configured: false, relayUrl: null, hasEnrollSecret: false, devices: [] });
  expect(await screen.findByText('settings.remote.relays.empty')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'settings.remote.relays.add' }));
  const popup = await screen.findByRole('dialog', { name: 'settings.remote.relays.addTitle' });
  expect(within(popup).getByText('settings.remote.relays.ownHint')).toBeDefined();
  fireEvent.click(within(popup).getByRole('button', { name: 'settings.remote.relays.addAction' }));
  const form = await screen.findByRole('dialog', { name: 'settings.remote.groups.own' });
  const confirm = within(form).getByRole('button', { name: 'settings.remote.relays.addAction' });
  expect(confirm).toHaveProperty('disabled', true);
  fireEvent.change(form.querySelector('input[name="relayUrl"]')!, { target: { value: 'https://relay.example.test' } });
  fireEvent.change(form.querySelector('input[name="enrollSecret"]')!, { target: { value: 'made-up-secret' } });
  await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
  await act(async () => { fireEvent.click(confirm); });
  expect(request).toHaveBeenCalledWith('setRemoteSettings', expect.objectContaining({
    relayUrl: 'https://relay.example.test', enrollSecret: 'made-up-secret', enabled: true }));
});

test('with connections off the relay block is inert and says why', async () => {
  open({ ...base, enabled: false });
  const note = await screen.findByText('settings.remote.relays.gated');
  expect(note).toBeDefined();
  const block = screen.getByText('settings.remote.relays.title').closest('.hs-sub') as HTMLElement;
  expect(block.hasAttribute('inert')).toBe(true);
});

test('a pairing request shows one approval dialog on the host screen and answers it', async () => {
  const request = vi.fn(async (command: string) => command === 'remotePairingApprove' ? { id: 'd2' } : null);
  const source = createRemoteSettings({ request });
  let unmount = () => {};
  act(() => { unmount = mountRemoteApproval(createRoot(document.body.appendChild(document.createElement('div'))), source); });
  source.setHostScreen(true);
  source.event({ type: 'remoteStatus', status: { ...base, pairing: { requests: [] } } });
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => { source.event({ type: 'remotePairing', phase: 'request', request: { id: 'r1', name: 'New phone', code: '234567' } }); });
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('234 567')).toBeDefined();
  expect(within(dialog).getByText(/settings\.remote\.approve\.title New phone/)).toBeDefined();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.remote.approve.approve' })); });
  expect(request).toHaveBeenCalledWith('remotePairingApprove', { id: 'r1' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  unmount();
});
