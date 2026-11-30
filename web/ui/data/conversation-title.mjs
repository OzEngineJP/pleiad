import { createSaveOperation } from './save-operation.mjs';

/**
 * Title events and list snapshots update the confirmed value. A write overlays
 * that value until the server acknowledges it, rejects it, or reconnects.
 * @param {{
 *   write: (id: string, title: string, reasonKey: string) => Promise<unknown>,
 *   changed: (id: string) => void,
 * }} options
 */
export function createConversationTitleSaves({ write, changed }) {
  /** @type {Map<string, { save: ReturnType<typeof newSave>, events: number, write: number }>} */
  const edited = new Map();
  let sequence = 0;
  /** @param {string} title */
  function newSave(title) { return createSaveOperation(title, (_confirmed, patch) => String(patch)); }

  return {
    /** @param {string | null} id @param {string} title */
    view(id, title) {
      const save = edited.get(id)?.save;
      const state = save?.store.getState();
      return { title: save ? save.value() : title, titleStatus: state?.operations.at(-1)?.status ?? null };
    },
    /** @param {string} id @param {string} title */
    receive(id, title) {
      const entry = edited.get(id);
      if (!entry) return;
      entry.events++;
      entry.save.confirm(title);
      changed(id);
    },
    /**
     * Capture the unknown writes before asking for a fresh snapshot. Later
     * writes cannot be resolved by a snapshot requested before they were sent.
     */
    beforeSnapshot() {
      return new Map([...edited].map(([id, { save, events, write }]) => {
        const { operations } = save.store.getState();
        return [id, { events, write, settled: operations.length === 0,
          operations: operations.filter(item => item.status === 'unknown').map(item => item.id) }];
      }));
    },
    /** @param {{ id: string, title?: string }[]} rows @param {ReturnType<ReturnType<typeof createConversationTitleSaves>['beforeSnapshot']>} snapshot */
    receiveSnapshot(rows, snapshot) {
      if (!edited.size) return;
      for (const { id, title = '' } of rows) {
        const before = snapshot.get(id);
        const entry = edited.get(id);
        if (!before || !entry || before.events !== entry.events) continue;
        if (before.write === entry.write) {
          for (const operation of before.operations) entry.save.confirm(title, null, operation);
        }
        if (!entry.save.store.getState().operations.length &&
            (entry.save.value() === title || before.settled && before.write === entry.write)) edited.delete(id);
      }
    },
    /** @param {string} id @param {string} title @param {string} confirmed @param {string} reason */
    async save(id, title, confirmed, reason) {
      if (!title) return;
      let entry = edited.get(id);
      if ((entry ? entry.save.value() : confirmed) === title) return;
      if (!entry) edited.set(id, entry = { save: newSave(confirmed), events: 0, write: 0 });
      const { save } = entry;
      const operation = String(++sequence);
      entry.write = sequence;
      const done = save.save(operation, title, async () => {
        const revision = entry.events;
        await write(id, title, reason);
        const confirmed = entry.events === revision ? title : save.store.getState().confirmed;
        // Acknowledging this write supersedes any earlier disconnected write.
        for (const item of save.store.getState().operations) {
          if (item.status === 'unknown' && Number(item.id) < Number(operation)) save.settle(item.id);
        }
        save.confirm(confirmed, null, operation);
      });
      changed(id);
      try { await done; }
      finally { changed(id); }
    },
  };
}
