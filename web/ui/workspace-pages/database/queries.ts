import { useEffect, useState, useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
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
      if (client.pageHost) workspace.cached.set(key, data);
      setResult({ client, key, data: data as T });
    }, error => {
      if (!controller.signal.aborted) setResult({ client, key, error });
    });
    return () => controller.abort();
  }, [client, operation, serialized, key, revision, frozen]);
  const selected = result?.client === client && result.key === key ? result : undefined;
  return { data: frozen ? workspace.cached.get(key) as T | undefined : selected?.data, error: selected?.error, retry: workspace.invalidate };
}

// A pending cell belongs to this PC even if the table is closed and reopened while disconnected.
export function hasRowDrafts(client: DatabaseClient) {
  return Boolean(states.get(client)?.drafts.size);
}

export function withRowDrafts(client: DatabaseClient, rows: ViewRow[]) {
  const drafts = states.get(client)?.drafts;
  if (!drafts?.size) return rows;
  return rows.map(row => {
    const patch = drafts.get(row.id);
    if (!patch) return row;
    const values = { ...row.values };
    for (const [id, value] of Object.entries(patch.cells ?? {})) values[id] = { value };
    return { ...row, title: patch.title ?? row.title, values };
  });
}

export async function writeDatabase<T>(client: DatabaseClient, operation: string, input: Record<string, unknown>,
  { idempotent = false }: { idempotent?: boolean } = {}): Promise<T> {
  const state = stateFor(client);
  const key = JSON.stringify([client.scope?.getSnapshot(), operation, input]);
  const row = client.pageHost && operation === 'updateRow' && typeof input.id === 'string' ? input.id : undefined;
  if (row) state.drafts.set(row, input);
  const requestId = idempotent ? state.uncertain.get(key) ?? crypto.randomUUID() : undefined;
  try {
    const result = await client.request(operation, requestId ? { ...input, requestId } : input);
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
  }
}
