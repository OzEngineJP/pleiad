import { hostAccessLost } from './host-connection.mjs';
import { isHostId, noHost } from './host-ref.mjs';

function pagePlace(current) {
  const { kind, id } = current ?? {};
  if (typeof id !== 'string') return null;
  if (kind === 'this-pc' && (id === 'pc' || /^pc:.+/.test(id))) return { kind, id };
  if ((kind === 'plus' || kind === 'server') && id.startsWith(kind + ':') && id.length > kind.length + 1) {
    return { kind, id };
  }
  return null;
}

const distinct = (local, remote) => local && remote && (remote.kind === 'this-pc' || local.id !== remote.id);
const canUse = connection => connection.state === 'ready'
  && (connection.kind === 'own' || (connection.kind === 'desktop' && !connection.ready?.browserAccess));

/** The directory owns one set of listeners per connection. A page target also pins the storage identity. */
export function createPageHosts({ localId, directory, connect, records = undefined }) {
  const entries = new Map();
  const listeners = new Set();
  // Keep an unsent draft reachable at its original address. Never give its client a new destination.
  const stranded = new Map();
  let snapshot = { items: [] };
  let here;
  let keep, checkedDirectory;
  let starting = Boolean(records);
  records?.then(result => {
    keep = result;
    starting = false;
    reconcile();
  });

  function attach(entry, place) {
    const data = keep?.bind(localId(), entry.id, place);
    entry.target = { id: entry.id, name: entry.name, place, status: 'offline', epoch: 0,
      keep: data, seen: data?.seen, recovery: Boolean(data?.restored.length) };
  }

  function offlineCopy(entry) {
    if (entry.target || entry.local) return;
    const place = pagePlace(keep?.last(localId(), entry.id));
    if (place) attach(entry, place);
  }

  function retire(entry) {
    const target = entry.target;
    if (!target) return;
    target.freeze?.();
    target.status = 'blocked';
    target.keep?.revoke();
    if (target.dirty?.()) stranded.set(entry.id, target);
    entry.target = null;
  }

  function publish() {
    const items = [];
    for (const entry of entries.values()) {
      const target = entry.target;
      if (!target || stranded.has(entry.id)) continue;
      if (here?.place && !distinct(here.place, target.place)) {
        if (target.status !== 'hidden') target.freeze?.();
        if (target.dirty?.()) retire(entry);
        else target.status = 'hidden';
        continue;
      }
      const verified = entry.place && here?.place;
      const checking = entry.checking || here?.checking;
      const offline = !verified || (checking && target.status === 'offline');
      if (offline && target.status !== 'offline') {
        target.freeze?.();
        target.epoch++;
      }
      target.status = offline ? 'offline' : checking ? 'checking' : 'ready';
      if (!offline || target.seen) items.push({ id: entry.id, name: entry.name, offline });
    }
    snapshot = { items };
    for (const fn of listeners) fn();
  }

  function refresh(entry, recheck = false) {
    entry.revision++;
    const connected = entry.online && canUse(entry.connection);
    entry.checking = connected;
    // A placeChanged notice gates requests, but doesn't take the editor or picker off screen.
    if (!recheck || !connected) entry.place = null;
    if (hostAccessLost(entry.connection.state) || entry.connection.ready?.browserAccess) {
      retire(entry);
      keep?.forget(localId(), entry.id);
    } else if (!entry.online || entry.connection.state === 'offline') offlineCopy(entry);
    publish();
    if (entry.reading || !connected) return;
    void read(entry);
  }

  async function read(entry) {
    const { connection } = entry;
    entry.reading = true;
    try {
      let ticket;
      do {
        ticket = entry.revision;
        const generation = connection.generation;
        let status;
        try {
          const supported = entry.local || (await connection.readCapabilities())?.personalPageTarget === true;
          if (supported && ticket === entry.revision && entry.online && canUse(connection)) {
            status = await connection.request('place.status', { limit: 1 });
          }
        } catch { /* An unverified destination stays unavailable. */ }
        if (entries.get(entry.id) !== entry || !entry.online || !canUse(connection)) return;
        if (generation !== connection.generation || ticket !== entry.revision) continue;
        const place = pagePlace(status?.current);
        entry.checking = false;
        entry.place = (entry.local || status?.current?.link === 'ok') ? place : null;
        if (entry.target && place && entry.target.place.id !== place.id) retire(entry);
        if (!entry.local && entry.place && !entry.target) {
          keep?.forget(localId(), entry.id, place.id);
          attach(entry, place);
        }
        publish();
        return;
      } while (true);
    } finally {
      entry.reading = false;
    }
  }

  function reconcile() {
    if (starting) return;
    const own = localId();
    const hosts = directory();
    const rows = new Map();
    if (isHostId(own)) rows.set(own, { name: '', online: true });
    for (const [id, row] of Object.entries(hosts ?? {})) {
      if (id !== own && isHostId(id) && row && !row.cloud && row.mine !== false) {
        rows.set(id, { name: row.name || id, online: Boolean(row.online) });
      }
    }
    // The initial empty frame is not a pairing directory. Prune only after the host supplied it.
    if (hosts && isHostId(own) && checkedDirectory !== own) {
      checkedDirectory = own;
      keep?.prune(own, rows);
    }
    const replaced = new Map();
    let changed = false;
    for (const [id, entry] of entries) {
      const row = rows.get(id);
      // A reset can replace the connection without changing the host list.
      if (row && entry.local === (id === own) && (!row.online || connect(id) === entry.connection)) continue;
      if (row && !entry.local && id !== own) replaced.set(id, entry.target);
      else {
        retire(entry);
        if (!row) keep?.forget(own, id);
      }
      entries.delete(id);
      entry.dispose();
      if (entry === here) here = undefined;
      changed = true;
    }
    for (const [id, { name, online }] of rows) {
      const existing = entries.get(id);
      if (existing) {
        if (existing.name !== name) { existing.name = name; changed = true; }
        if (existing.online !== online) {
          existing.online = online;
          refresh(existing);
          changed = true;
        }
        continue;
      }
      if (!online) {
        const entry = { id, name, online, local: false, target: replaced.get(id), dispose() {} };
        offlineCopy(entry);
        if (entry.target) { entries.set(id, entry); changed = true; }
        continue;
      }
      const connection = connect(id);
      const entry = { id, name, online, local: id === own, connection, place: null, target: replaced.get(id), revision: 0, reading: false };
      entries.set(id, entry);
      if (entry.local) here = entry;
      let state = connection.state;
      let generation = connection.generation;
      const offState = connection.onState(() => {
        if (connection.state === state && generation === connection.generation) return;
        state = connection.state;
        generation = connection.generation;
        refresh(entry);
      });
      const offEvents = connection.subscribe(({ event }) => {
        if (event?.type === 'placeChanged') refresh(entry, true);
      });
      entry.dispose = () => { offState(); offEvents(); };
      refresh(entry);
      changed = true;
    }
    if (changed) publish();
  }

  return {
    reconcile,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => snapshot,
    nameOf: id => stranded.get(id)?.name ?? entries.get(id)?.name,
    // A previously verified target remains attached to its open editor while the connection is being checked.
    // All new requests still require a verified destination. A removed/revoked host or changed storage fails closed.
    getTarget(id) {
      const target = stranded.get(id) ?? entries.get(id)?.target;
      return target && target.status !== 'hidden' ? target : null;
    },
    interrupted(target) {
      const entry = entries.get(target.id);
      if (entry?.target === target && target.status === 'ready') refresh(entry);
    },
    read(target) {
      if (target.seen) return;
      target.seen = true;
      if (target.status === 'offline') publish();
    },
    canOpen: id => !stranded.has(id) && entries.get(id)?.target?.status === 'ready',
    wait(target, signal) {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (!signal?.aborted && (target.status === 'checking' || target.status === 'offline')) return;
          listeners.delete(check);
          signal?.removeEventListener('abort', check);
          if (signal?.aborted) reject(signal.reason);
          else if (target.status !== 'ready') reject(noHost('pages'));
          else resolve();
        };
        listeners.add(check);
        signal?.addEventListener('abort', check);
        check();
      });
    },
    connection(target) {
      const entry = entries.get(target.id);
      if (target.status !== 'ready' || entry?.target !== target || entry.checking || here?.checking ||
          entry.connection.kind !== 'desktop' || !canUse(entry.connection) || entry.place?.id !== target.place.id) {
        throw noHost('pages');
      }
      return entry.connection;
    },
  };
}

// Keep the original request (including requestId / ifRevision) until the same destination is verified.
// The caller's edit queue advances only after this promise settles.
export function pageRequests(hosts, target, http) {
  const attachments = new Map();
  return async function request(operation, input, options) {
    const reading = /^(list|get|query|resolve|search)/.test(operation);
    let checked = false;
    const attachment = operation === 'getAttachment' && JSON.stringify([input.pageId, input.id]);
    if (attachment && target.status === 'offline' && attachments.has(attachment)) return attachments.get(attachment);
    const { signal } = options ?? {};
    for (;;) {
      while (target.status !== 'ready') await hosts.wait(target, signal);
      signal?.throwIfAborted();
      const epoch = target.epoch;
      let value;
      try {
        value = await http.requestWorkspace(operation, input, options);
      } catch (error) {
        signal?.throwIfAborted();
        // The HTTP bridge can report disconnection before the socket's state notification arrives.
        if (!checked && error.state === 'offline' && epoch === target.epoch) {
          checked = true;
          hosts.interrupted(target);
        }
        const interrupted = target.epoch !== epoch || target.status === 'offline';
        if (!interrupted || (error.status && error.status < 500)) throw error;
        if (input.requestId || operation === 'pageSync' || reading) continue;
        // A missing reply can mean the edit arrived. Never repeat a write against a newer revision.
        if (input.ifRevision === undefined || !input.id) throw error;
        const latest = await request('getPage', { id: input.id, place: input.place, includeEmptyText: true }, options);
        if (latest.revision === input.ifRevision) continue;
        if (operation === 'updatePage' && input.title !== undefined && latest.title === input.title) return latest;
        throw Object.assign(new Error('Page changed'), { code: 'CONFLICT', latest });
      }
      if (target.status === 'blocked' || target.status === 'hidden') throw noHost('pages');
      // A read can finish after a different connection has taken over. Only writes have receipts to preserve.
      if (epoch !== target.epoch && reading) continue;
      if (attachment) attachments.set(attachment, value);
      if (operation === 'listPages' || operation === 'getPage') hosts.read(target);
      return value;
    }
  };
}
