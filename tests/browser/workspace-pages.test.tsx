// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PageEditor } from '../../web/ui/workspace-pages/editor/PageEditor';
import { PageTree } from '../../web/ui/workspace-pages/tree/PageTree';
import { MoveDialog, moveTargetOf } from '../../web/ui/workspace-pages/MoveDialog';
import { createWorkspaceHttpTransport } from '../../web/ui/data/workspace-http';
import { deleteWithUndo } from '../../web/ui/workspace-pages/delete-page';
import { dayOf, displayValue } from '../../web/ui/workspace-pages/database/model';
import { emptyListItemExit } from '../../web/ui/workspace-pages/editor/list-exit';
import { moveTarget, textSplice, type Block, type Page } from '../../web/ui/workspace-pages/model';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { WorkspaceClient } from '../../web/ui/workspace-pages/workspace-client';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));
vi.mock('../../web/i18n.mjs', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  t: (key: string) => key,
}));

afterEach(cleanup);

const item = (id: string, parentId: string | null, position: number): Page =>
  ({ id, parentId, position, title: id, kind: 'page', inline: false, generation: 1, revision: 0, createdAt: '', updatedAt: '' });

test('computes a move after removing the source and rejects a move into its descendant', () => {
  const pages = [item('a', null, 0), item('b', null, 1), item('c', 'a', 0)];
  expect(moveTarget(pages, 'a', 'b', 'after')).toEqual({ parentId: null, position: 1 });
  expect(moveTarget(pages, 'b', 'a', 'inside')).toEqual({ parentId: 'a', position: 1 });
  expect(moveTarget(pages, 'a', 'c', 'inside')).toBeUndefined();
  expect(textSplice('a😀b', 'a🍀b')).toEqual({ at: 1, remove: 2, insert: '🍀' });
});

const listEntry = (text = ''): Block => ({
  type: 'listItem', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
});
const insertedBlocks = (result: ReturnType<typeof emptyListItemExit>) =>
  result?.edits.flatMap(edit => edit.type === 'insert' ? [edit.block] : []) ?? [];

test('turns an empty checklist item into a paragraph in place', () => {
  const result = emptyListItemExit({ type: 'checklistItem', attrs: { blockId: 'check', checked: false }, content: [] }, [], 2);
  expect(result?.edits.map(edit => edit.type)).toEqual(['delete', 'insert']);
  const blocks = insertedBlocks(result);
  expect(blocks.map(block => block.type)).toEqual(['paragraph']);
  expect(blocks[0].attrs?.blockId).toBe(result?.focusBlock);
  expect(result?.edits[1]).toMatchObject({ at: 2 });
});

test('splits a numbered list around its empty item and keeps the following number', () => {
  const before = listEntry('前');
  const after = listEntry('後');
  const result = emptyListItemExit({ type: 'orderedList', attrs: { blockId: 'list', start: 3 }, content: [before, listEntry(), after] }, [1, 0], 4);
  expect(result?.edits.map(edit => edit.type)).toEqual(['delete', 'insert', 'insert', 'insert']);
  const blocks = insertedBlocks(result);
  expect(blocks.map(block => block.type)).toEqual(['orderedList', 'paragraph', 'orderedList']);
  expect(blocks[0].content?.[0]).toBe(before);
  expect(blocks[1].attrs?.blockId).toBe(result?.focusBlock);
  expect(blocks[2].content?.[0]).toBe(after);
  expect(blocks[2].attrs?.start).toBe(5);
  expect(blocks.map(block => block.attrs?.blockId)).not.toContain('list');
});

test('does not turn a list item with text or nested content into a paragraph', () => {
  expect(emptyListItemExit({ type: 'bulletList', attrs: { blockId: 'list' }, content: [listEntry('字')] }, [0, 0], 0)).toBeUndefined();
  const nested = listEntry();
  nested.content?.push({ type: 'bulletList', content: [listEntry()] });
  expect(emptyListItemExit({ type: 'bulletList', attrs: { blockId: 'list' }, content: [nested] }, [0, 0], 0)).toBeUndefined();
});

test('numbers a top-level edge drop within the target place only (each place counts from 0)', () => {
  const kept = (place: 'pc' | 'plus', page: Page): Page => ({ ...page, place });
  const pages = [kept('pc', item('p0', null, 0)), kept('plus', item('q0', null, 0)), kept('pc', item('p1', null, 1)),
    kept('plus', item('q1', null, 1)), kept('pc', item('p2', null, 2)), kept('plus', item('q2', null, 2))];
  expect(moveTarget(pages, 'p2', 'p1', 'before')).toEqual({ parentId: null, position: 1 });
  expect(moveTarget(pages, 'p0', 'p2', 'after')).toEqual({ parentId: null, position: 2 });
  expect(moveTarget(pages, 'q2', 'q0', 'before')).toEqual({ parentId: null, position: 0 });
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

test('a stale title refreshes the page and stays out of the retry queue', async () => {
  const original = item('a', null, 0);
  const latest = { ...original, title: '別の変更', revision: 1, blocks: [] };
  const request = vi.fn(async (operation: string) => {
    if (operation === 'listPages') return [original];
    if (operation === 'getPage') return latest;
    if (operation === 'listComments') return [];
    throw Object.assign(new Error('revision'), { code: 'CONFLICT' });
  });
  const store = createPagesStore({ request } as unknown as WorkspaceClient);
  await store.loadTree();
  await expect(store.rename(original.id, '自分の変更')).rejects.toHaveProperty('code', 'CONFLICT');
  expect(request).toHaveBeenCalledWith('updatePage', { id: original.id, title: '自分の変更', ifRevision: 0 });
  expect(store.getState().docs[original.id].title).toBe(latest.title);
  expect(store.getState().titles[original.id]).toBeUndefined();
  store.retry(original.id);
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('listComments', { pageId: original.id }));
  expect(request.mock.calls.filter(([operation]) => operation === 'updatePage')).toHaveLength(1);
});

// A tree of  a (b, c)  and  d  on the server; deleting answers with every page that went with it.
function server(options: { conflictOnce?: boolean } = {}) {
  let pages = [item('a', null, 0), item('b', 'a', 0), item('c', 'a', 1), item('d', null, 1)];
  let conflict = options.conflictOnce ?? false;
  const request = vi.fn(async (operation: string, input: { id?: string; ifRevision?: number; deletionId?: string }) => {
    if (operation === 'listPages') return pages;
    if (operation === 'getPage') return { ...pages.find(page => page.id === input.id), revision: 3 };
    if (operation === 'deletePage') {
      if (conflict) { conflict = false; throw Object.assign(new Error('revision'), { code: 'CONFLICT' }); }
      const gone = new Set([input.id!, ...pages.filter(page => page.parentId === input.id).map(page => page.id)]);
      pages = pages.filter(page => !gone.has(page.id));
      return { deleted: true, deletionId: 'del-1', pageIds: [...gone] };
    }
    if (operation === 'restorePage') {
      pages = [item('a', null, 0), item('b', 'a', 0), item('c', 'a', 1), item('d', null, 1)];
      return { restored: true, pageIds: ['a', 'b', 'c'], page: pages[0] };
    }
    throw new Error(`unexpected ${operation}`);
  });
  return { request, store: createPagesStore({ request } as unknown as WorkspaceClient) };
}

test('deletes a page with its children, forgets them locally and says where to go next', async () => {
  const { request, store } = server();
  await store.loadTree();
  const deletion = await store.deletePage('a');
  expect(request).toHaveBeenCalledWith('deletePage', { id: 'a', ifRevision: 0 });
  expect(deletion).toMatchObject({ id: 'a', parentId: null, next: 'd', deletionId: 'del-1', pageIds: expect.arrayContaining(['a', 'b', 'c']) });
  expect(store.getState().pages.map(page => page.id)).toEqual(['d']);
  // the last page of a list hands the screen to the one before it
  expect((await store.deletePage('d')).next).toBeNull();
});

test('asks for the deletion again with the latest revision when an edit still in flight moved it on', async () => {
  const { request, store } = server({ conflictOnce: true });
  await store.loadTree();
  await store.deletePage('d');
  expect(request).toHaveBeenCalledWith('deletePage', { id: 'd', ifRevision: 0 });
  expect(request).toHaveBeenCalledWith('deletePage', { id: 'd', ifRevision: 3 });
});

test('a deleted open page stays on screen with no notice (its trash banner carries undo); the store remembers the deletion', async () => {
  const { request, store } = server();
  await store.loadTree();
  const path: string[] = ['b'];
  const open = vi.fn();
  const notify = vi.fn();
  await deleteWithUndo({ store, id: 'b', getPath: () => path, open, notify });
  expect(open).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(store.getState().trashed.b?.deletionId).toBe('del-1');

  await store.restorePage(store.getState().trashed.b!);
  expect(request).toHaveBeenCalledWith('restorePage', { deletionId: 'del-1' });
  expect(store.getState().trashed.b).toBeUndefined();
});

test('restoring a deleted open page starts its live copy again and makes it editable', async () => {
  const page = item('a', null, 0);
  let pages = [page];
  type Copy = { ready: Promise<void>; access: () => 'edit'; status: () => { status: string; dirty: boolean }; blocks: () => Block[];
    refresh: () => Promise<void>; flush: () => Promise<void>; close: ReturnType<typeof vi.fn>; edit: ReturnType<typeof vi.fn>;
    setCursor: ReturnType<typeof vi.fn>; presence: () => unknown[] };
  const copies: { handlers: { onState?: (state: unknown) => void }; copy: Copy; state: string }[] = [];
  const request = vi.fn(async (operation: string, input: { id?: string; ifRevision?: number; deletionId?: string } = {}) => {
    if (operation === 'listPages') return pages;
    if (operation === 'getPage') return { ...(pages.find(p => p.id === input.id) ?? page), revision: 1, blocks: [] };
    if (operation === 'listComments') return [];
    if (operation === 'deletePage') { pages = []; return { deleted: true, deletionId: 'del-1', pageIds: ['a'] }; }
    if (operation === 'restorePage') { pages = [page]; return { restored: true, pageIds: ['a'], page }; }
    throw new Error(`unexpected ${operation}`);
  });
  const live = { open: vi.fn((_meta: unknown, handlers: { onState?: (state: unknown) => void }) => {
    const entry = { handlers, state: 'live', copy: undefined as unknown as Copy };
    entry.copy = { ready: Promise.resolve(), access: () => 'edit', status: () => ({ status: entry.state, dirty: false }),
      blocks: () => [], refresh: async () => {}, flush: async () => {}, close: vi.fn(), edit: vi.fn(), setCursor: vi.fn(), presence: () => [] };
    copies.push(entry);
    return entry.copy;
  }) };
  const store = createPagesStore({ request, live } as unknown as WorkspaceClient);
  await store.loadTree();
  await store.openPage('a');
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  const deletion = await store.deletePage('a', { keepOpen: 'a' });
  // 消したページの共同編集は止まる（Plus の collab が NOT_FOUND で閉じる）
  copies[0].state = 'blocked';
  copies[0].handlers.onState?.({ status: 'blocked', code: 'NOT_FOUND', dirty: false });
  expect(store.getState().live.a).toBe('read');
  expect(store.getState().trashed.a?.deletionId).toBe('del-1');

  await store.restorePage(deletion);
  expect(store.getState().trashed.a).toBeUndefined();
  await vi.waitFor(() => expect(live.open).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  expect(copies[0].copy.close).toHaveBeenCalled();
  expect(store.getState().errors.a).toBeUndefined();
  // 編集は新しい複製へ送られ、止まった古い複製には送らない
  await store.edit('a', () => [{ type: 'insert', at: 0, block: { type: 'paragraph', attrs: { blockId: 'b1' }, content: [] } }]);
  expect(copies[1].copy.edit).toHaveBeenCalledTimes(1);
  expect(copies[0].copy.edit).not.toHaveBeenCalled();
  store.closePage('a');
});

test('restoring an open page drops its live copy even when the stopped state has not arrived yet', async () => {
  const page = item('a', null, 0);
  let pages = [page];
  const copies: { close: ReturnType<typeof vi.fn> }[] = [];
  const request = vi.fn(async (operation: string) => {
    if (operation === 'listPages') return pages;
    if (operation === 'getPage') return { ...page, revision: 1, blocks: [] };
    if (operation === 'listComments') return [];
    if (operation === 'deletePage') { pages = []; return { deleted: true, deletionId: 'del-1', pageIds: ['a'] }; }
    if (operation === 'restorePage') { pages = [page]; return { restored: true, pageIds: ['a'], page }; }
    throw new Error(`unexpected ${operation}`);
  });
  const live = { open: vi.fn(() => {
    const copy = { ready: Promise.resolve(), access: () => 'edit' as const, status: () => ({ status: 'connected', dirty: false }),
      blocks: () => [], refresh: async () => {}, flush: async () => {}, close: vi.fn(), edit: vi.fn(), setCursor: vi.fn(), presence: () => [] };
    copies.push(copy);
    return copy;
  }) };
  const store = createPagesStore({ request, live } as unknown as WorkspaceClient);
  await store.loadTree();
  await store.openPage('a');
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  const deletion = await store.deletePage('a', { keepOpen: 'a' });
  await store.restorePage(deletion);
  await vi.waitFor(() => expect(live.open).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  expect(copies[0].close).toHaveBeenCalled();
  store.closePage('a');
});

test('an edit sent as an operation while the restored live copy refreshes is not overwritten by the stale refresh', async () => {
  const page = item('a', null, 0);
  const paragraph = (text: string): Block => ({ type: 'paragraph', attrs: { blockId: 'b1' }, content: [{ type: 'text', text }] });
  let pages = [page];
  let serverBlocks: Block[] = [paragraph('前')];
  let revision = 1;
  let releaseRefresh: (() => void) | undefined;
  const request = vi.fn(async (operation: string, input: { edits?: { type: string; insert?: string }[] } = {}) => {
    if (operation === 'listPages') return pages;
    if (operation === 'getPage') return { ...page, revision, blocks: serverBlocks };
    if (operation === 'listComments') return [];
    if (operation === 'deletePage') { pages = []; return { deleted: true, deletionId: 'del-1', pageIds: ['a'] }; }
    if (operation === 'restorePage') { pages = [page]; return { restored: true, pageIds: ['a'], page }; }
    if (operation === 'editBlocks') {
      const text = (serverBlocks[0].content?.[0]?.text ?? '') + (input.edits?.[0]?.insert ?? '');
      serverBlocks = [paragraph(text)];
      revision += 1;
      return { page: { ...page, revision } };
    }
    throw new Error(`unexpected ${operation}`);
  });
  let opened = 0;
  const live = { open: vi.fn(() => {
    const index = opened++;
    let refreshes = 0;
    let blocks: Block[] = [];
    const copy = { ready: Promise.resolve(), access: () => 'edit' as const, status: () => ({ status: 'connected', dirty: false }),
      blocks: () => blocks, refresh: async () => {
        refreshes += 1;
        const snapshot = serverBlocks;
        if (index === 1 && refreshes === 1) await new Promise<void>(resolve => { releaseRefresh = resolve; });
        blocks = snapshot;
      }, flush: async () => {}, close: vi.fn(), edit: vi.fn(), setCursor: vi.fn(), presence: () => [] };
    return copy;
  }) };
  const store = createPagesStore({ request, live } as unknown as WorkspaceClient);
  await store.loadTree();
  await store.openPage('a');
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  const deletion = await store.deletePage('a', { keepOpen: 'a' });
  const restoring = store.restorePage(deletion);
  await vi.waitFor(() => expect(releaseRefresh).toBeDefined());
  await store.writeText('a', { blockId: 'b1', path: [], segment: 0 }, '前後');
  expect(JSON.stringify(store.getState().docs.a.blocks)).toContain('前後');
  releaseRefresh!();
  await restoring;
  await vi.waitFor(() => expect(store.getState().live.a).toBe('edit'));
  expect(JSON.stringify(store.getState().docs.a.blocks)).toContain('前後');
  store.closePage('a');
});

test('a page kept on this PC stays editable after it is deleted and restored while open', async () => {
  const page = { ...item('pc-a', null, 0), place: 'pc' as const };
  let pages = [page];
  const request = vi.fn(async (operation: string, input: { id?: string; ifRevision?: number; deletionId?: string; place?: string } = {}) => {
    if (operation === 'listPages') return input.place === 'pc' ? pages : [];
    if (operation === 'defaultPlace') return { value: 'pc' };
    if (operation === 'getPage') return { ...page, revision: 1, blocks: [] };
    if (operation === 'deletePage') { pages = []; return { deleted: true, deletionId: 'del-1', pageIds: ['pc-a'] }; }
    if (operation === 'restorePage') { pages = [page]; return { restored: true, pageIds: ['pc-a'], page }; }
    throw new Error(`unexpected ${operation}`);
  });
  const live = { open: vi.fn() };
  const store = createPagesStore({ request, places: true, live } as unknown as WorkspaceClient);
  await store.loadTree();
  await store.openPage('pc-a');
  expect(live.open).not.toHaveBeenCalled();
  expect(store.getState().live['pc-a']).toBeUndefined();
  const deletion = await store.deletePage('pc-a', { keepOpen: 'pc-a' });
  await store.restorePage(deletion);
  expect(store.getState().trashed['pc-a']).toBeUndefined();
  expect(store.getState().live['pc-a']).toBeUndefined();
  expect(store.getState().errors['pc-a']).toBeUndefined();
  expect(live.open).not.toHaveBeenCalled();
});

test('deleting a page that is not open leaves the screen alone and offers undo in a notice', async () => {
  const { request, store } = server();
  await store.loadTree();
  const path: string[] = ['d'];
  const open = vi.fn();
  const notify = vi.fn();
  await deleteWithUndo({ store, id: 'a', getPath: () => path, open, notify });
  expect(open).not.toHaveBeenCalled();
  expect(notify).toHaveBeenLastCalledWith(expect.any(String), { label: expect.any(String), onClick: expect.any(Function) });
  notify.mock.calls.at(-1)![1].onClick();
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('restorePage', { deletionId: 'del-1' }));
  expect(open).not.toHaveBeenCalled();   // the person is on another page: undo does not pull them back
});

test('tells the person when the deletion fails and leaves the page alone', async () => {
  const request = vi.fn(async (operation: string) => {
    if (operation === 'listPages') return [item('a', null, 0)];
    throw Object.assign(new Error('no'), { code: 'FORBIDDEN' });
  });
  const store = createPagesStore({ request } as unknown as WorkspaceClient);
  await store.loadTree();
  const open = vi.fn();
  const notify = vi.fn();
  await deleteWithUndo({ store, id: 'a', getPath: () => ['a'], open, notify });
  expect(open).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0]).toHaveLength(1);
  expect(store.getState().pages.map(page => page.id)).toEqual(['a']);
});

// A live copy of one page: what the store does with the other people who have it open (presence) and with this person's own cursor.
async function livePage(access: 'read' | 'edit') {
  let given: { onPresence?: (peers: unknown[]) => void } = {};
  const setCursor = vi.fn();
  const copy = { ready: Promise.resolve(), access: () => access, status: () => ({ status: 'live', dirty: false }), blocks: () => [],
    refresh: async () => {}, flush: async () => {}, close: vi.fn(), edit: vi.fn(), setCursor, presence: () => [] };
  const request = vi.fn(async (operation: string) => {
    if (operation === 'getPage') return { ...item('a', null, 0), revision: 1, blocks: [{ type: 'paragraph', attrs: { blockId: 'b1' }, content: [] }] };
    return [];
  });
  const store = createPagesStore({ request, live: { open: (_meta: unknown, handlers: typeof given) => { given = handlers; return copy; } } } as unknown as WorkspaceClient);
  void store.openPage('a');
  await vi.waitFor(() => expect(store.getState().live.a).toBe(access));
  return { store, setCursor, send: (peers: unknown[]) => given.onPresence?.(peers) };
}
const place = (offset: number) => ({ blockId: 'b1', path: [], segment: 0, offset });

test('keeps the other people who have a live page open, drops them when the page is closed, and sends the own cursor only from an editable copy', async () => {
  const peers = [{ uid: 'user-2', name: '花子', color: '#2775bb', cursor: { anchor: { type: null }, head: { type: null } } }];
  const writer = await livePage('edit');
  expect(writer.store.getState().presence.a).toBeUndefined();
  writer.send(peers);
  expect(writer.store.getState().presence.a).toEqual(peers);
  writer.store.setCursor('a', { anchor: place(1), head: place(3) });
  expect(writer.setCursor).toHaveBeenCalledWith({ anchor: place(1), head: place(3) });
  writer.send([]);
  expect(writer.store.getState().presence.a).toEqual([]);
  writer.send(peers);
  writer.store.closePage('a');
  await vi.waitFor(() => expect(writer.store.getState().presence.a).toBeUndefined(), { timeout: 3_000 });

  // a page that is not open as a live copy has nobody to tell
  const idle = createPagesStore({ request: vi.fn(async () => []) } as unknown as WorkspaceClient);
  idle.setCursor('a', { anchor: place(0), head: place(0) });
  expect(idle.getState().presence).toEqual({});
});

test('displays row timestamps in the viewer’s time zone and dates in their chosen zone', () => {
  const instant = '2026-12-01T15:30:00Z';
  const format = (timeZone?: string) => new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(instant));
  const timeZone = format() === format('UTC') ? 'Asia/Tokyo' : 'UTC';
  const value = { instant, timeZone };
  for (const kind of ['created_time', 'updated_time'] as const) {
    expect(displayValue({ id: kind, name: kind, kind }, value, {})).toBe(format());
  }
  expect(displayValue({ id: 'date', name: 'date', kind: 'date' }, value, {})).toBe(format(timeZone));
});

test('places instants on calendar days in the display timezone, not UTC', () => {
  expect(dayOf({ instant: '2026-12-01T15:30:00Z', timeZone: 'Asia/Tokyo' }, 'Asia/Tokyo')).toBe('2026-12-02');
  expect(dayOf({ instant: '2026-12-01T15:30:00Z', timeZone: 'Asia/Tokyo' }, 'America/Los_Angeles')).toBe('2026-12-01');
  expect(dayOf({ date: '2026-12-02' }, 'Asia/Tokyo')).toBe('2026-12-02');
});

// The move between this PC and Plus: a host with both places and the move endpoints the screen uses.
function moveHost({ overCapacity = false, workspace }: { overCapacity?: boolean; workspace?: unknown } = {}) {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
  let finishMove: ((error?: unknown) => void) | undefined;
  const control = {
    hold: false, pending: [] as unknown[], stoppable: true, sharing: undefined as undefined | ((id: string, action: string) => unknown),
    abandoned: {} as Record<string, unknown>, exported: undefined as undefined | (() => unknown),
    // A move the host runs that this screen did not start, and the result of the last one that ended
    running: undefined as undefined | Record<string, unknown> | null, finished: null as null | Record<string, unknown>,
  };
  const request = vi.fn(async (operation: string, input: Record<string, unknown> = {}) => {
    if (operation === 'capabilities') return {};
    if (operation === 'defaultPlace') return { value: 'plus' };
    if (operation === 'listPages') return input.place === 'pc' ? [item('pc-page', null, 0)] : [item('plus-page', null, 0)];
    if (operation === 'movePlan') return { to: input.to, pages: 1, databases: 0, rows: 0, attachments: 1, attachmentBytes: 500_000, comments: 0, cut: [], overCapacity };
    if (operation === 'storageUsage') return { usedBytes: 1_000_000, limitBytes: 2_000_000, remainingBytes: overCapacity ? 100_000 : 1_000_000 };
    if (operation === 'pageSharing') {
      const given = control.sharing?.(String(input.pageId), String(input.action));
      if (given) return given;
      return input.action === 'settings' ? { publications: [], guests: [] } : { grants: [] };
    }
    if (operation === 'movePages') {
      if (control.hold) { control.hold = false; return new Promise((_resolve, reject) => { finishMove = error => reject(error); }); }
      return { to: input.to, pages: 1, databases: 0, rows: 0, attachments: 1, attachmentBytes: 500_000, comments: 0, cut: [], overCapacity: false, rootIds: ['moved-page'], pageIds: { 'pc-page': 'moved-page', 'plus-page': 'moved-page' } };
    }
    if (operation === 'moveStatus') {
      return { running: control.running !== undefined ? control.running : { done: 0, total: 2, stoppable: control.stoppable },
        finished: control.finished, pending: control.pending, kept: [] };
    }
    if (operation === 'moveStop') return control.stoppable ? { requestId: input.requestId, stopping: true, stoppable: true } : { requestId: input.requestId, stopping: false, stoppable: false };
    if (operation === 'moveAbandon') { control.pending = []; return { requestId: input.requestId, state: 'abandoned', ...control.abandoned }; }
    if (operation === 'exportMarkdown') { const given = control.exported?.(); return given ?? { files: { 'a.md': '# a' }, attachments: {} }; }
    throw new Error(`unexpected ${operation}`);
  });
  const switcher = workspace ? {
    getState: () => workspace, subscribe: () => () => {}, ready: async () => {}, select: async () => {}, create: async () => {},
    scope: { getSnapshot: () => 0, subscribe: () => () => {} },
  } : undefined;
  const client = { request, places: true, workspaces: switcher } as unknown as WorkspaceClient;
  return { request, store: createPagesStore(client), holdNext() { control.hold = true; }, control, stopMove(error?: unknown) { finishMove?.(error); } };
}
async function mountMoveHost(options: Parameters<typeof moveHost>[0] = {}) {
  const fake = moveHost(options);
  render(<PageTree store={fake.store} path={[]} open={() => {}} onDelete={() => {}} />);
  await act(async () => { await fake.store.loadTree(); });
  return fake;
}

test('the page menu moves a page after a confirmation and the result offers the moved page', async () => {
  await mountMoveHost();
  const pc = screen.getByRole('region', { name: 'workspacePages.places.pc' });
  fireEvent.click(within(pc).getByRole('button', { name: /workspacePages\.pages\.pageMore/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'workspacePages.move.toPlus' }));
  const dialog = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  expect(await within(dialog).findByText('workspacePages.move.whatMoves')).toBeTruthy();
  expect(await within(dialog).findByText('workspacePages.move.plusCapacity')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  const done = await screen.findByRole('dialog', { name: 'workspacePages.move.donePlus' });
  expect(within(done).getByRole('button', { name: 'workspacePages.move.open' })).toBeTruthy();
});

test('insufficient Plus capacity disables the move and names the way to the plan', async () => {
  const billing = vi.fn();
  const fake = moveHost({ overCapacity: true });
  render(<PageTree store={fake.store} path={[]} open={() => {}} entrance={{ billing }} />);
  await act(async () => { await fake.store.loadTree(); });
  fireEvent.click(within(screen.getByRole('region', { name: 'workspacePages.places.pc' })).getByRole('button', { name: /workspacePages\.pages\.pageMore/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'workspacePages.move.toPlus' }));
  const dialog = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  expect(await within(dialog).findByText('workspacePages.move.short')).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'workspacePages.move.move' })).toHaveProperty('disabled', true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.planManage' }));
  expect(billing).toHaveBeenCalledTimes(1);
});

test('stopping a move asks the host to stop it and the page is left where it was', async () => {
  const fake = moveHost();
  render(<PageTree store={fake.store} path={[]} open={() => {}} />);
  await act(async () => { await fake.store.loadTree(); });
  fireEvent.click(within(screen.getByRole('region', { name: 'workspacePages.places.pc' })).getByRole('button', { name: /workspacePages\.pages\.pageMore/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'workspacePages.move.toPlus' }));
  const dialog = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  await within(dialog).findByText('workspacePages.move.whatMoves');
  fake.holdNext();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  const moving = await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  expect(within(moving).queryByRole('button', { name: 'dialog.close' })).toBeNull();
  await act(async () => { fireEvent.click(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })); });
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'movePages' && typeof input.requestId === 'string')).toBe(true);
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'moveStop'
    && input.requestId === fake.request.mock.calls.find(([operation]) => operation === 'movePages')?.[1]?.requestId)).toBe(true);
  expect(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })).toBeTruthy();
  expect(screen.getAllByText('pc-page').length).toBeGreaterThan(0);
});

async function openMove(fake: ReturnType<typeof moveHost>, to: 'workspacePages.move.toPlus' | 'workspacePages.move.toPc' = 'workspacePages.move.toPlus') {
  render(<PageTree store={fake.store} path={[]} open={() => {}} />);
  await act(async () => { await fake.store.loadTree(); });
  const place = to === 'workspacePages.move.toPlus' ? 'workspacePages.places.pc' : 'workspacePages.places.plus';
  fireEvent.click(within(screen.getByRole('region', { name: place })).getByRole('button', { name: /workspacePages\.pages\.pageMore/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: to }));
  return screen.findByRole('dialog', { name: to });
}

test('a move that stopped half way is continued with the same request ID or given up from the dialog', async () => {
  const fake = moveHost();
  fake.control.pending = [{ requestId: 'req-stopped', to: 'plus', pageIds: ['pc-page'], state: 'written' }];
  const dialog = await openMove(fake);
  expect(await within(dialog).findByText('workspacePages.move.interrupted')).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'workspacePages.move.move' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.resume' }));
  await screen.findByRole('dialog', { name: 'workspacePages.move.donePlus' });
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'movePages' && input.requestId === 'req-stopped')).toBe(true);
  cleanup();

  const giving = moveHost();
  giving.control.pending = [{ requestId: 'req-given-up', to: 'plus', pageIds: ['pc-page'], state: 'written' }];
  const again = await openMove(giving);
  fireEvent.click(await within(again).findByRole('button', { name: 'workspacePages.move.giveUp' }));
  await vi.waitFor(() => expect(giving.request.mock.calls.some(([operation, input]) => operation === 'moveAbandon' && input.requestId === 'req-given-up')).toBe(true));
  expect(await within(again).findByText('workspacePages.move.givenUp')).toBeTruthy();
});

test('giving up says where the pages stayed when the host could not put everything back', async () => {
  const kept = moveHost();
  kept.control.pending = [{ requestId: 'req-kept', to: 'plus', pageIds: ['pc-page'], state: 'written' }];
  kept.control.abandoned = { keptOnPc: ['pc-page'] };
  const first = await openMove(kept);
  fireEvent.click(await within(first).findByRole('button', { name: 'workspacePages.move.giveUp' }));
  expect(await within(first).findByText('workspacePages.move.givenUpKeptOnPc')).toBeTruthy();
  expect(within(first).queryByText('workspacePages.move.givenUp')).toBeNull();
  cleanup();

  const left = moveHost();
  left.control.pending = [{ requestId: 'req-left', to: 'pc', pageIds: ['plus-page'], state: 'written' }];
  left.control.abandoned = { leftOnPlus: ['plus-page'] };
  const second = await openMove(left, 'workspacePages.move.toPc');
  fireEvent.click(await within(second).findByRole('button', { name: 'workspacePages.move.giveUp' }));
  expect(await within(second).findByText('workspacePages.move.givenUpLeftOnPlus')).toBeTruthy();
  expect(within(second).queryByText('workspacePages.move.givenUp')).toBeNull();
});

test('a move continued from another direction is shown and offered for export in its own direction', async () => {
  const fake = moveHost();
  // The dialog was opened to move to Plus, while the stopped move goes to this PC
  fake.control.pending = [{ requestId: 'req-back', to: 'pc', pageIds: ['plus-page'], state: 'written' }];
  fake.control.sharing = (_id, action) => action === 'grants' ? { grants: [{ name: '花子', access: 3 }] } : undefined;
  const dialog = await openMove(fake);
  fireEvent.click(await within(dialog).findByRole('button', { name: 'workspacePages.move.resume' }));
  const done = await screen.findByRole('dialog', { name: 'workspacePages.move.donePc' });
  expect(within(done).getByRole('button', { name: 'workspacePages.move.export' })).toBeTruthy();
  expect(within(done).queryByText('花子')).toBeNull();
  expect(within(done).queryByText('workspacePages.move.removedThings')).toBeNull();
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'movePages' && input.requestId === 'req-back' && input.to === 'pc')).toBe(true);
});

const watchedResult = { to: 'plus', pages: 1, databases: 0, rows: 0, attachments: 1, attachmentBytes: 500_000, comments: 0, cut: [], overCapacity: false,
  rootIds: ['moved-page'], pageIds: { 'pc-page': 'moved-page' } };

test('a dialog opened while a move runs is connected to its progress and shows the result when it ends', async () => {
  const fake = moveHost();
  fake.control.running = { requestId: 'req-running', to: 'plus', pageIds: ['pc-page'], done: 1, total: 2, stoppable: true };
  await openMove(fake);
  const moving = await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  expect(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })).toBeTruthy();
  expect(within(moving).queryByRole('button', { name: 'workspacePages.move.move' })).toBeNull();
  expect(within(moving).queryByRole('button', { name: 'dialog.close' })).toBeNull();
  await act(async () => { fireEvent.click(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })); });
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'moveStop' && input.requestId === 'req-running')).toBe(true);

  fake.control.running = null;
  fake.control.finished = { requestId: 'req-running', to: 'plus', result: watchedResult };
  const done = await screen.findByRole('dialog', { name: 'workspacePages.move.donePlus' });
  expect(within(done).getByRole('button', { name: 'workspacePages.move.open' })).toBeTruthy();
  // The move is the host's own: the screen only watches it and never sends it again
  expect(fake.request.mock.calls.some(([operation]) => operation === 'movePages')).toBe(false);
});

test('a watched move that ended without a result says it stopped, or offers to continue it when it stopped half way', async () => {
  const stopped = moveHost();
  stopped.control.running = { requestId: 'req-gone', to: 'plus', pageIds: ['pc-page'], done: 0, total: 2, stoppable: true };
  await openMove(stopped);
  await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  stopped.control.running = null;
  const refused = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  expect((await within(refused).findByRole('alert')).textContent).toBe('workspacePages.move.stopped');
  expect(stopped.request.mock.calls.some(([operation]) => operation === 'movePages')).toBe(false);
  cleanup();

  const half = moveHost();
  half.control.running = { requestId: 'req-half', to: 'plus', pageIds: ['pc-page'], done: 1, total: 2, stoppable: true };
  await openMove(half);
  await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  half.control.running = null;
  half.control.pending = [{ requestId: 'req-half', to: 'plus', pageIds: ['pc-page'], state: 'written' }];
  const interrupted = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  expect(await within(interrupted).findByText('workspacePages.move.interrupted')).toBeTruthy();
  expect(within(interrupted).getByRole('button', { name: 'workspacePages.move.resume' })).toBeTruthy();
});

test('moving several pages to this PC lists the sharing of each page with its name', async () => {
  const fake = moveHost();
  fake.control.sharing = (id, action) => action === 'grants'
    ? { grants: [{ name: id === 'plus-a' ? '花子' : '太郎', access: id === 'plus-a' ? 3 : 1 }] } : undefined;
  render(<MoveDialog store={fake.store} pages={[{ ...item('plus-a', null, 0), place: 'plus' }, { ...item('plus-b', null, 1), place: 'plus' }]} to="pc" onClose={() => {}} />);
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('plus-a / 花子')).toBeTruthy();
  expect(within(dialog).getByText('plus-b / 太郎')).toBeTruthy();
  expect(within(dialog).queryByText('workspacePages.move.noSharing')).toBeNull();
});

test('a failed export shows the reason and leaves the result on screen', async () => {
  const fake = moveHost();
  fake.control.exported = () => { throw new Error('export refused'); };
  const dialog = await openMove(fake, 'workspacePages.move.toPc');
  await within(dialog).findByText('workspacePages.move.noSharing');
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  const done = await screen.findByRole('dialog', { name: 'workspacePages.move.donePc' });
  fireEvent.click(within(done).getByRole('button', { name: 'workspacePages.move.export' }));
  expect((await within(done).findByRole('alert')).textContent).toBe('export refused');
  expect(within(done).getByRole('button', { name: 'workspacePages.move.export' })).toHaveProperty('disabled', false);
  expect(within(done).getByRole('button', { name: 'workspacePages.move.open' })).toBeTruthy();
});

test('a move refused because another one is running says so in the screen\'s own words, not the host\'s English', async () => {
  const fake = moveHost();
  const dialog = await openMove(fake);
  await within(dialog).findByText('workspacePages.move.whatMoves');
  fake.holdNext();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  await act(async () => { fake.stopMove(Object.assign(new Error('Another move is running. Wait for it to finish.'), { code: 'CONFLICT' })); });
  const refused = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  expect((await within(refused).findByRole('alert')).textContent).toBe('workspacePages.move.anotherRunning');
  expect(within(refused).queryByText(/Another move is running/)).toBeNull();
});

test('a failed move keeps its request ID so that pressing move again finishes the same move', async () => {
  const fake = moveHost();
  const dialog = await openMove(fake);
  await within(dialog).findByText('workspacePages.move.whatMoves');
  fake.holdNext();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  const first = fake.request.mock.calls.find(([operation]) => operation === 'movePages')?.[1]?.requestId;
  fake.control.pending = [{ requestId: first, to: 'plus', pageIds: ['pc-page'], state: 'written' }];
  await act(async () => { fake.stopMove(Object.assign(new Error('incomplete'), { code: 'MOVE_INCOMPLETE' })); });
  const stopped = await screen.findByRole('dialog', { name: 'workspacePages.move.toPlus' });
  fireEvent.click(await within(stopped).findByRole('button', { name: 'workspacePages.move.resume' }));
  await screen.findByRole('dialog', { name: 'workspacePages.move.donePlus' });
  const ids = fake.request.mock.calls.filter(([operation]) => operation === 'movePages').map(([, input]) => input.requestId);
  expect(ids).toEqual([first, first]);
});

test('the stop button sends moveStop for the running move and says so when the move can no longer be stopped', async () => {
  const fake = moveHost();
  fake.control.stoppable = false;
  const dialog = await openMove(fake);
  await within(dialog).findByText('workspacePages.move.whatMoves');
  fake.holdNext();
  fireEvent.click(within(dialog).getByRole('button', { name: 'workspacePages.move.move' }));
  const moving = await screen.findByRole('dialog', { name: 'workspacePages.move.movingPlus' });
  const requestId = fake.request.mock.calls.find(([operation]) => operation === 'movePages')?.[1]?.requestId;
  await act(async () => { fireEvent.click(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })); });
  expect(fake.request.mock.calls.some(([operation, input]) => operation === 'moveStop' && input.requestId === requestId)).toBe(true);
  expect(await within(moving).findByText('workspacePages.move.stopLate')).toBeTruthy();
  expect(within(moving).getByRole('button', { name: 'workspacePages.move.stop' })).toHaveProperty('disabled', true);
});

test('moving to this PC lists the sharing of the page, names the access and says when nothing is shared', async () => {
  const fake = moveHost();
  fake.control.sharing = (id, action) => id === 'plus-page' && action === 'grants' ? { grants: [{ name: '花子', access: 3 }] } : undefined;
  const shared = await openMove(fake, 'workspacePages.move.toPc');
  expect(await within(shared).findByText('花子')).toBeTruthy();
  expect(within(shared).getByText('workspacePages.sharing.edit')).toBeTruthy();
  expect(within(shared).queryByText('workspacePages.move.sharing')).toBeNull();
  cleanup();

  const none = await openMove(moveHost(), 'workspacePages.move.toPc');
  expect(await within(none).findByText('workspacePages.move.noSharing')).toBeTruthy();
});

test('an expired personal Plus is read-only with a move-all action, and a team workspace never offers moving to this PC', async () => {
  const workspace = {
    status: 'ready', current: 'personal', failed: false,
    items: [{ id: 'personal', name: '自分', kind: 'personal', role: 'owner', group: 'personal', writable: false, deleteAt: '2026-12-31T00:00:00Z' }],
  };
  await mountMoveHost({ workspace });
  const plus = screen.getByRole('region', { name: /workspacePages\.places\.plus/ });
  expect(within(plus).getByText('workspacePages.move.readOnly')).toBeTruthy();
  expect(within(plus).getByRole('button', { name: 'workspacePages.move.moveAllToPc' })).toBeTruthy();
  expect(within(plus).queryByRole('button', { name: /workspacePages\.places\.addTo/ })).toBeNull();
  expect(moveTargetOf({ ...item('team-page', null, 0), place: 'plus' }, false, true)).toBeUndefined();
  expect(moveTargetOf({ ...item('pc-page', null, 0), place: 'pc' }, true, true)).toBe('plus');
});

test('a personal Plus whose grace has ended replaces the page with the way out and hides row actions', async () => {
  const workspace = {
    status: 'ready', current: 'personal', failed: false,
    items: [{ id: 'personal', name: '自分', kind: 'personal', role: 'owner', group: 'personal', writable: false, deleteAt: '2026-01-01T00:00:00Z' }],
  };
  const fake = await mountMoveHost({ workspace });
  const plus = screen.getByRole('region', { name: /workspacePages\.places\.plus/ });
  expect(within(plus).getByText('workspacePages.move.noContract')).toBeTruthy();
  expect(within(plus).getByRole('button', { name: 'workspacePages.move.moveAllToPc' })).toBeTruthy();
  expect(within(plus).queryByRole('button', { name: /workspacePages\.pages\.pageMore/ })).toBeNull();

  const doc = { ...item('plus-page', null, 0), revision: 1, blocks: [] } as never;
  cleanup();
  const billing = vi.fn();
  render(<PageEditor store={fake.store} doc={doc} options={{}} open={() => {}} renderRowPage={() => null}
    expiredMove withoutContract openPlan={billing} />);
  expect(screen.getByRole('heading', { name: 'workspacePages.move.noContractTitle' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.getPlus' }));
  expect(billing).toHaveBeenCalledTimes(1);
  const move = screen.getAllByRole('button', { name: 'workspacePages.move.toPc' })[0];
  fireEvent.click(move);
  expect(await screen.findByRole('dialog', { name: 'workspacePages.move.toPc' })).toBeTruthy();
});

test('the no-contract guide copy exists in Japanese and English', async () => {
  const ja = (await import('../../web/locales/ja/ui.json')).default;
  const en = (await import('../../web/locales/en/ui.json')).default;
  expect(ja.workspacePages.move.noContractTitle).toBe('Pleiad Plus の契約がありません');
  expect(ja.settings.plus.getPlus).toBe('Pleiad Plus にする');
  expect(en.workspacePages.move.noContractTitle).toBe('No Pleiad Plus contract');
  expect(en.workspacePages.move.noContract).toBe('No contract');
});
