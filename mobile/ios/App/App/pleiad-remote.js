// ホストの main frame 用の口。アプリがオリジン・受信関数名・端末情報を埋める。
(() => {
  const ORIGIN = __PLEIAD_ORIGIN__;
  if (window.top !== window || window.opener || window.origin !== ORIGIN || window.pleiadRemote || window.plyRemote) return;
  const handlers = window.webkit && window.webkit.messageHandlers;
  const bridge = handlers && handlers.plyRemoteBridge;
  if (!bridge) return;
  const info = __PLEIAD_INFO__;
  const listeners = new Set();
  const accountListeners = new Set();
  let last = null;
  let lastAccount = null;
  const waiting = new Map();
  const rowEventListeners = new Map();
  let nextId = 0;
  const receive = (text) => {
    let m; try { m = JSON.parse(text); } catch (_) { return; }
    if (m && m.type === 'status') { last = m.status; for (const fn of listeners) { try { fn(last); } catch (_) {} } }
    else if (m && m.type === 'account') { lastAccount = m.state; for (const fn of accountListeners) { try { fn(lastAccount); } catch (_) {} } }
    else if (m && m.type === 'rows-event') {
      const fn = rowEventListeners.get(m.id);
      if (fn) {
        if (m.event === 'end' || m.event === 'error') rowEventListeners.delete(m.id);
        try { fn(m); } catch (_) {}
      }
    }
    else if (m && m.kind === 'reply' && waiting.has(m.id)) { const done = waiting.get(m.id); waiting.delete(m.id); done(m.result); }
  };
  Object.defineProperty(window, __PLEIAD_RECEIVER__, { value: receive, writable: false, configurable: false, enumerable: false });
  const post = (type, extra) => bridge.postMessage(JSON.stringify(Object.assign({ type }, extra || {})));
  const ask = (type, extra) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    post(type, Object.assign({ id }, extra || {}));
    setTimeout(() => { if (waiting.delete(id)) resolve(null); }, 120000);
  });
  // 行の保存先。post() は { status, body }、events() は open/data/end/error を受けて close を返す。
  const rows = Object.freeze({
    stores: target => ask('rows.stores', { target }).then(r => (r && r.stores) || []),
    post: (store, path, body) => ask('rows.post', { store, path, body }),
    events: (store, path, onEvent) => {
      const id = ++nextId;
      rowEventListeners.set(id, onEvent);
      post('rows.events', { id, store, path });
      let closed = false;
      return Object.freeze({ close: () => {
        if (closed) return;
        closed = true;
        rowEventListeners.delete(id);
        post('rows.events.close', { id });
      } });
    },
  });
  const account = Object.freeze({
    state: () => lastAccount ? Promise.resolve(lastAccount) : ask('account.state'),
    onState: (fn) => { accountListeners.add(fn); if (lastAccount) { try { fn(lastAccount); } catch (_) {} } return () => accountListeners.delete(fn); },
    login: () => ask('account.login'),
    logout: () => ask('account.logout'),
    openAccount: () => ask('account.open'),
    billingAction: (action) => ask('account.billingAction', { action }),
    openBilling: (index) => ask('account.openBilling', index === undefined ? {} : { index }),
    // The Plus account's image (only on a host reached through Plus): { src } / { avatarVersion } or { status }.
    avatar: Object.freeze({
      image: (version) => ask('account.avatar.image', { version }),
      set: (image) => ask('account.avatar.set', { image }),
      google: () => ask('account.avatar.google'),
      remove: () => ask('account.avatar.delete'),
    }),
    // The display name (only on a host reached through Plus): { displayName } or { status }. null: the account's name.
    profile: Object.freeze({
      set: (displayName) => ask('account.profile.set', { displayName: displayName == null ? null : String(displayName) }),
    }),
  });
  // 離れている間の通知: ページが帯を出し、殻が入にする（Android の remoteScript と同じ口）
  const notify = Object.freeze({
    state: () => ask('notify.state'),
    enable: () => ask('notify.enable'),
    dismiss: () => post('notify.dismiss'),
  });
  const api = Object.freeze({
    hostId: info.hostId, hostName: info.hostName, relay: info.relay, device: info.device, shell: 'mobile',
    // This app's proxy carries a call's audio (/voice-ws, DeviceProxy.swift). Older apps lack it, and web/remote-shell.mjs
    // shellPassesVoice() tells their users to update instead of failing the call.
    voice: true,
    // 2: this app grants the camera to a channel call (requestMediaCapturePermissionFor, .camera). Older apps deny it, and
    // web/remote-shell.mjs shellAllowsCallCamera() keeps them to voice and watching, with an update notice.
    call: 2,
    status: () => Promise.resolve(last),
    onStatus: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    retry: () => { post('retry'); return Promise.resolve(); },
    backToHosts: () => post('back'),
    closeWindow: () => post('back'),
    setTheme: (dark, colors) => post('theme', { dark: dark === true, top: String((colors && colors.top) || ''), bottom: String((colors && colors.bottom) || '') }),
    account,
    rows,
    notify,
    openPair: () => { post('pair.open'); return Promise.resolve(); },
  });
  Object.defineProperty(window, 'pleiadRemote', { value: api, writable: false, configurable: false, enumerable: false });
  // Screens from before the rename read the old name: both names are the same frozen object.
  Object.defineProperty(window, 'plyRemote', { value: api, writable: false, configurable: false, enumerable: false });
  Object.defineProperty(window, 'backToHosts', { value: api.backToHosts, writable: false, configurable: false, enumerable: false });
  post('hello');
})();
