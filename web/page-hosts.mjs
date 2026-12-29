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
export function createPageHosts({ localId, directory, connect }) {
  const entries = new Map();
  const listeners = new Set();
  let snapshot = { items: [] };
  let here;

  function available(entry) {
    return entry?.online && entry.place && distinct(here?.place, entry.place) && entry.target;
  }

  function publish() {
    const items = [];
    for (const entry of entries.values()) {
      if (!entry.local && available(entry)) items.push({ id: entry.id, name: entry.name });
    }
    // Also notify an open route when its target changes without changing the list's names.
    snapshot = { items };
    for (const fn of listeners) fn();
  }

  function refresh(entry) {
    entry.revision++;
    const before = entry.place;
    entry.place = null;
    if (before || entry.target) publish();
    if (entry.reading || !entry.online || !canUse(entry.connection)) return;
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
        entry.place = (entry.local || status?.current?.link === 'ok') ? place : null;
        if (!entry.local && place && entry.target?.place.id !== place.id) entry.target = null;
        if (!entry.local && entry.place && !entry.target) {
          entry.target = { id: entry.id, place: entry.place };
        }
        publish();
        return;
      } while (true);
    } finally {
      entry.reading = false;
    }
  }

  function reconcile() {
    const own = localId();
    const rows = new Map();
    if (isHostId(own)) rows.set(own, { name: '', online: true });
    for (const [id, row] of Object.entries(directory())) {
      if (id !== own && isHostId(id) && row && !row.cloud && row.mine !== false) {
        rows.set(id, { name: row.name || id, online: Boolean(row.online) });
      }
    }
    let changed = false;
    for (const [id, entry] of entries) {
      const row = rows.get(id);
      // A reset can replace the connection without changing the host list.
      if (row && entry.local === (id === own) && (!row.online || connect(id) === entry.connection)) continue;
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
      if (!online) continue;
      const connection = connect(id);
      const entry = { id, name, online, local: id === own, connection, place: null, target: null, revision: 0, reading: false };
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
        if (event?.type === 'placeChanged') refresh(entry);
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
    nameOf: id => entries.get(id)?.name,
    // A previously verified target remains attached to its open editor while the connection is being checked.
    // All new requests still require a verified destination. A removed/revoked host or changed storage fails closed.
    getTarget(id) {
      const entry = entries.get(id);
      if (!here || !entry || entry.local || entry.connection.state === 'no-access' || entry.connection.ready?.browserAccess || !entry.target) return null;
      if (here?.place && !distinct(here.place, entry.target.place)) return null;
      return entry.target;
    },
    canOpen: id => Boolean(available(entries.get(id))),
    connection(target) {
      const entry = entries.get(target.id);
      if (!available(entry) || entry.target !== target || entry.connection.kind !== 'desktop' || !canUse(entry.connection) || entry.place?.id !== target.place.id) {
        throw noHost('pages');
      }
      return entry.connection;
    },
  };
}
