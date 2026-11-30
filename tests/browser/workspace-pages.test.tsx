import { expect, test, vi } from 'vitest';
import { createWorkspaceHttpTransport } from '../../web/ui/data/workspace-http';
import { moveTarget, textSplice, type Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

const item = (id: string, parentId: string | null, position: number): Page =>
  ({ id, parentId, position, title: id, kind: 'page', inline: false, generation: 1, revision: 0, createdAt: '', updatedAt: '' });

test('computes a move after removing the source and rejects a move into its descendant', () => {
  const pages = [item('a', null, 0), item('b', null, 1), item('c', 'a', 0)];
  expect(moveTarget(pages, 'a', 'b', 'after')).toEqual({ parentId: null, position: 1 });
  expect(moveTarget(pages, 'b', 'a', 'inside')).toEqual({ parentId: 'a', position: 1 });
  expect(moveTarget(pages, 'a', 'c', 'inside')).toBeUndefined();
  expect(textSplice('a😀b', 'a🍀b')).toEqual({ at: 1, remove: 2, insert: '🍀' });
});

test('opens a blank page immediately and queues typing until the id is saved', async () => {
  let finish!: (page: Page) => void;
  const created = new Promise<Page>(resolve => { finish = resolve; });
  const request = vi.fn((operation, input) => operation === 'createPage'
    ? created : Promise.resolve({ ...item(input.id, null, 0), title: input.title }));
  const store = createPagesStore({ request } as WorkspaceClient);
  const page = store.create(null);
  const renamed = store.rename(page.id, '新しいページ');
  expect(store.getState().pages[0].title).toBe('');
  expect(store.getState().focusTitle).toBe(page.id);
  expect(store.getState().titles[page.id]).toBe('新しいページ');
  expect(request).toHaveBeenCalledTimes(1);
  finish({ ...item(page.id, null, 0), title: '' });
  await Promise.all([page.saved, renamed]);
  expect(store.getState().pages[0].title).toBe('新しいページ');
});

test('passes cancellation and cookie authentication through the HTTP transport and rejects a stale connection', async () => {
  let generation = 1;
  const send = vi.fn(async () => {
    generation++;
    return new Response(JSON.stringify({}));
  });
  const transport = createWorkspaceHttpTransport({ fetch: send, generation: () => generation });
  const { signal } = new AbortController();
  await expect(transport.requestWorkspace('getPage', { id: 'page' }, { signal })).rejects.toHaveProperty('name', 'AbortError');
  expect(send).toHaveBeenCalledWith('/workspace-data/getPage', expect.objectContaining({ credentials: 'same-origin', signal }));
});
