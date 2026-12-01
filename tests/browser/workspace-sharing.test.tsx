// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Page } from '../../web/ui/workspace-pages/model';
import { ShareDialog } from '../../web/ui/workspace-pages/sharing/ShareDialog';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

const label = (name: string) => `workspacePages.sharing.${name}`;
const page: Page = { id: 'p1', parentId: null, position: 0, title: 'Spec', kind: 'page', inline: false, generation: 1, revision: 0, createdAt: '', updatedAt: '' };

beforeEach(() => {
  // jsdom has no modal dialog; the shared Dialog only needs it to open and close
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
});
afterEach(cleanup);

/** What Plus answers to the pageSharing actions this dialog sends (the same shapes core/plus/workspace-operations.mjs hands back). */
function plus(options: { failGrant?: number; grants?: object[]; guests?: object[] } = {}) {
  const publications: object[] = [];
  const request = vi.fn(async (operation: string, input: { action: string }) => {
    if (operation !== 'pageSharing') throw new Error(`unexpected ${operation}`);
    switch (input.action) {
      case 'settings': return { policy: { webPublishing: true, guestInvites: true }, publications, guests: options.guests ?? [] };
      case 'grants': return { restricted: false, grants: options.grants ?? [] };
      case 'policy': return { webPublishing: true, guestInvites: true };
      case 'grant':
        if (options.failGrant) throw Object.assign(new Error('refused'), { status: options.failGrant });
        return {};
      case 'publish':
        publications.push({ publication_id: 'pub1', view_id: null, expires_at: null, include_children: false, indexable: false });
        return { publication_id: 'pub1', url: 'https://example.invalid/p/abc' };
      default: throw new Error(`unexpected action ${input.action}`);
    }
  });
  const workspaces = { getState: () => ({ items: [{ id: 'w1', role: 'owner' }], current: 'w1' }) };
  const client = { request, workspaces } as unknown as WorkspaceClient;
  const sent = (action: string) => request.mock.calls.map(([, input]) => input as { action: string; body?: unknown })
    .filter(input => input.action === action);
  return { client, sent };
}

test('shows the permission, guest, public link and policy sections of the page with the shared controls', async () => {
  const { client } = plus();
  render(<ShareDialog page={page} client={client} onClose={() => {}} />);
  await screen.findByText(label('permissions'));
  for (const section of ['guests', 'public', 'policy']) expect(screen.getByText(label(section))).toBeTruthy();
  expect(screen.getByRole('dialog', { name: label('title'), hidden: true })).toBeTruthy();
  // the choices are the shared Select (its list drawn like the combo) and real checkboxes, not look-alikes
  const subject = screen.getByLabelText(label('subject'));
  expect(subject.tagName).toBe('SELECT');
  expect(subject.classList.contains('ui-select')).toBe(true);
  expect(screen.getByRole('button', { name: 'dialog.close', hidden: true })).toBeTruthy();
  expect((screen.getByLabelText(label('restricted')) as HTMLInputElement).type).toBe('checkbox');
});

test('saves the access of a person by their user ID, and publishes a link whose address stays on screen', async () => {
  const { client, sent } = plus();
  render(<ShareDialog page={page} client={client} onClose={() => {}} />);
  await screen.findByText(label('permissions'));

  fireEvent.change(screen.getByLabelText(label('subject')), { target: { value: 'uid' } });
  fireEvent.change(screen.getByLabelText(label('uid')), { target: { value: ' u-9 ' } });
  fireEvent.change(screen.getAllByLabelText(label('access'))[0], { target: { value: 'edit' } });
  fireEvent.click(screen.getAllByRole('button', { name: label('saveAccess'), hidden: true })[0]);
  await waitFor(() => expect(sent('grant')).toHaveLength(1));
  expect(sent('grant')[0].body).toEqual({ kind: 'uid', principal: 'u-9', access: 'edit' });

  fireEvent.click(await screen.findByRole('button', { name: label('publish'), hidden: true }));
  await waitFor(() => expect(sent('publish')).toHaveLength(1));
  expect(sent('publish')[0].body).toEqual({ viewId: null, includeChildren: false, indexable: false, expiresIn: null });
  expect(await screen.findByDisplayValue('https://example.invalid/p/abc')).toBeTruthy();
});

test('lists the people with access by their name, and never by the user ID', async () => {
  const uid = '0b9d6f4c-1111-4222-8333-444455556666';
  const { client } = plus({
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
  const { container } = render(<ShareDialog page={page} client={client} onClose={() => {}} />);
  await screen.findByText(label('permissions'));
  expect(screen.getByText(`Hanako Sato · ${label('comment')}`)).toBeTruthy();
  expect(screen.getByText(`${label('formerUser')} · ${label('read')}`)).toBeTruthy();
  expect(screen.getByText(`${label('member')} · ${label('read')}`)).toBeTruthy();
  expect(screen.getByText('Guest Ito')).toBeTruthy();
  expect(screen.getAllByText(label('formerUser'))).toHaveLength(1);
  for (const raw of [uid, 'gone-uid', 'guest-uid', 'left-uid']) expect(container.ownerDocument.body.textContent).not.toContain(raw);
});

test('names the refusal when Plus does not let the person change the sharing', async () => {
  const { client } = plus({ failGrant: 403 });
  render(<ShareDialog page={page} client={client} onClose={() => {}} />);
  await screen.findByText(label('permissions'));
  fireEvent.click(screen.getAllByRole('button', { name: label('saveAccess'), hidden: true })[0]);
  const alert = await screen.findByRole('alert', { hidden: true });
  expect(alert.textContent).toBe(label('forbidden'));
});
