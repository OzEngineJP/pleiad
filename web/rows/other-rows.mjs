// ほかのホストの会話とスレッドの行。どのホストを、どこから読むかは、ここだけで決める。
//
//   個人の PC   今の保存先に届いた行だけ。送信途中・旧版と、未移行の PC は区別できない
//   個人のクラウド   Plus を最後まで読んでもそのホストの行が無い間だけ直接読む。停止中は起こさずに読む
//   組織   そのホスト（hostRows）。止まっているクラウドは、起こさずに読めた分
//
// 1 台のホストの行は、1 つの読み元からだけ出す。自分のホスト（この画面を配ったホスト）の行はここに入れない（web/session-list-sync.mjs）。
// つながっているホストの会話の一覧（listSessions。全部の欄）を読むのもここだけで、脇の行の補いと、行を引く口（hostRows）が同じ物を使う。
import { createRowList } from '../row-list.mjs';
import { hostAccessLost } from '../host-connection.mjs';
import { hasNoOwnHost, isOwnHost, ownHostIdOrNull, placeKey } from '../host-ref.mjs';
import { hostRows, ROWS_CACHE_KEY as STORE_KEY } from './sources.mjs';

/** 1 回の頼みに添える keep の上限（サーバーの sidebarPage・windowRows が受ける件数） */
const KEEP_MAX = 20;

/** 変更が済んだ後、変える前の値の行が届いても、先に見せた値を残す長さ。過ぎたら届いた行に合わせる（ほかの端末が元の値に戻した時のため） */
const BEHIND_MS = 10_000;

/** ほかの人の投稿だけの行（返信も状態も作業も無く、投稿そのものが新しい動き。core/channels/service.mjs の threadRows）。チャンネルの未読に使い、脇には出さない */
const isPostOnly = row => row.kind === 'thread' && !row.replyCount && row.newsAt !== null && !row.status && !row.state && !row.folder;

/** 一覧の行（relay/rows/contract.mjs の Row）→ 脇の行の形（web/sidebar-rows.mjs の行と同じ名前の欄）。cwd はフォルダーの末尾の名前だけ */
function sideRow(row, homes) {
  const { hostId, title, status, state, folder, channelId } = row;
  const place = { cwd: folder, worktree: row.worktree ? { origin: folder } : null };
  const times = { createdAt: row.createdAt, lastModified: row.activityAt, completedAt: row.kind === 'chat' || row.replyCount ? row.newsAt : null, readAt: row.readAt };
  if (row.kind === 'chat') return { id: row.id, hostId, title, status, state, backend: row.agent, ...place, ...times };
  return {
    id: `thread:${channelId}:${row.id}`, hostId, title, status, state, ...place, ...times,
    thread: { channelId, threadId: row.id }, bot: { botId: row.botIds.at(-1) ?? null, channelId, threadId: row.id, kind: 'thread' },
    home: homes.has(placeKey(hostId, channelId)),
  };
}

/**
 * @param {object} o
 * @param {() => Promise<object[]|null>} o.stores 保存先の読み元（storedRows）。null は、保存先がまだ分からない
 * @param {() => { id: string, state: string, askable: boolean }[]} o.hosts 今見ているワークスペースのホスト
 * @param {(hostId: string) => object} o.connectionOf ホストの口
 * @param {() => string|null} o.workspaceId 見ているワークスペース（個人は null）
 * @param {() => Promise<unknown>} o.workspaceReady どのワークスペースかが分かるまで待つ
 * @param {(hostId: string, channelId: string) => boolean} o.isHome 一時チャットのチャンネルか（ホストから一覧を読めている間だけ分かる）
 * @param {() => void} o.onChange
 * @param {Storage} o.storage この端末の控え（個人の行だけ。200 行まで）
 */
export function createOtherRows({ stores, hosts, connectionOf, workspaceId, workspaceReady, isHome, onChange, storage, createList, visible = () => true, keep = () => [], prepare }) {
  const listeners = new Set();
  function changed() {
    onChange();
    for (const listener of listeners) listener();
  }
  const nothing = { rows: [], offline: new Set(), outdated: new Set() };
  // ホストごとの、行を頼まれた会話（新しい順。検索・通知・子の会話から開く）。つなぎ直して読み直す時も keep に入れる
  const wanted = new Map();
  const keepOf = hostId => [...new Set([...keep(hostId), ...wanted.get(hostId) ?? []])].slice(0, KEEP_MAX);
  const detailListeners = new Set();
  const detailChanged = hostId => { for (const listener of detailListeners) listener(hostId); };
  /** 行を読み直した・直した後の描き直し */
  function detailed(hostId) {
    shapes = new WeakMap();
    seen = {};
    changed();
    detailChanged(hostId);
  }
  // 行 → { 欄 → { value, old, base, until } }: 先に見せている変更。base は済んだ時の行（送っている間は null）、old はそれまでの値。
  // 行はホストから少し遅れて届くので、済んだ後にも old の行が来る。それは変更より前の行なので、外さずに待つ
  const edits = new Map();

  let editTimer = null;
  let shapes = new WeakMap();
  let now = null, turn = 0, view = nothing, seen = {};

  const readable = () => hosts().filter(h => !isOwnHost(h.id) && !h.id.startsWith('cloud:') && !hostAccessLost(h.state));
  /** つながっているか。口か保存先のどちらかで分かればよい。口がつなぎ始めたばかりの間は、保存先が切れていると言わない限り、つながっているとみなす */
  const linked = h => h.state === 'ready' || (now.online.get(h.id) ?? h.state === 'connecting');

  /** 止まっている間に開いた口は、ホストが戻っても自分ではつなぎ直さない。保存先がオンラインと言った時に 1 回だけ張り直す */
  const reconnect = hostId => {
    if (['offline', 'cloud-stopped'].includes(readable().find(h => h.id === hostId)?.state)) connectionOf(hostId)?.retry?.();
  };

  const cached = () => { try { return JSON.parse(storage.getItem(STORE_KEY)); } catch { return null; } };

  // ---- 読み元
  function stored(at, source) {
    const note = reply => {
      if (reply.olderThan != null) at.boundary = reply.olderThan;
      for (const { hostId, online } of reply.hosts ?? []) {
        const was = at.online.get(hostId);
        at.online.set(hostId, online);
        if (at === now && online && was !== true) reconnect(hostId);
      }
      if (source.plus) {
        let switched = false;
        for (const { hostId } of reply.rows ?? []) {
          at.storedHosts.add(hostId);
          if (at.links.delete(hostId)) switched = true;
        }
        if (switched) update(at);
      }
      return reply;
    };
    return { ...source,
      list: query => source.list(query).then(note),
      changes: query => source.changes(query).then(note),
    };
  }

  function sourcesOf(at) {
    if (!at.workspace && !at.plusReady) return at.stored;
    const list = [...at.stored];
    for (const h of readable()) {
      if (!at.workspace && (at.storedHosts.has(h.id) || !connectionOf(h.id)?.cloud)) continue;
      const askable = h.askable || h.state === 'cloud-stopped';
      if (!at.links.has(h.id) && !askable) continue;
      const connection = connectionOf(h.id), held = at.links.get(h.id);
      if (held?.connection !== connection) at.links.set(h.id, { connection, source: { key: h.id, ...hostRows(connection, at.workspace) }, renewed: Boolean(held) });
      list.push(at.links.get(h.id).source);
    }
    return list;
  }

  // フルパス・親子関係・bot の会話は保存先に送らない。接続中だけそのホストの一覧の差分で補う。
  function forget(at, id) {
    const entry = at.details.get(id);
    entry?.off?.();
    clearTimeout(entry?.timer);
    at.details.delete(id);
    at.extra.delete(id);
    shapes = new WeakMap();
    seen = {};
    if (entry?.loaded) detailChanged(id);
  }

  /** そのホストの知らせ。読み直しを待たずに、読んでいる行へ反映する */
  function receive(hostId, entry, ev, schedule) {
    const patch = (sessionId, fields) => {
      const row = entry.rows.get(sessionId);
      if (!row || Object.entries(fields).every(([name, value]) => row[name] === value)) return false;
      entry.rows.set(sessionId, { ...row, ...fields });
      return true;
    };
    let dirty = false;
    if (ev.type === 'turnEnd' && ev.sessionId && 'interrupted' in ev) {
      dirty = patch(ev.sessionId, { interrupted: ev.interrupted ?? null });
      // 帯が数える更新の中断は、読んだ範囲の外の会話なら読み直して受け取る
      if (ev.interrupted?.reason === 'update' && !entry.rows.has(ev.sessionId)) schedule();
    } else if (ev.type === 'running') {
      // ターンが始まった会話は中断ではなくなる（web/work-status.mjs の手元の扱いと同じ）
      for (const turn of ev.turns ?? []) if (entry.rows.get(turn.sessionId)?.interrupted) dirty = patch(turn.sessionId, { interrupted: null }) || dirty;
    } else if (ev.type === 'title' && ev.sessionId) dirty = patch(ev.sessionId, { title: ev.title });
    else if (ev.type === 'sessionsChanged') {
      if (ev.session?.id && ev.session.id === ev.sessionId) {
        entry.rows.set(ev.session.id, { ...entry.rows.get(ev.session.id), ...ev.session });
        dirty = true;
      }
      schedule();
    }
    if (dirty) detailed(hostId);
  }

  function details(at) {
    const ready = new Set(readable().filter(h => h.state === 'ready').map(h => h.id));
    for (const id of at.details.keys()) {
      if (!ready.has(id) || at.details.get(id).connection !== connectionOf(id)) forget(at, id);
    }
    for (const id of ready) {
      if (at.details.has(id) || at.removed.has(id)) continue;
      const connection = connectionOf(id);
      if (!connection) continue;
      const entry = { connection, rows: new Map(), bots: [], asked: new Set(), loaded: false, startedAt: 0 };
      // 読む量は手元の一覧と同じ決まり。一覧が見えていない間は小さい一覧（recentOnly）、見えたら 1 ページ 500 件
      entry.list = createList?.({ window: { active: () => !visible(), pageSize: () => 500, keep: () => keepOf(id) } });
      at.details.set(id, entry);
      if (!entry.list) continue;
      const active = () => at === now && at.details.get(id) === entry && connection.state === 'ready';
      const refresh = async () => {
        entry.dirty = false;
        entry.kept = keep(id)[0];
        try {
          if (visible()) prepare?.(id);
          const args = entry.list.args();
          const reply = await connection.command('listSessions', { ...args, window: args.window, listed: true, workspaceId: at.workspace }, { bulk: true });
          if (!active()) return;
          const rows = entry.list.apply(reply, args);
          entry.failed = false;
          entry.loaded = true;
          entry.startedAt = Number(connection.ready?.startedAt) || 0;
          entry.rows = new Map(rows.map(row => [row.id, row]));
          entry.bots = rows.filter(row => row.bot);
          detailed(id);
        } catch { entry.failed = true; entry.list.holdExternal(); }
      };
      const schedule = () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (entry.pending) entry.again = true;
          else entry.load();
        }, 200);
      };
      entry.off = connection.subscribe(frame => {
        if (frame.kind === 'event' && frame.event) receive(id, entry, frame.event, schedule);
      });
      entry.dirty = true;
      entry.load = () => {
        if (entry.pending || !active()) return entry.pending;
        clearTimeout(entry.timer);
        entry.pending = refresh().finally(() => {
          entry.pending = null;
          if (active() && (entry.again || entry.kept !== keep(id)[0])) schedule();
          entry.again = false;
        });
        return entry.pending;
      };
      entry.load();
    }
  }

  const entryOf = hostId => now?.workspace === workspaceId() ? now?.details.get(hostId) : undefined;

  /**
   * そのホストの、この会話たちの行を読む。行がもうあれば読まない。無い会話は keep に足して 1 回だけ読み直す
   * （消えた会話で読み直しを繰り返さない。前の読みに失敗していた時は、もう一度読む）。ids を省くと、最初の読みを待つ。
   * つながっていないホストには聞かない（開くだけでは起こさない）
   */
  async function ensure(hostId, ids = []) {
    const asked = [...new Set(ids)].filter(id => typeof id === 'string' && id);
    if (asked.length) wanted.set(hostId, [...new Set([...asked, ...wanted.get(hostId) ?? []])].slice(0, KEEP_MAX));
    let entry = entryOf(hostId);
    if (!entry) {
      if (connectionOf(hostId)?.state !== 'ready') return;
      await sync();
      entry = entryOf(hostId);
    }
    if (!entry?.load) return;
    const missing = () => asked.filter(id => !entry.rows.has(id) && !entry.asked.has(id));
    const enough = () => entry.loaded && !entry.failed && !missing().length;
    if (enough()) return;
    // 走っている読みは、今足した会話を含まないことがある。終わってから確かめる
    if (entry.pending) await entry.pending;
    if (enough()) return;
    const reading = missing();
    await entry.load();
    if (!entry.failed) for (const id of reading) if (!entry.rows.has(id)) entry.asked.add(id);
  }

  function stop() {
    if (!now) return;
    for (const id of now.details.keys()) forget(now, id);
    now.list.stop();
    edits.clear();
    now = null;
  }

  // 保存先の上限より古いページだけ、一覧の末尾から読み足す。控えと保存先には書き戻さない。
  const remaining = at => !at?.boundary || at.workspace || at.workspace !== workspaceId() ? []
    : [...at.details].filter(([, entry]) => entry.connection.state === 'ready' && !entry.done);
  async function more() {
    const at = now;
    if (!at || at.loading || !visible()) return;
    at.loading = true;
    for (const entry of at.details.values()) {
      if (entry.pending) await entry.pending;
      if (!entry.list?.moreRows() || at !== now) continue;
      entry.list.widenExternal();
      await entry.load();
    }
    await Promise.all(remaining(at).map(async ([id, entry]) => {
      try {
        const cursor = entry.cursor ?? [at.boundary + 1, id, '0'];
        const page = await hostRows(entry.connection).list({ cursor, limit: 200 });
        if (at !== now || at.details.get(id) !== entry) return;
        const rows = at.extra.get(id) ?? new Map();
        for (const row of page.rows) if (row.hostId === id && row.activityAt <= at.boundary) rows.set(row.id, row);
        at.extra.set(id, rows);
        entry.cursor = page.next;
        entry.done = !page.next;
      } catch { entry.done = true; }
    }));
    at.loading = false;
    if (at === now) { seen = {}; changed(); }
  }

  function update(at) {
    if (at !== now) return;
    details(at);
    const list = sourcesOf(at), renewed = new Set();
    // 口が作り直されたホストは、前の読み元を外してから入れ直す（同じ key の読み元は、createRowList が使い続けるため）
    for (const [key, link] of at.links) if (link.renewed) { renewed.add(key); link.renewed = false; }
    if (renewed.size) at.list.setSources(list.filter(s => !renewed.has(s.key)));
    at.list.setSources(list);
  }

  function open(key, sources, workspace) {
    const cacheKey = sources.length ? key : null;
    const cache = workspace ? null : cached();
    const parts = cache?.cacheKey === cacheKey ? cache.parts : [];
    const at = now = {
      key, workspace, removed: new Set(), details: new Map(), extra: new Map(), dropped: new Set(),
      links: new Map(),
      plusReady: false,
      storedHosts: new Set(parts.filter(p => p.key === sources[0]?.key).flatMap(p => p.rows.map(r => r.hostId))),
      online: new Map(),
      homes: new Set(parts.length ? cache.homes : []),
    };
    at.stored = sources.map(source => stored(at, source));
    shapes = new WeakMap();
    at.list = createRowList({
      sources: sourcesOf(at),
      owner: hostId => isOwnHost(hostId) || at.removed.has(hostId) ? null : workspace || at.links.has(hostId) ? hostId : sources[0]?.key,
      onChange(snapshot) {
        // 控えが先頭のページだけなら、続きと差分を読み終わってから直接読むか決める。
        if (sources[0]?.plus && !at.plusReady && snapshot.complete) {
          at.plusReady = true;
          update(at);
        }
        changed();
      },
      ...(workspace ? {} : { cacheKey, storage: {
        get: () => cache,
        set(value) {
          const homes = value.parts.flatMap(part => part.rows).filter(r => r.kind === 'thread')
            .map(r => [placeKey(r.hostId, r.channelId), isHome(r.hostId, r.channelId)]).filter(([place, home]) => home || at.homes.has(place));
          storage.setItem(STORE_KEY, JSON.stringify({ ...value, homes: [...new Set(homes.map(([place]) => place))] }));
        },
        remove: () => storage.removeItem(STORE_KEY),
      } }),
    });
    details(at);
    for (const link of at.links.values()) link.renewed = false;
  }

  /** ホストの一覧・ログイン・ワークスペースが変わるたびに呼ぶ。同じ読み元はそのまま使う */
  async function sync() {
    const mine = ++turn;
    await workspaceReady();   // 組織の画面に、個人の行を一瞬でも出さない
    const workspace = workspaceId();
    const sources = workspace ? [] : await stores().catch(() => undefined);
    // 自分の ID がまだ分からない間は読まない（自分の行が、ほかのホストの行として二重に出る）。自分のホストが無い画面は待たない
    if (mine !== turn || (!ownHostIdOrNull() && !hasNoOwnHost())) return;
    // 読み元が無い（[]）時は控えも消すので、聞けなかった時・まだ分からない時と分ける
    if (sources === undefined) return;
    if (!sources) {
      if (!now) return;
      stop();
      changed();
      return;
    }
    const key = JSON.stringify([workspace, ...sources.map(s => s.key)]);
    if (now?.key === key && now.stored[0]?.target === sources[0]?.target) update(now);
    else {
      stop();
      open(key, sources, workspace);
    }
    changed();
  }

  // ---- 行
  function shape(row) {
    let made = shapes.get(row);
    if (!made) {
      made = sideRow(row, now.homes);
      const detail = !made.thread && now.details.get(row.hostId)?.rows.get(row.id);
      if (detail) made = { ...detail, ...made, cwd: detail.cwd, worktree: detail.worktree };
      shapes.set(row, made);
    }
    if (!edits.size) return made;
    const key = placeKey(made.hostId, made.id);
    let edit = edits.get(key);
    if (!edit) return made;
    const waits = ([name, { old, base, until }]) => !base || base === row || (old.includes(made[name]) && Date.now() < until);
    const fields = Object.entries(edit.fields), left = fields.filter(waits);
    if (left.length < fields.length) edit = setEdit(key, Object.fromEntries(left));
    if (!edit) return made;
    if (edit.row !== row) { edit.row = row; edit.shown = { ...made, ...valuesOf(edit) }; }
    return edit.shown;
  }

  const valuesOf = edit => Object.fromEntries(Object.entries(edit?.fields ?? {}).map(([name, { value }]) => [name, value]));
  function setEdit(key, fields) {
    if (Object.keys(fields).length) edits.set(key, { fields }); else edits.delete(key);
    return edits.get(key);
  }

  function current() {
    if (now?.workspace !== workspaceId()) return nothing;
    const snapshot = now.list.snapshot(), known = readable();
    const { dropped } = now;
    const sig = JSON.stringify(known.map(h => [h.id, linked(h)]));
    if (seen.snapshot === snapshot && seen.sig === sig && seen.dropped === dropped.size && !edits.size) return view;
    seen = edits.size ? {} : { snapshot, sig, dropped: dropped.size };
    const ids = new Set(known.map(h => h.id));
    const rows = now.extra.size ? snapshot.rows.slice() : snapshot.rows;
    if (now.extra.size) {
      const knownRows = new Set(rows.map(r => placeKey(r.hostId, r.id)));
      for (const extra of now.extra.values()) for (const row of extra.values()) {
        if (!knownRows.has(placeKey(row.hostId, row.id))) rows.push(row);
      }
    }
    return view = {
      rows: rows.filter(row => ids.has(row.hostId) && !isPostOnly(row) && !(dropped.size && dropped.has(placeKey(row.hostId, row.id)))).map(shape),
      offline: new Set(known.filter(h => !linked(h)).map(h => h.id)),
      outdated: new Set([...snapshot.errors].filter(([, code]) => code === 'UPDATE_REQUIRED').map(([key]) => key)),
    };
  }

  const rowOf = ({ hostId, id }) => now?.list.snapshot().rows.find(row => row.hostId === hostId && shapes.get(row)?.id === id);

  // ほかのホストの会話の行を引く口（中断の帯・作業場所の候補・子の会話・bot のスレッドの判定）。読むのは上のホストごとの一覧だけ
  const rowsPort = {
    ensure,
    find: (hostId, id) => entryOf(hostId)?.rows.get(id) ?? null,
    rows: hostId => [...entryOf(hostId)?.rows.values() ?? []],
    /** 読めているホストと、その行・起動時刻 */
    loaded: () => now?.workspace !== workspaceId() ? [] : [...now?.details ?? []].filter(([, entry]) => entry.loaded)
      .map(([hostId, entry]) => ({ hostId, sessions: [...entry.rows.values()], startedAt: entry.startedAt })),
    /** ホストの口が使えるようになった */
    connected: () => void sync(),
    /** ホストの口が切れた。行を捨て、つなぎ直したら小さい一覧から読み直す */
    disconnected(hostId) {
      if (!now?.details.has(hostId)) return;
      forget(now, hostId);
      changed();
    },
    subscribe(listener) { detailListeners.add(listener); return () => detailListeners.delete(listener); },
  };

  return {
    sync, more, hostRows: rowsPort,
    hasOlder: () => Boolean(now && now.workspace === workspaceId() &&
      (remaining(now).length || [...now.details.values()].some(e => e.list?.moreRows()))),
    loadingOlder: () => Boolean(now?.loading),
    botSessions: hostId => now?.workspace === workspaceId() ? now?.details.get(hostId)?.bots ?? [] : [],
    show() {
      if (!now || now.workspace !== workspaceId()) return;
      for (const [id, entry] of now.details) {
        const current = keep(id)[0];
        if (visible()) {
          if (entry.dirty || entry.kept !== current || entry.list?.partial()) entry.load?.();
        } else if (current && entry.loaded && !entry.rows.has(current)) void ensure(id, [current]);
      }
    },
    detail: (hostId, id) => now?.workspace === workspaceId() && !now?.details.get(hostId)?.failed ? now?.details.get(hostId)?.rows.get(id) : null,
    /** 脇に出す行と、つながっていないホスト・版が古くて読めないホスト。変わらなければ同じ物を返す */
    view: current,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    countOthers(target) {
      if (!target || now?.stored[0]?.target !== target || now.workspace || workspaceId()) return null;
      const snapshot = now.list.snapshot();
      return snapshot.complete && !snapshot.errors.size ? current().rows.length : null;
    },
    countHost(hostId) {
      if (!now || now.workspace || workspaceId()) return null;
      const snapshot = now.list.snapshot();
      return snapshot.complete && !snapshot.errors.size ? snapshot.rows.filter(r => r.hostId === hostId && !isPostOnly(r)).length : null;
    },
    forgetHost(hostId) {
      if (!now || now.workspace) return;
      forget(now, hostId);
      wanted.delete(hostId);
      now.removed.add(hostId);
      now.list.forgetHost(hostId);
    },
    find: (hostId, id) => current().rows.find(row => row.hostId === hostId && row.id === id) ?? null,
    offline: hostId => current().offline.has(hostId),
    /** チャンネルのスレッドの行を、ほかのホストごとに返す（つながっているホストは、行が無くても入る。投稿だけの行も入る）。省くと全部のチャンネル */
    channel(channelId) {
      const { offline } = current();
      const hosts = new Map(now?.workspace === workspaceId() ? readable().map(({ id }) => [id, { hostId: id, offline: offline.has(id), rows: [] }]) : []);
      if (hosts.size) for (const row of now.list.snapshot().rows) {
        if (row.kind === 'thread' && (channelId === undefined || row.channelId === channelId)) hosts.get(row.hostId)?.rows.push({ ...row, ...valuesOf(edits.get(placeKey(row.hostId, shape(row).id))) });
      }
      return [...hosts.values()];
    },
    /**
     * 止まっているホストの既読を、保存先と手元の行へ書く（ホストは、戻った時に保存先から取り込む）。保存先に行の無いクラウドには書かない。
     * それ以外のホストなら何もせず false を返す（既読はそのホストへ送る）
     * @param {[id: string, readAt: number][]} reads id は会話か、スレッドの根
     */
    readOffline(hostId, reads) {
      if (!current().offline.has(hostId) || (connectionOf(hostId).cloud && !now.storedHosts.has(hostId))) return false;
      now.list.read(reads.map(([id, readAt]) => ({ hostId, id, readAt })));
      return true;
    },
    drop(hostId, id) {
      now?.extra.get(hostId)?.delete(id);
      now?.dropped.add(placeKey(hostId, id));
      onChange();
    },
    /** 題・状態の変更を先に見せて送る。断られたら元の行に戻す */
    async change(row, fields, send) {
      const at = now;
      const key = placeKey(row.hostId, row.id), before = edits.get(key)?.fields ?? {};
      // 続けて変えた時は、前の変更より前の行も届きうる
      const mine = Object.entries(fields).map(([name, value]) => [name, { value, old: [...before[name]?.old ?? [], row[name]], base: null, until: 0 }]);
      setEdit(key, { ...before, ...Object.fromEntries(mine) });
      onChange();
      try {
        await send();
        if (at !== now) return;
        const extra = now?.extra.get(row.hostId);
        const original = extra?.get(row.id);
        if (original && !rowOf(row)) {
          extra.set(row.id, { ...original, ...fields });
          seen = {};
        }
        for (const [, edit] of mine) Object.assign(edit, { base: rowOf(row) ?? row, until: Date.now() + BEHIND_MS });
        clearTimeout(editTimer);
        editTimer = setTimeout(changed, BEHIND_MS);
      } catch (error) {
        if (at !== now) throw error;
        const next = { ...edits.get(key)?.fields };
        for (const [name, edit] of mine) if (next[name] === edit) { if (before[name]) next[name] = before[name]; else delete next[name]; }
        setEdit(key, next);
        onChange();
        throw error;
      }
    },
    dispose() {
      turn++;
      clearTimeout(editTimer);
      stop();
    },
  };
}
