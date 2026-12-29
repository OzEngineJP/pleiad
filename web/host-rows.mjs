/**
 * ほかのホストの会話の行の控え（そのホストの sessions.list の全部の欄）。
 * 脇の行（web/rows/other-rows.mjs）は表示の欄だけなので、中断の記録・作業場所・委譲の親子が要る所はここから読む。
 * 読むのはつながっているホストだけ（止まっているクラウドを起こさない）。読んだ後は、そのホストから届く知らせで直す。
 *
 * @param {object} o
 * @param {(command: string, args: object) => Promise<any>} o.request ホストを選ぶ口（hostId 付きで送る）
 * @param {(hostId: string) => void} [o.changed] 行が変わった
 * @param {(hostId: string) => boolean} [o.isReady] つながっているか。違うホストは ensure が読まない
 * @param {number} [o.reloadMs] 一覧の全体が変わった知らせから、読み直すまでの間
 */
export function createHostRows({ request, changed = () => {}, isReady = () => true, reloadMs = 1500 }) {
  /** @type {Map<string, { rows: Map<string, any>, loaded: boolean, startedAt: number, reading: Promise<void> | null, again: boolean, timer: any }>} */
  const hosts = new Map();

  const entryOf = hostId => {
    let entry = hosts.get(hostId);
    if (!entry) hosts.set(hostId, entry = { rows: new Map(), loaded: false, startedAt: 0, reading: null, again: false, timer: null });
    return entry;
  };

  function read(hostId, entry) {
    if (entry.reading) { entry.again = true; return entry.reading; }
    entry.reading = Promise.resolve()
      .then(() => request('invoke', { op: 'sessions.list', args: {}, hostId }))
      .then(rows => {
        if (hosts.get(hostId) !== entry || !Array.isArray(rows)) return;
        entry.rows = new Map(rows.map(row => [row.id, row]));
        entry.loaded = true;
        changed(hostId);
      })
      // 版が古い・会話だけの権限などで読めないホストは、行が無いままにする（手元の値で代わりをしない）
      .catch(() => {})
      .finally(() => {
        entry.reading = null;
        if (entry.again && hosts.get(hostId) === entry) { entry.again = false; return read(hostId, entry); }
      });
    return entry.reading;
  }

  /** つながった・つなぎ直したホストの行を読む。startedAt はそのホストのサーバーの起動時刻（ready で届く） */
  function load(hostId, { startedAt } = {}) {
    const entry = entryOf(hostId);
    if (startedAt !== undefined) entry.startedAt = Number(startedAt) || 0;
    return read(hostId, entry);
  }

  /** まだ読んでいないホストだけ読む（子の会話を開く前など）。つながっていないホストには聞かない（開くだけでは起こさない） */
  function ensure(hostId) {
    const held = hosts.get(hostId);
    if (held?.loaded) return Promise.resolve();
    if (held?.reading) return held.reading;
    if (!isReady(hostId)) return Promise.resolve();
    return read(hostId, entryOf(hostId));
  }

  function drop(hostId) {
    const entry = hosts.get(hostId);
    if (!entry) return;
    clearTimeout(entry.timer);
    hosts.delete(hostId);
    changed(hostId);
  }

  function patch(hostId, sessionId, fields) {
    const entry = hosts.get(hostId), row = entry?.rows.get(sessionId);
    if (!row || Object.entries(fields).every(([key, value]) => row[key] === value)) return false;
    entry.rows.set(sessionId, { ...row, ...fields });
    return true;
  }

  /** そのホストの口から届いた知らせ。控えを持っているホストの分だけ直す */
  function receive(hostId, ev) {
    const entry = hosts.get(hostId);
    if (!entry || !ev) return;
    let dirty = false;
    if (ev.type === 'turnEnd' && ev.sessionId && 'interrupted' in ev) dirty = patch(hostId, ev.sessionId, { interrupted: ev.interrupted ?? null });
    else if (ev.type === 'running') {
      // ターンが始まった会話は中断ではなくなる（web/work-status.mjs の手元の扱いと同じ）
      for (const turn of ev.turns ?? []) if (entry.rows.get(turn.sessionId)?.interrupted) dirty = patch(hostId, turn.sessionId, { interrupted: null }) || dirty;
    } else if (ev.type === 'title' && ev.sessionId) dirty = patch(hostId, ev.sessionId, { title: ev.title });
    else if (ev.type === 'sessionsChanged') {
      if (ev.session?.id && ev.session.id === ev.sessionId) {
        entry.rows.set(ev.session.id, { ...entry.rows.get(ev.session.id), ...ev.session });
        dirty = true;
      } else {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => { if (hosts.get(hostId) === entry) void read(hostId, entry); }, reloadMs); // wait: debounce bulk list changes
      }
    }
    if (dirty) changed(hostId);
  }

  return {
    load, ensure, drop, patch, receive,
    rows: hostId => [...(hosts.get(hostId)?.rows.values() ?? [])],
    find: (hostId, sessionId) => hosts.get(hostId)?.rows.get(sessionId) ?? null,
    /** 読めているホストと、その行・起動時刻 */
    loaded: () => [...hosts].filter(([, entry]) => entry.loaded)
      .map(([hostId, entry]) => ({ hostId, sessions: [...entry.rows.values()], startedAt: entry.startedAt })),
  };
}
