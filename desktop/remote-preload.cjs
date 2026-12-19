// リモートの窓の preload（docs/specs/remote-relay.md）。ホストが配る画面に渡すのは次の 2 つだけ。
//   plyRemote:  リモートの窓であることとホストの名前。画面は有無で html に .remote を付け、帯のバッジを描く
//   plyDesktop: 窓の枠・帯の色・完了通知と、右パネルのタブをプレビューの窓へ出す口（previewWindows）だけ。
//               chooseFolder（手元の OS のダイアログ）と update（手元のアプリの更新）は出さない。
//               画面はブリッジの有無で分けているので、フォルダーはホストのフォルダーを辿る面、更新は「ホストで行います」になる
//               previewWindows は手元の窓のものと同じ口（AI のブラウザーの映像の中継 chrome* も、この画面が開いたタブの分だけ）。
//               行き先・送り元は main が確かめる（desktop/preview-windows.cjs。触れるのはこの画面が開いたタブだけ）
// sandbox の preload は別のファイルを require できないので、引数の読み方は desktop/remote-windows.cjs の decodeRemoteArg と同じものをここに書く。
const { contextBridge, ipcRenderer } = require('electron');

const PREFIX = '--pleiad-remote=';
let info = null;
try {
  const arg = process.argv.find(a => typeof a === 'string' && a.startsWith(PREFIX));
  const v = arg ? JSON.parse(decodeURIComponent(arg.slice(PREFIX.length))) : null;
  if (v && /^[a-z2-7]{26}$/.test(v.hostId)) info = v;
} catch { info = null; }

if (info) {
  const text = v => (typeof v === 'string' ? v.slice(0, 200) : '');
  const on = (channel, listener) => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
  const remoteBridge = {
    hostId: info.hostId, hostName: text(info.hostName), relay: text(info.relay), device: text(info.device), shell: 'desktop',
    status: () => ipcRenderer.invoke('pleiad:remote-status'),
    onStatus: listener => {
      const handler = (_event, status) => listener(status);
      ipcRenderer.on('pleiad:remote-status-changed', handler);
      return () => ipcRenderer.removeListener('pleiad:remote-status-changed', handler);
    },
    retry: () => ipcRenderer.invoke('pleiad:remote-retry'),
    // 手元の窓の「子の会話を見る」から、この窓で開く会話（desktop/remote-windows.cjs の openHost）
    onOpenSession: listener => {
      const handler = (_event, sessionId) => listener(sessionId);
      ipcRenderer.on('pleiad:remote-open-session', handler);
      return () => ipcRenderer.removeListener('pleiad:remote-open-session', handler);
    },
    closeWindow: () => ipcRenderer.send('pleiad:remote-close'),
  };
  contextBridge.exposeInMainWorld('pleiadRemote', remoteBridge);
  contextBridge.exposeInMainWorld('plyRemote', remoteBridge);
  // この窓が OS で前面にあるか（desktop/window-front.cjs）。初めの値は main に 1 度だけ同期で聞き、以後は変わるたびに届く
  let windowFront = true;
  try { windowFront = ipcRenderer.sendSync('pleiad:remote-window-front-get') === true; } catch { windowFront = true; }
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
    windowFront: {
      get: () => windowFront,
      onChange: listener => { frontListeners.add(listener); return () => frontListeners.delete(listener); },
    },
    platform: process.platform,
    setTitleBar: colors => ipcRenderer.send('pleiad:remote-title-bar', colors),
    notifyCompletion: notice => ipcRenderer.invoke('pleiad:remote-notify-completion', notice),
    onNotificationClick: listener => {
      const handler = (_event, sessionId) => listener(sessionId);
      ipcRenderer.on('pleiad:notification-click', handler);
      return () => ipcRenderer.removeListener('pleiad:notification-click', handler);
    },
    // プレビューの OS の窓（desktop/preview-windows.cjs）。このホストのファイル・HTML・可視化・AI のブラウザーのタブを窓へ出す・戻ってくる・窓の中のページの頼み
    previewWindows: {
      open: request => ipcRenderer.invoke('pleiad:preview-open', request),
      panelStrip: rect => ipcRenderer.send('pleiad:preview-panel-strip', rect),
      panelDrag: request => ipcRenderer.send('pleiad:preview-panel-drag', request),
      panelDrop: request => ipcRenderer.invoke('pleiad:preview-panel-drop', request),
      onReceive: listener => on('pleiad:preview-receive', listener),
      onPageRequest: listener => on('pleiad:preview-page-request', listener),
      pageReply: reply => ipcRenderer.send('pleiad:preview-page-reply', reply),
      onPanelHot: listener => on('pleiad:preview-panel-hot', listener),
      onNotice: listener => on('pleiad:preview-panel-notice', listener),
      // AI のブラウザーのタブの映像の中継（web/chrome-window-relay.mjs）。窓の頼みを受け（onChromeRequest）、映像・状態を窓へ送る（chromeSend）。
      // 右パネルが開き直したら窓のタブを外す（chromeDrop）。この画面を読み直したら、窓に残るタブを知り（chromeHeld）映し直してもらう（chromeSync）
      onChromeRequest: listener => on('pleiad:preview-chrome-request', listener),
      chromeSend: request => ipcRenderer.send('pleiad:preview-chrome-send', request),
      chromeDrop: request => ipcRenderer.send('pleiad:preview-chrome-drop', request),
      chromeSync: () => ipcRenderer.send('pleiad:preview-chrome-sync'),
      chromeHeld: () => ipcRenderer.invoke('pleiad:preview-chrome-held'),
      // この画面が開いた窓のタブの会話の一覧（サーバーの windows の枠へ宣言する。web/panel-windows.mjs の createWindowSessionWatch）
      sessions: () => ipcRenderer.invoke('pleiad:preview-sessions'),
      onSessions: listener => on('pleiad:preview-sessions', listener),
    },
  };
  contextBridge.exposeInMainWorld('pleiadDesktop', desktopBridge);
  contextBridge.exposeInMainWorld('plyDesktop', desktopBridge);
}
