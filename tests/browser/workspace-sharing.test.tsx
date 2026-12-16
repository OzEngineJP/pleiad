// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Page } from '../../web/ui/workspace-pages/model';
import { ShareDialog } from '../../web/ui/workspace-pages/sharing/ShareDialog';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

const label = (name: string) => `workspacePages.sharing.${name}`;
const page: Page = { id: 'p1', parentId: 'root', position: 0, title: 'Spec', kind: 'page', inline: false, access: 4, generation: 1, revision: 0, createdAt: '', updatedAt: '' };
const noop = () => {};

beforeEach(() => {
  // jsdom has no modal dialog; the shared Dialog only needs it to open and close
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
});
afterEach(cleanup);

type Options = {
  role?: string; policy?: { webPublishing: boolean; guestInvites: boolean }; grants?: object[]; guests?: object[]; publications?: object[];
  memberDefault?: object | null; restricted?: boolean; fail?: { action: string; status?: number; code?: string };
  candidates?: object; views?: { id: string; name: string }[];
};

/** What Plus answers to the pageSharing actions this dialog sends (the same shapes core/plus/workspace-operations.mjs hands back). */
function plus(options: Options = {}) {
  const policy = { ...(options.policy ?? { webPublishing: true, guestInvites: true }) };
  const publications: Record<string, unknown>[] = [...(options.publications ?? [])] as Record<string, unknown>[];
  const request = vi.fn(async (operation: string, input: { action: string; body?: Record<string, unknown> }) => {
    if (operation === 'getDatabase') return { views: options.views ?? [] };
    if (operation !== 'pageSharing') throw new Error(`unexpected ${operation}`);
    if (options.fail?.action === input.action) throw Object.assign(new Error(options.fail.code ?? 'refused'), { status: options.fail.status, code: options.fail.code });
    switch (input.action) {
      case 'settings': return { policy, publicDelivery: true, publications, guests: options.guests ?? [] };
      case 'grants': return { restricted: options.restricted ?? false, grants: options.grants ?? [],
        memberDefault: options.memberDefault === undefined ? { access: null, inherited: 1, effective: 1 } : options.memberDefault };
      case 'policy': return policy;
      case 'setPolicy': Object.assign(policy, input.body); return policy;
      case 'candidates': return options.candidates ?? { people: [{ uid: 'u-9', name: 'Hanako Sato' }], roles: [{ role: 'admin', name: 'Admin' }], invite: null };
      case 'invite': return { invite_id: 'i1', mailto: 'mailto:x', link: 'https://example.invalid/invite/1' };
      case 'publish': {
        const body = input.body as { viewId: string | null; includeChildren: boolean; indexable: boolean; expiresIn: number | null };
        const index = publications.findIndex(item => item.view_id === body.viewId);
        const next = { publication_id: 'pub-' + (body.viewId ?? 'page'), view_id: body.viewId, expires_at: body.expiresIn ? new Date(Date.now() + body.expiresIn * 1000).toISOString() : null,
          include_children: body.includeChildren, indexable: body.indexable };
        if (index >= 0) publications[index] = next; else publications.push(next);
        return { publication_id: next.publication_id, url: 'https://example.invalid/p/new' };
      }
      case 'reissue': return { publication_id: 'pub-page', url: 'https://example.invalid/p/reissued' };
      case 'stop': publications.splice(0); return {};
      default: return {};
    }
  });
  const workspaces = { getState: () => ({ items: [{ id: 'w1', role: options.role ?? 'owner' }], current: 'w1' }) };
  const client = { request, workspaces } as unknown as WorkspaceClient;
  const sent = (action: string) => request.mock.calls.map(([, input]) => input as { action: string; body?: Record<string, unknown>; id?: string })
    .filter(input => input.action === action);
  return { client, sent, request };
}

async function open(options: Options = {}, shown: Page = page, onClose: () => void = noop, openPolicy: (tenantId?: string) => void = noop) {
  const fake = plus(options);
  const view = render(<ShareDialog page={shown} client={fake.client} openPolicy={openPolicy} onClose={onClose} />);
  if ((shown.access ?? 0) >= 4) await screen.findByRole('combobox', { hidden: true });
  return { ...fake, ...view };
}
const pick = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}: `), hidden: true });
const menu = () => screen.getByRole('menu', { hidden: true });
const menuItems = () => [...menu().querySelectorAll<HTMLElement>('[role^=menuitem]')];
const choose = (name: string) => fireEvent.click(menuItems().find(item => item.textContent?.startsWith(name))!);

test('shows one list of people and roles with a search box, and no user ID field or native select', async () => {
  const { baseElement } = await open();
  expect(screen.getByRole('dialog', { name: label('title'), hidden: true })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: label('search'), hidden: true })).toBeTruthy();
  expect(screen.getByText(label('memberDefault'))).toBeTruthy();
  expect(baseElement.querySelector('select')).toBeNull();
  expect(screen.queryByLabelText(label('uid'))).toBeNull();
  // the choosing controls are the shared ones: menu buttons, switches and checkboxes
  expect(screen.getByRole('switch', { name: label('publicSwitch'), hidden: true }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'dialog.close', hidden: true })).toBeTruthy();
});

test('finds a person by what is typed, and adds them with the permission chosen first (the ID is never typed by the person)', async () => {
  const { sent } = await open();
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'hana' } });
  const found = await screen.findByRole('listbox', { hidden: true });
  expect(sent('candidates')[0].body).toEqual({ q: 'hana' });
  fireEvent.click(within(found).getByRole('option', { name: /Hanako Sato/, hidden: true }));
  // picking a candidate only starts a draft: nothing is sent until it is added
  const draft = screen.getByRole('group', { name: label('draft'), hidden: true });
  expect(within(draft).getByText('Hanako Sato')).toBeTruthy();
  expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
  expect(sent('grant')).toHaveLength(0);
  fireEvent.click(within(draft).getByRole('button', { name: `${label('access')}: ${label('read')}`, hidden: true }));
  choose(label('edit'));
  expect(sent('grant')).toHaveLength(0);
  fireEvent.click(within(draft).getByRole('button', { name: label('add'), hidden: true }));
  await waitFor(() => expect(sent('grant')).toHaveLength(1));
  expect(sent('grant')[0].body).toEqual({ kind: 'uid', principal: 'u-9', access: 'edit' });
  expect(screen.queryByRole('group', { name: label('draft'), hidden: true })).toBeNull();
});

test('a role is also a draft until it is added, and the draft can be taken back', async () => {
  const { sent } = await open();
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'adm' } });
  fireEvent.click(await screen.findByRole('option', { name: /Admin/, hidden: true }));
  expect(sent('grant')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: label('discard'), hidden: true }));
  expect(screen.queryByRole('group', { name: label('draft'), hidden: true })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'admi' } });
  fireEvent.click(await screen.findByRole('option', { name: /Admin/, hidden: true }));
  fireEvent.click(within(screen.getByRole('group', { name: label('draft'), hidden: true })).getByRole('button', { name: label('add'), hidden: true }));
  await waitFor(() => expect(sent('grant')).toHaveLength(1));
  expect(sent('grant')[0].body).toEqual({ kind: 'role', principal: 'admin', access: 'read' });
});

test('the candidate list is a combobox with a listbox: arrow keys move the active option, Enter picks it, Esc takes back the text and then the draft', async () => {
  const onClose = vi.fn();
  const { sent } = await open({ candidates: { people: [{ uid: 'u-9', name: 'Hanako Sato' }, { uid: 'u-8', name: 'Hanae Ito' }], roles: [{ role: 'admin', name: 'Admin' }], invite: null } }, page, onClose);
  const input = screen.getByRole('combobox', { hidden: true });
  expect(input.getAttribute('aria-expanded')).toBe('false');
  fireEvent.change(input, { target: { value: 'ha' } });
  const list = await screen.findByRole('listbox', { hidden: true });
  const options = within(list).getAllByRole('option', { hidden: true });
  expect(options.map(option => option.textContent)).toEqual(['Admin' + label('roleTag'), 'Hanako Sato', 'Hanae Ito']);
  expect(input.getAttribute('aria-expanded')).toBe('true');
  expect(input.getAttribute('aria-controls')).toBe(list.id);
  expect(new Set(options.map(option => option.id)).size).toBe(3);
  expect(options.every(option => option.id && option.getAttribute('aria-selected') === 'false')).toBe(true);
  // nothing is active until an arrow key is pressed, so Enter on typed text does not pick one by accident
  expect(input.getAttribute('aria-activedescendant')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(screen.queryByRole('group', { name: label('draft'), hidden: true })).toBeNull();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input.getAttribute('aria-activedescendant')).toBe(options[2].id);
  expect(options[2].getAttribute('aria-selected')).toBe('true');
  expect(options[0].getAttribute('aria-selected')).toBe('false');
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(within(screen.getByRole('group', { name: label('draft'), hidden: true })).getByText('Hanako Sato')).toBeTruthy();
  expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
  expect(input.getAttribute('aria-activedescendant')).toBeNull();
  expect(sent('grant')).toHaveLength(0);
  // Esc: the typed text goes first, then the draft, and only then the dialog itself
  fireEvent.change(input, { target: { value: 'x' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect((input as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('group', { name: label('draft'), hidden: true })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('group', { name: label('draft'), hidden: true })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('"no access" and "clear this setting" are different requests, for people and for the default of members', async () => {
  const { sent } = await open({ grants: [{ principal_kind: 'uid', principal: 'u-9', name: 'Hanako Sato', access: 2 }],
    memberDefault: { access: 3, inherited: 1, effective: 3 } });
  fireEvent.click(pick(label('memberDefault')));
  choose(label('none'));
  await waitFor(() => expect(sent('grant')).toHaveLength(1));
  expect(sent('grant')[0].body).toEqual({ kind: 'role', principal: 'member', access: 'none' });
  fireEvent.click(pick(label('memberDefault')));
  choose(label('clear'));
  await waitFor(() => expect(sent('grant')).toHaveLength(2));
  expect(sent('grant')[1].body).toEqual({ kind: 'role', principal: 'member', access: null });
  fireEvent.click(screen.getByRole('button', { name: `${label('access')}: ${label('comment')}`, hidden: true }));
  choose(label('edit'));
  await waitFor(() => expect(sent('grant')).toHaveLength(3));
  expect(sent('grant')[2].body).toEqual({ kind: 'uid', principal: 'u-9', access: 'edit' });
});

test('stops and restores the inheritance from a menu, which a database row page does not have', async () => {
  const first = await open();
  fireEvent.click(pick(label('inheritance')));
  choose(label('inheritOff'));
  await waitFor(() => expect(first.sent('inherit')).toHaveLength(1));
  expect(first.sent('inherit')[0].body).toEqual({ restricted: true });
  first.unmount();
  const { sent } = await open({ restricted: true });
  fireEvent.click(pick(label('inheritance')));
  expect(within(menu()).getByRole('menuitemradio', { name: label('inheritOff') }).getAttribute('aria-checked')).toBe('true');
  choose(label('inheritOn'));
  await waitFor(() => expect(sent('inherit')).toHaveLength(1));
  expect(sent('inherit')[0].body).toEqual({ restricted: false });
  cleanup();
  await open({}, { ...page, kind: 'row' });
  expect(screen.queryByRole('button', { name: new RegExp(`^${label('inheritance')}: `), hidden: true })).toBeNull();
});

test('lists the people by name and never by the user ID', async () => {
  const uid = '0b9d6f4c-1111-4222-8333-444455556666';
  const { baseElement } = await open({
    grants: [
      { principal_kind: 'uid', principal: uid, name: 'Hanako Sato', access: 2 },
      { principal_kind: 'uid', principal: 'gone-uid', name: null, access: 1 },
      { principal_kind: 'role', principal: 'member', access: 1 },
    ],
    guests: [
      { invite_id: 'i1', used_by: 'guest-uid', used_by_name: 'Guest Ito', expires_at: '2999-01-01T00:00:00Z', access: 'read', include_children: false },
      { invite_id: 'i2', used_by: 'left-uid', used_by_name: null, expires_at: '2999-01-01T00:00:00Z', access: 'read', include_children: false },
    ],
  });
  expect(screen.getByText('Hanako Sato')).toBeTruthy();
  expect(screen.getByText('Guest Ito')).toBeTruthy();
  expect(screen.getAllByText(label('formerUser'))).toHaveLength(2);
  for (const raw of [uid, 'gone-uid', 'guest-uid', 'left-uid']) expect(baseElement.textContent).not.toContain(raw);
  // the member role is the default row, not a person in the list
  expect(screen.getAllByText(label('memberDefault'))).toHaveLength(1);
});

test('invites an email address as a guest only after the permission and the child pages are chosen, shows the link, and changes the guest scope from the menu', async () => {
  const { sent } = await open({
    candidates: { people: [], roles: [], invite: { email: 'new@example.test', allowed: true } },
    guests: [{ invite_id: 'i1', used_by: null, expires_at: '2999-01-01T00:00:00Z', access: 'read', include_children: false }],
  });
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'new@example.test' } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(label('inviteAs')), hidden: true }));
  expect(sent('invite')).toHaveLength(0);
  const draft = screen.getByRole('group', { name: label('draft'), hidden: true });
  fireEvent.click(within(draft).getByRole('button', { name: `${label('access')}: ${label('read')}`, hidden: true }));
  choose(label('comment'));
  fireEvent.click(within(draft).getByRole('button', { name: `${label('access')}: ${label('comment')}`, hidden: true }));
  choose(label('children'));
  expect(sent('invite')).toHaveLength(0);
  fireEvent.keyDown(menu(), { key: 'Escape' });
  fireEvent.click(within(draft).getByRole('button', { name: label('invite'), hidden: true }));
  await waitFor(() => expect(sent('invite')).toHaveLength(1));
  expect(sent('invite')[0].body).toEqual({ email: 'new@example.test', access: 'comment', includeChildren: true });
  expect(await screen.findByDisplayValue('https://example.invalid/invite/1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: `${label('access')}: ${label('read')}`, hidden: true }));
  choose(label('children'));
  await waitFor(() => expect(sent('guest')).toHaveLength(1));
  expect(sent('guest')[0].body).toEqual({ access: 'read', includeChildren: true });
  expect(sent('guest')[0].id).toBe('i1');
});

test('does not offer an invitation on a database page, and says why', async () => {
  await open({ candidates: { people: [], roles: [], invite: { email: 'new@example.test', allowed: true } } }, { ...page, kind: 'database' });
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'new@example.test' } });
  expect(await screen.findByText(label('guestsNotOnDatabase'))).toBeTruthy();
});

test('publishes with a switch and shows the new address', async () => {
  const { sent } = await open();
  fireEvent.click(screen.getByRole('switch', { name: label('publicSwitch'), hidden: true }));
  await waitFor(() => expect(sent('publish')).toHaveLength(1));
  expect(sent('publish')[0].body).toEqual({ viewId: null, includeChildren: false, indexable: false, expiresIn: null });
  expect(screen.getByRole('switch', { name: label('publicSwitch'), hidden: true }).getAttribute('aria-checked')).toBe('true');
  expect(await screen.findByDisplayValue('https://example.invalid/p/new')).toBeTruthy();
});

test('reissues a link only when its settings stay as they are, and publishes again when one changes', async () => {
  const { sent } = await open({ publications: [{ publication_id: 'pub-page', view_id: null, expires_at: null, include_children: false, indexable: false }] });
  // Plus keeps only a fingerprint of the link: an address made earlier cannot be shown, only made again
  expect(screen.getByText(label('reissueHint'))).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: label('reissue'), hidden: true }));
  await waitFor(() => expect(sent('reissue')).toHaveLength(1));
  expect(sent('reissue')[0].body).toEqual({});
  expect(sent('reissue')[0].id).toBe('pub-page');
  expect(await screen.findByDisplayValue('https://example.invalid/p/reissued')).toBeTruthy();
  // a changed setting is a new publication, not a reissue (Plus refuses settings on reissue)
  fireEvent.click(screen.getByRole('checkbox', { name: label('indexable'), hidden: true }));
  fireEvent.click(screen.getByRole('checkbox', { name: label('children'), hidden: true }));
  expect(screen.queryByRole('button', { name: label('reissue'), hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: label('applyPublic'), hidden: true }));
  await waitFor(() => expect(sent('publish')).toHaveLength(1));
  expect(sent('publish')[0].body).toEqual({ viewId: null, includeChildren: true, indexable: true, expiresIn: null });
  fireEvent.click(screen.getByRole('switch', { name: label('publicSwitch'), hidden: true }));
  await waitFor(() => expect(sent('stop')).toHaveLength(1));
});

test('publishes a database by view, one switch for each view, with no child pages', async () => {
  const { sent } = await open({ views: [{ id: 'v1', name: 'Board' }, { id: 'v2', name: 'List' }] }, { ...page, kind: 'database' });
  expect(screen.queryByRole('switch', { name: label('publicSwitch'), hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'List', hidden: true }));
  await waitFor(() => expect(sent('publish')).toHaveLength(1));
  expect(sent('publish')[0].body).toEqual({ viewId: 'v2', includeChildren: false, indexable: false, expiresIn: null });
  expect(screen.getByRole('switch', { name: 'Board', hidden: true }).getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByRole('checkbox', { name: label('children'), hidden: true })).toBeNull();
});

test('when the policy forbids publishing and invitations, says why but never changes the workspace policy from this dialog: an admin gets the way to it in settings, anyone else is told to ask', async () => {
  const policy = { webPublishing: false, guestInvites: false };
  const candidates = { people: [], roles: [], invite: { email: 'new@example.test', allowed: false } };
  const openPolicy = vi.fn();
  const onClose = vi.fn();
  const first = await open({ policy, candidates }, page, onClose, openPolicy);
  expect(screen.getByText(label('publishingOff'))).toBeTruthy();
  expect(screen.queryByRole('switch', { name: label('publicSwitch'), hidden: true })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'new@example.test' } });
  expect(await screen.findByText(label('invitesOff'))).toBeTruthy();
  const links = await screen.findAllByRole('button', { name: label('openPolicy'), hidden: true });
  fireEvent.click(links[0]);
  // the policy is for the whole workspace: no switch of it appears here, nothing is changed, and the person is taken to the settings
  // (matched by role alone: a switch under any name, the policy's own included, would fail this)
  expect(screen.queryAllByRole('switch', { hidden: true })).toHaveLength(0);
  expect(first.sent('setPolicy')).toHaveLength(0);
  expect(openPolicy).toHaveBeenCalledWith('w1');
  expect(onClose).toHaveBeenCalledTimes(1);
  cleanup();
  const noOpen = vi.fn();
  await open({ policy, role: 'member', candidates }, page, noop, noOpen);
  expect(screen.getByText(label('publishingOff'))).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'new@example.test' } });
  expect(await screen.findByText(label('invitesOff'))).toBeTruthy();
  expect(screen.getAllByText(label('askAdmin')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: label('openPolicy'), hidden: true })).toBeNull();
  expect(noOpen).not.toHaveBeenCalled();
});

test('an expired publication is shown as expired with its switch off, and turning it on publishes again', async () => {
  const { sent } = await open({ publications: [{ publication_id: 'pub-page', view_id: null, expires_at: '2000-01-01T00:00:00Z', include_children: false, indexable: false }] });
  const publicSwitch = screen.getByRole('switch', { name: label('publicSwitch'), hidden: true });
  expect(publicSwitch.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(label('expired'))).toBeTruthy();
  fireEvent.click(publicSwitch);
  await waitFor(() => expect(sent('publish')).toHaveLength(1));
  expect(sent('publish')[0].body).toEqual({ viewId: null, includeChildren: false, indexable: false, expiresIn: null });
  expect(sent('stop')).toHaveLength(0);
  await waitFor(() => expect(screen.getByRole('switch', { name: label('publicSwitch'), hidden: true }).getAttribute('aria-checked')).toBe('true'));
  expect(screen.queryByText(label('expired'))).toBeNull();
});

test('shows only the reader\'s own permission when they cannot change the sharing, and asks Plus for nothing', async () => {
  const { request } = await open({}, { ...page, access: 2, viewer: { access: 'comment', role: 'member' } });
  expect(screen.getByText(label('yourAccess'))).toBeTruthy();
  expect(screen.getByText(label('comment'))).toBeTruthy();
  expect(screen.getByText(label('viewerNote'))).toBeTruthy();
  expect(screen.queryByRole('combobox', { hidden: true })).toBeNull();
  expect(screen.queryByRole('switch', { hidden: true })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

test('names the refusal when Plus does not let the person change the sharing, and the lockout apart from it', async () => {
  const forbidden = await open({ fail: { action: 'grant', status: 403 } });
  fireEvent.click(pick(label('memberDefault')));
  choose(label('read'));
  expect((await screen.findByRole('alert', { hidden: true })).textContent).toBe(label('forbidden'));
  forbidden.unmount();
  await open({ fail: { action: 'inherit', status: 409, code: 'share_lockout' } });
  fireEvent.click(pick(label('inheritance')));
  choose(label('inheritOff'));
  expect((await screen.findByRole('alert', { hidden: true })).textContent).toBe(label('lockout'));
});

test('keeps the draft with its choices when Plus refuses to add or invite, and shows the reason next to it', async () => {
  const refused = await open({ fail: { action: 'grant', status: 403 }, candidates: { people: [{ uid: 'u-9', name: 'Hanako Sato' }], roles: [], invite: null } });
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'hana' } });
  fireEvent.click(await screen.findByRole('option', { name: /Hanako Sato/, hidden: true }));
  let draft = screen.getByRole('group', { name: label('draft'), hidden: true });
  fireEvent.click(within(draft).getByRole('button', { name: `${label('access')}: ${label('read')}`, hidden: true }));
  choose(label('edit'));
  fireEvent.click(within(draft).getByRole('button', { name: label('add'), hidden: true }));
  expect((await screen.findByRole('alert', { hidden: true })).textContent).toBe(label('forbidden'));
  expect(refused.sent('grant')).toHaveLength(1);
  draft = screen.getByRole('group', { name: label('draft'), hidden: true });
  expect(within(draft).getByText('Hanako Sato')).toBeTruthy();
  expect(within(draft).getByRole('button', { name: `${label('access')}: ${label('edit')}`, hidden: true })).toBeTruthy();
  refused.unmount();
  const invited = await open({ fail: { action: 'invite', status: 403 }, candidates: { people: [], roles: [], invite: { email: 'new@example.test', allowed: true } } });
  fireEvent.change(screen.getByRole('combobox', { hidden: true }), { target: { value: 'new@example.test' } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(label('inviteAs')), hidden: true }));
  fireEvent.click(within(screen.getByRole('group', { name: label('draft'), hidden: true })).getByRole('button', { name: label('invite'), hidden: true }));
  expect((await screen.findByRole('alert', { hidden: true })).textContent).toBe(label('forbidden'));
  expect(invited.sent('invite')).toHaveLength(1);
  expect(within(screen.getByRole('group', { name: label('draft'), hidden: true })).getByText('new@example.test')).toBeTruthy();
});

test('a menu closes with Esc and gives the focus back to its button, and Esc then closes the dialog', async () => {
  const onClose = vi.fn();
  await open({}, page, onClose);
  const trigger = pick(label('memberDefault'));
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(menu(), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull());
  expect(document.activeElement).toBe(trigger);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('the arrow keys move through a menu and its items are named radios with the current one checked', async () => {
  await open({ memberDefault: { access: 3, inherited: 1, effective: 3 } });
  fireEvent.click(pick(label('memberDefault')));
  const items = menuItems();
  expect(items.map(item => item.textContent).slice(0, 5)).toEqual([label('share'), label('edit'), label('comment'), label('read'), label('none')]);
  expect(within(menu()).getByRole('menuitemradio', { name: label('edit') }).getAttribute('aria-checked')).toBe('true');
  await waitFor(() => expect(document.activeElement).toBe(items[0]));
  fireEvent.keyDown(items[0], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(items[1], { key: 'ArrowUp' });
  fireEvent.keyDown(items[0], { key: 'ArrowUp' });
  expect(document.activeElement).toBe(items.at(-1));
});

test('the copied link of a Plus page is its Plus web address, never the desktop window address or its sign-in token', async () => {
  const written: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (text: string) => { written.push(text); } } });
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:56454', pathname: '/', protocol: 'http:', search: '?token=secret-token', hash: '#pleiad/pages/database-1' });
  try {
    // the address bar still shows a database; the page shared is the row's own page
    await open({}, { ...page, id: 'row-page' });
    fireEvent.click(screen.getByRole('button', { name: label('copyLink'), hidden: true }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe('https://app.pleiad.dev/?workspace=w1#pleiad/pages/row-page');
    expect(written[0]).not.toContain('token');
    expect(written[0]).not.toContain('127.0.0.1');
  } finally {
    vi.unstubAllGlobals();
  }
});

test('a person who can only read gets the same Plus address for the link', async () => {
  const written: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (text: string) => { written.push(text); } } });
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:56454', pathname: '/', protocol: 'http:', search: '?token=secret-token', hash: '' });
  try {
    await open({}, { ...page, access: 1 });
    fireEvent.click(screen.getByRole('button', { name: label('copyLink'), hidden: true }));
    await waitFor(() => expect(written).toEqual(['https://app.pleiad.dev/?workspace=w1#pleiad/pages/p1']));
  } finally {
    vi.unstubAllGlobals();
  }
});
