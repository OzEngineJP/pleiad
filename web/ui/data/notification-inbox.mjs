import * as z from 'zod/mini';
import { notificationTarget } from '../../notification-inbox.mjs';

const target = z.looseObject({
  sessionId: z.optional(z.string()), uuid: z.optional(z.string()), channelId: z.optional(z.string()),
  postId: z.optional(z.string()), threadId: z.optional(z.string()), settings: z.optional(z.string()),
});
const item = z.object({
  id: z.string(), seq: z.number(), at: z.number(), kind: z.string(), unread: z.boolean(),
  target: z.optional(target), title: z.optional(z.string()), ask: z.optional(z.string()),
  actor: z.optional(z.object({ name: z.optional(z.string()) })), resolvedAt: z.nullish(z.number()),
  count: z.optional(z.number()), home: z.optional(z.boolean()), threadTitle: z.optional(z.string()),
  channelName: z.optional(z.string()), outcome: z.optional(z.string()),
  // ToDo の人の返事待ち（ask が 'todo'）だけが持つ。押すとその項目を開く
  todo: z.optional(z.object({ id: z.string(), scope: z.optional(z.object({ kind: z.string(), id: z.string() })) })),
  todoTitle: z.optional(z.string()),
});
const counts = z.object({ unread: z.number(), waiting: z.number() });
const page = z.extend(counts, { items: z.array(item), hasMore: z.boolean() });
const filter = z.enum(['all', 'wait', 'mention']);
/** @typedef {z.infer<typeof item>} InboxItem */
/** @typedef {z.infer<typeof filter>} InboxFilter */
/** @typedef {{ unread: number, waiting: number, open: boolean, items: InboxItem[], hasMore: boolean, filter: InboxFilter }} InboxState */

/** @param {{store: ReturnType<typeof import('./ui-store.mjs').createUiStore>, invoke: (op: string, args: object) => Promise<unknown>, openTarget: (target: any, notice?: InboxItem) => void}} options */
export function createNotificationInbox({ store, invoke, openTarget }) {
  const read = () => store.getState().notificationInbox;
  /** @param {Partial<InboxState>} patch */
  const update = patch => store.setState(state => ({ notificationInbox: { ...state.notificationInbox, ...patch } }));
  let request = 0, countRevision = 0, pageRequest = 0, listRequest = 0;
  let disposed = false;
  const marking = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  async function load() {
    clearTimeout(timer);
    const generation = ++request;
    listRequest = generation;
    const revision = countRevision;
    try {
      const result = page.parse(await invoke('notifications.list', { filter: read().filter, limit: 50 }));
      if (generation !== request || !read().open) return;
      const { items, hasMore, ...nextCounts } = result;
      update({ items, hasMore, ...(revision === countRevision ? nextCounts : {}) });
    } catch { /* Keep the last successful list until reconnect. */ }
    finally { if (listRequest === generation) listRequest = 0; }
  }
  async function loadMore() {
    const state = read();
    const before = state.items.at(-1)?.seq;
    if (!before || !state.open || !state.hasMore || pageRequest || listRequest) return;
    pageRequest = ++request;
    try {
      const result = page.parse(await invoke('notifications.list', { filter: state.filter, limit: 50, before }));
      if (pageRequest !== request || !read().open) return;
      update({ items: [...read().items, ...result.items], hasMore: result.hasMore });
    } catch { /* Keep the current page until another attempt. */ }
    finally { pageRequest = 0; }
  }
  function close() {
    clearTimeout(timer);
    request++;
    update({ open: false });
  }
  async function reconnected() {
    if (disposed) return;
    if (read().open) return load();
    const revision = ++countRevision;
    try {
      const result = counts.parse(await invoke('notifications.count', {}));
      if (revision === countRevision) update(result);
    } catch { /* The next reconnect refreshes counts. */ }
  }
  return {
    show() {
      if (disposed || read().open) return;
      update({ open: true });
      void load();
    },
    close,
    get isOpen() { return read().open; },
    /** @param {InboxFilter} next */
    selectFilter(next) {
      if (disposed || next === read().filter) return;
      update({ filter: next, hasMore: false });
      void load();
    },
    loadMore,
    async markAllRead() {
      if (disposed) return;
      try { await invoke('notifications.markRead', { all: true }); } catch { return; }
      if (read().open) void load();
    },
    /** @param {InboxItem} notice */
    visit(notice) {
      if (disposed) return;
      close();
      if (notice.unread && !marking.has(notice.id) && read().items.find(item => item.id === notice.id)?.unread !== false) {
        marking.add(notice.id);
        const { unread, items } = read();
        countRevision++;
        update({ unread: Math.max(0, unread - 1), items: items.map(item => item.id === notice.id ? { ...item, unread: false } : item) });
        void invoke('notifications.markRead', { ids: [notice.id] }).catch(reconnected).finally(() => marking.delete(notice.id));
      }
      openTarget(notificationTarget(notice), notice);
    },
    /** @param {unknown} event */
    onEvent(event) {
      if (disposed) return;
      if (!counts.safeParse(event).success) return;
      // 届いた数はホスト全体の数（選んでいる所に絞っていない）なのでベルには使わず、この画面の所で数え直す（reconnected と同じ道）
      countRevision++;
      clearTimeout(timer);
      timer = setTimeout(() => { void reconnected(); }, read().open ? 120 : 0);
    },
    reconnected,
    dispose() { if (!disposed) { disposed = true; countRevision++; close(); marking.clear(); } },
  };
}
