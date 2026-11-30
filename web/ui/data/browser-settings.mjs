import { createStore } from 'zustand/vanilla';

/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */
/** @typedef {import('../frame/settings/BrowserSettings').BrowserSettingsOptions['source']} PageSource */
/** @typedef {ReturnType<PageSource['getSnapshot']>} Snapshot */

/**
 * @param {Pick<Transport, 'request' | 'subscribe'>} transport
 * @param {Snapshot} initial
 * @returns {PageSource & { receiveHost: (capability: Snapshot['chromeCapability']) => void, receivePrefs: (prefs: Snapshot['prefs']) => void, receiveWaiting: (waiting: Snapshot['chromeWaiting']) => void, dispose: () => void }}
 */
export function createBrowserSettings(transport, initial) {
  const store = createStore(() => ({ ...initial, hostRevision: 0 }));
  const chromeListeners = new Set();
  let prefsVersion = 0;
  const receivePrefs = prefs => {
    prefsVersion++;
    store.setState({ prefs });
  };
  const stop = transport.subscribe(frame => {
    if (frame.kind !== 'event') return;
    if (frame.event?.type === 'prefs' && frame.event.prefs) receivePrefs(frame.event.prefs);
    if (frame.event?.type === 'chromeBrowser') {
      for (const listener of chromeListeners) listener(frame.event);
    }
  });
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    onChrome(listener) {
      chromeListeners.add(listener);
      return () => { chromeListeners.delete(listener); };
    },
    status: () => transport.request('chromeStatus'),
    profiles: () => transport.request('invoke', { op: 'browser.listProfiles', args: {} }).then(reply => reply?.profiles ?? []),
    async save(key, value) {
      const at = prefsVersion;
      const prefs = await transport.request('setPref', { key, value });
      if (at === prefsVersion && prefs) receivePrefs(prefs);
    },
    command: action => transport.request(action),
    receivePrefs,
    receiveHost(chromeCapability) {
      store.setState(state => ({ chromeCapability, hostRevision: state.hostRevision + 1 }));
    },
    receiveWaiting(chromeWaiting) {
      store.setState({ chromeWaiting });
    },
    dispose() {
      stop();
      chromeListeners.clear();
    },
  };
}
