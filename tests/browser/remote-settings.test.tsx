// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { RemoteSettings } from '../../web/ui/frame/settings/RemoteSettings';
import { mountRemoteApproval } from '../../web/ui/frame/settings/RemoteApproval';
import { parsePairingPayload } from '../../core/remote/pairing.mjs';
import { qrPath } from '../../web/remote-state.mjs';
import ja from '../../web/locales/ja/ui.json';
import vectors from '../remote/vectors.json';

vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values?: Record<string, string>) => values ? `${key} ${Object.values(values).join(' ')}` : key,
  fmt: { dateTime: (value: string) => String(value), relative: (value: string) => `ago ${value}` },
}));

// 読めない QR の文言は core 側の試験（remote-pairing-payloads）が見る。ここは読めた結果だけ使う
vi.mock('../../core/i18n.mjs', () => ({ t: (key: string) => key }));

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); document.body.replaceChildren(); });

const t = (key: string, values?: Record<string, string | number>) => values ? `${key} ${Object.values(values).join(' ')}` : key;

const base = {
  enabled: true, configured: true, relayUrl: 'https://relay.example.test', hasEnrollSecret: true, hostName: 'Test PC',
  connection: { state: 'connected' }, pairing: { requests: [] }, plus: { connect: false }, revoked: [],
  devices: [{ id: 'd1', name: 'Test phone', platform: 'android', via: 'own', connected: true }],
};

function open(status: object = base, hostScreen = true, extra: { plusStatus?: object; open?: (page: string) => void; request?: (command: string, args?: any) => unknown } = {}) {
  const request = vi.fn(async (command: string, args?: unknown) => {
    const own = await extra.request?.(command, args);
    if (own !== undefined) return own;
    if (command === 'remoteStatus') return status;
    if (command === 'plusStatus') return extra.plusStatus ?? { available: false };
    if (command === 'setRemoteSettings') return { ...status, ...(args as object) };
    if (command === 'remoteRevoke') return { ...base, devices: [] };
    return status;
  });
  const source = createRemoteSettings({ request, open: extra.open });
  source.setHostScreen(hostScreen);
  render(<RemoteSettings source={source} t={t} />);
  return { request, source };
}

test('removing a lost PC confirms its chat and thread count and keeps rows if Plus refuses', async () => {
  const host = { hostId: 'lost', name: 'Notebook', state: 'unpaired', via: 'plus', plusOnline: false };
  const catalog = async () => ({ ok: true, hosts: [host], plus: { uid: 'owner', status: 'plus', hosts: [{ ...host, online: false }] } });
  const remove = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  vi.stubGlobal('pleiadDesktop', { hosts: { init: catalog, list: catalog, onChange: vi.fn(), onCode: vi.fn(), remove } });
  let count: number | null = null;
  const forgetHost = vi.fn();
  const source = createRemoteSettings({
    request: async (key: string) => key === 'plusStatus' ? { signedIn: true, uid: 'owner' } : base,
    otherRows: () => ({ countHost: () => count, forgetHost }),
  } as unknown as Parameters<typeof createRemoteSettings>[0]);
  source.setHostScreen(true);
  render(<RemoteSettings source={source} t={(key, values) => {
    if (key === 'settings.remote.hosts.detachTitle') return ja.settings.remote.hosts.detachTitle.replace('{{host}}', String(values?.host));
    if (key === 'settings.remote.hosts.detachBody') return ja.settings.remote.hosts.detachBody.replace('{{host}}', String(values?.host)).replace('{{count}}', String(values?.count));
    return t(key);
  }} />);
  fireEvent.click(await screen.findByLabelText('settings.remote.hosts.detachTitle Notebook'));
  expect(screen.getByText('Notebook を外す')).toBeDefined();
  expect(screen.getByText('settings.remote.hosts.detachUnknown')).toBeDefined();
  const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByText('settings.remote.relays.detach'));
  count = 0;
  confirm();
  await screen.findByText('settings.remote.hosts.detachEmpty');
  count = 12;
  confirm();
  await screen.findByText(/12 件も/);
  expect(screen.getByText('Notebook で始めたチャットとスレッド 12 件も、一覧から消えます。')).toBeDefined();
  expect(remove).not.toHaveBeenCalled();
  confirm();
  await screen.findByText('settings.remote.failed');
  expect(remove).toHaveBeenCalledWith('lost', 'plus', 'owner');
  expect(forgetHost).not.toHaveBeenCalled();
  confirm();
  await waitFor(() => expect(forgetHost).toHaveBeenCalledWith('lost'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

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

const plusOn = {
  available: true, signedIn: true, uid: 'u1', account: { status: 'plus', email: 'ao@example.test' },
  host: { state: 'registered', hostId: 'hostzzzzzzzzzzzzzzzgvkomka' }, urls: { account: 'https://account.example.test' },
};
const plusBase = {
  ...base, relayUrl: null, hasEnrollSecret: false, configured: false, plus: { connect: true, link: { state: 'connected' } },
  devices: [{ id: 'p1', name: 'Plus phone', platform: 'ios', via: 'plus', connected: true }],
};

test('devices left on a relay that was removed stay in their own group and can be revoked', async () => {
  const status = { ...base, relayUrl: null, hasEnrollSecret: false, configured: false, plus: { connect: false },
    devices: [{ id: 'o1', name: 'Old phone', platform: 'android', via: 'own' }, { id: 'p1', name: 'Plus phone', platform: 'ios', via: 'plus' }] };
  const { request } = open(status, true, { plusStatus: plusOn });
  const group = (await screen.findByText('settings.remote.relays.orphanTitle')).closest('[data-orphans]') as HTMLElement;
  expect(within(group).getByText('Old phone')).toBeDefined();
  expect(within(group).getByText('Plus phone')).toBeDefined();
  // 使えない理由は行に、ここに残る訳は見出しの「？」に出す
  expect(within(group).getAllByText('settings.remote.relays.orphanState').length).toBe(2);
  expect(group.querySelector('.help-tip')!.getAttribute('data-tip') ?? group.textContent).toContain('settings.remote.relays.orphanHint');
  expect(screen.queryByText('settings.remote.relays.empty')).not.toBeNull();
  fireEvent.click(within(within(group).getByText('Old phone').closest('.setting-row') as HTMLElement).getByRole('button', { name: 'settings.remote.relays.detach' }));
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.relays.removeDeviceTitle' });
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.remote.relays.detach' })); });
  expect(request).toHaveBeenCalledWith('remoteRevoke', { id: 'o1' });
});

test('a device opens its details: method, relay, who approved it, when it was added and last seen', async () => {
  const status = { ...base, devices: [
    { id: 'd1', name: 'Test phone', platform: 'android', via: 'own', connected: true, approvedBy: 'd0', approvedByName: 'Tablet', createdAt: '2026-01-02T03:04:05Z', lastSeenAt: '2026-02-03T00:00:00Z' },
    { id: 'd9', name: 'Other', platform: 'android', via: 'own', approvedBy: 'host' },
  ] };
  open(status);
  const row = (await screen.findByText('Test phone')).closest('.setting-row') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'Test phone' }));
  const list = row.parentElement!.querySelector('dl.hs-detail') as HTMLElement;
  expect(row.isConnected).toBe(true); // 押しても行は作り直されない（焦点が残る）
  expect(list.textContent).toContain('settings.remote.detail.method');
  expect(list.textContent).toContain('settings.remote.groups.own');
  expect(list.textContent).toContain('relay.example.test');
  expect(list.textContent).toContain('Tablet');
  expect(list.textContent).toContain('2026-01-02T03:04:05Z');
  expect(list.textContent).toContain('ago 2026-02-03T00:00:00Z');
  // 開くのは 1 つだけ。もう一度押すと閉じる
  const other = screen.getByText('Other').closest('.setting-row') as HTMLElement;
  fireEvent.click(within(other).getByRole('button', { name: 'Other' }));
  expect(document.querySelectorAll('dl.hs-detail').length).toBe(1);
  expect(document.querySelector('dl.hs-detail')!.textContent).toContain('settings.remote.detail.thisPc');
  fireEvent.click(within(other).getByRole('button', { name: 'Other' }));
  expect(document.querySelectorAll('dl.hs-detail').length).toBe(0);
});

test('a revoked device shows who approved and who revoked it', async () => {
  open({ ...base, revoked: [{ key: 'k1', name: 'Gone phone', platform: 'ios', via: 'own', revokedAt: '2026-03-04T00:00:00Z', approvedBy: 'host', by: 'd1', byName: 'Test phone' }] });
  // はじめは閉じていて、名前（件数つき）を押すと開く
  const toggle = await screen.findByRole('button', { name: 'settings.remote.groups.revoked 1' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Gone phone')).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const row = screen.getByText('Gone phone').closest('.setting-row') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'Gone phone' }));
  const text = (row.parentElement!.querySelector('dl.hs-detail') as HTMLElement).textContent!;
  expect(text).toContain('settings.remote.detail.approvedBy');
  expect(text).toContain('settings.remote.detail.thisPc');
  expect(text).toContain('settings.remote.detail.revokedAt');
  expect(text).toContain('settings.remote.detail.revokedBy');
  expect(text).toContain('Test phone');
});

test('the Plus row opens the Plus settings when this PC was taken, and the sign-in button when signed out', async () => {
  const openPage = vi.fn();
  const taken = { ...plusBase, plus: { connect: true, host: { state: 'taken' } } };
  open(taken, true, { plusStatus: plusOn, open: openPage });
  const link = await screen.findByRole('button', { name: 'settings.remote.relays.openPlusSettings' });
  fireEvent.click(link);
  expect(openPage).toHaveBeenCalledWith('profile');
  cleanup();
  open(plusBase, true, { plusStatus: { ...plusOn, signedIn: false } });
  expect(await screen.findByRole('button', { name: 'settings.remote.plus.loginButton' })).toBeDefined();
});

test('the Plus row for a free account links to the plans, and the manage-account link shows only in the mobile shell', async () => {
  open(plusBase, true, { plusStatus: { ...plusOn, account: { status: 'free', email: 'ao@example.test' } } });
  expect(await screen.findByRole('button', { name: 'settings.plus.getPlus' })).toBeDefined();
  expect(screen.queryByRole('button', { name: 'settings.remote.relays.manageAccount' })).toBeNull();
});

test('a relay set by an environment variable has no remove button and says why', async () => {
  open({ ...base, relayUrlFromEnv: true, enrollSecretFromEnv: true });
  await screen.findByText('Test phone');
  const group = document.querySelector('[data-relay="own"]') as HTMLElement;
  const device = screen.getByText('Test phone').closest('.setting-row') as HTMLElement;
  expect(within(device).getByRole('button', { name: 'settings.remote.relays.detach' })).toBeDefined();
  const relayRow = group.querySelector('.hs-relay') as HTMLElement;
  expect(within(relayRow).queryByRole('button', { name: 'settings.remote.relays.detach' })).toBeNull();
  expect(within(group).getByText(/settings\.remote\.relays\.removeRelayEnv/)).toBeDefined();
});

test('removing a relay says that the devices stay and then clears the relay without revoking anyone', async () => {
  const { request } = open();
  const relayRow = (await screen.findByText('relay.example.test')).closest('.hs-relay') as HTMLElement;
  fireEvent.click(within(relayRow).getByRole('button', { name: 'settings.remote.relays.detach' }));
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.relays.removeRelayTitle' });
  expect(within(dialog).getByText(/settings\.remote\.relays\.removeRelaySecret relay\.example\.test/)).toBeDefined();
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'settings.remote.relays.detach' })); });
  expect(request).not.toHaveBeenCalledWith('remoteRevoke', expect.anything());
  expect(request).toHaveBeenCalledWith('setRemoteSettings', expect.objectContaining({ relayUrl: '' }));
});

/** 中継先の行の「外す」を押して、確認の窓の文を返す */
async function removeRelayMessage(which: 'plus' | 'own') {
  const relayRow = await waitFor(() => {
    const found = document.querySelector(`[data-relay="${which}"] .hs-relay`) as HTMLElement | null;
    expect(found).not.toBeNull();
    return found!;
  });
  fireEvent.click(within(relayRow).getByRole('button', { name: 'settings.remote.relays.detach' }));
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.relays.removeRelayTitle' });
  return dialog.textContent ?? '';
}

test('detaching Pleiad Plus does not say that the enrollment secret is deleted', async () => {
  open({ ...plusBase, hasEnrollSecret: true }, true, { plusStatus: plusOn });
  expect(await removeRelayMessage('plus')).toMatch(/settings\.remote\.relays\.removeRelay settings\.remote\.groups\.plus/);
});

test.each([
  ['comes from an environment variable', { enrollSecretFromEnv: true }],
  ['is not saved', { hasEnrollSecret: false }],
])('removing the own relay does not say that the secret is deleted when it %s', async (_name, secret) => {
  open({ ...base, ...secret });
  expect(await removeRelayMessage('own')).toMatch(/settings\.remote\.relays\.removeRelay relay\.example\.test/);
});

test('the Plus login row does not depend on the host screen being editable', async () => {
  open(plusBase, true, { plusStatus: { ...plusOn, signedIn: false } });
  expect(await screen.findByText('settings.remote.groups.plus')).toBeDefined();
  expect(screen.getByRole('button', { name: 'settings.remote.plus.loginButton' })).toHaveProperty('disabled', false);
});

test('the workspace list for this PC loads on demand, saves one switch and ignores a stale account', async () => {
  const rows = [
    { id: 'personal', name: 'me', kind: 'personal', enabled: true, reason: null },
    { id: 't1', name: 'Team A', kind: 'team', enabled: false, reason: null },
    { id: 't2', name: 'Team B', kind: 'team', enabled: false, reason: 'pc_not_allowed' },
  ];
  const calls: unknown[] = [];
  const { request } = open(plusBase, true, {
    plusStatus: plusOn,
    request: (command, args) => {
      if (command !== 'remotePcWorkspaces') return undefined;
      calls.push(args);
      return { workspaces: args.tenantId ? rows.map(w => w.id === args.tenantId ? { ...w, enabled: args.enabled } : w) : rows };
    },
  });
  const toggle = await screen.findByRole('button', { name: /settings\.remote\.workspaces\.button/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(request).not.toHaveBeenCalledWith('remotePcWorkspaces', expect.anything());
  await act(async () => { fireEvent.click(toggle); });
  const group = await screen.findByRole('group', { name: 'settings.remote.workspaces.title' });
  await waitFor(() => expect(within(group).getAllByRole('switch').map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']));
  expect(within(group).getByText('settings.remote.workspaces.personal')).toBeDefined();
  expect(within(group).getByText('settings.remote.workspaces.pcNotAllowed')).toBeDefined();
  const teamB = within(group).getByRole('switch', { name: 'Team B' }) as HTMLButtonElement;
  expect([teamB.dataset.workspace, teamB.disabled]).toEqual(['t2', true]);
  await act(async () => { fireEvent.click(group.querySelector('[data-workspace="t1"]')!); });
  // B1(a): 組織への共有を ON にするときは、組織の仕事専用の PC であることを確認してから送る
  expect(calls).not.toContainEqual({ pcHostId: 'hostzzzzzzzzzzzzzzzgvkomka', tenantId: 't1', enabled: true });
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.workspaces.shareConfirmTitle' });
  expect(within(dialog).getByText(/settings\.remote\.workspaces\.shareConfirmBody Team A/)).toBeDefined();
  fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.close' }));
  expect(screen.queryByRole('dialog', { name: 'settings.remote.workspaces.shareConfirmTitle' })).toBeNull();
  expect(calls).not.toContainEqual({ pcHostId: 'hostzzzzzzzzzzzzzzzgvkomka', tenantId: 't1', enabled: true });
  await act(async () => { fireEvent.click(group.querySelector('[data-workspace="t1"]')!); });
  const dialog2 = await screen.findByRole('dialog', { name: 'settings.remote.workspaces.shareConfirmTitle' });
  await act(async () => { fireEvent.click(within(dialog2).getByRole('button', { name: 'settings.remote.workspaces.shareConfirmAction' })); });
  expect(calls).toContainEqual({ pcHostId: 'hostzzzzzzzzzzzzzzzgvkomka', tenantId: 't1', enabled: true });
  // OFF にするときは確認ダイアログを出さずにすぐ送る
  await act(async () => { fireEvent.click(group.querySelector('[data-workspace="t1"]')!); });
  expect(screen.queryByRole('dialog', { name: 'settings.remote.workspaces.shareConfirmTitle' })).toBeNull();
  expect(calls).toContainEqual({ pcHostId: 'hostzzzzzzzzzzzzzzzgvkomka', tenantId: 't1', enabled: false });
});

test('adding a device on the own relay draws the pairing QR from the payload the server gave, the same one the apps read', async () => {
  const sample = (vectors.pleiad.pairing.payloads as { name: string; input: string; ok?: { hostId: string; relayUrl: string } }[]).find(v => v.ok && v.name === '正しい QR')!;
  const { request } = open(base, true, {
    request: command => command === 'remotePairingStart' ? { payload: sample.input, expiresAt: new Date(Date.now() + 120_000).toISOString() } : undefined,
  });
  await screen.findByText('Test phone');
  const relayRow = document.querySelector('[data-relay="own"] .hs-relay') as HTMLElement;
  fireEvent.click(within(relayRow).getByRole('button', { name: 'settings.remote.addDevice' }));
  const dialog = await screen.findByRole('dialog', { name: 'settings.remote.addDevice' });
  const code = await within(dialog).findByText(sample.input);
  expect(request).toHaveBeenCalledWith('remotePairingStart');
  const shown = code.textContent!;
  // 画面に出る文字列を、アプリが読むのと同じ読み方で読めて、QR の絵はその文字列から描かれている
  const parsed = parsePairingPayload(shown);
  expect(parsed.hostId).toBe(sample.ok!.hostId);
  expect(parsed.relayUrl).toBe(sample.ok!.relayUrl);
  const qr = within(dialog).getByRole('img', { name: 'settings.remote.pair.qrLabel' });
  expect(qr.querySelector('path.rm-qr-fg')!.getAttribute('d')).toBe(qrPath(shown).d);
  expect(qr.getAttribute('viewBox')).toBe(`0 0 ${qrPath(shown).size} ${qrPath(shown).size}`);
});

test('the other-PC list is not offered without the desktop bridge', async () => {
  const { source } = open();
  await screen.findByText('relay.example.test');
  expect(source.hasOtherPcs).toBe(false);
  expect(document.getElementById('hs-other-pcs')).toBeNull();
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
