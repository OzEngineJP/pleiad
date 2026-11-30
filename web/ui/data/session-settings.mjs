import { createSaveOperation } from './save-operation.mjs';

/** The ordered nextSettings events own the confirmed fields. This holds local choices only. */
export function createSessionSettings({ request, changed, generation, notConnected }) {
  const savesById = new Map();
  const writes = new Map();
  const failures = new Map();
  let sequence = 0;

  function settle(id, operationIds) {
    const saves = savesById.get(id);
    if (!saves) return;
    for (const operationId of operationIds) saves.settle(operationId);
    if (!saves.store.getState().operations.length) savesById.delete(id);
  }
  const operations = id => savesById.get(id)?.store.getState().operations ?? [];
  const unknownIds = id => operations(id).filter(item => item.status === 'unknown').map(item => item.id);

  return {
    writes, failures, operations,
    save(id, patch) {
      const saves = savesById.get(id) ?? createSaveOperation(null, (_value, choice) => choice);
      savesById.set(id, saves);
      const operationId = String(++sequence);
      const opened = generation();
      let value;
      const write = saves.save(operationId, patch, async () => {
        if (opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
        value = await request({ sessionId: id, ...patch });
        // Applying the response here could overwrite a later event from another connection.
        settle(id, [operationId, ...unknownIds(id)]);
      }).then(() => {
        failures.delete(id);
        return value;
      }, error => {
        failures.set(id, { patch, error: error.message, unknown: !error.commandRejected });
        throw error;
      }).finally(() => {
        if (writes.get(id) === write) writes.delete(id);
        if (savesById.get(id) === saves && !operations(id).length) savesById.delete(id);
        changed(id);
      });
      writes.set(id, write);
      write.catch(() => {});
      changed(id);
      return write;
    },
    discardFailure(id) {
      failures.delete(id);
      settle(id, unknownIds(id));
    },
    unknownSnapshot() {
      return [...savesById.keys()].map(id => [id, unknownIds(id), failures.get(id)]).filter(([, ids]) => ids.length);
    },
    reconcile(snapshot) {
      for (const [id, ids, failure] of snapshot) {
        settle(id, ids);
        if (failure?.unknown && failures.get(id) === failure) failures.delete(id);
      }
    },
  };
}

/** Convert the reservation notification to fields of the published list row. */
export function nextSettingsFields(event, previous) {
  const patch = { nextSettings: event.nextSettings };
  if (typeof event.worktreePending === 'boolean') patch.worktreePending = event.worktreePending;
  if (event.applied === true && event.nextSettings == null && previous) {
    for (const key of ['backend', 'model', 'effort', 'mode', 'cwd']) {
      if (previous[key] !== undefined) patch[key] = previous[key];
    }
    if (previous.account !== undefined) patch.claudeAccount = previous.account;
    if (previous.endpoint !== undefined) patch.compatEndpoint = previous.endpoint;
  }
  return patch;
}
