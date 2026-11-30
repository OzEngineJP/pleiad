import { createSaveOperation } from './save-operation.mjs';

const storageKey = 'agent-host-drafts-v1';
const delay = 400;
const unchanged = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Owns both the local recovery copy and the ordered writes for each conversation. */
export function createConversationDrafts({ request, storage, randomId, changed, generation, notConnected }) {
  const drafts = new Map();
  try {
    for (const [id, draft] of JSON.parse(storage?.getItem(storageKey) ?? '[]')) drafts.set(id, draft);
  } catch { /* The host copy remains available. */ }
  const pending = new Map();
  const lastSaved = new Map();
  const writes = new Map();
  const saves = new Map();

  function store() {
    try { storage?.setItem(storageKey, JSON.stringify([...drafts])); } catch { /* Report the host result. */ }
  }

  function save(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    const value = drafts.get(id);
    const previous = writes.get(id);
    if (previous && (!value || previous.value === value)) return previous.promise;
    if (!value?.dirty) return Promise.resolve();
    store();
    lastSaved.set(id, Date.now());
    if (!id) return Promise.resolve();
    const operation = saves.get(id) ?? createSaveOperation(null, (_old, patch) => patch);
    saves.set(id, operation);
    operation.settle(value.revision);
    const opened = generation();
    const write = { value };
    write.promise = operation.save(value.revision, value, async () => {
      if (opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
      await request({ sessionId: id, ...value });
      for (const entry of operation.store.getState().operations) {
        if (entry.id === value.revision || entry.status === 'unknown') operation.settle(entry.id);
      }
    }).then(() => {
      if (drafts.get(id) !== value) return;
      drafts.set(id, { ...value, dirty: false });
      store();
      changed(id, 'saved', drafts.get(id));
    }, error => {
      if (drafts.get(id) === value) changed(id, 'failed', value, error);
      throw error;
    }).finally(() => {
      if (writes.get(id) === write) writes.delete(id);
      if (!operation.store.getState().operations.length && saves.get(id) === operation) saves.delete(id);
    });
    writes.set(id, write);
    changed(id, 'saving', value);
    return write.promise;
  }

  function edit(id, { revision, dirty, version, ...fields }, { debounce = true } = {}) {
    id ??= '';
    const current = drafts.get(id);
    const value = { ...fields, version: 2, revision: revision ?? randomId(), dirty: true };
    if (current) {
      const { revision: oldRevision, dirty: oldDirty, version: oldVersion, ...old } = current;
      if (unchanged(old, fields) && oldVersion === 2) return debounce ? Promise.resolve() : save(id);
      if (current.revision === value.revision) value.revision = randomId();
    }
    drafts.set(id, value);
    changed(id, 'edited', value);
    if (!debounce) return save(id);
    const wait = (lastSaved.get(id) ?? 0) + delay - Date.now();
    if (wait <= 0) save(id).catch(() => {});
    else if (!pending.has(id)) pending.set(id, setTimeout(() => { save(id).catch(() => {}); }, wait));
    return Promise.resolve();
  }

  function replace(id, value) {
    drafts.set(id, value);
  }

  function discard(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    lastSaved.delete(id);
    if (drafts.delete(id)) store();
  }

  return {
    get: id => drafts.get(id ?? ''),
    edit,
    replace,
    discard,
    write(id, value) {
      replace(id, value);
      return save(id);
    },
    save,
    flush() {
      const sessions = new Set([...drafts.keys(), ...writes.keys()]);
      sessions.delete('');
      return Promise.all([...sessions].map(save));
    },
    restore(id, draft, atOpen) {
      const local = drafts.get(id);
      if (local?.dirty || local !== atOpen) return false;
      const attached = (draft?.attached ?? []).map(item => ({
        ...item, dataUri: local?.attached?.find(old => old.path === item.path)?.dataUri,
      }));
      const value = { ...draft, text: draft?.text ?? '', attached, revision: draft?.revision ?? randomId(), dirty: false };
      drafts.set(id, value);
      changed(id, 'restored', value);
      return true;
    },
    transfer(id, blank) {
      const current = drafts.get('');
      if (!blank || current !== blank) return;
      discard('');
      const { creationRequest, ...value } = blank;
      if (value.text || value.attached?.length || value.editing || value.edit) return edit(id, value, { debounce: false });
    },
    dispose() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}
