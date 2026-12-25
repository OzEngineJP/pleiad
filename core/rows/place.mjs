// PC の中の、一覧の行の置き場（relay/rows/contract.mjs の Place）。写しを持たず、今ある会話とスレッドの表から行を作る。
// 覚えておくのは、変わった行を見分けるための直前の行と、変化の順だけ（メモリ）。
// 誰も見ていない間は作らない。見ている間も、続けて起きた変化は GATHER_MS ごとに 1 回にまとめる。
import { randomUUID } from 'node:crypto';
import { canReadRow, LIMITS } from '../../relay/rows/contract.mjs';
import { threadActivity } from '../../web/work-status.mjs';

/** この PC の持ち主。PC の中の置き場は 1 人の物なので、名前は 1 つで足りる */
export const OWNER = 'owner';

const GATHER_MS = 300;
/** 覚えておく変化の数。これより前から聞かれたら、読み直してもらう */
const CHANGES_MAX = 5000;

const time = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const timeOrNull = v => time(v) || null;
const text = (v, max) => String(v ?? '').replaceAll('\0', '').slice(0, max).toWellFormed();
const order = (a, b) => b.activityAt - a.activityAt || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);
const same = (a, b) => Object.keys(a).every(key => (key === 'botIds' ? a.botIds.join() === b.botIds.join() : a[key] === b[key]));

/** 作業フォルダーの末尾の名前だけ。worktree なら元の場所の名前 */
function folderOf(cwd, worktree) {
  const name = String(worktree?.origin ?? cwd ?? '').split(/[\\/]/).findLast(Boolean);
  return { folder: name ? text(name, LIMITS.folder) : null, worktree: Boolean(worktree) };
}

/**
 * @param {object} o
 * @param {string|null} [o.workspaceId] どのワークスペースの行か（null は個人）。保存先へ送るのは個人の行だけ
 * @param {string|null} [o.uid] ホストの持ち主でない人が見る置き場なら、その人。チャットの既読はホストに 1 つなので、その人は動かせない
 * @param {() => string} o.hostId この PC のホスト ID（変わったら、端末は読み直しになる）
 * @param {() => Promise<object[]>} o.sessions 会話の一覧の行（core/session-list.mjs）
 * @param {(channelIds: Set<string>|null) => Promise<Map<string, object[]>>} o.threads チャンネルごとのスレッド（core/channels/service.mjs の threadRows）
 * @param {() => { runningIds: Set<string>, waitingIds: Set<string>, bgWaiting: Map<string, number> }} o.activity 今動いている会話・人を待つ会話・裏の作業を待つ会話
 * @param {(sessionId: string, at: number) => Promise<unknown>} o.readChat
 * @param {(channelId: string, threadId: string, at: number) => Promise<unknown>} o.readThread
 * @param {(title: string) => string} o.mask 秘密の値を伏せる
 * @param {(error: unknown) => void} o.onError
 */
export function createHostPlace({ workspaceId = null, uid = null, hostId, sessions, threads, activity, readChat, readThread, mask, onError }) {
  let epoch, current = null, rows = new Map(), log = [], seq = 0;
  let dirty = true, dirtyChannels = null;   // dirtyChannels: 読み直すチャンネル。null は全部
  const threadsOf = new Map();
  const watchers = new Set();
  let timer = null, working = Promise.resolve();

  const canRead = viewer => canReadRow(viewer, { workspaceId, ownerUid: OWNER, hostId: current });

  function stateOf({ waiting, calling, running, failed }) {
    return waiting ? 'waiting' : calling ? 'calling' : running ? 'working' : failed ? 'failed' : null;
  }

  function chatRow(s, now) {
    return {
      hostId: current, id: s.id, kind: 'chat', channelId: null, workspaceId, agent: text(s.backend, LIMITS.agent),
      title: text(s.title === '(no title)' ? '' : mask(s.title), LIMITS.title), ...folderOf(s.cwd, s.worktree),
      status: text(s.status, LIMITS.status) || null,
      state: stateOf({ waiting: now.waitingIds.has(s.id), running: now.runningIds.has(s.id) || now.bgWaiting.has(s.id), failed: s.interrupted }),
      createdAt: time(s.createdAt), activityAt: time(s.lastModified), newsAt: timeOrNull(s.completedAt),
      replyCount: 0, botIds: [], mentionAt: null, readAt: time(s.readAt),
    };
  }

  function threadRow(th, now, sessionsById) {
    const { running, waiting, behind } = threadActivity(th, now);
    // 動いている会話があればその中の、無ければ全部の中の、最後に動いた会話のフォルダー
    const joined = Object.entries(th.sessions ?? {}).map(([botId, id]) => ({ s: sessionsById.get(id), live: th.live?.[botId] })).filter(({ s }) => s?.cwd);
    const active = joined.filter(({ s, live }) => live === 'working' || live === 'waiting' || now.runningIds.has(s.id) || now.waitingIds.has(s.id));
    const last = (active.length ? active : joined).map(({ s }) => s).reduce((a, b) => (time(b.lastModified) > time(a?.lastModified) ? b : a ?? b), null);
    return {
      hostId: current, id: th.threadId, kind: 'thread', channelId: th.channelId, workspaceId, agent: null,
      title: text(mask(th.title), LIMITS.title), ...folderOf(last?.cwd ?? th.cwd, last?.worktree),
      status: text(th.status, LIMITS.status) || null,
      state: stateOf({ waiting, calling: th.calling, running: running || behind > 0, failed: th.failed }),
      createdAt: time(th.createdAt), activityAt: time(th.activityAt), newsAt: timeOrNull(th.newsAt),
      replyCount: th.count, botIds: th.botIds, mentionAt: timeOrNull(th.mentionAt), readAt: time(th.readAt),
    };
  }

  async function refresh() {
    const channels = dirtyChannels;
    dirty = false;
    dirtyChannels = new Set();
    let listed, changed;
    try {
      [listed, changed] = await Promise.all([sessions(), channels?.size === 0 ? new Map() : threads(channels)]);
    } catch (error) {
      dirty = true;
      dirtyChannels = null;
      throw error;
    }
    for (const id of channels ?? [...threadsOf.keys()]) threadsOf.delete(id);
    for (const [id, list] of changed) threadsOf.set(id, list);
    if (hostId() !== current) {
      current = hostId();
      epoch = randomUUID();
      rows = new Map();
      log = [];
      seq = 0;
    }

    const now = activity();
    const sessionsById = new Map(listed.map(s => [s.id, s]));
    const next = new Map();
    // bot の会話はスレッドの行で出す。まだ送っていない会話と、依頼元が一覧にある委譲の子は出さない（端末の AI から任された会話は出す）
    const hidden = s => s.bot || s.unsent || (s.delegation && !s.delegation.remote && sessionsById.has(s.delegation.parentSessionId));
    for (const s of listed) if (!hidden(s)) next.set(s.id, chatRow(s, now));
    for (const list of threadsOf.values()) for (const th of list) next.set(th.threadId, threadRow(th, now, sessionsById));

    const ids = [];
    for (const [id, row] of next) {
      const held = rows.get(id);
      if (held && same(row, held)) next.set(id, held); else ids.push(id);
    }
    for (const id of rows.keys()) if (!next.has(id)) ids.push(id);
    rows = next;
    log.push(...ids);
    seq += ids.length;
    if (log.length > CHANGES_MAX) log = log.slice(-CHANGES_MAX);
    if (ids.length) for (const { viewer, onChange } of watchers) if (canRead(viewer)) onChange();
  }

  /** 変化があれば作り直してから返る。同時に頼まれても 1 本ずつ */
  function fresh() {
    return working = working.catch(() => {}).then(() => dirty && refresh());
  }

  function gather() {
    if (timer || !watchers.size) return;
    timer = setTimeout(() => { timer = null; fresh().catch(onError); }, GATHER_MS);
    timer.unref();
  }

  function touch() {
    dirty = true;
    gather();
  }

  /** スレッドが変わった。channelId を省けば全部のチャンネル */
  function touchThreads(channelId = null) {
    if (channelId === null) dirtyChannels = null; else dirtyChannels?.add(channelId);
    touch();
  }

  return {
    /** 会話か、動き（ターン・人の待ち）が変わった */
    touch,
    touchThreads,

    async list(viewer, { cursor, limit }) {
      await fresh();
      const found = canRead(viewer) ? [...rows.values()].sort(order) : [];
      const rest = cursor ? found.filter(r => order({ activityAt: cursor[0], id: cursor[2] }, r) < 0) : found;
      const page = rest.slice(0, limit);
      const last = page.at(-1);
      return { epoch, seq, rows: page, next: rest.length > limit ? [last.activityAt, last.hostId, last.id] : null, olderThan: null };
    },

    async changes(viewer, { epoch: known, since }) {
      await fresh();
      if (known !== epoch || since > seq || since < seq - log.length) return { reset: true };
      const ids = canRead(viewer) ? new Set(log.slice(log.length - (seq - since))) : [];
      const changed = [], removed = [];
      for (const id of ids) {
        const row = rows.get(id);
        if (row) changed.push(row); else removed.push({ hostId: current, id });
      }
      return { epoch, seq, rows: changed, removed };
    },

    async read(viewer, reads) {
      await fresh();
      if (!canRead(viewer)) return;
      for (const { hostId: of, id, readAt } of reads) {
        const row = of === current && rows.get(id);
        if (!row || row.readAt >= readAt) continue;
        if (row.kind === 'thread') {
          await readThread(row.channelId, id, readAt);
          touchThreads(row.channelId);
        }
        else if (!uid) await readChat(id, readAt);
      }
    },

    async watch(viewer, onChange) {
      const watcher = { viewer, onChange };
      watchers.add(watcher);
      if (dirty) gather();
      return () => { watchers.delete(watcher); };
    },
  };
}
