const { contextBridge, ipcRenderer } = require('electron');
// 設定 › リモート › ほかの PC へ を開く合図（ジャンプリスト・Dock・2 つ目の起動）。読み込みの直後に来ることがあるので、画面が聞く前の分も覚えておく
let hostsTabPending = false, hostsTabListener = null;
ipcRenderer.on('pleiad:open-remote-hosts-tab', () => { if (hostsTabListener) hostsTabListener(); else hostsTabPending = true; });
// この窓が OS で前面にあるか（desktop/window-front.cjs。通知の「見ている」と在席の報告が使う）。初めの値は main に 1 度だけ同期で聞き、以後は変わるたびに届く
let windowFront = true;
try { windowFront = ipcRenderer.sendSync('pleiad:window-front-get') === true; } catch { windowFront = true; }
const frontListeners = new Set();
ipcRenderer.on('pleiad:window-front-changed', (_event, value) => {
  windowFront = value === true;
  for (const listener of [...frontListeners]) { try { listener(windowFront); } catch { /* 1 つの失敗で止めない */ } }
});
contextBridge.exposeInMainWorld('plyDesktop', {
  windowFront: {
    get: () => windowFront,
    onChange: listener => { frontListeners.add(listener); return () => frontListeners.delete(listener); },
  },
  // 窓の上端を画面が描くので、OS ごとの違い（macOS は左に信号、ほかは右に閉じるボタン）を画面が知る
  platform: process.platform,
  setTitleBar: colors => ipcRenderer.send('pleiad:title-bar', colors),
  notifyCompletion: notice => ipcRenderer.invoke('pleiad:notify-completion', notice),
  onNotificationClick: listener => {
    // 2 つ目の引数は通知を出したホストの id（複数のホストの画面）。古い画面は 1 つ目だけ使う
    const handler = (_event, sessionId, hostId) => listener(sessionId, hostId ?? null);
    ipcRenderer.on('pleiad:notification-click', handler);
    return () => ipcRenderer.removeListener('pleiad:notification-click', handler);
  },
  chooseFolder: () => ipcRenderer.invoke('pleiad:choose-folder'),
  // 設定 › リモート › ほかの PC へ を開かせる（前の版の名前。今は main が hosts.onOpen に合図を返すだけ）。この窓（ローカル）にだけ出す
  openRemoteHosts: () => ipcRenderer.invoke('pleiad:open-remote-hosts'),
  // ほかの PC へ（web/remote-hosts.mjs）: ペアリングしたホストの一覧と、貼り付けでのペアリング。手元のアプリの機能なので、この窓（ローカル）にだけ出す。
  // ローカルのサーバーの設定・操作の一覧には置かない（端末の AI が set_setting で入れられないように）
  hosts: {
    init: () => ipcRenderer.invoke('pleiad:hosts-init'),
    list: opts => ipcRenderer.invoke('pleiad:hosts-list', opts),
    setPlusUse: use => ipcRenderer.invoke('pleiad:hosts-set-plus-use', use),
    admit: hostId => ipcRenderer.invoke('pleiad:hosts-admit', hostId),
    pair: payload => ipcRenderer.invoke('pleiad:hosts-pair', payload),
    cancelPair: () => ipcRenderer.invoke('pleiad:hosts-pair-cancel'),
    open: (hostId, opts) => ipcRenderer.invoke('pleiad:hosts-open', hostId, opts),
    openCloud: () => ipcRenderer.invoke('pleiad:hosts-open-cloud'),
    rename: (hostId, label, via) => ipcRenderer.invoke('pleiad:hosts-rename', hostId, label, via),
    remove: (hostId, via) => ipcRenderer.invoke('pleiad:hosts-remove', hostId, via),
    onCode: listener => {
      const handler = (_event, code) => listener(code);
      ipcRenderer.on('pleiad:hosts-code', handler);
      return () => ipcRenderer.removeListener('pleiad:hosts-code', handler);
    },
    onChange: listener => {
      const handler = (_event, hosts) => listener(hosts);
      ipcRenderer.on('pleiad:hosts-changed', handler);
      return () => ipcRenderer.removeListener('pleiad:hosts-changed', handler);
    },
    onOpen: listener => {
      hostsTabListener = () => listener();
      if (hostsTabPending) { hostsTabPending = false; listener(); }
      return () => { hostsTabListener = null; };
    },
  },
  // ホストの子の会話を、そのホストのリモートの窓で開く（承認の中継のカードの「子の会話を見る」）。この窓（ローカル）にだけ出す
  openRemoteSession: (hostId, sessionId) => ipcRenderer.invoke('pleiad:open-remote-session', hostId, sessionId),
  // 1 つの画面からホストごとの口へつなぐ（U-1-0）。URL とトークンはこの信頼済みの窓にだけ返る。HTTP はオリジンが違うので main 経由で取る
  hostConnections: {
    open: hostId => ipcRenderer.invoke('pleiad:host-connection-open', hostId),
    close: hostId => ipcRenderer.invoke('pleiad:host-connection-close', hostId),
    http: (hostId, request) => ipcRenderer.invoke('pleiad:host-connection-http', hostId, request),
    onStatus: listener => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('pleiad:host-connection-status', handler);
      return () => ipcRenderer.removeListener('pleiad:host-connection-status', handler);
    },
  },
  update: (action, value) => ipcRenderer.invoke('pleiad:update', action, value),
  onUpdateDrafts: (flush, release) => {
    ipcRenderer.on('pleiad:flush-update-drafts', async (_event, id) => {
      try {
        await flush(id);
        ipcRenderer.send('pleiad:update-drafts-flushed', id, true);
      } catch (error) {
        ipcRenderer.send('pleiad:update-drafts-flushed', id, false, String(error?.message ?? error));
      }
    });
    ipcRenderer.on('pleiad:release-update-drafts', (_event, id) => release(id));
  },
  // OS にサインインしたら起動する設定（desktop/login-item.cjs）。get は OS の登録を読み直した { supported, reason?, enabled, blocked }、set は登録して同じ形の状態を返す。この窓（ローカル）にだけ出す
  loginItem: {
    get: () => ipcRenderer.invoke('pleiad:login-item', 'get'),
    set: enabled => ipcRenderer.invoke('pleiad:login-item', 'set', enabled),
  },
  onUpdate: listener => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('pleiad:update-state', handler);
    return () => ipcRenderer.removeListener('pleiad:update-state', handler);
  },
  // 画面のリンクを既定のブラウザーで開く（web/link-open.mjs）。この窓（ローカル）にだけ出す
  openExternal: url => ipcRenderer.invoke('pleiad:open-external', url),
});
