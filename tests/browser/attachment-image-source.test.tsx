// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Attachment } from '../../web/ui/workspace-pages/editor/Attachments';
import { createWorkspaceClient, type WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

// The dictionaries are read from disk by the browser build; here the key stands for its text
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('png body')]).toString('base64');
const sameOriginUrl = '/session/tenants/t1/workspaces/w1/pages/p1/attachments/a1';

beforeEach(() => {
  // jsdom has no object URLs; a blob: address is what the desktop version shows
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:desktop-image'), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function clientOf({ attachmentUrls }: { attachmentUrls: boolean }) {
  const request = vi.fn(async (operation: string) => {
    if (operation === 'attachmentUrl') return { url: sameOriginUrl };
    if (operation === 'getAttachment') return { bytes: png, mediaType: 'image/png' };
    throw new Error('unexpected ' + operation);
  });
  return { request, client: { readOnly: false, request, ...(attachmentUrls && { attachmentUrls: true }) } as unknown as WorkspaceClient };
}

test('the Plus-served browser version shows an image from an address of its own origin, not from a blob: URL its CSP blocks', async () => {
  const { client, request } = clientOf({ attachmentUrls: true });
  const { container } = render(<Attachment image attrs={{ attachmentId: 'a1', name: '64.png' }} client={client} pageId="p1" />);
  await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
  expect(container.querySelector('img')?.getAttribute('src')).toBe(sameOriginUrl);
  expect(request).toHaveBeenCalledWith('attachmentUrl', { id: 'a1', pageId: 'p1' }, expect.anything());
  expect(request).not.toHaveBeenCalledWith('getAttachment', expect.anything(), expect.anything());
});

test('the desktop version still reads the bytes and shows them from a blob: URL', async () => {
  const { client, request } = clientOf({ attachmentUrls: false });
  const { container } = render(<Attachment image attrs={{ attachmentId: 'a1', name: '64.png' }} client={client} pageId="p1" />);
  await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
  expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:desktop-image');
  expect(request).not.toHaveBeenCalledWith('attachmentUrl', expect.anything(), expect.anything());
});

test('a file block keeps the blob: link even in the browser version (a download is not an image of the page)', async () => {
  const { client, request } = clientOf({ attachmentUrls: true });
  const { container } = render(<Attachment image={false} attrs={{ attachmentId: 'a1', name: 'doc.pdf' }} client={client} pageId="p1" />);
  await waitFor(() => expect(container.querySelector('a')).not.toBeNull());
  expect(container.querySelector('a')?.getAttribute('href')).toBe('blob:desktop-image');
  expect(request).not.toHaveBeenCalledWith('attachmentUrl', expect.anything(), expect.anything());
});

test('an address the host cannot give leaves the load-failed line, not a broken image', async () => {
  const request = vi.fn(async () => { throw new Error('offline'); });
  const client = { readOnly: false, request, attachmentUrls: true } as unknown as WorkspaceClient;
  const { container } = render(<Attachment image attrs={{ attachmentId: 'a1', name: '64.png' }} client={client} pageId="p1" />);
  await waitFor(() => expect(container.querySelector('[role="status"]')?.textContent).toBe('workspacePages.editor.attachmentLoadFailed'));
  expect(container.querySelector('img')).toBeNull();
});

test('the client passes the transport\'s same-origin attachment addresses on to the screen', () => {
  const transport = { readOnly: false, attachmentUrls: true, requestWorkspace: async () => ({}) };
  expect(createWorkspaceClient({}, transport as never, { getSnapshot: () => 'w', subscribe: () => () => {} } as never).attachmentUrls).toBe(true);
  expect(createWorkspaceClient({}, { ...transport, attachmentUrls: undefined } as never, { getSnapshot: () => 'w', subscribe: () => () => {} } as never).attachmentUrls).toBeUndefined();
});
