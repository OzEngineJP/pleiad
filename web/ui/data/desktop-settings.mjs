import { createStore } from 'zustand/vanilla';

/** @typedef {ReturnType<typeof import('./settings-connection.mjs').createSettingsConnection>} Connection */
/** @typedef {ReturnType<typeof import('../../../core/backends/index.mjs').describeBackends>} Backends */
/** @typedef {{ composerHistoryRecall?: boolean, composerSuggestions?: boolean }} InputPrefs */

/** @param {Connection} connection @param {{ prefs: InputPrefs, backends: Backends }} initial */
export function createInputSettings(connection, initial) {
  const store = createStore(() => ({ ...initial, saving: false, error: '' }));
  let version = 0;
  function receivePrefs(prefs) {
    version++;
    store.setState({ prefs });
  }
  const unsubscribe = connection.subscribe(event => {
    if (event.type === 'prefs' && event.prefs) receivePrefs(event.prefs);
  });
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    dispose: unsubscribe,
    receivePrefs,
    /** @param {Backends} backends */
    receiveBackends(backends) { store.setState({ backends }); },
    /** @param {'composer.historyRecall' | 'composer.suggestions'} key @param {boolean} value */
    async change(key, value) {
      if (connection.stopped?.waiting()) {
        await connection.operations.setPreference(key, value).then(receivePrefs, () => {});
        return;
      }
      if (store.getState().saving) return;
      const at = version;
      store.setState({ saving: true, error: '' });
      try {
        const reply = await connection.operations.setPreference(key, value);
        if (at === version) receivePrefs(reply);
      } catch (error) {
        store.setState({ error: error.message });
      } finally {
        store.setState({ saving: false });
      }
    },
  };
}

/** @typedef {Awaited<ReturnType<ReturnType<typeof import('../../../core/notify/settings.mjs').createNotifySettings>['pc']>>} PcNotifications */
/** @typedef {Awaited<ReturnType<ReturnType<typeof import('../../../core/remote/connector.mjs').createRemoteHost>['devices']>>} NotificationDevices */
/** @typedef {{ pc: PcNotifications, devices: NotificationDevices, relayConnected: boolean }} NotificationStatus */

/** @param {Connection} connection @param {(pc: PcNotifications) => void} [onPc] */
export function createNotificationSettings(connection, onPc = () => {}) {
  const store = createStore(() => ({ status: /** @type {NotificationStatus | null} */ (null), saving: false, error: '' }));
  let version = 0;
  const receive = status => {
    version++;
    store.setState({ status, error: '' });
    onPc(status.pc);
  };
  const unsubscribe = connection.subscribe(event => {
    if (event.type === 'notifyStatus' && event.status) receive(event.status);
  });
  async function load(request) {
    const at = ++version;
    try {
      const status = await request();
      if (version === at) receive(status);
    } catch (error) {
      if (version === at) store.setState({ error: error.message });
    }
  }
  async function change(request) {
    if (connection.stopped?.waiting()) {
      await request().then(receive, () => {});
      return;
    }
    if (store.getState().saving || !store.getState().status) return;
    store.setState({ saving: true, error: '' });
    try { await load(request); }
    finally { store.setState({ saving: false }); }
  }
  return {
    getSnapshot: store.getState,
    subscribe: store.subscribe,
    dispose: unsubscribe,
    refresh: () => store.getState().saving ? Promise.resolve() : load(connection.operations.notificationStatus),
    /** @param {'done' | 'reply' | 'failed'} key @param {boolean} value */
    changePc: (key, value) => change(() => connection.operations.setPcNotifications({ [key]: value })),
    /** @param {string} id @param {boolean} muted */
    changeDevice: (id, muted) => change(() => connection.operations.setDeviceNotifications(id, muted)),
  };
}
