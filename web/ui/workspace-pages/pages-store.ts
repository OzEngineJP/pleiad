import { t } from '../../i18n.mjs';
import { createWorkspaceUiStore } from '../data/ui-store.mjs';
import type { WorkspaceClient } from './workspace-client';
import { type Block, type Comment, type Edit, type Page, type PageDocument, type Segment, type Selection,
  moveTarget, newId, segments, textSplice } from './model';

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
};
type Job = { run: () => Promise<void>; key?: string; started?: boolean; resolve: () => void };
const treeKey = 'tree';

export function createPagesStore(client: WorkspaceClient) {
  const store = createWorkspaceUiStore<State>({
    pages: [], treeReady: false, docs: {}, comments: {}, errors: {}, pending: {}, creatingUnder: {}, titles: {}, sync: {},
  });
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

  async function loadPage(id: string) {
    await creating.get(id)?.saved;
    return readOnce(id, async () => {
      const input = { id, includeEmptyText: true };
      let doc = await client.request<PageDocument>('getPage', input);
      if (doc.blocks.some(block => !block.attrs?.blockId)) {
        await client.request('editBlocks', { id, ifRevision: doc.revision, edits: [{ type: 'ensureBlockIds' }] });
        doc = await client.request<PageDocument>('getPage', input);
      }
      set(state => ({ docs: { ...state.docs, [id]: doc } }));
      receivePage(doc);
      return doc;
    });
  }

  function errorFor(error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === 'CONFLICT') return t('workspacePages.pages.conflict');
    if (code === 'QUOTA_EXCEEDED' || code === 'CAPACITY') return t('workspacePages.pages.quotaExceeded');
    if (['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'GENERATION', 'SCOPE'].includes(code ?? '')) {
      return t('workspacePages.pages.unavailable');
    }
    return t('workspacePages.pages.saveFailed');
  }

  function clearError(id: string) {
    set(state => ({ errors: { ...state.errors, [id]: undefined } }));
  }

  async function openPage(id: string) {
    try {
      await loadPage(id);
      await loadComments(id);
    } catch (error) {
      set(state => ({ errors: { ...state.errors, [id]: errorFor(error) } }));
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
          await job.run();
          queue.shift();
          job.resolve();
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
        set(state => ({ errors: { ...state.errors, [id]: errorFor(error) } }));
      } finally {
        running.delete(id);
      }
    })();
  }

  function enqueue(id: string, run: Job['run'], key?: string) {
    if (!queues.has(id)) queues.set(id, []);
    const queue = queues.get(id)!;
    const previous = queue.at(-1);
    const promise = new Promise<void>(resolve => {
      if (key && previous?.key === key && !previous.started) {
        const settled = previous.resolve;
        previous.run = run;
        previous.resolve = () => { settled(); resolve(); };
      } else queue.push({ run, key, resolve });
    });
    set(state => ({ pending: { ...state.pending, [id]: queue.length } }));
    if (!store.getState().errors[id]) flush(id);
    return promise;
  }

  async function updateBlocks(id: string, build: (doc: PageDocument) => Edit[]) {
    await creating.get(id)?.saved;
    const current = store.getState().docs[id] ?? await loadPage(id);
    const edits = build(current);
    if (!edits.length) return;
    try {
      const result = await client.request<{ page: Page }>('editBlocks', { id, ifRevision: current.revision, edits });
      receivePage(result.page);
    } catch (error) {
      if ((error as { code?: string }).code === 'CONFLICT') await loadPage(id);
      throw error;
    }
  }

  function edit(id: string, build: (doc: PageDocument) => Edit[], key?: string, refreshComments = true) {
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

  function writeText(id: string, target: Segment, value: string) {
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
    set(state => ({ titles: { ...state.titles, [id]: title } }));
    return enqueue(id, async () => {
      await creating.get(id)?.saved;
      const page = await client.request<Page>('updatePage', { id, title });
      receivePage(page);
      set(state => state.titles[id] === title ? { titles: { ...state.titles, [id]: undefined } } : state);
    }, 'title');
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
        const page = database
          ? (await client.request<{ page: Page }>('createDatabase', {
            ...input, inline, blockAt: position, blockId: placeId,
            views: [{ id: placeId, name: t('workspacePages.views.defaultTable'), kind: 'table' }],
          })).page
          : await client.request<Page>('createPage', input);
        receivePage(page);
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
      comment = await client.request<Comment>('addComment', { pageId, author, body, ...anchor, requestId });
      await loadComments(pageId);
    }).then(() => comment.id);
  }

  return Object.assign(store, {
    client, loadTree, openPage, edit, insert, writeText, rename, create, movePage, postComment,
    resolveComment: (pageId: string, id: string, resolved: boolean) => enqueue(pageId, async () => {
      await client.request('resolveComment', { pageId, id, resolved });
      await loadComments(pageId);
    }),
    retry(id: string) {
      const queuedCreate = creating.get(id);
      if (queuedCreate && queues.has(queuedCreate.queueId)) flush(queuedCreate.queueId);
      else if (queues.has(id)) flush(id);
      else { clearError(id); if (id === treeKey) void loadTree(); else void openPage(id); }
    },
    setSyncState(id: string, sync: SyncState) {
      set(state => ({ sync: { ...state.sync, [id]: sync } }));
    },
  });
}

export type PagesStore = ReturnType<typeof createPagesStore>;
