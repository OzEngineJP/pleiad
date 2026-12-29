import { personKey } from './person-storage.mjs';

// The desktop window has one fixed owner. Never open the first person's data while identity is pending.
export async function openPageKeep(owner) {
  const name = personKey(owner === 'pending' ? null : owner, 'pleiad-page-keep');
  if (!name) return;
  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('copies');
        request.result.createObjectStore('drafts');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => reject();
    });
    db.onversionchange = () => db.close();
    const read = store => new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject();
    });
    const [copies, drafts] = await Promise.all([read('copies'), read('drafts')]);
    return pageRecords(db, copies, drafts);
  } catch { /* Storage can be disabled. Keep using the editor's in-memory queue. */ }
}

// Copies are disposable. The queue never competes for a place in this budget.
export function pageRecords(db, copies, drafts, limit = 16 * 1024 * 1024) {
  const byTime = (a, b) => a.at - b.at;
  const saved = new Map(copies.sort(byTime).map(row => [row.key, row]));
  const pending = new Map(drafts.sort(byTime).map(row => [row.key, row]));
  let bytes = copies.reduce((total, row) => total + row.bytes, 0);

  // Start the transaction in the input handler itself, including for fields that commit on blur.
  function write(table, change) {
    try {
      const transaction = db.transaction(table, 'readwrite');
      transaction.onabort = event => event.preventDefault();
      change(transaction.objectStore(table));
    } catch { /* Closing window, quota or disabled storage: memory still owns the pending change. */ }
  }
  function discard(row) {
    bytes -= row.bytes;
    saved.delete(row.key);
  }
  function forget(local, id, exceptPlace) {
    const keys = [];
    for (const row of saved.values()) {
      if (row.local !== local || row.id !== id || row.place.id === exceptPlace) continue;
      keys.push(row.key);
      discard(row);
    }
    if (keys.length) write('copies', table => { for (const key of keys) table.delete(key); });
  }
  // Several queued fields can be acknowledged in the same millisecond.
  let last = drafts.at(-1)?.at ?? 0;
  function bind(local, id, place) {
    const keyOf = field => JSON.stringify([local, id, place.id, field]);
    const matches = row => row.local === local && row.id === id && row.place.id === place.id;
    let active = true;
    return {
      get restored() { return [...pending.values()].filter(matches).map(row => row.value); },
      get seen() { return [...saved.values()].some(matches); },
      revoke() { active = false; forget(local, id); },
      read(field) { return active ? saved.get(keyOf(field))?.value : undefined; },
      copy(field, value) {
        if (!active) return;
        const key = keyOf(field);
        const size = 2 * (key.length + JSON.stringify(value).length);
        const previous = saved.get(key);
        if (previous) discard(previous);
        const row = { key, local, id, place, value, at: Date.now(), bytes: size };
        saved.set(key, row);
        bytes += size;
        const expired = [];
        while (bytes > limit || saved.size > 256) {
          const oldest = saved.values().next().value;
          expired.push(oldest.key);
          discard(oldest);
        }
        write('copies', table => {
          for (const old of expired) table.delete(old);
          if (saved.has(key)) table.put(row, key);
        });
      },
      draft(value) {
        const key = keyOf(value.field);
        last = Math.max(last + 1, Date.now());
        const row = { key, local, id, place, value, at: last };
        pending.delete(key);
        pending.set(key, row);
        write('drafts', table => table.put(row, key));
      },
      finish(value) {
        const key = keyOf(value.field);
        if (pending.get(key)?.value !== value) return;
        pending.delete(key);
        // A late receipt must never delete a newer edit, including one made in another window.
        write('drafts', table => {
          const request = table.get(key);
          request.onsuccess = () => {
            if (request.result?.value.requestId === value.requestId) table.delete(key);
          };
        });
      },
    };
  }
  return {
    bind, forget,
    prune(local, rows) {
      for (const row of saved.values()) if (row.local === local && !rows.has(row.id)) forget(local, row.id);
    },
    last(local, id) {
      return [...saved.values()].reverse().find(row => row.local === local && row.id === id)?.place;
    },
  };
}
