import { useEffect, useState, useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { RowDraft } from '../keep';
import type { RowPatch, ViewRow } from './model';

export type DatabaseClient = {
  pageHost?: import('../workspace-client').WorkspaceClient['pageHost'];
  readOnly?: boolean;
  request(operation: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
  // The workspace host can advance the scope on reconnect or on an access change.
  scope?: { subscribe(listener: () => void): () => void; getSnapshot(): string | number };
  // Changes other screens save to a database (Plus's collab notices). Absent with the local store.
  liveDatabases?: { watch(databaseId: string, onNotice: (notice: { type: string }) => void): () => void };
};

function createDatabaseState() {
  const store = createStore(() => ({ revision: 0 }));
  const uncertain = new Map<string, string>();
  const invalidate = () => store.setState(state => ({ revision: state.revision + 1 }));
  return { store, invalidate, uncertain, cached: new Map<string, unknown>(), drafts: new Map<string, RowPatch>() };
}
const states = new WeakMap<DatabaseClient, ReturnType<typeof createDatabaseState>>();
function stateFor(client: DatabaseClient) {
  let state = states.get(client);
  if (!state) {
    state = createDatabaseState();
    states.set(client, state);
  }
  return state;
}
/** Makes every database screen of this client read again (a row was deleted or brought back from outside the database screen). */
export function refreshDatabaseQueries(client: DatabaseClient) {
  stateFor(client).invalidate();
}
/**
 * Reads the open database again when another screen saves a change to it (a row, a column or a view; and after the notices
 * reconnect, as some may have been missed). A burst of notices reads once.
 */
export function useLiveDatabase(client: DatabaseClient, databaseId: string | undefined, delay = 120) {
  useEffect(() => {
    if (!databaseId || !client.liveDatabases) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = client.liveDatabases.watch(databaseId, () => {
      clearTimeout(timer);
      timer = setTimeout(() => refreshDatabaseQueries(client), delay);
    });
    return () => { clearTimeout(timer); stop(); };
  }, [client, databaseId, delay]);
}
const noSubscription = () => () => {};
const defaultScope = () => 0;
type Query<T> = { client: DatabaseClient; key: string; data?: T; error?: unknown };

export function useDatabaseQuery<T>(client: DatabaseClient, operation: string, input: Record<string, unknown> | null) {
  const workspace = stateFor(client);
  const revision = useStore(workspace.store, state => state.revision);
  const scope = useSyncExternalStore(client.scope?.subscribe ?? noSubscription, client.scope?.getSnapshot ?? defaultScope);
  const serialized = input === null ? null : JSON.stringify(input);
  const key = JSON.stringify([scope, operation, serialized]);
  const [result, setResult] = useState<Query<T>>();
  const frozen = client.pageHost?.offline || client.pageHost?.blocked;
  useEffect(() => {
    if (serialized === null || frozen) return;
    const controller = new AbortController();
    client.request(operation, JSON.parse(serialized), { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      if (client.pageHost) {
        workspace.cached.set(key, data);
        if (['getDatabase', 'getPage', 'getView', 'resolveView', 'getRow'].includes(operation)) {
          client.pageHost.keep?.copy('query:' + key, data);
        }
      }
      setResult({ client, key, data: data as T });
    }, error => {
      if (!controller.signal.aborted) setResult({ client, key, error });
    });
    return () => controller.abort();
  }, [client, operation, serialized, key, revision, frozen]);
  const selected = result?.client === client && result.key === key ? result : undefined;
  return { data: frozen ? (workspace.cached.get(key) ?? client.pageHost?.keep?.read('query:' + key)) as T | undefined : selected?.data, error: selected?.error, retry: workspace.invalidate };
}

// A pending cell belongs to this PC even if the table is closed and reopened while disconnected.
export function hasRowDrafts(client: DatabaseClient) {
  return Boolean(states.get(client)?.drafts.size);
}

// The table displays pending values, but comparisons need the unmodified row from the host.
const sourceRows = new WeakMap<ViewRow, ViewRow>();
export function withRowDrafts(client: DatabaseClient, rows: ViewRow[]) {
  const drafts = states.get(client)?.drafts;
  const waiting = client.pageHost?.keep?.restored.filter((draft): draft is RowDraft => draft.kind === 'row');
  if (!drafts?.size && !waiting?.length) return rows;
  return rows.map(row => {
    const changes = waiting?.filter(item => item.id === row.id).map(item => item.patch) ?? [];
    const current = drafts?.get(row.id);
    if (!changes.length && current) changes.push(current);
    if (!changes.length) return row;
    const values = { ...row.values };
    let title = row.title;
    for (const patch of changes) {
      title = patch.title ?? title;
      for (const [id, value] of Object.entries(patch.cells ?? {})) values[id] = { value };
    }
    const result = { ...row, title, values };
    sourceRows.set(result, row);
    return result;
  });
}

const rowField = (id: string, columns: string[]) => JSON.stringify(['row', id, ...columns]);

function originalValues(row: ViewRow, patch: RowPatch): RowPatch {
  const source = sourceRows.get(row) ?? row;
  return {
    ...(patch.title !== undefined && { title: source.title }),
    ...(patch.cells && { cells: Object.fromEntries(Object.keys(patch.cells).map(key => [key, source.values[key]?.value ?? null])) }),
  };
}

function matches(row: ViewRow, patch: RowPatch) {
  return (patch.title === undefined || row.title === patch.title) && Object.entries(patch.cells ?? {})
    .every(([key, value]) => JSON.stringify(row.values[key]?.value ?? null) === JSON.stringify(value));
}

export function draftCell(client: DatabaseClient | undefined, row: ViewRow, patch: RowPatch | null, column?: string) {
  const keep = client?.pageHost?.keep;
  if (!keep) return;
  const field = rowField(row.id, column ? [column] : []);
  if (!patch) {
    const old = keep.restored.find(item => item.field === field);
    if (old) keep.finish(old);
    return;
  }
  keep.draft({ kind: 'row', id: row.id, field, requestId: crypto.randomUUID(), ifVersion: row.version, patch, original: originalValues(row, patch) });
}

// A board move can change two columns at once. getRow returns even empty cells,
// so a missing key means that column is gone.
function selectColumns(patch: RowPatch, keys: string[], includeTitle: boolean): RowPatch {
  return {
    ...(includeTitle && patch.title !== undefined && { title: patch.title }),
    ...(keys.length && { cells: Object.fromEntries(keys.map(key => [key, patch.cells?.[key] ?? null])) }),
  };
}

export async function recoverRow(client: DatabaseClient, draft: RowDraft, retry = false, rejected?: number): Promise<void> {
  const { id } = draft;
  const keep = client.pageHost?.keep;
  const current = await client.request('getRow', { id, includeValues: true }) as ViewRow;
  if (!keep?.restored.includes(draft)) return;
  const keys = Object.keys(draft.patch.cells ?? {});
  const present = keys.filter(key => Object.hasOwn(current.values, key));
  const missing = keys.filter(key => !Object.hasOwn(current.values, key));
  const fields = present.length + Number(draft.patch.title !== undefined);
  if (!fields || (rejected !== undefined && fields >= rejected)) return;
  const patch = selectColumns(draft.patch, present, true);
  const original = selectColumns(draft.original, present, true);
  if (!matches(current, patch)) {
    if (!retry && current.version !== draft.ifVersion && !matches(current, original)) {
      throw Object.assign(new Error('Row changed'), { code: 'CONFLICT' });
    }
    if (draft.ifVersion !== current.version || missing.length) {
      // Never reuse a receipt for a different request or alter the absent cells' original values.
      draft.ifVersion = current.version;
      const before = originalValues(current, patch);
      draft.original = { ...draft.original, ...before, cells: { ...draft.original.cells, ...before.cells } };
      draft.requestId = crypto.randomUUID();
      keep.draft(draft);
    }
    try {
      await client.request('updateRow', { id, ifVersion: current.version, ...patch, requestId: draft.requestId });
    } catch (error) {
      // A column can disappear after getRow. Only retry if the set of columns shrank.
      if ((error as { code?: string })?.code !== 'INVALID' || fields < 2) throw error;
      return recoverRow(client, draft, false, fields);
    }
  }
  if (!missing.length) keep.finish(draft);
  else if (keep.restored.includes(draft)) {
    keep.draft({ ...draft, patch: selectColumns(draft.patch, missing, false),
      original: selectColumns(draft.original, missing, false), requestId: crypto.randomUUID() });
  }
}

export async function writeDatabase<T>(client: DatabaseClient, operation: string, input: Record<string, unknown>,
  { idempotent = false, original }: { idempotent?: boolean; original?: ViewRow } = {}): Promise<T> {
  const state = stateFor(client);
  const key = JSON.stringify([client.scope?.getSnapshot(), operation, input]);
  const row = client.pageHost && operation === 'updateRow' && typeof input.id === 'string' ? input.id : undefined;
  if (row) state.drafts.set(row, input);
  const requestId = idempotent ? state.uncertain.get(key) ?? crypto.randomUUID() : undefined;
  const keep = client.pageHost?.keep;
  const patch = { title: input.title as string | undefined, cells: input.cells as RowPatch['cells'] };
  const draft: RowDraft | undefined = row && keep && requestId && typeof input.ifVersion === 'number' &&
    (input.cells || input.title !== undefined) ? {
      kind: 'row', field: rowField(row, Object.keys(input.cells ?? {})), id: row, ifVersion: input.ifVersion, requestId,
      patch, original: original ? originalValues(original, patch) : {},
    } : undefined;
  if (draft) keep?.draft(draft);
  try {
    const result = await client.request(operation, requestId ? { ...input, requestId } : input);
    if (draft) keep?.finish(draft);
    if (row && state.drafts.get(row) === input) state.drafts.delete(row);
    state.uncertain.delete(key);
    state.invalidate();
    return result as T;
  } catch (error) {
    // A failed write can finish after the person has switched PCs and closed this table.
    client.pageHost?.saveFailed();
    const rejected = error instanceof Error && 'code' in error
      && (!('status' in error) || (Number(error.status) >= 400 && Number(error.status) < 500));
    if (requestId && !rejected) state.uncertain.set(key, requestId);
    else state.uncertain.delete(key);
    if (rejected && ['CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(String(error.code))) state.invalidate();
    throw error;
  } finally {
    if (draft) client.pageHost?.recovery?.replaced(draft.id);
  }
}
