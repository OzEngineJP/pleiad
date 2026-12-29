import { expect, test, vi } from 'vitest';
import { openPageKeep, pageRecords } from '../../web/page-keep.mjs';
import { createPagesStore } from '../../web/ui/workspace-pages/pages-store';
import type { PageKeep, PageDraft } from '../../web/ui/workspace-pages/keep';
import { draftCell, recoverRow, writeDatabase } from '../../web/ui/workspace-pages/database/queries';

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
  keep.draft({ ...draft });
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
  const cell = { kind: 'row' as const, id: 'r', field: 'row:r', ifVersion: 4, requestId: 'original', original: { cells: { c: 'before' } }, patch: { cells: { c: 'new' } } };
  keep.draft(cell);
  const request = vi.fn().mockResolvedValueOnce({ version: 5, values: { c: { value: 'other' } } });
  const client = { request, pageHost: { id: 'b', name: 'B', keep, saveFailed: vi.fn() } };
  await expect(recoverRow(client, cell)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(keep.restored).toEqual([cell]);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({ version: 4, values: { c: { value: 'before' } } });
  await recoverRow(client, cell);
  expect(request).toHaveBeenLastCalledWith('updateRow', { id: 'r', ifVersion: 4, requestId: 'original', cells: { c: 'new' } });
  expect(keep.restored).toEqual([]);
});

const segment = { blockId: 'line', path: [], segment: 0 };
const body = { ...draft, field: 'page:' + JSON.stringify(['line', [], 0]), target: segment };
const table = { ...draft, field: 'table:page:line', table: 'line', value: JSON.stringify({ header: ['column'], rows: [['after']] }) };

function recovery() {
  const keep: PageKeep = storage().bind('a', 'b', pc);
  const page = { id: 'page', title: 'before', revision: 7, blocks: [
    { type: 'paragraph', attrs: { blockId: 'other' }, content: [{ type: 'text', text: 'other' }] },
  ] };
  const row = { id: page.id, title: 'before', version: 4, position: 0, values: { c: { value: 'before' } } };
  const saveFailed = vi.fn();
  const writes: { op: string; input: Record<string, unknown> }[] = [];
  const request = vi.fn(async (op: string, input: Record<string, unknown>) => {
    if (op === 'getPage') return structuredClone(page);
    if (op === 'getRow') return structuredClone(row);
    if (op === 'listComments') return [];
    writes.push({ op, input });
    if (op === 'updateRow') return { ...row, version: ++row.version };
    page.revision++;
    if (op === 'updatePage') { page.title = String(input.title); return structuredClone(page); }
    return { page: structuredClone(page) };
  });
  const start = () => createPagesStore({ pageHost: { id: 'b', name: 'B', keep, saveFailed }, request });
  return { keep, page, row, request, start, writes, saveFailed };
}

test.each([body, table])('retry restores deleted $field at the end, then saves the following edit', async record => {
  const { keep, page, start, writes } = recovery();
  keep.draft({ ...record });
  const store = start();
  await vi.waitFor(() => expect(store.getState().errors.page).toBeTruthy());
  expect(writes).toEqual([]);
  expect(keep.restored).toHaveLength(1);
  void store.rename('page', 'later');
  page.revision++;
  store.retry('page');
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  const block = record === table ? { type: 'markdownTable', attrs: JSON.parse(table.value) }
    : { type: 'paragraph', content: [{ type: 'text', text: 'after' }] };
  expect(writes).toMatchObject([
    { op: 'editBlocks', input: { ifRevision: 8, edits: [{ type: 'insert', at: 1, block }] } },
    { op: 'updatePage', input: { title: 'later', ifRevision: 9 } },
  ]);
});

test.each(['title', 'body'])('a newer revision alone does not conflict with the same $0 value', async field => {
  const { keep, page, start, writes } = recovery();
  page.blocks.push({ type: 'paragraph', attrs: { blockId: 'line' }, content: [{ type: 'text', text: 'before' }] });
  keep.draft({ ...(field === 'title' ? draft : body) });
  start();
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].input.ifRevision).toBe(7);
});

test.each([false, true])('an embedded table preserves changes to other cells, conflicting cell: %s', async conflict => {
  const { keep, page, request, start, writes } = recovery();
  const attrs = { blockId: 'line', header: ['edited', 'other'], rows: [[conflict ? 'changed' : 'before', 'other change']] };
  request.mockResolvedValueOnce({ ...page, blocks: [{ type: 'markdownTable', attrs }] });
  const cells = (text: string) => JSON.stringify({ header: attrs.header, rows: [[text, 'original']] });
  keep.draft({ ...table, original: cells('before'), value: cells('after') });
  const store = start();
  if (conflict) {
    await vi.waitFor(() => expect(store.getState().errors.page).toBeTruthy());
    expect(writes).toEqual([]);
    request.mockResolvedValueOnce({ ...page, blocks: [{ type: 'markdownTable', attrs }] });
    store.retry(page.id);
  }
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].input.edits).toMatchObject([{ type: 'attributes', attributes: { rows: [['after', 'other change']] } }]);
});

test.each(['cell', 'title'])('a changed row with an untouched $0 uses the current version', async field => {
  const { keep, row, start, writes } = recovery();
  const patch = field === 'cell' ? { cells: { c: 'after' } } : { title: 'after' };
  draftCell({ pageHost: { keep, id: 'b', name: 'B', saveFailed: vi.fn() }, request: vi.fn() }, row, patch, field === 'cell' ? 'c' : undefined);
  row.version++;
  if (field === 'cell') row.title = 'someone else';
  else row.values.c.value = 'someone else';
  start();
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].input).toEqual({ ...patch, id: row.id, ifVersion: 5, requestId: expect.any(String) });
});

test.each(['retry', 'replace'])('a conflicting cell releases subsequent row body edits on %s', async action => {
  const { keep, row, start, writes, request, saveFailed } = recovery();
  draftCell({ pageHost: { keep, id: 'b', name: 'B', saveFailed }, request }, row, { cells: { c: 'after' } }, 'c');
  row.version++;
  row.values.c.value = 'another';
  const store = start();
  await vi.waitFor(() => expect(store.getState().errors.page).toBeTruthy());
  expect(writes).toEqual([]);
  await store.openPage('page');
  void store.writeText('page', { ...segment, blockId: 'other' }, 'later');
  row.version++;
  if (action === 'retry') store.retry('page');
  else await writeDatabase(store.screenClient(), 'updateRow', { id: row.id, ifVersion: row.version,
    cells: { c: 'replacement' } }, { idempotent: true });
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  expect(writes.map(item => item.op)).toEqual(['updateRow', 'editBlocks']);
  expect(writes[0].input).toEqual({ id: row.id, ifVersion: 6, requestId: expect.any(String),
    cells: { c: action === 'retry' ? 'after' : 'replacement' } });
});

test('a deleted column keeps its draft without blocking a surviving cell or the body of the same row', async () => {
  const { keep, row, start, request, writes, saveFailed } = recovery();
  // A board move can change both the group and the lane in a single row update.
  keep.draft({ kind: 'row', id: row.id, field: 'move', requestId: 'both', ifVersion: row.version,
    original: { cells: { removed: 'old', c: 'before' } }, patch: { cells: { removed: 'waiting', c: 'new' } } });
  row.version++;
  // A second column disappears between getRow and updateRow.
  keep.draft({ kind: 'row', id: row.id, field: 'race', requestId: 'race', ifVersion: row.version,
    original: { cells: { race: null } }, patch: { cells: { race: 'later' } } });
  const send = request.getMockImplementation()!;
  request.mockImplementation(async (op, input) => {
    if (op === 'getRow') return { ...row, values: { ...row.values, race: { value: null } } };
    if (op === 'updateRow' && Object.keys(input.cells as object).some(key => key !== 'c')) {
      throw Object.assign(new Error('Unknown property'), { code: 'INVALID' });
    }
    return send(op, input);
  });
  const store = start();
  await store.openPage(row.id);
  void store.writeText(row.id, { ...segment, blockId: 'other' }, 'body edit');
  await vi.waitFor(() => expect(store.getState().pending[row.id]).toBe(0));
  expect(writes.map(write => write.op)).toEqual(['updateRow', 'editBlocks']);
  expect(writes[0].input.cells).toEqual({ c: 'new' });
  expect(keep.restored).toHaveLength(2);
  expect(keep.restored).toContainEqual(expect.objectContaining({ patch: { cells: { removed: 'waiting' } } }));
  expect(store.getState().errors[row.id]).toBeUndefined();
  expect(saveFailed).not.toHaveBeenCalled();

  // Once both columns are back, only the pending cells should be sent.
  request.mockImplementation(async (op, input) => op === 'getRow'
    ? { ...row, values: { removed: { value: 'old' }, race: { value: null }, c: { value: 'someone else' } } }
    : send(op, input));
  start();
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  expect(writes.slice(2).map(write => write.input.cells)).toEqual(expect.arrayContaining([{ removed: 'waiting' }, { race: 'later' }]));
  expect(writes).toHaveLength(4);
});

test('retyping a title supersedes its paused recovery without writing the old title', async () => {
  const { keep, page, start, writes } = recovery();
  page.title = 'another';
  keep.draft({ ...draft });
  const store = start();
  await vi.waitFor(() => expect(store.getState().errors.page).toBeTruthy());
  void store.rename(page.id, 'new');
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  expect(writes.map(item => item.input.title)).toEqual(['new']);
});

test.each(['page', 'row'])('a missing %s leaves no stuck job or notice and recovers on next startup', async kind => {
  const { keep, row, start, request, saveFailed, writes } = recovery();
  if (kind === 'page') keep.draft({ ...draft });
  else draftCell({ pageHost: { keep, id: 'b', name: 'B', saveFailed }, request }, row, { title: 'after' });
  request.mockRejectedValueOnce(Object.assign(new Error('deleted'), { code: 'NOT_FOUND' }));
  const store = start();
  await vi.waitFor(() => expect(store.getState().pending.page).toBe(0));
  expect(keep.restored).toHaveLength(1);
  expect(saveFailed).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  start();
  await vi.waitFor(() => expect(keep.restored).toEqual([]));
  expect(writes).toHaveLength(1);
});
