// Cursor は activityAt, hostId, id の降順。契約で id に NUL は入らない。
const position = ({ activityAt, hostId, id }) => [activityAt, hostId, id];
const identity = ({ hostId, id }) => hostId + '\0' + id;
const desc = (a, b) => a === b ? 0 : a > b ? -1 : 1;
const compare = (a, b) => b[0] - a[0] || desc(a[1], b[1]) || desc(a[2], b[2]);
const FIRST = 40;

/**
 * owner(hostId) は採用する読み元の key を返す。読み元を替えるときは別のオブジェクトを渡す。
 * storage は同期の get()/set(value)/remove() で 1 件を扱う。cacheKey は宛先とアカウントを含む文字列。
 * ready は全読み元の初回の応答（控え・失敗を含む）が揃ったこと。complete は全件取得済み。
 * watch は再接続時にも合図する。通信の失敗は code 付きの例外で返す。
 */
export function createRowList({ sources, owner, onChange, storage, cacheKey }) {
  const active = new Map();
  let notification, saving, view, stopped = false;

  function snapshot() {
    if (view) return view;
    const rows = [], hosts = [], errors = new Map();
    let ready = true, complete = true;
    for (const [key, s] of active) {
      if (s.error) errors.set(key, s.error);
      if (!s.data && !s.error) ready = false;
      if (!s.data || s.data.next || s.reset) complete = false;
      if (!s.data) continue;
      for (const row of s.data.rows.values()) rows.push(row);
      hosts.push(...(s.data.hosts ?? []));
    }
    rows.sort((a, b) => compare(position(a), position(b)));
    view = { rows, hosts, ready, complete, errors };
    return view;
  }

  function save() {
    saving = undefined;
    const head = snapshot().rows.slice(0, 200);
    const end = head.length && position(head.at(-1));
    const parts = [];
    for (const [key, { data }] of active) {
      if (!data) continue;
      const rows = head.filter(r => owner(r.hostId) === key);
      const { epoch, seq, hosts, next } = data;
      // 差分で古い行も届く。実際に読んだ位置と控えの末尾のうち浅い方から再開する。
      const cut = rows.length < data.rows.size && (!next || compare(end, next) < 0);
      parts.push({ key, epoch, seq, hosts, rows, next: cut ? end : next });
    }
    if (!parts.length) return;
    try { storage.set({ cacheKey, parts }); } catch { /* 容量不足でも一覧を使える */ }
  }

  function flush() {
    if (!saving) return;
    clearTimeout(saving);
    save();
  }

  function onVisibility() {
    // スマホでは裏に回ったまま pagehide が来ずに終了することがある。
    if (document.visibilityState === 'hidden') flush();
  }

  function notify() {
    if (!notification) return;
    clearTimeout(notification);
    notification = undefined;
    if (!stopped) onChange(snapshot());
  }

  function changed() {
    view = undefined;
    notification ??= setTimeout(notify, 0);
    if (storage && cacheKey) saving ??= setTimeout(save, 10000);
  }

  function apply(s, data, reply, delta = false) {
    for (const row of reply.removed ?? []) {
      const id = identity(row);
      data.rows.delete(id);
      data.touched.add(id);
    }
    for (const row of reply.rows) {
      if (owner(row.hostId) !== s.source.key) continue;
      const id = identity(row);
      if (delta) data.touched.add(id);
      else if (data.touched.has(id)) continue;
      const readAt = Math.max(row.readAt, data.rows.get(id)?.readAt ?? 0);
      data.rows.set(id, readAt === row.readAt ? row : { ...row, readAt });
    }
    if (!data.next) data.touched.clear();
    if (reply.hosts && (delta || !data.hosts)) data.hosts = reply.hosts.filter(h => owner(h.hostId) === s.source.key);
  }

  // 続きだけは差分と並行して取る。差分が触れた行は、古いページでは戻さない。
  async function more(s, data) {
    data.loading = true;
    // 同時に届いた分をまとめ、次のページを反映する前に通知する。
    queueMicrotask(notify);
    // 倍ずつ増やす。先頭がスレッドばかりで会話の行がまだ無い時も、少ない受信量で会話の行に届く
    let limit = FIRST;
    try {
      while (data.next) {
        limit = Math.min(1000, limit * 2);
        const page = await s.source.list({ cursor: data.next, limit });
        if (s.closed || s.data !== data || s.reset) return;
        if (page.epoch !== data.epoch) {
          s.reset = true;
          run(s);
          return;
        }
        data.next = page.next;
        apply(s, data, page);
        changed();
        queueMicrotask(notify);
      }
    } catch (e) {
      data.loading = false;
      if (!s.closed && s.data === data && !s.reset) failed(s, e);
    }
  }

  const permanent = error => ['NOT_FOUND', 'NO_STORAGE', 'UPDATE_REQUIRED'].includes(error);

  function failed(s, e) {
    s.error = ['NOT_FOUND', 'NO_STORAGE'].includes(e?.code) ? 'NO_STORAGE' : e?.code === 'UPDATE_REQUIRED' ? 'UPDATE_REQUIRED' : 'FAILED';
    if (!permanent(s.error) && !s.retry) {
      s.retry = setTimeout(() => {
        s.retry = null;
        s.dirty = true;
        run(s);
      }, s.delay);
      s.delay = Math.min(30000, s.delay * 2);
    }
    changed();
  }

  // 初回は先頭だけで公開。reset の時は最後まで別の Map に読み、まとめて差し替える。
  async function rebuild(s) {
    let data;
    do {
      const page = await s.source.list({ cursor: data?.next ?? null, limit: data ? 1000 : FIRST });
      if (s.closed) return;
      data ??= { epoch: page.epoch, seq: page.seq, rows: new Map(), touched: new Set() };
      if (page.epoch !== data.epoch) throw new Error();
      data.next = page.next;
      apply(s, data, page);
    } while (s.reset && data.next);
    for (const [id, row] of s.data?.rows ?? []) {
      const fresh = data.rows.get(id);
      if (row.readAt > fresh?.readAt) data.rows.set(id, { ...fresh, readAt: row.readAt });
    }
    s.data = data;
    s.reset = false;
    // 止まっているクラウドの静止した一覧には差分が無い。つながった合図が来たときだけ読み直す
    s.dirty = data.epoch !== 'stopped';
    changed();
  }

  async function run(s) {
    if (s.closed || s.running || s.retry || permanent(s.error)) return;
    s.running = true;
    try {
      if (!s.stop) {
        const stop = await s.source.watch(() => {
          // つながった・変わった合図なら、試し直しの待ちも、ホストの更新待ちも終わり
          clearTimeout(s.retry);
          s.retry = null;
          if (s.error === 'UPDATE_REQUIRED') s.error = 'FAILED';
          s.dirty = true;
          run(s);
        });
        if (s.closed) return stop();
        s.stop = stop;
      }
      while (!s.closed && !s.retry && !permanent(s.error)) {
        if (!s.data || s.reset) {
          await rebuild(s);
          continue;
        }
        const data = s.data;
        if (s.dirty) {
          s.dirty = false;
          if (data.epoch === 'stopped') {
            s.reset = true;
            continue;
          }
          const delta = await s.source.changes({ epoch: data.epoch, since: data.seq });
          if (s.closed) return;
          if (delta.reset) {
            s.reset = true;
            continue;
          }
          if (delta.seq < data.seq) continue;
          apply(s, data, delta, true);
          data.seq = delta.seq;
          changed();
        }
        if (s.reset || s.retry) continue;
        if (data.next && !data.loading) more(s, data);
        if (s.reads.size) {
          const batch = [...s.reads.values()].slice(0, 1000);
          await s.source.read(batch);
          for (const r of batch) if (s.reads.get(identity(r)) === r) s.reads.delete(identity(r));
        } else if (!s.dirty && !s.reset) break;
      }
      if (!s.closed && s.error === 'FAILED' && !s.retry) {
        s.error = null;
        changed();
      }
      if (!s.error && !s.data?.next) s.delay = 1000;
    } catch (e) {
      if (!s.closed) failed(s, e);
    } finally {
      s.running = false;
    }
  }

  function detach(s) {
    s.closed = true;
    clearTimeout(s.retry);
    s.stop?.();
    active.delete(s.source.key);
  }

  function setSources(list, nextOwner = owner) {
    if (stopped) return;
    for (const s of active.values()) if (owner !== nextOwner || !list.some(source => source.key === s.source.key)) detach(s);
    owner = nextOwner;
    for (const source of list) {
      if (active.has(source.key)) continue;
      const s = { source, delay: 1000, reads: new Map(), dirty: true };
      active.set(source.key, s);
      const saved = cache?.parts.find(p => p.key === source.key);
      if (saved) {
        s.data = { ...saved, rows: new Map(), touched: new Set() };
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
  setSources(sources);
  cache = undefined;
  if (storage && cacheKey) {
    globalThis.window?.addEventListener?.('pagehide', flush);
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
  }

  return {
    snapshot,
    setSources,
    forgetHost(hostId) {
      for (const s of active.values()) {
        if (!s.data) continue;
        for (const [key, row] of s.data.rows) if (row.hostId === hostId) s.data.rows.delete(key);
        for (const [key, row] of s.reads) if (row.hostId === hostId) s.reads.delete(key);
      }
      changed();
      flush();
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
      globalThis.window?.removeEventListener?.('pagehide', flush);
      globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
      flush();
      stopped = true;
      clearTimeout(notification);
      for (const s of active.values()) detach(s);
    },
  };
}
