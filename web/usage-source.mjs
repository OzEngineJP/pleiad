/** Each account owns its connection snapshots. Only a failed read in the same
 * credential generation may inherit a value; removed connections stay removed. */
export function carryConnections(row, old) {
  const connections = row.connections.map(c => {
    const was = old?.connections?.find(o => o.provider === c.provider && o.identity === c.identity);
    return c.state === 'failed' && !c.windows?.length && was?.windows?.length
      ? { ...c, windows: was.windows, checkedAt: was.checkedAt, staleSince: was.staleSince ?? was.checkedAt } : c;
  });
  return { ...row, connections, windows: connections.flatMap(c => c.windows ?? []) };
}

/**
 * 取れなかった行（枠が空）には前回取れた枠を引き継ぐ。行はアカウントごと（accountId。ログイン中は無し）。
 * 1 アカウントの読み取りの失敗・タイムアウト・rate_limits の無い応答で、札や一覧の行ごと消えないように。薄くはしない
 * （枠の時刻が過ぎれば isExpired で「—」になる）。使用量の認可が済んでいない行（needsUsageLogin）は引き継がない。
 * reauth の行は枠を出したうえで、認可のやり直しのボタンと文言を残す
 */
export function carryQuota(quota, prev) {
  if (!quota || !prev) return quota;
  const fill = (row, old) => Array.isArray(row.connections) ? carryConnections(row, old) : !old?.windows?.length || row.windows?.length || row.needsUsageLogin ? row
    : { ...row, windows: old.windows, plan: row.plan ?? old.plan, fetchState: row.fetchState === 'retry-wait' ? 'retry-wait' : 'failed',
      staleSince: row.staleSince ?? old.staleSince ?? old.checkedAt ?? prev.checkedAt };
  if (Array.isArray(quota.accounts)) {
    const old = new Map((prev.accounts ?? []).map(a => [a.accountId ?? '', a]));
    return { ...quota, accounts: quota.accounts.map(a => fill(a, old.get(a.accountId ?? ''))) };
  }
  return prev.accounts ? quota : fill(quota, prev);
}
/**
 * providerUsage の取得。設定の「使用量」と会話のヘッダーのチップ（web/header-usage.mjs）が共有する。
 * 同じエージェントの取得が走っている間は、それに相乗りする（同時に 2 本投げない）。届いた結果は onResult で両方へ配る。
 * 前回の枠の引き継ぎ（carryQuota）もここでするので、両方に同じ値が出る。
 * force は人の読み直し（ボタン）。読めない間に延ばした読む間隔を待たず、すぐ読み直す（delegation.usageRefresh）
 */
export function createUsageOperations(request) {
  return {
    providerUsage: args => request('providerUsage', args),
    refreshUsage: backend => request('invoke', { op: 'delegation.usageRefresh', args: { backend } }),
  };
}

export function createUsageSource(request, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  visible = () => typeof document === 'undefined' || !document.hidden,
  operations = createUsageOperations(request), readUsage = operations.providerUsage } = {}) {
  const pending = new Map(), listeners = new Set(), last = new Map(), dirty = new Map(), states = new Map(), stateListeners = new Set();
  const accepted = new Map(), boundaries = new Map(), consumed = new Map();
  let serial = 0, connection = 0, timer = null, disposed = false;
  const emitState = backend => { for (const fn of stateListeners) fn(backend); };
  function schedule() {
    clearTimer(timer); timer = null;
    if (disposed || !visible() || !boundaries.size) return;
    const at = Math.min(...boundaries.values());
    timer = setTimer(resume, Math.min(2_147_483_647, Math.max(0, at - now() + 50)));
    timer?.unref?.();
  }
  function rememberBoundary(backend, result) {
    const quota = result?.quota;
    const rows = Array.isArray(quota?.accounts) ? quota.accounts : [quota];
    const times = [...rows.flatMap(row => (row?.windows ?? []).map(w => new Date(w.resetsAt).getTime())),
      ...(result?.held ?? []).map(s => new Date(s.until).getTime())];
    const old = boundaries.get(backend), used = consumed.get(backend);
    if (used) for (const at of used) if (!times.includes(at)) used.delete(at);
    const next = times.filter(at => Number.isFinite(at) && !used?.has(at) && (at > now() || at === old));
    if (next.length) boundaries.set(backend, Math.min(...next)); else boundaries.delete(backend);
    schedule();
  }
  function resume() {
    if (disposed) return;
    if (!visible()) { schedule(); return; }
    for (const [backend, at] of boundaries) if (at <= now()) {
      boundaries.delete(backend);
      if (!consumed.has(backend)) consumed.set(backend, new Set());
      consumed.get(backend).add(at);
      if (pending.has(backend)) dirty.set(backend, false);
      else load(backend).catch(() => {});
    }
    schedule();
  }
  function load(backend, { force = false, snapshot = false } = {}) {
    if (disposed) return Promise.resolve(last.get(backend));
    const running = pending.get(backend);
    if (running && (running.force || !force)) return running.task;
    const request = ++serial, epoch = connection;
    states.set(backend, { pending: true, failed: false, force });
    const read = force ? operations.refreshUsage(backend) : readUsage({ backend, ...(snapshot ? { snapshot: true } : {}) });
    const task = read.then(raw => {
      if (epoch !== connection) return last.get(backend) ?? raw;
      const prev = last.get(backend), before = accepted.get(backend), quota = raw?.quota;
      const older = before && (quota?.generation != null && before.generation != null && quota.generation !== before.generation
        ? quota.generation < before.generation : quota?.revision != null && before.revision != null && quota.revision !== before.revision
          ? quota.revision < before.revision : request < before.request);
      if (older) return prev ?? raw;
      // 再起動・認可の切替後の結果へ、別の世代の枠を引き継がない。
      const sameGeneration = quota?.generation == null || prev?.quota?.generation == null || quota.generation === prev.quota.generation;
      const result = quota ? { ...raw, quota: carryQuota(quota, sameGeneration ? prev?.quota : null) } : raw;
      accepted.set(backend, { generation: quota?.generation, revision: quota?.revision, request });
      const rows = Array.isArray(quota?.accounts) ? quota.accounts : [quota];
      if (pending.get(backend)?.task === task) states.set(backend, { pending: true, force,
        failed: !rows.some(row => row?.windows?.length || row?.fetchState === 'pending') });
      // 枠もアカウントの行も無い結果（取得の失敗）では前回を捨てない。次に 1 行だけ読めなかったときに引き継げなくなる
      if (!sameGeneration || result?.quota?.windows?.length || result?.quota?.accounts?.length) last.set(backend, result);
      rememberBoundary(backend, last.get(backend) ?? result);
      for (const listener of listeners) listener(backend, result);
      return result;
    }).catch(error => {
      if (epoch === connection && pending.get(backend)?.task === task) states.set(backend, { pending: false, failed: true });
      throw error;
    }).finally(() => {
      if (pending.get(backend)?.task !== task) return;
      pending.delete(backend);
      states.set(backend, { pending: false, failed: states.get(backend)?.failed ?? false });
      emitState(backend);
      if (dirty.has(backend)) {
        const snapshot = dirty.get(backend); dirty.delete(backend);
        load(backend, { snapshot }).catch(() => {});
      }
    });
    pending.set(backend, { task, force }); emitState(backend); return task;
  }
  function changed(backend) {
    if (pending.has(backend)) { if (!dirty.has(backend)) dirty.set(backend, true); return pending.get(backend).task; }
    return load(backend, { snapshot: true });
  }
  return {
    load, changed, resume,
    ensure: backend => pending.get(backend)?.task ?? (accepted.has(backend) ? Promise.resolve(last.get(backend)) : load(backend)),
    refreshKnown: backend => backend && (states.has(backend) || accepted.has(backend)) ? changed(backend) : Promise.resolve(),
    state: backend => states.get(backend) ?? { pending: false, failed: false },
    onState(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    dispose() {
      disposed = true;
      connection++;
      clearTimer(timer);
      pending.clear();
      dirty.clear();
      states.clear();
      listeners.clear();
      stateListeners.clear();
    },
    /** 前回取れた値（同期）。無ければ null。bot ページ・スレッド・入力欄が取得を待たずに描くのに使う */
    get: backend => last.get(backend) ?? null,
    /** 取得済みのエージェントを全部取り直す（サーバーから usageChanged の無効化が届いたとき） */
    reload() { return Promise.allSettled([...new Set([...last.keys(), ...states.keys(), ...pending.keys()])].map(changed)); },
    reconnect() {
      const ids = [...new Set([...last.keys(), ...states.keys(), ...pending.keys()])];
      connection++; pending.clear(); dirty.clear(); states.clear();
      return Promise.allSettled(ids.map(id => load(id)));
    },
    onResult(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
