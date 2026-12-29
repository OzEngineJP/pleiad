import { expect, test, vi } from 'vitest';
import { openPageKeep, pageRecords } from '../../web/page-keep.mjs';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { PageKeep, PageDraft } from '../../web/ui/workspace-pages/keep';
import { recoverRow } from '../../web/ui/workspace-pages/database/queries';

const pc = { kind: 'this-pc', id: 'pc' };
const server = { kind: 'server', id: 'server:one' };
const draft: PageDraft = { kind: 'page', id: 'page', field: 'title:page', original: 'before', value: 'after', revision: 3, requestId: 'edit' };

function storage() {
  const db = { transaction() { throw new DOMException('full', 'QuotaExceededError'); } };
  return pageRecords(db, [], [], 160);
}

test('an unconfirmed owner cannot open any records', async () => {
  expect(await openPageKeep('pending')).toBeUndefined();
});

test('eviction starts with the oldest copy, even across hosts, but never discards an edit', () => {
  const records = storage();
  const left = records.bind('a', 'b', pc);
  const right = records.bind('a', 'c', server);
  left.draft(draft);
  left.copy('tree', 'older');
  right.copy('tree', 'recent');
  right.copy('body', 'newest');
  expect(left.read('tree')).toBeUndefined();
  expect(right.read('tree')).toBe('recent');
  expect(left.restored).toEqual([draft]);
  expect(records.bind('a', 'b', server).restored).toEqual([]);
  expect(records.bind('z', 'b', pc).restored).toEqual([]);
  expect(records.bind('a', 'c', pc).read('tree')).toBeUndefined();
  const next = { ...draft, value: 'next', requestId: 'newer' };
  left.draft(next);
  left.finish(draft);
  expect(left.restored).toEqual([next]);
});

test('removing a pairing or losing permission drops copies and rejects late reads', () => {
  const records = storage();
  const keep = records.bind('a', 'b', pc);
  keep.draft(draft);
  keep.copy('tree', ['page']);
  records.prune('a', new Map());
  expect(records.last('a', 'b')).toBeUndefined();
  keep.copy('tree', ['page']);
  keep.revoke();
  keep.copy('tree', ['late']);
  expect(records.last('a', 'b')).toBeUndefined();
  expect(keep.restored).toEqual([draft]);
});

test('the in-memory queue can still save a title with no disk space', async () => {
  const keep: PageKeep = storage().bind('a', 'b', pc);
  let page = { id: 'page', title: 'before', revision: 3, blocks: [] };
  const request = vi.fn(async (op: string) => {
    if (op === 'updatePage') page = { ...page, title: 'after', revision: 4 };
    return page;
  });
  const store = createPagesStore({ pageHost: { id: 'b', name: 'B', keep, saveFailed: vi.fn() }, request });
  await store.openPage('page');
  await store.rename('page', 'after');
  expect(page.title).toBe('after');
  expect(keep.restored).toEqual([]);
});

test('recovery advances the revision only for its own acknowledged edits, in input order', async () => {
  const keep: PageKeep = storage().bind('a', 'b', pc);
  const target = { blockId: 'line', path: [], segment: 0 };
  keep.draft(draft);
  keep.draft({ ...draft, field: 'body', target, requestId: 'write', original: 'line', value: 'line two' });
  const page = { id: 'page', title: 'before', revision: 3, blocks: [
    { type: 'paragraph', attrs: { blockId: 'line' }, content: [{ type: 'text', text: 'line' }] },
  ] };
  const writes: unknown[] = [];
  const request = vi.fn(async (op: string, input: { ifRevision: number }) => {
    if (op === 'getPage') return structuredClone(page);
    writes.push([op, input.ifRevision]);
    page.revision++;
    if (op === 'updatePage') page.title = 'after';
    else page.blocks[0].content[0].text = 'line two';
    return op === 'editBlocks' ? { page } : page;
  });
  createPagesStore({ pageHost: { id: 'b', name: 'B', keep, saveFailed: vi.fn() }, request });
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  expect(writes).toEqual([['updatePage', 3], ['editBlocks', 4]]);
});

test('restore the exact row request once, and never write over a changed row', async () => {
  const keep: PageKeep = storage().bind('a', 'b', pc);
  const cell = { kind: 'row' as const, id: 'r', field: 'row:r', ifVersion: 4, requestId: 'original', patch: { cells: { c: 'new' } } };
  keep.draft(cell);
  const request = vi.fn().mockResolvedValueOnce({ version: 5, values: { c: { value: 'other' } } });
  const client = { request, pageHost: { id: 'b', name: 'B', keep, saveFailed: vi.fn() } };
  await expect(recoverRow(client, cell)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(keep.restored).toEqual([cell]);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({ version: 4 });
  await recoverRow(client, cell);
  expect(request).toHaveBeenLastCalledWith('updateRow', { id: 'r', ifVersion: 4, requestId: 'original', cells: { c: 'new' } });
  expect(keep.restored).toEqual([]);
});
