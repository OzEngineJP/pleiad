import { createStore } from 'zustand/vanilla';

/** @typedef {{ enabled: boolean } & Record<string, boolean | number | { enabled: boolean } | undefined>} Compaction */
/** @typedef {{ autoCompaction?: Compaction, contextRebuild?: boolean }} Prefs */
/** @typedef {ReturnType<typeof import('../../../core/backends/index.mjs').describeBackends>} Backends */

/**
 * 自動圧縮の設定の画面が読む、今の設定（prefs）とエージェントの一覧。書くのは範囲つきの設定（settings.set）で、ここは変更を受け取るだけ
 * @param {Pick<ReturnType<typeof import('../../transport.mjs').createTransport>, 'subscribe'>} transport
 * @param {{ prefs: Prefs, backends: Backends }} initial
 */
export function createAutoCompactionSettings(transport, initial) {
  const store = createStore(() => ({ ...initial }));
  /** @param {Prefs} prefs */
  function receivePrefs(prefs) { store.setState({ prefs }); }
  const unsubscribe = transport.subscribe(frame => {
    if (frame.kind !== 'event') return;
    if (frame.event.type === 'prefs') receivePrefs(frame.event.prefs ?? {});
    if (frame.event.type === 'autoCompactionSettings') {
      store.setState(({ prefs }) => ({ prefs: { ...prefs, autoCompaction: frame.event.settings } }));
    }
  });
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    receivePrefs,
    /** @param {Backends} backends */
    receiveBackends(backends) { store.setState({ backends }); },
    dispose() { unsubscribe(); },
  };
}
