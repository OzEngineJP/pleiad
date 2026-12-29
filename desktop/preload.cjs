const { contextBridge, ipcRenderer } = require('electron');
// この窓が OS で前面にあるか（desktop/window-front.cjs。通知の「見ている」と在席の報告が使う）。初めの値は main に 1 度だけ同期で聞き、以後は変わるたびに届く
let windowFront = true;
try { windowFront = ipcRenderer.sendSync('pleiad:window-front-get') === true; } catch { windowFront = true; }
const frontListeners = new Set();
ipcRenderer.on('pleiad:window-front-changed', (_event, value) => {
  windowFront = value === true;
  for (const listener of [...frontListeners]) { try { listener(windowFront); } catch { /* 1 つの失敗で止めない */ } }
});
const desktopBridge = {
  callNotification: {
    update: (hostId, data, labels, uid) => ipcRenderer.send('callNotification.update', hostId, data, labels, uid),
    onAction: listener => {
      const handler = (_event, data, uid) => listener(data, uid);
      ipcRenderer.on('callNotification.action', handler);
      return () => ipcRenderer.removeListener('callNotification.action', handler);
    },
  },
  callWindow: {
    open: request => ipcRenderer.invoke('callWindow.open', request),
    send: (ref, type, data) => ipcRenderer.send('callWindow.owner', ref, type, data),
    listen: listener => {
      const handler = (_, ref, type, data) => listener(ref, type, data);
      ipcRenderer.on('callWindow.event', handler);
      return () => ipcRenderer.removeListener('callWindow.event', handler);
    },
  },
  // プレビューの OS の窓（desktop/preview-windows.cjs）。右パネルから窓を開く・タブを窓へ drag する
  previewWindows: {
    open: request => ipcRenderer.invoke('pleiad:preview-open', request),
    panelStrip: rect => ipcRenderer.send('pleiad:preview-panel-strip', rect),
    panelDrag: request => ipcRenderer.send('pleiad:preview-panel-drag', request),
    panelDrop: request => ipcRenderer.invoke('pleiad:preview-panel-drop', request),
    onReceive: listener => {
      const handler = (_event, tab) => listener(tab);
      ipcRenderer.on('pleiad:preview-receive', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-receive', handler);
    },
    // 窓の中のページの頼み（pleiad:page-request）。窓 → main → ここ。返事とメニューは pageReply で窓へ
    onPageRequest: listener => {
      const handler = (_event, message) => listener(message);
      ipcRenderer.on('pleiad:preview-page-request', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-page-request', handler);
    },
    pageReply: reply => ipcRenderer.send('pleiad:preview-page-reply', reply),
    // 窓で開いた別ホストのページと、この画面のコメント類の写し合い（web/host-page-frame.mjs）
    onHostChannel: listener => {
      const handler = (_event, message) => listener(message);
      ipcRenderer.on('pleiad:preview-host-channel', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-host-channel', handler);
    },
    hostChannel: message => ipcRenderer.send('pleiad:preview-host-channel', message),
    // AI のブラウザーのタブ（窓の kind: 'chrome'）の中継。窓 → main → ここ（頼み）、ここ → main → 窓（映像・状態・返事）
    onChromeRequest: listener => {
      const handler = (_event, message) => listener(message);
      ipcRenderer.on('pleiad:preview-chrome-request', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-chrome-request', handler);
    },
    chromeSend: request => ipcRenderer.send('pleiad:preview-chrome-send', request),
    chromeDrop: request => ipcRenderer.send('pleiad:preview-chrome-drop', request),
    chromeSync: () => ipcRenderer.send('pleiad:preview-chrome-sync'),
    // 手元の会話番号、または主の画面から開いた別ホストの { hostId, sessionId }。
    chromeHeld: () => ipcRenderer.invoke('pleiad:preview-chrome-held'),
    // 窓のタブの会話の一覧（サーバーの windows の枠へ宣言する。web/panel-windows.mjs の createWindowSessionWatch）
    sessions: () => ipcRenderer.invoke('pleiad:preview-sessions'),
    onSessions: listener => {
      const handler = (_event, ids) => listener(ids);
      ipcRenderer.on('pleiad:preview-sessions', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-sessions', handler);
    },
    onPanelHot: listener => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('pleiad:preview-panel-hot', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-panel-hot', handler);
    },
    // 落としたタブを右パネルが受けなかった理由（{ reason: 'foreign' }。ほかの画面で開いたタブ）。画面が案内を出す
    onNotice: listener => {
      const handler = (_event, notice) => listener(notice);
      ipcRenderer.on('pleiad:preview-panel-notice', handler);
      return () => ipcRenderer.removeListener('pleiad:preview-panel-notice', handler);
    },
  },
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
    rename: (hostId, label, via) => ipcRenderer.invoke('pleiad:hosts-rename', hostId, label, via),
    remove: (hostId, via, uid) => ipcRenderer.invoke('pleiad:hosts-remove', hostId, via, uid),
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
  },
  // 1 つの画面からホストごとの口へつなぐ（U-1-0）。URL とトークンはこの信頼済みの窓にだけ返る。HTTP はオリジンが違うので main 経由で取る
  hostConnections: {
    onResume(listener) {
      const handler = () => listener();
      ipcRenderer.on('pleiad:host-connection-resume', handler);
      return () => ipcRenderer.removeListener('pleiad:host-connection-resume', handler);
    },
    open: (hostId, opts) => ipcRenderer.invoke('pleiad:host-connection-open', hostId, opts),
    close: hostId => ipcRenderer.invoke('pleiad:host-connection-close', hostId),
    http: (hostId, request) => ipcRenderer.invoke('pleiad:host-connection-http', hostId, request),
    pageTicket: hostId => ipcRenderer.invoke('pleiad:host-page-ticket', hostId),
    windowDrafts: (hostId, owner, saved) => ipcRenderer.invoke('pleiad:window-drafts', hostId, owner, saved),
    onStatus: listener => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('pleiad:host-connection-status', handler);
      return () => ipcRenderer.removeListener('pleiad:host-connection-status', handler);
    },
  },
  // 一覧の行の保存先（desktop/row-stores.cjs）。資格は main が持つ
  rowStores: {
    list: target => ipcRenderer.invoke('pleiad:row-stores', target),
    call: (key, name, body) => ipcRenderer.invoke('pleiad:row-store-call', key, name, body),
    watch: (key, on) => ipcRenderer.invoke('pleiad:row-store-watch', key, on),
    onChange: listener => {
      const handler = (_event, key) => listener(key);
      ipcRenderer.on('pleiad:row-store-changed', handler);
      return () => ipcRenderer.removeListener('pleiad:row-store-changed', handler);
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
  // ノートテイカーの PC の音（desktop/system-audio.cjs）。arm() の後の数秒の間に getDisplayMedia を呼ぶと、選択なしで PC の出力の音が取れる。
  // Windows と macOS だけ。この窓（ローカル）にだけ出す
  systemAudio: {
    supported: process.platform === 'win32' || process.platform === 'darwin',
    arm: () => ipcRenderer.invoke('pleiad:system-audio-arm'),
  },
  // チャンネルの通話の画面共有（desktop/call-share.cjs）。sources() の一覧を自前の画面で選び、arm(id) の後の数秒の間に getDisplayMedia を呼ぶ
  callShare: {
    sources: () => ipcRenderer.invoke('pleiad:call-share-sources'),
    arm: id => ipcRenderer.invoke('pleiad:call-share-arm', id),
  },
};
contextBridge.exposeInMainWorld('pleiadDesktop', desktopBridge);
contextBridge.exposeInMainWorld('plyDesktop', desktopBridge);
