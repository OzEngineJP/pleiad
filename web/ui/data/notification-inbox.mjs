import * as z from 'zod/mini';
import { notificationTarget } from '../../notification-inbox.mjs';
import { isOwnHost } from '../../host-ref.mjs';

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
  // 無人の実行の問題報告（kind が 'report'）の種類
  problem: z.optional(z.string()),
  // 接続先のログイン切れの行（kind が 'failed'）。1 接続先に 1 行に、止まった返事の数・切り替えた先・ログインし直したかをまとめる
  login: z.optional(z.looseObject({
    backend: z.string(), account: z.optional(z.string()), name: z.optional(z.string()), stopped: z.optional(z.number()),
    switchedTo: z.optional(z.string()), reloggedIn: z.optional(z.boolean()), at: z.optional(z.number()),
  })),
  wait: z.optional(z.object({ sharedId: z.optional(z.string()) })),
});
const counts = z.object({
  unread: z.number(), waiting: z.number(),
  shared: z.optional(z.array(z.object({ id: z.string(), sharedId: z.string(), unread: z.boolean() }))),
});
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

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

/** 同じ待ちは先の行（手元を先に読む）にまとめる。題や会話番号の一致では判断しない。
 * @template {{ unread?: boolean, wait?: { sharedId?: string } }} Row
 * @param {Row[]} rows
 */
export function mergeTwins(rows) {
  const seen = new Map();
  const merged = [];
  for (const row of rows) {
    const key = row.wait?.sharedId;
    const index = key && seen.get(key);
    if (index === undefined || !key) {
      if (key) seen.set(key, merged.length);
      merged.push(row);
    } else if (row.unread && !merged[index].unread) {
      merged[index] = { ...merged[index], unread: true };
    }
  }
  return merged;
}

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
 *   openTarget: (target: any, notice?: InboxItem, options?: { keepDrawer?: boolean }) => unknown, narrow?: () => boolean,
 *   invokeOn?: (hostId: string, op: string, args: object) => Promise<unknown>, hosts?: () => string[]}} options
 *
 * hosts / invokeOn: 手元（invoke）のほかに、今つながっているホスト（ほかの PC・クラウド）の通知も読む。
 * 行には読んだホストの id（hostId。手元の行は付けない）を付け、既読・行き先はそのホストへ向ける。件数は全部のホストの合計。
 * 2 つのホストに載った同じ知らせは 1 行にする（mergeTwins）
 */
export function createNotificationInbox({ store, invoke, openTarget, narrow = () => false, invokeOn = null, hosts = () => [] }) {
  const read = () => store.getState().notificationInbox;
  /** 読む先（null = 手元）。手元が先 */
  const sources = () => {
    const extra = invokeOn ? [...new Set(hosts())].filter(id => id && !isOwnHost(id)) : [];
    return [null, ...extra];
  };
  const call = (hostId, op, args) => (hostId ? invokeOn(hostId, op, args) : invoke(op, args));
  const tagged = (hostId, rows) => (hostId ? rows.map(row => ({ ...row, hostId })) : rows);
  const hostOf = row => row.hostId ?? null;
  // ホストごとの「まだ先がある」。手元だけのときは hasMore と同じ
  let moreBy = new Map();
  // 同じ待ちを既読にするときは、各ホストにあるその行の番号で送る。
  const copies = new Map();
  function totals(results) {
    copies.clear();
    let unread = sum(results, 'unread'), waiting = sum(results, 'waiting');
    for (const result of results) {
      for (const row of result.shared ?? []) {
        const group = copies.get(row.sharedId) ?? [];
        if (group.length) {
          waiting--;
          if (row.unread && group.some(other => other.unread)) unread--;
        }
        group.push({ ...row, hostId: result.hostId });
        copies.set(row.sharedId, group);
      }
    }
    return { unread, waiting };
  }
  // ホストごとに読んだ一番古い seq。まとめて外した行（mergeTwins）があっても、続きの読み出しが同じ所で止まらないように覚える
  let oldestBy = new Map();
  const noteOldest = results => {
    for (const r of results) for (const row of r.items) oldestBy.set(r.hostId, Math.min(oldestBy.get(r.hostId) ?? Infinity, row.seq));
  };
  const byNewest = (a, b) => (b.at - a.at) || (b.seq - a.seq);
  const merge = rows => (sources().length > 1 ? [...rows].sort(byNewest) : rows);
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
    const kept = read().items.filter(row => sources().includes(hostOf(row)) && sticky.has(row.id) && !known.has(row.id)).map(row => ({ ...row, unread: false }));
    return kept.length ? [...fresh, ...kept].sort(sources().length > 1 ? byNewest : (a, b) => b.seq - a.seq) : fresh;
  }
  /** 全部のホストの一覧の 1 ページ目を読む。読めたホストだけ使い、1 つも読めなければ投げる */
  async function readPages(extra = {}) {
    const ids = sources();
    const settled = await Promise.allSettled(ids.map(hostId => Promise.resolve(call(hostId, 'notifications.list', listArgs(extra(hostId)))).then(raw => ({ hostId, ...page.parse(raw) }))));
    const ok = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!ok.length) throw settled[0].reason;
    return ok;
  }

  async function load({ quiet = false } = {}) {
    clearTimeout(timer);
    const generation = ++request;
    listRequest = generation;
    pageRequest = 0;
    const revision = countRevision;
    if (!quiet) update({ loading: true, failed: false });
    try {
      const results = await readPages(() => ({}));
      if (generation !== request || !read().active) return;
      const items = merge(mergeTwins(results.flatMap(r => tagged(r.hostId, r.items))));
      oldestBy = new Map();
      noteOldest(results);
      moreBy = new Map(results.map(r => [r.hostId, r.hasMore]));
      const hasMore = results.some(r => r.hasMore);
      const nextCounts = totals(results);
      update({ items: keepSticky(items), hasMore, loaded: true, loading: false, failed: false, ...(revision === countRevision ? nextCounts : {}) });
    } catch {
      // 読めなかったときは、前の一覧を残す。まだ何も読めていなければ失敗を出す（つなぎ直しで読み直す）
      if (generation === request && read().active) update({ loading: false, failed: !read().loaded });
    } finally { if (listRequest === generation) listRequest = 0; }
  }
  async function loadMore() {
    const state = read();
    // ホストごとに、そのホストの行のうち一番古い seq の手前から読む（seq はホストごとの番号）
    const cursor = hostId => state.items.filter(row => hostOf(row) === hostId).reduce((min, row) => Math.min(min, row.seq), oldestBy.get(hostId) ?? Infinity);
    const wanted = sources().filter(hostId => (sources().length > 1 ? moreBy.get(hostId) : state.hasMore) && Number.isFinite(cursor(hostId)));
    if (!wanted.length || !state.active || !state.hasMore || pageRequest || listRequest) return;
    const generation = ++request;
    pageRequest = generation;
    update({ loadingMore: true });
    try {
      const settled = await Promise.allSettled(wanted.map(hostId => Promise.resolve(call(hostId, 'notifications.list', listArgs({ before: cursor(hostId) })))
        .then(raw => ({ hostId, ...page.parse(raw) }))));
      const results = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
      if (pageRequest !== generation || !read().active) return;
      if (!results.length) return;
      for (const r of results) moreBy.set(r.hostId, r.hasMore);
      noteOldest(results);
      const known = new Set(read().items.map(row => row.id));
      const added = results.flatMap(r => tagged(r.hostId, r.items)).filter(row => !known.has(row.id));
      const hasMore = [...moreBy.values()].some(Boolean) || results.length < wanted.length;
      update({ items: merge(mergeTwins([...read().items, ...added])), hasMore, loadingMore: false });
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
      const settled = await Promise.allSettled(sources().map(hostId => Promise.resolve(call(hostId, 'notifications.count', {})).then(raw => ({ hostId, ...counts.parse(raw) }))));
      const ok = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
      if (!ok.length) throw settled[0].reason;
      if (revision === countRevision) update(totals(ok));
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
    const targets = copies.get(row.wait?.sharedId) ?? [{ hostId: hostOf(row), id }];
    void Promise.all(targets.filter(target => sources().includes(target.hostId)).map(target =>
      call(target.hostId, 'notifications.markRead', { ids: [target.id] }))).catch(reconnected).finally(() => marking.delete(id));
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
      // 全部のホストで既読にする。1 つも通らなければ何もしない（届かなかったホストは未読のまま残り、次の読み直しで数が正に戻る）
      const done = await Promise.allSettled(sources().map(hostId => Promise.resolve(call(hostId, 'notifications.markRead', { all: true }))));
      if (!done.some(r => r.status === 'fulfilled')) return;
      sticky.clear();
      if (read().active) void load({ quiet: true });
      else void reconnected();
    },
    /** 行を押す: 既読にして、この画面のまま右の面に行き先を開く（一覧は閉じない）。狭い画面だけ、脇を閉じて右の面を見せる */
    visit(notice) {
      if (disposed) return;
      markOne(notice.id);
      const target = notificationTarget(notice);
      // ほかのホストの行は、そのホストの会話・チャンネルとして開く（hostId を行き先に添える）
      return openTarget(notice.hostId ? { ...target, hostId: notice.hostId } : target, notice, { keepDrawer: !narrow() });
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
