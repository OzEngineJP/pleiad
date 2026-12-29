import { t } from '../../i18n.mjs';
import { createWorkspaceUiStore } from '../data/ui-store.mjs';
import { mergeTable, rememberTitle, type Draft, type PageDraft } from './keep';
import { refreshDatabaseQueries, recoverRow } from './database/queries';
import type { CursorSelection, LivePage, PagePeer } from '../data/workspace-http';
import type { WorkspaceClient } from './workspace-client';
import { personalLocation, placeOfKind } from './page-location';
import { type Block, type Comment, type Edit, type Page, type PageDocument, type Segment, type Selection, type TrashEntry,
  moveTarget, newId, paragraph, rebaseText, segments, textSplice } from './model';

export type SyncState = {
  status: string; dirty: boolean; code?: string;
  quota?: { kind: string; limit: number };
};
/** Comments, sharing and co-editing exist only for pages kept on Plus. */
export type KeptOn = 'this-pc' | 'server' | 'plus';
export const textFieldKey = ({ blockId, path, segment }: Segment) => JSON.stringify([blockId, path, segment]);
type State = {
  pages: Page[]; treeReady: boolean; treeError?: string;
  /** Where the pages of the list are kept (place.status for personal workspaces). */
  keptOn?: KeptOn;
  docs: Record<string, PageDocument>; comments: Record<string, Comment[]>;
  /** Ids from before a move, and the id the host answered them with: the screen goes there (index.tsx Document). */
  moved: Record<string, string | undefined>;
  /** Pages in the trash whose deletion this screen knows. Kept while the deleted page stays open, until undo or purge. */
  trashed: Record<string, Deletion | undefined>;
  errors: Record<string, string | undefined>; pending: Record<string, number>;
  creatingUnder: Record<string, string | undefined>;
  /** Text still in this PC's save queue, also shown if the editor reopens before the save succeeds. */
  pendingText: Record<string, Record<string, { value: string; target: Segment; restoring?: boolean }> | undefined>;
  titles: Record<string, string | undefined>; sync: Record<string, SyncState>;
  focusTitle?: string;
  /**
   * Ids whose error retrying cannot fix: Plus answered READ_ONLY (the workspace is scheduled for deletion, so every write is refused),
   * or the id is a page Plus refused to create (it was taken off the screen again; only the reason stays). Those errors offer no "retry".
   */
  final: Record<string, true | undefined>;
  /** Pages held as a live copy (co-editing): what this person may do with the body. Absent: edits go out one operation at a time. */
  live: Record<string, 'read' | 'edit' | undefined>;
  /** Pages held as a live copy: the other people who have it open (one per person), with where each is editing. */
  presence: Record<string, PagePeer[] | undefined>;
};
/** One page's live copy: how many views have it open, and the copy once it has caught up with what was saved before it. */
type Live = { refs: number; page?: LivePage; ready: boolean; closeTimer?: ReturnType<typeof setTimeout>;
  commentTimer?: ReturnType<typeof setTimeout> };
/** What a deletion leaves behind: enough to undo it and to move the screen off the deleted page. */
export type Deletion = {
  id: string; title: string; kind: Page['kind']; parentId: string | null; next: string | null;
  deletionId: string; pageIds: string[];
};
type Job = { recovery?: Draft; run: () => Promise<void>; key?: string; started?: boolean; resolve: () => void; reject?: (error: unknown) => void };
const treeKey = 'tree';
/** Answers to creating a page that retrying cannot turn into a yes: read-only workspace, no right to write, no room, or the workspace is gone. */
const refusing = new Set(['READ_ONLY', 'FORBIDDEN', 'UNAUTHORIZED', 'QUOTA_EXCEEDED', 'CAPACITY', 'NOT_FOUND', 'GENERATION', 'SCOPE']);
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? '';
/** Whether the error shown for `id` can offer "retry": not after READ_ONLY, and not for a page Plus refused to create. */
export const retryable = (state: Pick<State, 'final'>, ...ids: (string | undefined)[]) => ids.every(id => !state.final[id ?? '']);

const askedList = { all: true, showInternal: true };

export type PageLocation = () => Promise<{ current: { kind: KeptOn; id?: string | null; link?: string } }>;

export function createPagesStore(base: WorkspaceClient, location?: PageLocation) {
  const keep = base.pageHost?.keep;
  const cached = base.pageHost?.offline && keep?.read('tree') as Page[] | undefined;
  const store = createWorkspaceUiStore<State>({
    pages: cached || [], treeReady: Boolean(cached), docs: {}, moved: {}, comments: {}, trashed: {}, errors: {}, pending: {}, pendingText: {}, creatingUnder: {}, titles: {}, sync: {}, final: {}, live: {}, presence: {},
  });
  // Bind all operations, including direct links, search and trash, to the same workspace.
  // A failed status read must never redirect a write to a different store.
  async function resolveLocation(): Promise<KeptOn> {
    await base.workspaces?.ready();
    const workspace = base.workspaces?.getState();
    if (workspace) {
      const current = workspace.items.find(item => item.id === workspace.current);
      if (!current) throw new Error('Workspace unavailable');
      if (current.group !== 'personal') return 'plus';
    }
    const { kind, id } = await personalLocation(location);
    lastPlace = id ?? kind;
    return kind;
  }
  // Keep the edit queues and the editor mounted across moves. A read started
  // before the switch must finish before we request the replacement tree.
  let lastPlace: string | undefined;
  async function refreshLocation() {
    if (!base.places) return;
    await reads.get('location')?.catch(() => {});
    const before = store.getState().keptOn;
    if (!before && !store.getState().treeError) return;
    const previous = lastPlace;
    const after = await destination().catch(() => undefined);
    if (!after) {
      set({ keptOn: undefined, treeError: t('workspacePages.pages.listLoadFailed') });
      return;
    }
    const state = store.getState();
    const moved = Boolean(before) && (before !== after || previous !== lastPlace);
    const retryPages = new Set(Object.keys(state.errors).filter(id => state.errors[id] && failedReads.has(id) && !queues.has(id)));
    if (moved) for (const [id, entry] of lives) if (entry.refs) retryPages.add(id);
    if (!moved && !state.treeError && !retryPages.size) return;
    if (moved) {
      for (const [id, entry] of lives) {
        if (entry.page) endLive(id, entry);
      }
    }
    if (moved || state.treeError) {
      await reads.get(treeKey);
      await loadTree();
      refreshViews();
    }
    for (const id of retryPages) {
      // Read again like "retry": a failure from before the place was back no longer applies
      if (!queues.has(id)) { clearError(id); void showPage(id); }
    }
  }

  function destination() {
    return readOnce('location', async () => {
      const kind = await resolveLocation();
      set({ keptOn: kind });
      return kind;
    });
  }
  const client: WorkspaceClient = !base.places ? base : Object.assign(Object.create(base) as WorkspaceClient, {
    async request<T>(operation: string, input?: Record<string, unknown>, options?: { signal?: AbortSignal }) {
      const kind = reads.has('location') ? await destination() : store.getState().keptOn ?? await destination();
      return base.request<T>(operation, { ...input, place: placeOfKind(kind) }, options);
    },
  });
  /** Why Plus refused to create the page, by page id: whoever waited for the page to exist gets the same answer. */
  const whyRefused = new Map<string, unknown>();
  const lives = new Map<string, Live>();
  /** The live copy that edits of this page go to (once it has caught up), else undefined: the operation path. */
  const liveOf = (id: string) => {
    const entry = lives.get(id);
    return entry?.ready ? entry.page : undefined;
  };
  const queues = new Map<string, Job[]>();
  const failedReads = new Set<string>();
  const running = new Set<string>();
  const reads = new Map<string, Promise<unknown>>();
  const creating = new Map<string, { page: Page; saved: Promise<void>; queueId: string }>();
  const set = store.setState;

  function readOnce<T>(key: string, read: () => Promise<T>) {
    let request = reads.get(key) as Promise<T> | undefined;
    if (!request) {
      request = read().finally(() => reads.delete(key));
      reads.set(key, request);
    }
    return request;
  }

  function receivePage(page: Page) {
    set(state => ({
      pages: state.pages.some(previous => previous.id === page.id)
        ? state.pages.map(previous => previous.id === page.id ? page : previous) : [...state.pages, page],
      docs: state.docs[page.id] ? { ...state.docs, [page.id]: { ...state.docs[page.id], ...page } } : state.docs,
    }));
  }

  const onPlus = () => (store.getState().keptOn ?? 'plus') === 'plus';

  function loadTree() {
    return readOnce(treeKey, async () => {
      try {
        const pages = await client.request<Page[]>('listPages', askedList);
        keep?.copy('tree', pages);
        const loaded = new Set(pages.map(page => page.id));
        set({ pages: [...pages, ...[...creating.values()].map(item => item.page).filter(page => !loaded.has(page.id))],
          treeReady: true, treeError: undefined });
      } catch {
        set({ treeReady: true, treeError: t('workspacePages.pages.listLoadFailed') });
      }
    });
  }

  async function loadComments(id: string) {
    if (!onPlus()) return;
    const comments = await client.request<Comment[]>('listComments', { pageId: id });
    set(state => ({ comments: { ...state.comments, [id]: comments } }));
  }

  /** Waits until a page that is still being created exists on the server. Throws the answer when Plus refused it (the page was taken off the screen). */
  async function exists(id: string) {
    await creating.get(id)?.saved;
    if (whyRefused.has(id)) throw whyRefused.get(id);
  }

  async function loadPage(id: string) {
    await exists(id);
    return readOnce(id, async () => {
      const input = { id, includeEmptyText: true };
      let doc = await client.request<PageDocument>('getPage', input);
      // A link from before a move: the host answered with the page it is now. Nothing is kept or written under the old id
      if (doc.id !== id) {
        set(state => ({ moved: { ...state.moved, [id]: doc.id } }));
        return doc;
      }
      if (doc.blocks.some(block => !block.attrs?.blockId)) {
        await client.request('editBlocks', { id, ifRevision: doc.revision, edits: [{ type: 'ensureBlockIds' }] });
        doc = await client.request<PageDocument>('getPage', input);
      }
      // A live copy is the newer body: the operation's answer only refreshes the page's details
      const page = liveOf(id);
      if (page) doc = { ...doc, blocks: page.blocks() as Block[] };
      // If another editor removed the block, keep the old body under the pending text.
      // The next write must still meet its original revision check.
      const drafts = store.getState().pendingText[id];
      if (drafts && Object.values(drafts).some(draft => !draft.restoring && fieldText(doc, draft.target) === undefined)) {
        throw Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
      }
      keep?.copy('page:' + id, doc);
      set(state => ({ docs: { ...state.docs, [id]: doc } }));
      receivePage(doc);
      return doc;
    });
  }

  /** `unknown` is what to say when the answer names no reason: a page that was only being opened has no change to lose. */
  function errorFor(error: unknown, unknown: string) {
    const code = codeOf(error);
    // The workspace is scheduled for deletion: Plus reads it and refuses every write. Not an overlap with someone else's change.
    if (code === 'UPDATE_REQUIRED' || code === 'update_required') return t('settings.plus.needsUpdate');
    if (code === 'READ_ONLY') return t('workspacePages.pages.readOnly');
    if (code === 'CONFLICT') return t('workspacePages.pages.conflict');
    if (code === 'QUOTA_EXCEEDED' || code === 'CAPACITY') return t('workspacePages.pages.quotaExceeded');
    // Plus が、本文に足したリンク先（ページ・ファイル・データベース）を見つけられない・読めないと断った
    if (code === 'INVALID' && (error as { message?: string })?.message === 'invalid_reference') return t('workspacePages.pages.referenceUnavailable');
    if (['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE'].includes(code ?? '')) {
      return t('workspacePages.pages.unavailable');
    }
    return unknown;
  }

  function clearError(id: string) {
    set(state => ({ errors: { ...state.errors, [id]: undefined }, final: { ...state.final, [id]: undefined } }));
  }

  /** Shows why `id` could not be read or saved. After READ_ONLY (or for a page Plus refused to create) asking again gets the same answer, so no "retry". */
  function fail(id: string, error: unknown, unknown = t('workspacePages.pages.saveFailed')) {
    const final = ['READ_ONLY', 'UPDATE_REQUIRED', 'update_required'].includes(codeOf(error) ?? '') || whyRefused.has(id) || undefined;
    set(state => ({ errors: { ...state.errors, [id]: errorFor(error, unknown) }, final: { ...state.final, [id]: final } }));
  }

  async function showPage(id: string) {
    try {
      if ((await loadPage(id)).id !== id) return;
      await loadComments(id);
      failedReads.delete(id);
    } catch (error) {
      // A change that could not be saved is still waiting: keep saying that
      if (!(queues.has(id) && store.getState().errors[id])) {
        failedReads.add(id);
        fail(id, error, t('settings.plus.loadFailed'));
      }
      return;
    }
    const entry = lives.get(id);
    if (entry && !entry.page) void startLive(id, entry);
  }

  /** A view opened the page. With client.live, the body is held as a live copy while any view has it open. */
  function openPage(id: string) {
    if (client.live) {
      let entry = lives.get(id);
      if (!entry) lives.set(id, entry = { refs: 0, ready: false });
      entry.refs += 1;
      clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
    }
    if (base.pageHost?.offline && !store.getState().docs[id]) {
      const doc = keep?.read('page:' + id) as PageDocument | undefined;
      if (doc) set(state => ({ docs: { ...state.docs, [id]: doc } }));
    }
    // Reopening a waiting draft must not advance its revision past a concurrent edit.
    if (base.pageHost && (queues.has(id) || base.pageHost.blocked) && store.getState().docs[id]) return Promise.resolve();
    return showPage(id);
  }

  /** The view closed the page. The copy is kept a moment (the same page often opens again), then sends what is left and closes. */
  function closePage(id: string) {
    const entry = lives.get(id);
    if (!entry || --entry.refs > 0) return;
    entry.closeTimer = setTimeout(() => {
      if (entry.refs > 0 || lives.get(id) !== entry) return;
      if (!base.pageHost || !entry.page) {
        lives.delete(id);
        endLive(id, entry);
        return;
      }
      // The remote copy owns its pending operations even after the editor is off screen.
      const page = entry.page;
      void page.flush().then(() => {
        if (entry.refs || lives.get(id) !== entry) return;
        lives.delete(id);
        endLive(id, entry);
      }, error => {
        fail(id, error);
        base.pageHost?.saveFailed();
      });
    }, 1_000);
  }

  function endLive(id: string, entry: Live) {
    clearTimeout(entry.commentTimer);
    const page = entry.page;
    entry.page = undefined;
    entry.ready = false;
    set(state => state.live[id] || state.presence[id] ? { live: { ...state.live, [id]: undefined }, presence: { ...state.presence, [id]: undefined } } : state);
    if (page) void page.flush().catch(() => {}).finally(() => page.close());
  }

  /** The body on screen follows the live copy. */
  function publish(id: string, page: LivePage) {
    set(state => state.docs[id] ? { docs: { ...state.docs, [id]: { ...state.docs[id], blocks: page.blocks() as Block[] } } } : state);
  }

  async function startLive(id: string, entry: Live) {
    const doc = store.getState().docs[id];
    if (!client.live || !onPlus() || !doc || doc.kind === 'database' || !(doc.generation > 0)) return;
    const current = () => lives.get(id) === entry && entry.page === page;
    const page: LivePage = client.live.open({ id, generation: doc.generation, databaseViews: (doc as { databaseViews?: unknown[] }).databaseViews }, {
      onChange: () => {
        if (!entry.ready || !current()) return;
        publish(id, page);
        // Comment ranges move with the text: read them again now and then while it changes
        if (store.getState().comments[id]?.length && !entry.commentTimer) {
          entry.commentTimer = setTimeout(() => {
            entry.commentTimer = undefined;
            if (current()) void loadComments(id).catch(() => {});
          }, 1_500);
        }
      },
      onState: state => {
        if (!current()) return;
        setSyncState(id, state);
        if (!state.dirty && entry.ready && liveDrafts.size) {
          for (const [key, draft] of liveDrafts) if (draft.id === id) {
            keep?.finish(draft);
            liveDrafts.delete(key);
          }
          keep?.copy('page:' + id, store.getState().docs[id]);
        }
        if (state.status === 'blocked') {
          // The access was taken away or the page was made again: stop writing, and say so
          fail(id, state);
          set(previous => ({ live: entry.ready ? { ...previous.live, [id]: 'read' } : previous.live,
            presence: { ...previous.presence, [id]: undefined } }));
          return;
        }
        const access = page.access();
        if (entry.ready && access && store.getState().live[id] !== access) set(previous => ({ live: { ...previous.live, [id]: access } }));
      },
      onPresence: peers => {
        if (!current()) return;
        set(previous => ({ presence: { ...previous.presence, [id]: peers } }));
      },
      onStructure: structure => {
        if (!current()) return;
        if (structure.type === 'comments') void loadComments(id).catch(() => {});
        else void loadTree().then(() => {
          const latest = store.getState().pages.find(item => item.id === id);
          if (latest && current()) receivePage(latest);
        });
      },
    });
    entry.page = page;
    try {
      await page.ready;
      // Edits made before the copy was ready went out as operations: let them finish, then take what they saved.
      // An edit can still go out while the copy refreshes, and the refresh may have read the page before that edit was saved:
      // take the copy only when no operation is in flight and the refresh saw every operation that finished while it ran.
      for (;;) {
        while (current() && queues.has(id) && running.has(id)) await new Promise(resolve => setTimeout(resolve, 50));
        if (!current()) return;
        const revision = store.getState().docs[id]?.revision;
        await page.refresh();
        if (!current()) return;
        if (!(queues.has(id) && running.has(id)) && store.getState().docs[id]?.revision === revision) break;
      }
      entry.ready = true;
      const access = page.access();
      // Blocks without an id are named by their place ("legacy-<n>"), which moves as others edit: give them ids first
      if (access === 'edit' && page.blocks().some(block => /^legacy-/.test(String((block as Block).attrs?.blockId ?? '')))) {
        try { page.edit([{ type: 'ensureBlockIds' }]); } catch { /* the place names still work */ }
      }
      publish(id, page);
      set(state => ({ live: { ...state.live, [id]: access } }));
      setSyncState(id, page.status());
    } catch {
      if (entry.page === page) {
        entry.page = undefined;
        entry.ready = false;
      }
      page.close();
    }
  }

  function flush(id: string) {
    const queue = queues.get(id);
    if (!queue?.length || running.has(id)) return;
    running.add(id);
    clearError(id);
    void (async () => {
      try {
        while (queue.length) {
          const job = queue[0];
          job.started = true;
          try {
            await job.run();
            job.resolve();
          } catch (error) {
            if (!job.reject) throw error;
            fail(id, error);
            job.reject(error);
          }
          queue.shift();
          set(state => ({ pending: { ...state.pending, [id]: queue.length } }));
        }
        queues.delete(id);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (!base.pageHost && ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE'].includes(code ?? '')) {
          set(state => {
            const docs = { ...state.docs };
            const comments = { ...state.comments };
            delete docs[id];
            delete comments[id];
            return { docs, comments };
          });
        }
        fail(id, error);
        base.pageHost?.saveFailed();
      } finally {
        running.delete(id);
      }
    })();
  }

  function superseded(id: string) {
    const draft = queues.get(id)?.[0]?.recovery;
    return draft && !keep?.restored.includes(draft);
  }

  function enqueue(id: string, run: Job['run'], key?: string, retryOnFailure = true, recovery?: Draft) {
    if (!queues.has(id)) queues.set(id, []);
    const queue = queues.get(id)!;
    const previous = queue.at(-1);
    const promise = new Promise<void>((resolve, reject) => {
      if (key && previous?.key === key && !previous.started) {
        const settled = previous.resolve;
        previous.run = run;
        previous.resolve = () => { settled(); resolve(); };
        if (!retryOnFailure) {
          const rejected = previous.reject;
          previous.reject = error => { rejected?.(error); reject(error); };
        }
      } else queue.push({ run, key, recovery, resolve, reject: retryOnFailure ? undefined : reject });
    });
    set(state => ({ pending: { ...state.pending, [id]: queue.length } }));
    if (superseded(id) || !store.getState().errors[id] || (!retryOnFailure && !queue[0].started)) flush(id);
    return promise;
  }

  // An acknowledged write also advances the starting revision of edits queued behind it.
  // Never do this for a read, which might include somebody else's changes.
  function acknowledged(id: string, from: number, to: number, field?: string, value?: string) {
    if (!keep || from === to) return;
    for (const next of keep.restored) {
      if (next.kind !== 'page' || next.id !== id || next.revision !== from) continue;
      next.revision = to;
      if (next.field === field && value !== undefined) next.original = value;
      keep.draft(next);
    }
  }

  async function updateBlocks(id: string, build: (doc: PageDocument) => Edit[]) {
    await exists(id);
    const current = store.getState().docs[id] ?? await loadPage(id);
    const edits = build(current);
    if (!edits.length) return;
    const page = liveOf(id);
    if (page) {
      // The page is open as a live copy: the edit goes into it, and this waits until Plus has it
      page.edit(edits);
      await page.flush();
      return;
    }
    try {
      const result = await client.request<{ page: Page }>('editBlocks', { id, ifRevision: current.revision, edits });
      receivePage(result.page);
      if (keep) {
        const change = edits[0];
        if (edits.length === 1 && change.type === 'text') {
          const before = fieldText(current, change) ?? '';
          acknowledged(id, current.revision, result.page.revision, id + ':' + textFieldKey(change),
            before.slice(0, change.at) + change.insert + before.slice(change.at + change.remove));
        } else acknowledged(id, current.revision, result.page.revision);
      }
    } catch (error) {
      if (codeOf(error) === 'CONFLICT') {
        const latest = (error as { latest?: PageDocument }).latest;
        // The reply may have been lost after the host committed this exact change.
        const change = edits[0];
        if (latest && edits.length === 1 && change.type === 'text') {
          const before = fieldText(current, change);
          if (before !== undefined && fieldText(latest, change) ===
              before.slice(0, change.at) + change.insert + before.slice(change.at + change.remove)) {
            receivePage(latest);
            return;
          }
        }
        await loadPage(id);
      }
      throw error;
    }
  }

  function edit(id: string, change: (doc: PageDocument) => Edit[], key?: string, refreshComments = true): Promise<void> {
    const page = liveOf(id);
    if (page) {
      // Co-editing: the edit goes into the live copy at once (the screen follows it) and is sent shortly after with others' edits merged
      try {
        const edits = change(store.getState().docs[id]);
        if (edits.length) page.edit(edits);
        return Promise.resolve();
      } catch (error) {
        fail(id, error);
        // like a queued edit that failed: it does not settle (the error is on screen)
        return new Promise(() => {});
      }
    }
    let committed = false;
    return enqueue(id, async () => {
      if (!committed) {
        await updateBlocks(id, change);
        committed = true;
      }
      const revision = store.getState().docs[id]?.revision;
      const latest = await loadPage(id);
      // A read following a successful write can itself span a disconnect. Do not build the
      // next queued edit on top of a revision the person never saw.
      if (base.pageHost && (queues.get(id)?.length ?? 0) > 1 && revision !== latest.revision) {
        throw Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
      }
      if (refreshComments && store.getState().comments[id]?.length) await loadComments(id);
    }, key);
  }

  /** `observe` sees the page and the edits just before they are made (the editor's Ctrl+Z history works out how to take them back from it). */
  function insert(id: string, block: Block, before?: string, replace?: string, observe?: (doc: PageDocument, edits: Edit[]) => void) {
    const blockId = newId();
    const value = { ...block, attrs: { ...block.attrs, blockId } };
    return {
      blockId,
      saved: edit(id, doc => {
        if (doc.blocks.some(item => item.attrs?.blockId === blockId)) return [];
        const index = doc.blocks.findIndex(item => item.attrs?.blockId === (replace ?? before));
        const at = index < 0 ? doc.blocks.length : index;
        const edits: Edit[] = [...(replace && index >= 0 ? [{ type: 'delete' as const, blockId: replace }] : []),
          { type: 'insert', block: value, at }];
        observe?.(doc, edits);
        return edits;
      }),
    };
  }

  function tableValue(doc: PageDocument, blockId: string) {
    const block = doc.blocks.find(item => item.attrs?.blockId === blockId);
    if (block?.type !== 'markdownTable') return;
    const { header = [], rows = [] } = block.attrs ?? {};
    return JSON.stringify({ header, rows });
  }

  function writeTable(id: string, table: string, patch: Block['attrs'], save: () => Promise<void>) {
    if (!keep) return save();
    const doc = store.getState().docs[id];
    const draft: PageDraft = { field: 'table:' + id + ':' + table, kind: 'page', id, table,
      original: tableValue(doc, table) ?? '', value: JSON.stringify(patch), revision: doc.revision, requestId: newId() };
    keep.draft(draft);
    if (liveOf(id)) liveDrafts.set(draft.field, draft);
    return save().then(() => { if (!liveDrafts.has(draft.field)) keep.finish(draft); });
  }

  function rememberText(id: string, target: Segment, value: string) {
    if (!keep) return;
    const doc = store.getState().docs[id];
    const field = id + ':' + textFieldKey(target);
    const { blockId, path, segment } = target;
    const draft: PageDraft = { field, id, kind: 'page', target: { blockId, path, segment },
      revision: doc.revision, original: fieldText(doc, target) ?? '', value, requestId: newId() };
    keep.draft(draft);
    return draft;
  }

  const liveDrafts = new Map<string, PageDraft>();
  /**
   * Co-editing: writes what the person typed into the live copy, and returns the field's text after it. `base` is the text the field
   * showed before the typing; when others' edits arrived since, the typing is moved across them (rebaseText) so neither is lost.
   * Undefined when the page is not live (use writeText).
   */
  function typeText(id: string, target: Segment, value: string, base?: string) {
    if (!liveOf(id)) return undefined;
    const { blockId, path, segment } = target;
    let block = store.getState().docs[id]?.blocks.find(candidate => candidate.attrs?.blockId === blockId);
    for (const index of path) block = block?.content?.[index];
    if (!block) return value;
    const current = segments(block)[segment]?.map(part => part.text ?? '').join('') ?? '';
    const merged = base !== undefined && base !== current ? rebaseText(base, value, current) : value;
    if (merged !== current) {
      const draft = rememberText(id, target, merged);
      if (draft) liveDrafts.set(draft.field, draft);
      void edit(id, () => [{ type: 'text', blockId, path, segment, ...textSplice(current, merged) }]);
    }
    return merged;
  }

  function fieldText(doc: PageDocument, { blockId, path, segment }: Segment) {
    let block = doc.blocks.find(candidate => candidate.attrs?.blockId === blockId);
    for (const index of path) block = block?.content?.[index];
    return block && (segments(block)[segment]?.map(part => part.text ?? '').join('') ?? '');
  }

  function writeText(id: string, target: Segment, value: string) {
    if (typeText(id, target, value) !== undefined) return Promise.resolve();
    const { blockId, path, segment } = target;
    const key = textFieldKey(target);
    const record = rememberText(id, target, value);
    const saved = edit(id, doc => {
      const before = fieldText(doc, target);
      if (before === undefined) {
        if (base.pageHost) throw Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
        return [];
      }
      return before === value ? [] : [{ type: 'text', blockId, path, segment, ...textSplice(before, value) }];
    }, key);
    if (!base.pageHost) return saved;
    const draft = { value, target: { blockId, path, segment } };
    set(state => ({ pendingText: { ...state.pendingText, [id]: { ...state.pendingText[id], [key]: draft } } }));
    if (record) void saved.then(() => keep?.finish(record));
    return saved.then(() => set(state => {
      if (state.pendingText[id]?.[key] !== draft) return state;
      const fields = { ...state.pendingText[id] };
      delete fields[key];
      return { pendingText: { ...state.pendingText, [id]: Object.keys(fields).length ? fields : undefined } };
    }));
  }

  function draftTitle(id: string, text: string | null) {
    if (!keep) return;
    const state = store.getState();
    const page = state.docs[id] ?? state.pages.find(page => page.id === id);
    return page && rememberTitle(keep, page, text);
  }

  function rename(id: string, title: string) {
    const record = draftTitle(id, title);
    const state = store.getState();
    let revision = creating.has(id) || (base.pageHost && queues.has(id)) ? undefined : (state.docs[id] ?? state.pages.find(page => page.id === id))?.revision;
    const keepDraft = Boolean(base.pageHost);
    set(state => ({ titles: { ...state.titles, [id]: title } }));
    return enqueue(id, async () => {
      try {
        await exists(id);
        const current = store.getState().docs[id] ?? store.getState().pages.find(page => page.id === id) ?? await loadPage(id);
        const page = await client.request<Page>('updatePage',
          { id, title, ifRevision: revision ?? current.revision });
        receivePage(page);
        if (record) {
          keep?.finish(record);
          acknowledged(id, revision ?? current.revision, page.revision, record.field, title);
          const state = store.getState();
          if (state.docs[id]) keep?.copy('page:' + id, state.docs[id]);
          if (state.treeReady) keep?.copy('tree', state.pages);
        }
      } catch (error) {
        // After a conflict, an explicit retry uses the refreshed revision.
        if ((error as { code?: string })?.code === 'CONFLICT') {
          const latest = await loadPage(id).catch(() => undefined);
          if (keepDraft && latest) revision = latest.revision;
        }
        if (keepDraft) throw error;
        clearTitle();
        throw error;
      }
      clearTitle();
    }, 'title', keepDraft);

    function clearTitle() {
      set(state => state.titles[id] === title ? { titles: { ...state.titles, [id]: undefined } } : state);
    }
  }

  function create(parentId: string | null, database = false, inline = false, before?: string) {
    const id = newId();
    const requestId = newId();
    const placeId = newId();
    const queueId = parentId ?? treeKey;
    const now = new Date().toISOString();
    const page: Page = { id, parentId, title: '', kind: database ? 'database' : 'page', inline,
      position: Math.max(-1, ...store.getState().pages.filter(item => item.parentId === parentId).map(item => item.position)) + 1,
      generation: 0, revision: 0, createdAt: now, updatedAt: now };
    receivePage(page);
    set(state => ({ docs: { ...state.docs, [id]: { ...page, blocks: [] } },
      creatingUnder: { ...state.creatingUnder, [id]: queueId }, focusTitle: id }));
    const finishCreation = () => set(state => ({ creatingUnder: { ...state.creatingUnder, [id]: undefined } }));
    let created = false;
    let position: number | undefined;
    const saved = enqueue(queueId, async () => {
      if (!created) {
        if (before && parentId && position === undefined) {
          const doc = store.getState().docs[parentId] ?? await loadPage(parentId);
          const index = doc.blocks.findIndex(block => block.attrs?.blockId === before);
          position = index < 0 ? doc.blocks.length : index;
        }
        const input = { id, parentId, requestId, title: '' };
        let made: Page;
        try {
          made = database
            ? (await client.request<{ page: Page }>('createDatabase', {
              ...input, inline, blockAt: position, blockId: placeId,
              views: [{ id: placeId, name: t('workspacePages.views.defaultTable'), kind: 'table' }],
            })).page
            : await client.request<Page>('createPage', input);
        } catch (error) {
          // Plus said no, and asking again will not change it: the page that was added to the screen never existed. Take it off again
          // (leaving it would show a row that saves nowhere) and let the screen it was opened on say why.
          if (!refusing.has(codeOf(error))) throw error;
          refuse(id, error);
          return;
        }
        receivePage(made);
        created = true;
        // The new database can load its view while the parent's updated body is still on the way.
        if (database) finishCreation();
      }
      if (parentId && !database) {
        const parent = store.getState().docs[parentId] ?? await loadPage(parentId);
        if (!parent.blocks.some(block => block.attrs?.blockId === placeId)) {
          const index = parent.blocks.findIndex(block => block.attrs?.blockId === before);
          await updateBlocks(parentId, () => [{
            type: 'insert', at: index < 0 ? parent.blocks.length : index,
            block: { type: 'childPage', attrs: { blockId: placeId, pageId: id } },
          }]);
        }
      }
      if (parentId) await loadPage(parentId);
    });
    creating.set(id, { page, saved, queueId });
    void saved.then(() => {
      creating.delete(id);
      if (!database) finishCreation();
    });
    // blockId: the block that shows an inline database (its first view has the same id)
    return { id, saved, blockId: placeId };
  }

  /** A page added to the screen before Plus answered turned out not to be allowed: it is gone again, and `id` keeps only the reason. */
  function refuse(id: string, error: unknown) {
    whyRefused.set(id, error);
    creating.delete(id);
    forget([id]);
    fail(id, error);
  }

  // The page that takes over the screen when the open page is deleted: the parent, else the next page in the list
  // (the next sibling, or the previous one when it was the last).
  function neighbour(page: Page) {
    if (page.parentId) return page.parentId;
    const siblings = store.getState().pages
      .filter(item => item.parentId === page.parentId && !item.inline && item.kind !== 'row')
      .sort((a, b) => a.position - b.position);
    const at = siblings.findIndex(item => item.id === page.id);
    return (siblings[at + 1] ?? siblings[at - 1])?.id ?? null;
  }

  function forget(ids: string[], { keepOpen }: { keepOpen?: string } = {}) {
    const gone = new Set(ids);
    const keep = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([key]) => key === keepOpen || !gone.has(key)));
    for (const id of ids) if (!running.has(id)) queues.delete(id);
    for (const id of ids) {
      if (id === keepOpen) continue;
      const entry = lives.get(id);
      if (!entry) continue;
      lives.delete(id);
      clearTimeout(entry.closeTimer);
      clearTimeout(entry.commentTimer);
      entry.page?.close();
      entry.page = undefined;
    }
    set(state => ({
      pages: state.pages.filter(page => !gone.has(page.id)),
      docs: keep(state.docs), comments: keep(state.comments), errors: keep(state.errors), pending: keep(state.pending),
      creatingUnder: keep(state.creatingUnder), titles: keep(state.titles), sync: keep(state.sync), live: keep(state.live),
      presence: keep(state.presence), pendingText: keep(state.pendingText),
      focusTitle: state.focusTitle && state.focusTitle !== keepOpen && gone.has(state.focusTitle) ? undefined : state.focusTitle,
    }));
  }

  /** Deletes the page and everything under it. The server keeps a copy, so restorePage can bring it back. */
  async function deletePage(id: string, { keepOpen }: { keepOpen?: string } = {}): Promise<Deletion> {
    await exists(id);
    if (!store.getState().pages.some(page => page.id === id)) await loadTree();
    const origin = store.getState().pages.find(page => page.id === id);
    if (!origin) throw Object.assign(new Error('Page does not exist'), { code: 'NOT_FOUND' });
    const request = (ifRevision: number) => client.request<{ deletionId: string; pageIds: string[] }>('deletePage', { id, ifRevision });
    let result;
    try { result = await request(origin.revision); }
    catch (error) {
      // An edit of this page that was still in flight moved the revision on; the person asked for the deletion, so ask again.
      if (base.pageHost || codeOf(error) !== 'CONFLICT') throw error;
      const latest = await client.request<Page>('getPage', { id });
      result = await request(latest.revision);
    }
    const next = neighbour(origin);
    const title = store.getState().titles[id] ?? origin.title;
    const deletion: Deletion = { id, title, kind: origin.kind, parentId: origin.parentId, next, deletionId: result.deletionId,
      pageIds: result.pageIds };
    forget(result.pageIds, { keepOpen });
    set(state => ({ trashed: { ...state.trashed, ...Object.fromEntries(result.pageIds.map(pageId => [pageId, deletion])) } }));
    void loadTree();
    void refreshBodies([origin.parentId]);
    // A row is shown by the database screen, which reads on its own: tell it the row is gone.
    // The screens read through the store's own client (viewClient), so that is the one to tell.
    if (origin.kind === 'row') refreshViews();
    return deletion;
  }

  async function restorePage(deletion: Deletion) {
    const restored = await client.request<{ pageIds: string[]; page: Page }>('restorePage',
      { deletionId: deletion.deletionId });
    // 消している間に止まった共同編集の複製は、戻しても止まったままなので捨てる。開いているページは作り直す
    const stopped = new Set<string>();
    const reopen: string[] = [];
    for (const pageId of deletion.pageIds) {
      const entry = lives.get(pageId);
      // 消した時に Plus が切った接続は、止まったと画面に届く前のこともある。戻したら古い複製は状態によらず捨てる
      if (!entry?.page) continue;
      clearTimeout(entry.commentTimer);
      entry.commentTimer = undefined;
      const page = entry.page;
      entry.page = undefined;
      entry.ready = false;
      page.close();
      stopped.add(pageId);
      if (entry.refs > 0) reopen.push(pageId);
      else {
        clearTimeout(entry.closeTimer);
        entry.closeTimer = undefined;
        lives.delete(pageId);
      }
    }
    // 消えている間に付いた「開けません」は、戻したら外す（開いたままのページが、戻した後も古い失敗を出し続けないため）
    const back = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([pageId]) => !deletion.pageIds.includes(pageId))) as Record<string, T>;
    set(state => ({ trashed: Object.fromEntries(Object.entries(state.trashed).filter(([pageId, entry]) =>
      entry?.deletionId !== deletion.deletionId && !deletion.pageIds.includes(pageId))),
      errors: back(state.errors), final: back(state.final),
      ...(stopped.size ? { live: back(state.live), presence: back(state.presence), sync: back(state.sync) } : {}) }));
    await loadTree();
    // The block that the deletion took out of the parent's body is back
    await refreshBodies([restored.page?.parentId ?? deletion.parentId]);
    if (deletion.kind === 'row') refreshViews();
    for (const pageId of reopen) void showPage(pageId);
    return restored.page;
  }

  function listTrash() {
    return client.request<TrashEntry[]>('listTrash', {});
  }

  async function purgeTrash(entry: Pick<TrashEntry, 'deletionId'>) {
    const result = await client.request<{ purged: boolean }>('purgeTrash', { deletionId: entry.deletionId });
    set(state => ({ trashed: Object.fromEntries(Object.entries(state.trashed).filter(([, deletion]) => deletion?.deletionId !== entry.deletionId)) }));
    return result;
  }

  function movePage(source: string, target: string, relation: 'before' | 'inside' | 'after') {
    return enqueue(treeKey, async () => {
      const move = moveTarget(store.getState().pages, source, target, relation);
      if (!move) return;
      const from = store.getState().pages.find(page => page.id === source)?.parentId;
      await client.request('updatePage', { id: source, ...move });
      await loadTree();
      // The host took the child-page block out of the old parent's body and put one in the new parent's: read those bodies again
      await refreshBodies([from, move.parentId]);
    });
  }

  /** Reads again the bodies of pages that are kept here as plain copies (a live copy follows the host by itself). */
  async function refreshBodies(ids: (string | null | undefined)[]) {
    await Promise.all([...new Set(ids)].filter((id): id is string => Boolean(id && store.getState().docs[id] && !liveOf(id)))
      .map(id => loadPage(id).catch(() => undefined)));
  }

  function postComment(pageId: string, author: string, body: string, anchor: {
    range?: Selection; threadId?: string; blockId?: string;
  }) {
    const requestId = newId();
    let comment: Comment;
    return enqueue(pageId, async () => {
      // The range may point at text that is still only in the live copy: send it first
      await liveOf(pageId)?.flush();
      comment = await client.request<Comment>('addComment', { pageId, author, body, ...anchor, requestId });
      await loadComments(pageId);
    }).then(() => comment.id);
  }

  function setSyncState(id: string, sync: SyncState) {
    set(state => ({ sync: { ...state.sync, [id]: sync } }));
  }

  // A database block reads its view through the saved page (resolveView). A block just added to a live copy is drawn at once,
  // before the copy is sent: send it first, or Plus answers that the block is not there.
  const viewClient: WorkspaceClient = Object.assign(Object.create(client) as WorkspaceClient, {
    async request<T>(operation: string, input?: Record<string, unknown>, options?: { signal?: AbortSignal }) {
      if (operation === 'resolveView' && typeof input?.pageId === 'string') await liveOf(input.pageId)?.flush().catch(() => {});
      if (operation === 'deleteAttachment') {
        // Plus counts the blocks that still use the file from the saved bodies, so every copy that is open here goes first: this page's
        // (a failure stops the release: the block is put back) and the others' (they may hold a block that was just added with the same file)
        const own = typeof input?.pageId === 'string' ? liveOf(input.pageId) : undefined;
        await Promise.all([own?.flush(), ...[...lives.entries()].filter(([id]) => id !== input?.pageId)
          .map(([id]) => liveOf(id)?.flush().catch(() => {}))]);
      }
      return client.request<T>(operation, input, options);
    },
  });

  /** Pages not kept on Plus have no live copy and no database notices. */
  const plainClient: WorkspaceClient = Object.assign(Object.create(viewClient) as WorkspaceClient, { live: undefined, liveDatabases: undefined });
  /** The client the page and database screens read through. */
  const screenClient = () => onPlus() ? viewClient : plainClient;
  /** Makes the database screens read again. */
  function refreshViews() {
    refreshDatabaseQueries(viewClient);
    refreshDatabaseQueries(plainClient);
  }

  // Rejoin the same per-page queue as new edits. Read the server first: a reply may
  // have been lost after commit, or somebody else may have edited the same field.
  function recover(draft: Draft, attempt: (retry: boolean) => Promise<void>) {
    let conflict = false;
    return enqueue(draft.id, async () => {
      if (!keep?.restored.includes(draft)) return;
      try {
        await attempt(conflict);
      } catch (error) {
        // A deleted page or a rejected value can become valid again. Retain it for the
        // next startup without blocking other edits or notifying on every launch.
        if (['NOT_FOUND', 'INVALID'].includes(codeOf(error)) || !keep.restored.includes(draft)) return;
        conflict = codeOf(error) === 'CONFLICT';
        throw error;
      }
    }, undefined, true, draft);
  }

  function recoverPage(draft: PageDraft) {
    const { id, target, table, value } = draft;
    const key = target && textFieldKey(target);
    if (target && key) {
      set(state => ({ pendingText: { ...state.pendingText, [id]: { ...state.pendingText[id], [key]: { target, value, restoring: true } } } }));
    } else if (!table) set(state => ({ titles: { ...state.titles, [id]: value } }));
    void recover(draft, async retry => {
      const doc = await loadPage(id);
      if (!keep?.restored.includes(draft)) return;
      const current = target ? fieldText(doc, target) : table ? tableValue(doc, table) : doc.title;
      // A retry may have appended the replacement before its reply was lost.
      const appended = current === undefined && doc.blocks.some(block => block.attrs?.blockId === draft.requestId);
      const desired = table && current !== undefined ? mergeTable(draft.original, value, current, retry)
        : retry || appended || current === value || current === draft.original ? value : undefined;
      if (doc.id !== id || desired === undefined) {
        throw Object.assign(new Error('Page changed'), { code: 'CONFLICT' });
      }
      if (current !== desired && !appended) {
        const input = { id, ifRevision: doc.revision };
        let change: Edit | undefined;
        if (current === undefined) {
          const block = table ? { type: 'markdownTable', attrs: JSON.parse(value) } : paragraph(value);
          change = { type: 'insert', at: doc.blocks.length, block: { ...block, attrs: { ...block.attrs, blockId: draft.requestId } } };
        } else if (target) change = { ...target, type: 'text', ...textSplice(current, value) };
        else if (table) change = { type: 'attributes', blockId: table, attributes: JSON.parse(desired) };
        const saved = change ? (await client.request('editBlocks', { ...input, edits: [change] })).page
          : await client.request('updatePage', { ...input, title: value });
        acknowledged(id, doc.revision, saved.revision, draft.field, desired);
        await loadPage(id);
      }
      if (!target && !table && store.getState().treeReady) keep?.copy('tree', store.getState().pages);
      keep?.finish(draft);
      if (table) return;
      set(state => {
        if (!key) return state.titles[id] === value ? { titles: { ...state.titles, [id]: undefined } } : state;
        if (state.pendingText[id]?.[key]?.value !== value) return state;
        const fields = { ...state.pendingText[id] };
        delete fields[key];
        return { pendingText: { ...state.pendingText, [id]: Object.keys(fields).length ? fields : undefined } };
      });
    }).then(() => {
      const entry = lives.get(id);
      if (entry?.refs && !entry.page && !queues.has(id)) void startLive(id, entry);
    });
  }

  if (keep && base.pageHost) {
    base.pageHost.recovery = {
      subscribe: store.subscribe,
      error: id => queues.get(id)?.[0]?.recovery?.kind === 'row' ? store.getState().errors[id] : undefined,
      retry: id => flush(id),
      replaced: id => { if (superseded(id)) flush(id); },
    };
  }
  for (const draft of keep?.restored ?? []) {
    if (draft.kind === 'page') recoverPage(draft);
    else void recover(draft, async retry => { await recoverRow(client, draft, retry); refreshViews(); });
  }

  return Object.assign(store, {
    client: viewClient, screenClient, refreshLocation, loadTree, openPage, closePage, edit, insert, writeText, writeTable, typeText, draftTitle, rename, create, movePage, deletePage, restorePage, listTrash, purgeTrash, postComment,
    resolveComment: (pageId: string, id: string, resolved: boolean) => enqueue(pageId, async () => {
      await client.request('resolveComment', { pageId, id, resolved });
      await loadComments(pageId);
    }),
    retry(id: string) {
      const queuedCreate = creating.get(id);
      if (queuedCreate && queues.has(queuedCreate.queueId)) flush(queuedCreate.queueId);
      else if (queues.has(id)) flush(id);
      else { clearError(id); if (id === treeKey) void loadTree(); else void showPage(id); }
    },
    setSyncState,
    /** Tells the others where this person is editing (null: left the text). Only a live copy that can be edited sends it. */
    setCursor(id: string, selection: CursorSelection | null) {
      const entry = lives.get(id);
      if (entry?.ready) entry.page?.setCursor(selection);
    },
  });
}

export type PagesStore = ReturnType<typeof createPagesStore>;
