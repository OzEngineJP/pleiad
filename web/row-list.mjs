// Cursor は activityAt, hostId, id の降順。契約で id に NUL は入らない。
const position = ({ activityAt, hostId, id }) => [activityAt, hostId, id];
const identity = ({ hostId, id }) => hostId + '\0' + id;
const desc = (a, b) => a === b ? 0 : a > b ? -1 : 1;
const compare = (a, b) => b[0] - a[0] || desc(a[1], b[1]) || desc(a[2], b[2]);
const pageSize = 40;

/**
 * owner(hostId) は採用する読み元の key を返す。読み元を替えるときは別のオブジェクトを渡す。
 * storage は同期の get()/set(value)/remove() で 1 件を扱う。cacheKey は宛先とアカウントを含む文字列。
 * onChange(snapshot) と snapshot() が返す rows, hosts, ready, hasMore, errors は読み取り専用。
 * ready は全読み元の最初のページ（控えを含む）があること。errors は読み元の key → 失敗の種類。
 * watch は接続時・再接続時にも合図する。通信の失敗は code 付きの例外で返す。
 */
export function createRowList({ sources, owner, onChange, storage, cacheKey }) {
  const active = new Map();
  let limit = pageSize, notification, stopped = false;
  let view;

  function snapshot() {
    if (view) return view;
    const rows = [], hosts = [], errors = new Map();
    let boundary = null, ready = true;
    for (const [key, s] of active) {
      if (s.error) errors.set(key, s.error);
      if (!s.data) {
        ready = false;
        continue;
      }
      const { next } = s.data;
      if (next && !s.slow && !s.error && (!boundary || compare(next, boundary) < 0)) boundary = next;
      for (const row of s.data.rows.values()) rows.push(row);
      hosts.push(...s.data.hosts);
    }
    rows.sort((a, b) => compare(position(a), position(b)));
    const visible = [];
    for (const row of rows) {
      if (visible.length === limit || (boundary && compare(position(row), boundary) > 0)) break;
      visible.push(row);
    }
    const hasMore = visible.length < rows.length || [...active.values()].some(s => s.data?.next);
    view = { rows: visible, hosts, ready, hasMore, errors };
    return view;
  }

  function changed() {
    view = undefined;
    notification ??= setTimeout(() => {
      notification = undefined;
      const state = snapshot();
      if (storage && cacheKey && active.size && (state.ready || state.rows.length)) {
        const head = state.rows.slice(0, 200);
        const end = head.length && position(head.at(-1));
        const parts = [];
        for (const [key, { data }] of active) {
          if (!data) continue;
          const rows = head.filter(r => owner(r.hostId) === key);
          // 読み元別の末尾で切ると、別の読み元の末尾を隠す。控え全体の末尾までが既知。
          const { epoch, seq, hosts, next } = data;
          const cut = rows.length < data.rows.size && end && (!next || compare(end, next) < 0);
          parts.push({ key, epoch, seq, hosts, rows, next: cut ? end : next });
        }
        try { storage.set({ cacheKey, parts }); } catch { /* 容量不足でも一覧を使える */ }
      }
      onChange(state);
    }, 0);
  }

  function apply(s, data, reply) {
    for (const row of reply.removed ?? []) data.rows.delete(identity(row));
    for (const row of reply.rows) {
      if (owner(row.hostId) !== s.source.key) continue;
      const id = identity(row);
      if (data.next && compare(position(row), data.next) > 0) {
        data.rows.delete(id);
        continue;
      }
      const readAt = Math.max(row.readAt, data.rows.get(id)?.readAt ?? 0);
      data.rows.set(id, readAt === row.readAt ? row : { ...row, readAt });
    }
    if (reply.hosts) data.hosts = reply.hosts.filter(h => owner(h.hostId) === s.source.key);
  }

  // reset の途中では s.data に触れない。最初のページの seq から追いつく。
  async function rebuild(s) {
    const last = s.data && snapshot().rows.at(-1);
    const end = last && position(last);
    let data;
    do {
      const page = await s.source.list({ cursor: data?.next ?? null, limit: pageSize });
      if (s.closed) return;
      data ??= { epoch: page.epoch, seq: page.seq, rows: new Map(), hosts: [] };
      if (page.epoch !== data.epoch) throw new Error();
      data.next = page.next;
      apply(s, data, page);
    } while (data.next && end && compare(data.next, end) < 0);
    // 裏で読み直している間に画面で進めた既読も残す。
    if (s.data) {
      for (const [id, row] of data.rows) {
        const readAt = s.data.rows.get(id)?.readAt;
        if (readAt > row.readAt) data.rows.set(id, { ...row, readAt });
      }
    }
    s.data = data;
    s.reset = false;
    s.dirty = true;
  }

  // 読み元ごとに通信は直列。待っている間の合図は次の 1 回にまとめる。
  async function run(s) {
    if (s.closed || s.running || s.retry || s.error === 'NO_STORAGE') return;
    s.running = true;
    const { source } = s;
    // 初回の返事がない間は境なし。続きが1秒を超えた時と失敗中も、ほかの読み元を待たせない。
    const timer = setTimeout(() => {
      s.slow = true;
      if (!s.closed && s.data?.next) changed();
    }, 1000);
    try {
      if (!s.stop) {
        const stop = await source.watch(() => {
          s.dirty = true;
          run(s);
        });
        if (s.closed) return stop();
        s.stop = stop;
      }
      while (!s.closed) {
        if (!s.data || s.reset) {
          await rebuild(s);
          if (s.closed) return;
        } else if (s.more && s.data.next) {
          const page = await source.list({ cursor: s.data.next, limit: pageSize });
          if (s.closed) return;
          s.more = false;
          if (page.epoch !== s.data.epoch) {
            s.reset = true;
            continue;
          }
          s.data.next = page.next;
          apply(s, s.data, page);
        } else if (s.dirty) {
          s.dirty = false;
          const { epoch, seq } = s.data;
          const delta = await source.changes({ epoch, since: seq });
          if (s.closed) return;
          if (delta.reset) {
            s.reset = true;
            continue;
          }
          if (delta.seq < seq) continue;
          apply(s, s.data, delta);
          s.data.seq = delta.seq;
        } else if (s.reads.size) {
          const batch = [...s.reads.values()].slice(0, 1000);
          await source.read(batch);
          for (const r of batch) if (s.reads.get(identity(r)) === r) s.reads.delete(identity(r));
          continue;
        } else break;
        changed();
      }
      if (!s.closed && (s.error || s.slow)) changed();
      s.error = null;
      s.delay = 1000;
    } catch (e) {
      if (s.closed) return;
      s.error = ['NOT_FOUND', 'NO_STORAGE'].includes(e?.code) ? 'NO_STORAGE' : 'FAILED';
      if (s.error !== 'NO_STORAGE') {
        s.dirty = true;
        s.retry = setTimeout(() => {
          s.retry = null;
          run(s);
        }, s.delay);
        s.delay = Math.min(30000, s.delay * 2);
      }
      changed();
    } finally {
      clearTimeout(timer);
      s.running = s.slow = false;
    }
  }

  function detach(s) {
    s.closed = true;
    clearTimeout(s.retry);
    s.stop?.();
    active.delete(s.source.key);
  }

  function replace(list, parts = []) {
    for (const s of active.values()) if (!list.includes(s.source)) detach(s);
    for (const source of list) {
      if (active.has(source.key)) continue;
      const s = { source, delay: 1000, reads: new Map(), dirty: true };
      active.set(source.key, s);
      const saved = parts.find(p => p.key === source.key);
      if (saved) {
        s.data = { ...saved, rows: new Map() };
        apply(s, s.data, saved);
      }
      run(s);
    }
    changed();
  }

  let cache;
  try {
    cache = storage?.get();
    if (cache && (!cacheKey || cache.cacheKey !== cacheKey)) {
      cache = undefined;
      storage.remove();
    }
  } catch { /* 保存できない端末 */ }
  limit = Math.max(limit, cache?.parts.reduce((n, p) => n + p.rows.length, 0) ?? 0);
  replace(sources, cache?.parts);

  return {
    snapshot,
    setSources(list, nextOwner = owner) {
      if (stopped) return;
      if (owner !== nextOwner) {
        for (const s of active.values()) detach(s);
        owner = nextOwner;
      }
      replace(list);
    },
    next() {
      if (!snapshot().hasMore || stopped) return;
      limit += pageSize;
      for (const s of active.values()) {
        if (!s.data?.next) continue;
        s.more = true;
        run(s);
      }
      changed();
    },
    read(reads) {
      for (const r of reads) {
        const s = active.get(owner(r.hostId));
        const id = identity(r);
        const row = s?.data?.rows.get(id);
        if (!row || r.readAt <= row.readAt) continue;
        s.data.rows.set(id, { ...row, readAt: r.readAt });
        s.reads.set(id, r);
        changed();
      }
      for (const s of active.values()) if (s.reads.size) run(s);
    },
    stop() {
      stopped = true;
      clearTimeout(notification);
      for (const s of active.values()) detach(s);
    },
  };
}
