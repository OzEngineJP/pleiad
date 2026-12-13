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
  room: z.optional(z.object({ kind: z.string() })),
  event: z.optional(z.string()), from: z.optional(z.object({ name: z.string() })),
  todoTitle: z.optional(z.string()),
});
const counts = z.object({ unread: z.number(), waiting: z.number() });
const page = z.extend(counts, { items: z.array(item), hasMore: z.boolean() });
const filter = z.enum(['all', 'wait', 'mention', 'done']);
/** @typedef {z.infer<typeof item>} InboxItem */
/** @typedef {z.infer<typeof filter>} InboxFilter */
/**
 * @typedef {{ unread: number, waiting: number, items: InboxItem[], hasMore: boolean, filter: InboxFilter,
 *   unreadOnly: boolean, query: string, loaded: boolean, loading: boolean, loadingMore: boolean, failed: boolean, active: boolean }} InboxState
 */

/** 1 回に読む件数。末尾が見えたら次の分を読む（「さらに表示」のボタンは置かない） */
export const PAGE_SIZE = 20;
// wait: 検索語を打ち終えるのを待つ。1 文字ごとにサーバーへ聞かない
const SEARCH_DELAY_MS = 250;
// wait: 通知の変化が続けて届いたときに、一覧の読み直しを 1 回にまとめる
const RELOAD_DELAY_MS = 120;

/** 検索語を空白で分けた各語（全部を含む行だけ残す）。空白だけなら空 */
export function searchTerms(query) {
  return String(query ?? '').split(/\s+/u).filter(Boolean);
}

/**
 * 左の列・狭い画面の ≡ に付ける印。あなた待ちが先、無ければ未読、どちらも無ければ印なし
 * @param {{ unread?: number, waiting?: number }} counts
 * @returns {'wait' | 'unread' | null}
 */
export function railMark({ unread = 0, waiting = 0 } = {}) {
  return waiting > 0 ? 'wait' : unread > 0 ? 'unread' : null;
}

/**
 * @param {{store: ReturnType<typeof import('./ui-store.mjs').createUiStore>, invoke: (op: string, args: object) => Promise<unknown>,
 *   openTarget: (target: any, notice?: InboxItem, options?: { keepDrawer?: boolean }) => unknown, narrow?: () => boolean}} options
 */
export function createNotificationInbox({ store, invoke, openTarget, narrow = () => false }) {
  const read = () => store.getState().notificationInbox;
  /** @param {Partial<InboxState>} patch */
  const update = patch => store.setState(state => {
    const notificationInbox = { ...state.notificationInbox, ...patch };
    const mark = railMark(notificationInbox);
    const frame = (state.frame.notificationMark ?? null) === mark ? state.frame : { ...state.frame, notificationMark: mark };
    return { notificationInbox, frame };
  });
  let request = 0, countRevision = 0, pageRequest = 0, listRequest = 0;
  let disposed = false;
  const marking = new Set();
  // 「未読のみ」で見ている間に既読にした行。絞り込み・検索・切り替えを変えるまで、行は消さずに残す
  const sticky = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer, searchTimer;

  const listArgs = (extra = {}) => {
    const { filter: kind, unreadOnly, query } = read();
    const q = searchTerms(query).join(' ');
    return { filter: kind, limit: PAGE_SIZE, ...(unreadOnly && { unread: true }), ...(q && { q }), ...extra };
  };
  /** 読み直した先頭に、「未読のみ」の間に既読にした行を元の位置のまま足す */
  function keepSticky(fresh) {
    if (!read().unreadOnly || !sticky.size) return fresh;
    const known = new Set(fresh.map(row => row.id));
    const kept = read().items.filter(row => sticky.has(row.id) && !known.has(row.id)).map(row => ({ ...row, unread: false }));
    return kept.length ? [...fresh, ...kept].sort((a, b) => b.seq - a.seq) : fresh;
  }

  async function load({ quiet = false } = {}) {
    clearTimeout(timer);
    const generation = ++request;
    listRequest = generation;
    pageRequest = 0;
    const revision = countRevision;
    if (!quiet) update({ loading: true, failed: false });
    try {
      const result = page.parse(await invoke('notifications.list', listArgs()));
      if (generation !== request || !read().active) return;
      const { items, hasMore, ...nextCounts } = result;
      update({ items: keepSticky(items), hasMore, loaded: true, loading: false, failed: false, ...(revision === countRevision ? nextCounts : {}) });
    } catch {
      // 読めなかったときは、前の一覧を残す。まだ何も読めていなければ失敗を出す（つなぎ直しで読み直す）
      if (generation === request && read().active) update({ loading: false, failed: !read().loaded });
    } finally { if (listRequest === generation) listRequest = 0; }
  }
  async function loadMore() {
    const state = read();
    const before = state.items.at(-1)?.seq;
    if (!before || !state.active || !state.hasMore || pageRequest || listRequest) return;
    const generation = ++request;
    pageRequest = generation;
    update({ loadingMore: true });
    try {
      const result = page.parse(await invoke('notifications.list', listArgs({ before })));
      if (pageRequest !== generation || !read().active) return;
      const known = new Set(read().items.map(row => row.id));
      update({ items: [...read().items, ...result.items.filter(row => !known.has(row.id))], hasMore: result.hasMore, loadingMore: false });
    } catch { /* 今ある分を残し、末尾がまた見えたときにもう一度読む */ }
    finally { if (pageRequest === generation) { pageRequest = 0; update({ loadingMore: false }); } }
  }
  /** 絞り込み・検索・「未読のみ」を変えたら、残していた既読の行を手放して読み直す */
  function reload(patch) {
    sticky.clear();
    update({ ...patch, hasMore: false, loaded: false, items: [] });
    void load();
  }
  async function reconnected() {
    if (disposed) return;
    if (read().active) return load({ quiet: true });
    const revision = ++countRevision;
    try {
      const result = counts.parse(await invoke('notifications.count', {}));
      if (revision === countRevision) update(result);
    } catch { /* The next reconnect refreshes counts. */ }
  }
  /** @param {string} id */
  function markOne(id) {
    const row = read().items.find(candidate => candidate.id === id);
    if (disposed || !row?.unread || marking.has(id)) return;
    marking.add(id);
    const { unread, items, unreadOnly } = read();
    countRevision++;
    if (unreadOnly) sticky.add(id);
    update({ unread: Math.max(0, unread - 1), items: items.map(candidate => candidate.id === id ? { ...candidate, unread: false } : candidate) });
    void invoke('notifications.markRead', { ids: [id] }).catch(reconnected).finally(() => marking.delete(id));
  }
  return {
    /** 一覧の画面が出ている間だけ読む。出ていない間は件数（左の印）だけ追う */
    setActive(active) {
      if (disposed || active === read().active) return;
      clearTimeout(timer);
      if (!active) { request++; update({ active: false, loading: false, loadingMore: false }); return; }
      update({ active: true });
      void load();
    },
    get isActive() { return read().active; },
    /** @param {InboxFilter} next */
    selectFilter(next) {
      if (disposed || next === read().filter) return;
      reload({ filter: next });
    },
    /** @param {boolean} next */
    setUnreadOnly(next) {
      if (disposed || next === read().unreadOnly) return;
      reload({ unreadOnly: next });
    },
    /** @param {string} query */
    setQuery(query) {
      if (disposed || query === read().query) return;
      update({ query });
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => reload({}), query ? SEARCH_DELAY_MS : 0);
    },
    /** 絞り込み・検索・「未読のみ」をすべて外す */
    clearFilters() {
      if (disposed) return;
      clearTimeout(searchTimer);
      reload({ filter: 'all', unreadOnly: false, query: '' });
    },
    loadMore,
    reload: () => load(),
    markOne,
    async markAllRead() {
      if (disposed) return;
      countRevision++;
      try { await invoke('notifications.markRead', { all: true }); } catch { return; }
      sticky.clear();
      if (read().active) void load({ quiet: true });
      else void reconnected();
    },
    /** 行を押す: 既読にして、この画面のまま右の面に行き先を開く（一覧は閉じない）。狭い画面だけ、脇を閉じて右の面を見せる */
    visit(notice) {
      if (disposed) return;
      markOne(notice.id);
      return openTarget(notificationTarget(notice), notice, { keepDrawer: !narrow() });
    },
    /** @param {unknown} event */
    onEvent(event) {
      if (disposed) return;
      if (!counts.safeParse(event).success) return;
      // 届いた数はホスト全体の数（選んでいる所に絞っていない）なので使わず、この画面の所で数え直す（reconnected と同じ道）
      countRevision++;
      clearTimeout(timer);
      timer = setTimeout(() => { void reconnected(); }, read().active ? RELOAD_DELAY_MS : 0);
    },
    reconnected,
    dispose() {
      if (disposed) return;
      disposed = true; countRevision++; request++;
      clearTimeout(timer); clearTimeout(searchTimer);
      marking.clear(); sticky.clear();
    },
  };
}
