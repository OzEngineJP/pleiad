import { createStore } from 'zustand/vanilla';

/**
 * A store for one independently writable item. The caller supplies authoritative
 * values from a versioned reply or from its existing synchronization path.
 * @template T, P
 * @param {T} initial
 * @param {(value: T, patch: P) => T} apply
 */
export function createSaveOperation(initial, apply) {
  /** @typedef {{ id: string, patch: P, status: 'saving' | 'unknown' }} Operation */
  const store = createStore(/** @returns {{ confirmed: T, version: number | null, operations: Operation[] }} */ () => ({
    confirmed: initial, version: null, operations: [],
  }));
  let tail = Promise.resolve();
  const remove = id => store.setState(state => {
    if (!state.operations.some(item => item.id === id)) return state;
    return { operations: state.operations.filter(item => item.id !== id) };
  });

  /** @param {string} id @param {P} patch */
  function begin(id, patch) {
    if (store.getState().operations.some(item => item.id === id)) throw new Error('Duplicate operation ID');
    store.setState(state => ({ operations: [...state.operations, { id, patch, status: 'saving' }] }));
  }

  /** @param {string} id @param {{ commandRejected?: boolean } | null} error */
  function reject(id, error) {
    if (error?.commandRejected) remove(id);
    else store.setState(state => ({
      operations: state.operations.map(item => item.id === id ? { ...item, status: 'unknown' } : item),
    }));
  }

  /**
   * @param {T} value
   * @param {number | null} version
   * @param {string | null} operationId
   */
  function confirm(value, version = null, operationId = null) {
    store.setState(state => {
      const operations = operationId === null ? state.operations : state.operations.filter(item => item.id !== operationId);
      if (state.version !== null && (version === null || version <= state.version)) return { operations };
      return { confirmed: value, version, operations };
    });
  }

  return {
    store, confirm, begin, reject,
    value(state = store.getState()) { return state.operations.reduce((value, item) => apply(value, item.patch), state.confirmed); },
    /**
     * Resolve after a targeted read or notification has established the outcome.
     * @param {string} id
     */
    settle(id) { remove(id); },
    /**
     * @param {string} id
     * @param {P} patch
     * @param {() => Promise<{ value: T, version: number } | void>} write
     * @param {{ independent?: boolean }} [options]
     */
    save(id, patch, write, { independent = false } = {}) {
      begin(id, patch);
      const run = async () => {
        try {
          const reply = await write();
          if (reply) confirm(reply.value, reply.version, id);
        } catch (error) {
          reject(id, error);
          throw error;
        }
      };
      const result = independent ? run() : tail.then(run);
      if (!independent) tail = result.catch(() => {});
      return result;
    },
  };
}
