import { createStore } from 'zustand/vanilla';

/** @typedef {{ enabled: boolean, delayMinutes: number }} AgentSetting */
/** @typedef {{ enabled: boolean, minTokens: number, delegatedHeadroom?: number } & Record<string, boolean | number | AgentSetting | undefined>} Compaction */
/** @typedef {{ autoCompaction?: Compaction, contextRebuild?: boolean }} Prefs */
/** @typedef {ReturnType<typeof import('../../../core/backends/index.mjs').describeBackends>} Backends */
const defaults = { enabled: true, minTokens: 150_000, delegatedHeadroom: 100_000 };

/**
 * @param {Pick<ReturnType<typeof import('../../transport.mjs').createTransport>, 'request' | 'subscribe'>} transport
 * @param {{ prefs: Prefs, backends: Backends }} initial
 */
export function createAutoCompactionSettings(transport, initial) {
  const store = createStore(() => ({ ...initial, saving: false, error: '', rebuildError: '', rebuildSaved: false }));
  let settingsRevision = 0;
  let rebuildRevision = 0;
  let disposed = false;
  /** @param {Prefs} prefs */
  function receivePrefs(prefs) {
    const previous = store.getState().prefs;
    if (JSON.stringify(previous.autoCompaction) !== JSON.stringify(prefs.autoCompaction)) settingsRevision++;
    if (previous.contextRebuild !== prefs.contextRebuild) rebuildRevision++;
    store.setState({ prefs });
  }
  const unsubscribe = transport.subscribe(frame => {
    if (frame.kind === 'ready') {
      settingsRevision++;
      rebuildRevision++;
    }
    if (frame.kind !== 'event') return;
    if (frame.event.type === 'prefs') receivePrefs(frame.event.prefs ?? {});
    if (frame.event.type === 'autoCompactionSettings') {
      settingsRevision++;
      store.setState(({ prefs }) => ({ prefs: { ...prefs, autoCompaction: frame.event.settings } }));
    }
  });
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    receivePrefs,
    /** @param {Backends} backends */
    receiveBackends(backends) { store.setState({ backends }); },
    dispose() { disposed = true; unsubscribe(); },
    /** @param {Partial<Compaction>} patch */
    async change(patch) {
      const { prefs, saving } = store.getState();
      if (disposed || saving) return;
      const revision = settingsRevision;
      store.setState({ saving: true, error: '' });
      try {
        const settings = { ...defaults, ...prefs.autoCompaction, ...patch };
        const reply = await transport.request('setAutoCompaction', { settings });
        if (!disposed && revision === settingsRevision) {
          store.setState(({ prefs }) => ({ prefs: { ...prefs, autoCompaction: reply } }));
        }
      } catch (error) {
        if (!disposed) store.setState({ error: String(error.message ?? error) });
      } finally {
        if (!disposed) store.setState({ saving: false });
      }
    },
    /** @param {boolean} value */
    async changeRebuild(value) {
      if (disposed || store.getState().saving) return;
      const revision = rebuildRevision;
      store.setState({ saving: true, rebuildError: '', rebuildSaved: false });
      try {
        await transport.request('setPref', { key: 'contextRebuild', value });
        if (!disposed) store.setState(({ prefs }) => ({
          prefs: revision === rebuildRevision ? { ...prefs, contextRebuild: value } : prefs,
          rebuildSaved: true,
        }));
      } catch (error) {
        if (!disposed) store.setState({ rebuildError: String(error.message ?? error) });
      } finally {
        if (!disposed) store.setState({ saving: false });
      }
    },
  };
}
