import { isDeepStrictEqual } from 'node:util';

const NORMAL_LIMIT = 100;
const NATIVE_LIST_LIMIT = 500;
export const SESSION_LIST_RECONCILE_MS = 10_000;
const compare = (a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0) || a.tie - b.tie;

/**
 * デスクトップの画面へ渡す sessionsChanged の知らせ。今いるワークスペースの会話でなければ、行（session）を外して一覧の取り直しの合図だけにする。
 * 作成の知らせは作った所（event.workspaceId。個人は null）を載せる。行がまだ一覧に載っていない作成でも、一覧の引き当て（workspaceOf）は
 * 個人に数えてしまうので、載せた所を先に見る。載せない知らせ（ほかの変更）は一覧の引き当てで決める
 * @returns {object} 渡す知らせ（外した場合は新しい object、そのままなら同じ event）
 */
export function eventForDesktop(event, { workspaceOf, desktopWorkspace }) {
  if (event?.type !== 'sessionsChanged' || !event.session || !event.sessionId) return event;
  const place = event.workspaceId !== undefined ? event.workspaceId : workspaceOf(event.sessionId);
  return place === desktopWorkspace ? event : { ...event, session: undefined };
}

// Rebuildable view of the two saved conversation sources. An entry is replaced, never
// mutated after publication, so the WebSocket can reuse its presentation and fingerprint.
export function createSessionList({ backends, backendOf, compose, isInternal, checkPlace, onExternalChange, onPlaceChange }) {
  const side = new Map();
  const managed = new Map();
  const owners = new Map();
  const native = new Map(backends.map(b => [b.id, { backend: b, rows: new Map(), recent: new Set(), current: null, edits: new Map() }]));
  const entries = new Map();
  const ordered = [];
  const places = new Map();
  let sequence = 0;

  function visible(id, source) {
    const owner = owners.get(id);
    return !source?.isDeletedNative(id) && (!owner || owner === id || !managed.has(owner));
  }

  /** 会話のワークスペース（info.workspaceId。個人・Pleiad が持たない会話は null）。conversationWorkspaceAccess と同じ決まり */
  function workspaceOf(id) {
    return (managed.get(id) ?? managed.get(owners.get(id)))?.info?.workspaceId ?? null;
  }

  function listedIndependentlyOfNativeHistory(id) {
    return managed.has(id) || Boolean(backendOf(side.get(id)?.backend));
  }

  function detachPlace(entry) {
    const group = places.get(entry?.place);
    group?.ids.delete(entry.id);
    if (group && !group.ids.size) places.delete(entry.place);
  }

  function refreshPlace(place, group, announce) {
    if (group.pending) return group.pending;
    group.pending = Promise.resolve().then(() => checkPlace(place)).then(exists => {
      if (places.get(place) !== group || exists === group.exists) return;
      group.exists = exists;
      const changes = [];
      for (const id of group.ids) {
        const entry = entries.get(id);
        entry.row = exists ? entry.composed : { ...entry.composed, place: null };
        if (announce && !entry.hidden) changes.push({ id, place: entry.row.place });
      }
      if (changes.length) onPlaceChange(changes);
    }).finally(() => { group.pending = null; });
    return group.pending;
  }

  function update(id, { deferOrder = false, announcePlace = true } = {}) {
    const meta = side.get(id);
    const record = managed.get(id);
    const old = entries.get(id);
    let backend, info;
    if (record) {
      backend = backendOf(record.backend);
      info = managedInfo(id, record, meta);
    } else {
      for (const source of native.values()) {
        if (source.rows.has(id) && visible(id, source.backend)) {
          backend = source.backend;
          info = source.rows.get(id);
        }
      }
      backend ??= backendOf(meta?.backend);
    }
    if (backend?.isDeletedNative(id)) backend = null;
    const composed = backend ? compose(backend, info, meta, id) : null;
    const hidden = isInternal(meta) || isInternal(side.get(owners.get(id)));
    if (old && composed && hidden === old.hidden && isDeepStrictEqual(old.composed, composed)) return false;
    if (old && (!composed || old.place !== composed.place)) detachPlace(old);
    if (!composed) {
      if (!old) return false;
      entries.delete(id);
      ordered.splice(ordered.indexOf(old), 1);
      return true;
    }

    const place = composed.place;
    let group = places.get(place);
    if (place && !group) {
      group = { ids: new Set(), exists: false, pending: null };
      places.set(place, group);
      refreshPlace(place, group, announcePlace);
    }
    group?.ids.add(id);
    const entry = old ?? { id, tie: sequence++ };
    const moved = !old || old.lastModified !== composed.lastModified;
    if (old && moved) ordered.splice(ordered.indexOf(old), 1);
    Object.assign(entry, { hidden, place, composed, lastModified: composed.lastModified,
      row: group && !group.exists ? { ...composed, place: null } : composed });
    entries.set(id, entry);
    if (moved) {
      if (deferOrder) ordered.push(entry);
      else {
        let low = 0, high = ordered.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (compare(entry, ordered[mid]) < 0) high = mid;
          else low = mid + 1;
        }
        ordered.splice(low, 0, entry);
      }
    }
    return true;
  }

  function managedInfo(id, record, meta = {}) {
    const info = record.info ?? {};
    const field = key => Object.hasOwn(meta, key) ? meta[key] : info[key];
    return { sessionId: id, title: field('title'), cwd: field('cwd'),
      createdAt: field('createdAt'), lastModified: field('lastModified'),
      parent: field('parent'), tag: Object.hasOwn(meta, 'status') ? meta.status : info.tag };
  }

  const idsOf = (r) => new Set([r?.nativeId, ...(r?.segments ?? []).map(s => s?.nativeId)].filter(Boolean));
  function setManaged(id, record) {
    const before = idsOf(managed.get(id));
    const after = idsOf(record);
    for (const n of before) if (owners.get(n) === id && !after.has(n)) owners.delete(n);
    for (const n of after) owners.set(n, id);
    if (record) managed.set(id, record);
    else managed.delete(id);
    return new Set([id, ...before, ...after]);
  }

  async function reconcileSource(source, limit) {
    const next = await source.backend.listNativeSessions(limit);
    const incoming = new Map(next.filter(row => row?.sessionId).map(row => [row.sessionId, row]));
    const recent = new Set([...incoming.keys()].slice(0, NORMAL_LIMIT));
    // A backend without a reliable snapshot contract may silently return a partial
    // view. Keep previously observed rows in that case. Tombstones still win.
    if (!source.backend.nativeListReliable) {
      for (const [id, previous] of source.rows) {
        if (incoming.has(id)) continue;
        incoming.set(id, previous);
        if (source.recent.has(id)) recent.add(id);
      }
    }
    for (const [id, edit] of source.edits) {
      if (incoming.has(id) || edit.sessionId === id) incoming.set(id, { ...incoming.get(id), ...edit });
    }
    const dirty = new Set();
    for (const id of source.rows.keys()) if (!incoming.has(id)) dirty.add(id);
    for (const [id, row] of incoming) if (!isDeepStrictEqual(row, source.rows.get(id))) dirty.add(id);
    // Managed and saved rows are listed independently of the native recent set.
    const listedRecent = ids => new Set([...ids].filter(id => !listedIndependentlyOfNativeHistory(id)));
    const membershipChanged = !isDeepStrictEqual(listedRecent(source.recent), listedRecent(recent));
    source.rows = incoming;
    source.recent = recent;
    let changed = membershipChanged;
    for (const id of dirty) if (update(id)) changed = true;
    return changed;
  }

  function refresh(source, limit = NATIVE_LIST_LIMIT) {
    if (!source.current) {
      source.current = reconcileSource(source, limit).then(changed => {
        if (changed) onExternalChange();
      }).finally(() => {
        source.current = null;
        source.edits.clear();
      });
    }
    return source.current;
  }

  let ready = false;
  return {
    initialize(all, subscribe) {
      for (const [id, meta] of Object.entries(all)) side.set(id, meta);
      return subscribe((id, record, deleted) => {
        const affected = record === undefined ? [id, ...deleted] : setManaged(id, record);
        if (ready) for (const affectedId of affected) update(affectedId);
      }).then(async () => {
        const ids = new Set([...side.keys(), ...managed.keys()]);
        for (const id of ids) update(id, { deferOrder: true, announcePlace: false });
        ordered.sort(compare);
        ready = true;
        await Promise.all([...places.values()].map(group => group.pending));
      });
    },
    saved(id, meta) {
      if (meta) side.set(id, meta);
      else side.delete(id);
      if (!ready) return;
      update(id);
      for (const alias of idsOf(managed.get(id))) if (alias !== id) update(alias);
    },
    update,
    nativeEdit(backend, id, edit) {
      const source = native.get(backend.id);
      if (!source || managed.has(id)) return;
      if (source.current) source.edits.set(id, { ...source.edits.get(id), ...edit });
      const row = source.rows.get(id);
      if (row || edit.sessionId === id) {
        source.rows.set(id, { ...row, ...edit });
        update(id);
      }
    },
    async reconcile() {
      await Promise.allSettled([...native.values()].map(source => refresh(source)));
    },
    async refreshPlaces() {
      await Promise.all([...places].map(([place, group]) => refreshPlace(place, group, true)));
    },
    async everyTag() {
      // This operation explicitly needs the full tag list. Keep the ordinary native
      // membership in place and apply the full result only to this call.
      const sources = [...native.values()].filter(({ backend }) => backend.capabilities?.tag && backend.setTag);
      const lists = await Promise.all(sources.map(async ({ backend }) => {
        const rows = await backend.listNativeSessions(Number.MAX_SAFE_INTEGER).catch(() => []);
        return rows.filter(row => row?.sessionId && !managed.has(row.sessionId) && visible(row.sessionId, backend)
          && !isInternal(side.get(row.sessionId)) && !isInternal(side.get(owners.get(row.sessionId))))
          .map(row => compose(backend, row, side.get(row.sessionId), row.sessionId));
      }));
      const rows = new Map(this.list({ limit: NATIVE_LIST_LIMIT }).map(row => [row.id, row]));
      for (const row of lists.flat()) rows.set(row.id, row);
      return [...rows.values()].sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
    },
    statusRows(backend) {
      const rows = [];
      for (const row of native.get(backend.id)?.rows.values() ?? []) {
        if (!managed.has(row.sessionId) && visible(row.sessionId, backend)) rows.push(row);
      }
      for (const [id, record] of managed) {
        if (record.backend === backend.id) rows.push(managedInfo(id, record, side.get(id)));
      }
      return rows;
    },
    workspaceOf,
    list({ limit = NORMAL_LIMIT, includeInternal = false, workspaceId } = {}) {
      return ordered.filter(entry => {
        const id = entry.id;
        if (!includeInternal && entry.hidden) return false;
        if (workspaceId !== undefined && workspaceOf(id) !== workspaceId) return false;
        if (listedIndependentlyOfNativeHistory(id)) return true;
        const source = native.get(entry.row.backend);
        return limit > NORMAL_LIMIT || source?.recent.has(id);
      }).map(entry => entry.row);
    },
    get(id) {
      return entries.get(id)?.row;
    },
    refreshWorktree(contains) {
      for (const { id, row } of ordered) if (row.cwd && contains(row.cwd)) update(id);
    },
  };
}
