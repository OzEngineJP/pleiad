import { t } from '../../i18n.mjs';
import { createWorkspaceUiStore } from '../data/ui-store.mjs';
import { refreshDatabaseQueries } from './database/queries';
import type { CursorSelection, LivePage, PagePeer } from '../data/workspace-http';
import type { WorkspaceClient } from './workspace-client';
import { type Block, type Comment, type Edit, type Page, type PageDocument, type Segment, type Selection,
  moveTarget, newId, rebaseText, segments, textSplice } from './model';

export type SyncState = {
  status: string; dirty: boolean; code?: string;
  quota?: { kind: string; limit: number };
};
type State = {
  pages: Page[]; treeReady: boolean; treeError?: string;
  docs: Record<string, PageDocument>; comments: Record<string, Comment[]>;
  errors: Record<string, string | undefined>; pending: Record<string, number>;
  creatingUnder: Record<string, string | undefined>;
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
type Job = { run: () => Promise<void>; key?: string; started?: boolean; resolve: () => void; reject?: (error: unknown) => void };
const treeKey = 'tree';
/** Answers to creating a page that retrying cannot turn into a yes: read-only workspace, no right to write, no room, or the workspace is gone. */
const refusing = new Set(['READ_ONLY', 'FORBIDDEN', 'UNAUTHORIZED', 'QUOTA_EXCEEDED', 'CAPACITY', 'NOT_FOUND', 'GENERATION', 'SCOPE']);
const codeOf = (error: unknown) => (error as { code?: string } | null)?.code ?? '';
/** Whether the error shown for `id` can offer "retry": not after READ_ONLY, and not for a page Plus refused to create. */
export const retryable = (state: Pick<State, 'final'>, ...ids: (string | undefined)[]) => ids.every(id => !state.final[id ?? '']);

export function createPagesStore(client: WorkspaceClient) {
  const store = createWorkspaceUiStore<State>({
    pages: [], treeReady: false, docs: {}, comments: {}, errors: {}, pending: {}, creatingUnder: {}, titles: {}, sync: {}, final: {}, live: {}, presence: {},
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

  function loadTree() {
    return readOnce(treeKey, async () => {
      try {
        const pages = await client.request<Page[]>('listPages', { all: true, showInternal: true });
        const loaded = new Set(pages.map(page => page.id));
        set({ pages: [...pages, ...[...creating.values()].map(item => item.page).filter(page => !loaded.has(page.id))],
          treeReady: true, treeError: undefined });
      } catch {
        set({ treeReady: true, treeError: t('workspacePages.pages.listLoadFailed') });
      }
    });
  }

  async function loadComments(id: string) {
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
      if (doc.blocks.some(block => !block.attrs?.blockId)) {
        await client.request('editBlocks', { id, ifRevision: doc.revision, edits: [{ type: 'ensureBlockIds' }] });
        doc = await client.request<PageDocument>('getPage', input);
      }
      // A live copy is the newer body: the operation's answer only refreshes the page's details
      const page = liveOf(id);
      if (page) doc = { ...doc, blocks: page.blocks() as Block[] };
      set(state => ({ docs: { ...state.docs, [id]: doc } }));
      receivePage(doc);
      return doc;
    });
  }

  function errorFor(error: unknown) {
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
    return t('workspacePages.pages.saveFailed');
  }

  function clearError(id: string) {
    set(state => ({ errors: { ...state.errors, [id]: undefined }, final: { ...state.final, [id]: undefined } }));
  }

  /** Shows why `id` could not be read or saved. After READ_ONLY (or for a page Plus refused to create) asking again gets the same answer, so no "retry". */
  function fail(id: string, error: unknown) {
    const final = ['READ_ONLY', 'UPDATE_REQUIRED', 'update_required'].includes(codeOf(error) ?? '') || whyRefused.has(id) || undefined;
    set(state => ({ errors: { ...state.errors, [id]: errorFor(error) }, final: { ...state.final, [id]: final } }));
  }

  async function showPage(id: string) {
    try {
      await loadPage(id);
      await loadComments(id);
    } catch (error) {
      fail(id, error);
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
    return showPage(id);
  }

  /** The view closed the page. The copy is kept a moment (the same page often opens again), then sends what is left and closes. */
  function closePage(id: string) {
    const entry = lives.get(id);
    if (!entry || --entry.refs > 0) return;
    entry.closeTimer = setTimeout(() => {
      if (entry.refs > 0 || lives.get(id) !== entry) return;
      lives.delete(id);
      endLive(id, entry);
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
    if (!client.live || !doc || doc.kind === 'database' || !(doc.generation > 0)) return;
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
      // Edits made before the copy was ready went out as operations: let them finish, then take what they saved
      while (current() && queues.has(id) && running.has(id)) await new Promise(resolve => setTimeout(resolve, 50));
      if (!current()) return;
      await page.refresh();
      if (!current()) return;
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
        if (['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE'].includes(code ?? '')) {
          set(state => {
            const docs = { ...state.docs };
            const comments = { ...state.comments };
            delete docs[id];
            delete comments[id];
            return { docs, comments };
          });
        }
        fail(id, error);
      } finally {
        running.delete(id);
      }
    })();
  }

  function enqueue(id: string, run: Job['run'], key?: string, retryOnFailure = true) {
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
      } else queue.push({ run, key, resolve, reject: retryOnFailure ? undefined : reject });
    });
    set(state => ({ pending: { ...state.pending, [id]: queue.length } }));
    if (!store.getState().errors[id] || (!retryOnFailure && !queue[0].started)) flush(id);
    return promise;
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
    } catch (error) {
      if ((error as { code?: string }).code === 'CONFLICT') await loadPage(id);
      throw error;
    }
  }

  function edit(id: string, build: (doc: PageDocument) => Edit[], key?: string, refreshComments = true): Promise<void> {
    const page = liveOf(id);
    if (page) {
      // Co-editing: the edit goes into the live copy at once (the screen follows it) and is sent shortly after with others' edits merged
      try {
        const edits = build(store.getState().docs[id]);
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
        await updateBlocks(id, build);
        committed = true;
      }
      await loadPage(id);
      if (refreshComments && store.getState().comments[id]?.length) await loadComments(id);
    }, key);
  }

  function insert(id: string, block: Block, before?: string, replace?: string) {
    const blockId = newId();
    const value = { ...block, attrs: { ...block.attrs, blockId } };
    return {
      blockId,
      saved: edit(id, doc => {
        if (doc.blocks.some(item => item.attrs?.blockId === blockId)) return [];
        const index = doc.blocks.findIndex(item => item.attrs?.blockId === (replace ?? before));
        const at = index < 0 ? doc.blocks.length : index;
        return [...(replace && index >= 0 ? [{ type: 'delete' as const, blockId: replace }] : []),
          { type: 'insert', block: value, at }];
      }),
    };
  }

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
    if (merged !== current) void edit(id, () => [{ type: 'text', blockId, path, segment, ...textSplice(current, merged) }]);
    return merged;
  }

  function writeText(id: string, target: Segment, value: string) {
    if (typeText(id, target, value) !== undefined) return Promise.resolve();
    const { blockId, path, segment } = target;
    return edit(id, doc => {
      let block = doc.blocks.find(candidate => candidate.attrs?.blockId === blockId);
      for (const index of path) block = block?.content?.[index];
      if (!block) return [];
      const before = segments(block)[segment]?.map(part => part.text ?? '').join('') ?? '';
      return before === value ? [] : [{ type: 'text', blockId, path, segment, ...textSplice(before, value) }];
    }, JSON.stringify([blockId, path, segment]));
  }

  function rename(id: string, title: string) {
    const state = store.getState();
    const revision = creating.has(id) ? undefined : (state.docs[id] ?? state.pages.find(page => page.id === id))?.revision;
    set(state => ({ titles: { ...state.titles, [id]: title } }));
    return enqueue(id, async () => {
      try {
        await exists(id);
        const current = store.getState().docs[id] ?? store.getState().pages.find(page => page.id === id) ?? await loadPage(id);
        const page = await client.request<Page>('updatePage',
          { id, title, ifRevision: revision ?? current.revision });
        receivePage(page);
      } catch (error) {
        // Another title or body edit won: read the page back instead of writing over it. The typed text stays in the field.
        if ((error as { code?: string })?.code === 'CONFLICT') await loadPage(id).catch(() => {});
        throw error;
      } finally {
        set(state => state.titles[id] === title ? { titles: { ...state.titles, [id]: undefined } } : state);
      }
    }, 'title', false);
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
      set(state => ({ creatingUnder: { ...state.creatingUnder, [id]: undefined } }));
    });
    return { id, saved };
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

  function forget(ids: string[]) {
    const gone = new Set(ids);
    const keep = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([key]) => !gone.has(key)));
    for (const id of ids) if (!running.has(id)) queues.delete(id);
    for (const id of ids) {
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
      presence: keep(state.presence),
      focusTitle: state.focusTitle && gone.has(state.focusTitle) ? undefined : state.focusTitle,
    }));
  }

  /** Deletes the page and everything under it. The server keeps a copy, so restorePage can bring it back. */
  async function deletePage(id: string): Promise<Deletion> {
    await exists(id);
    if (!store.getState().pages.some(page => page.id === id)) await loadTree();
    const origin = store.getState().pages.find(page => page.id === id);
    if (!origin) throw Object.assign(new Error('Page does not exist'), { code: 'NOT_FOUND' });
    const request = (ifRevision: number) => client.request<{ deletionId: string; pageIds: string[] }>('deletePage', { id, ifRevision });
    let result;
    try { result = await request(origin.revision); }
    catch (error) {
      // An edit of this page that was still in flight moved the revision on; the person asked for the deletion, so ask again.
      if ((error as { code?: string }).code !== 'CONFLICT') throw error;
      const latest = await client.request<Page>('getPage', { id });
      result = await request(latest.revision);
    }
    const next = neighbour(origin);
    const title = store.getState().titles[id] ?? origin.title;
    forget(result.pageIds);
    void loadTree();
    // A row is shown by the database screen, which reads on its own: tell it the row is gone.
    // The screens read through the store's own client (viewClient), so that is the one to tell.
    if (origin.kind === 'row') refreshDatabaseQueries(viewClient);
    return { id, title, kind: origin.kind, parentId: origin.parentId, next, deletionId: result.deletionId, pageIds: result.pageIds };
  }

  async function restorePage(deletion: Deletion) {
    const restored = await client.request<{ pageIds: string[]; page: Page }>('restorePage', { deletionId: deletion.deletionId });
    await loadTree();
    if (deletion.kind === 'row') refreshDatabaseQueries(viewClient);
    return restored.page;
  }

  function movePage(source: string, target: string, relation: 'before' | 'inside' | 'after') {
    return enqueue(treeKey, async () => {
      const move = moveTarget(store.getState().pages, source, target, relation);
      if (!move) return;
      await client.request('updatePage', { id: source, ...move });
      await loadTree();
    });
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

  return Object.assign(store, {
    client: viewClient, loadTree, openPage, closePage, edit, insert, writeText, typeText, rename, create, movePage, deletePage, restorePage, postComment,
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
