import * as z from 'zod/mini';
import { isOwnHost } from '../../host-ref.mjs';
import { waitTodoChanged } from '../composer/waits-hub.mjs';
import { mergeTwins } from './notification-inbox.mjs';
// 開いたあなた待ちの写し（入力欄の上の「あなた待ち」・脇の ◆・ToDo の ◆ の 1 つの元）。
// サーバーの notifications.waits（core/ops/notifications.mjs）を、つながったとき・notificationsChanged を受けたときに読み直す。
// 続けて届いた知らせは 1 回の読み直しにまとめ、読んでいる間に届いた分は読み終えてからもう 1 回だけ読む。
// 中身は uiStore の openWaits（{ items, waiting, loaded }）。変わったら onChange（脇の印・ToDo の ◆ を描き直す）

const place = z.object({ kind: z.enum(['chat', 'dm', 'thread', 'channel', 'settings']), id: z.string() });
const wait = z.object({
  sharedId: z.optional(z.string()), ask: z.enum(['approval', 'form', 'text']), place, askedIn: z.optional(z.string()),
  source: z.union([z.object({ card: z.string() }), z.object({ todo: z.object({ scope: z.nullable(z.object({ kind: z.string(), id: z.string() })), id: z.string() }) })]),
  resolvedAt: z.optional(z.number()), outcome: z.optional(z.string()), answeredIn: z.optional(z.string()),
});
const target = z.looseObject({
  sessionId: z.optional(z.string()), uuid: z.optional(z.string()), channelId: z.optional(z.string()),
  postId: z.optional(z.string()), threadId: z.optional(z.string()), settings: z.optional(z.string()),
});
const item = z.looseObject({
  id: z.string(), at: z.number(), kind: z.string(), target: z.optional(target), title: z.optional(z.string()), ask: z.optional(z.string()),
  actor: z.optional(z.object({ name: z.optional(z.string()) })), home: z.optional(z.boolean()), threadTitle: z.optional(z.string()),
  channelName: z.optional(z.string()), todoTitle: z.optional(z.string()),
  todo: z.optional(z.object({ id: z.string(), scope: z.optional(z.object({ kind: z.string(), id: z.string() })) })),
  wait,
});
const result = z.object({
  items: z.array(item), waiting: z.number(),
  settled: z.optional(z.array(z.object({ id: z.string(), outcome: z.optional(z.string()) }))),
});
/** @typedef {z.infer<typeof item>} OpenWait */
/**
 * outcomes: 前に一覧にあって決着した行の決着（id → 'answered' | 'approved' | 'rejected' | 'dismissed' | 'cancelled'）。
 * 開いた一覧・詳細が「◇ 回答済み」を出してから消すのに使う（新しい OUTCOMES_KEEP 件だけ持つ）
 * @typedef {{ items: OpenWait[], waiting: number, loaded: boolean, outcomes?: Record<string, string> }} OpenWaitsState
 */

// 続けて届いた notificationsChanged（1 回の操作で何行も変わる）を 1 回の読み直しにまとめる間
const OPEN_WAITS_COALESCE_MS = 80;
// 決着の言葉を覚えておく行の数（開いた一覧・詳細に出す間だけ要る）
const OUTCOMES_KEEP = 50;

/** @param {Record<string, string> | undefined} prev @param {Array<{ id: string, outcome?: string }>} add */
function keepOutcomes(prev, add) {
  const next = { ...(prev ?? {}) };
  for (const s of add) if (s.outcome) { delete next[s.id]; next[s.id] = s.outcome; }
  const ids = Object.keys(next);
  for (const id of ids.slice(0, Math.max(0, ids.length - OUTCOMES_KEEP))) delete next[id];
  return next;
}

/**
 * hosts / invokeOn: 手元のほかに、今つながっているホスト（ほかの PC・クラウド）の待ちも読む。
 * ほかのホストの行には、読んだホストの id（hostId）を付ける（開く・外すはそのホストへ向ける）。waiting は全部のホストの合計
 * （2 つのホストに載った同じ待ちは 1 件にする。mergeTwins）
 * @param {{ store: { getState: () => any, setState: (fn: (s: any) => object) => void }, invoke: (op: string, args: object) => Promise<unknown>, onChange?: () => void,
 *   invokeOn?: (hostId: string, op: string, args: object) => Promise<unknown>, hosts?: () => string[] }} options
 */
export function createOpenWaits({ store, invoke, onChange = () => {}, invokeOn = null, hosts = () => [] }) {
  const read = () => /** @type {OpenWaitsState} */ (store.getState().openWaits);
  let inFlight = false, again = false, disposed = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  /** 読む先（null = 手元）。手元が先 */
  const sources = () => [null, ...(invokeOn ? [...new Set(hosts())].filter(id => id && !isOwnHost(id)) : [])];
  async function readAll() {
    const rows = read().items;
    const ids = sources();
    const settled = await Promise.allSettled(ids.map(hostId => {
      // 前に見えていた、そのホストの行を渡し、決着した分の決着の言葉も受け取る（一覧の「◇ 回答済み」）
      const known = rows.filter(x => (x.hostId ?? null) === hostId).map(x => x.id).slice(0, 100);
      const args = known.length ? { known } : {};
      return Promise.resolve(hostId ? invokeOn(hostId, 'notifications.waits', args) : invoke('notifications.waits', args))
        .then(raw => { const next = result.parse(raw); return hostId ? { ...next, items: next.items.map(x => ({ ...x, hostId })) } : next; });
    }));
    const ok = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!ok.length) throw settled[0].reason;
    // 読めなかったホストの行は、前の写しをそのまま残す（一時の切れ目で一覧から消さない）
    const failed = new Set(ids.filter((_, i) => settled[i].status === 'rejected'));
    const kept = rows.filter(x => failed.has(x.hostId ?? null));
    // 並びは各ホストの並びのまま、手元の行の後にほかのホストの行を続ける
    const all = [...ok.flatMap(r => r.items), ...kept];
    const items = mergeTwins(all);
    const waiting = ok.reduce((n, r) => n + r.waiting, kept.length) - (all.length - items.length);
    return { items, waiting, settled: ok.flatMap(r => r.settled ?? []) };
  }

  async function load() {
    if (disposed) return;
    if (inFlight) { again = true; return; }
    inFlight = true;
    try {
      const next = await readAll();
      if (disposed) return;
      const prev = read();
      if (prev.loaded && sameItems(prev.items, next.items)) return;
      store.setState(() => ({ openWaits: { items: next.items, waiting: next.waiting, loaded: true, outcomes: keepOutcomes(prev.outcomes, next.settled ?? []) } }));
      onChange();
    } catch { /* 前の写しを残し、次の知らせ・つなぎ直しで読み直す */ }
    finally {
      inFlight = false;
      if (again && !disposed) { again = false; void load(); }
    }
  }
  return {
    load,
    onTodoChanged(ev, sourceHost) {
      if (!disposed) waitTodoChanged(ev, sourceHost);
    },
    onEvent() {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, OPEN_WAITS_COALESCE_MS);
    },
    reconnected: load,
    /** 押したらすぐ消す（サーバーの決着を待たずに一覧から外す。次の読み直しで正に戻る）。outcome は決着の言葉（「答えずに外す」は 'dismissed'） */
    drop(id, outcome = null) {
      const prev = read();
      if (!prev.items.some(x => x.id === id)) return;
      const items = prev.items.filter(x => x.id !== id);
      const outcomes = outcome ? keepOutcomes(prev.outcomes, [{ id, outcome }]) : prev.outcomes;
      store.setState(() => ({ openWaits: { ...prev, items, waiting: items.length, ...(outcomes ? { outcomes } : {}) } }));
      onChange();
    },
    dispose() { disposed = true; clearTimeout(timer); },
  };
}

/** @param {OpenWait[]} a @param {OpenWait[]} b */
function sameItems(a, b) {
  return a.length === b.length && a.every((x, i) => x.id === b[i].id && x.hostId === b[i].hostId && x.wait.askedIn === b[i].wait.askedIn && x.todoTitle === b[i].todoTitle && x.title === b[i].title);
}
