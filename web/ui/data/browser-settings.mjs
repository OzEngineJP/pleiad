import { createStore } from 'zustand/vanilla';
import { browserAccessWrites, browserSitesWrites, browserSitesSteps } from '../../operation-access.mjs';

/** @typedef {ReturnType<typeof import('../../transport.mjs').createTransport>} Transport */
/** @typedef {import('../frame/settings/BrowserSettings').BrowserSettingsOptions['source']} PageSource */
/** @typedef {ReturnType<PageSource['getSnapshot']>} Snapshot */

const ACCESS_PREF_KEYS = ['browserAccess', 'confirmAgentSites', 'confirmExternalLoads'];
const SITE_PREF_KEYS = ['agentSitePermissions', 'externalSitePermissions'];

function writePref(prefs, key, value) {
  if (value === null || value === undefined) delete prefs[key];
  else prefs[key] = value;
}

function applySettingLocally(prefs, key, value) {
  const next = { ...prefs };
  if (key === 'browserAccess') for (const [pref, val] of browserAccessWrites(value)) writePref(next, pref, val);
  else if (key === 'browserSites') {
    const lists = browserSitesWrites(next, value);
    if (!lists.error) for (const [pref, rows] of browserSitesSteps(next, lists)) writePref(next, pref, rows);
  } else if (['chromeProfiles', 'chromeNewProfile', 'chromeIdleCloseMinutes'].includes(key)) writePref(next, key, value);
  return next;
}

function resetSettingLocally(prefs, key) {
  const next = { ...prefs };
  const keys = key === 'browserAccess' ? ACCESS_PREF_KEYS
    : key === 'browserSites' ? SITE_PREF_KEYS
    : [key];
  for (const pref of keys) delete next[pref];
  return next;
}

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
  const invoke = (op, args) => transport.request('invoke', { op, args });
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    onChrome(listener) {
      chromeListeners.add(listener);
      return () => { chromeListeners.delete(listener); };
    },
    status: () => transport.request('chromeStatus'),
    profiles: () => invoke('browser.listProfiles', { all: true }).then(reply => reply?.profiles ?? []),
    async save(key, value) {
      const at = prefsVersion;
      const prefs = await transport.request('setPref', { key, value });
      if (at === prefsVersion && prefs) receivePrefs(prefs);
    },
    async setSetting(key, value) {
      const at = prefsVersion;
      const reply = await invoke('settings.set', { key, value, scope: 'host' });
      if (at === prefsVersion) store.setState(state => ({ prefs: applySettingLocally(state.prefs, key, value) }));
      return reply;
    },
    async resetSetting(key) {
      const at = prefsVersion;
      const reply = await invoke('settings.reset', { key, scope: 'host' });
      if (at === prefsVersion) store.setState(state => ({ prefs: resetSettingLocally(state.prefs, key) }));
      return reply;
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
