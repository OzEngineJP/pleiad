// WSL ホストの窓の preload（docs/specs/desktop.md）。WSL のサーバーが配る画面に渡すのは次の 2 つだけ。
//   plyWsl:     WSL ホストの窓であることとディストロの名前。窓の帯の色と完了通知の文に使う
//   plyDesktop: 本体の窓と同じ形のうち、窓の枠・帯の色・前面の状態・完了通知だけ。
//               chooseFolder（手元の OS のダイアログ）・update（手元のアプリの更新）・ほかのホストの一覧・プレビューの窓・通話の窓は出さない。
//               この画面は WSL のサーバーが配るものなので、フォルダーはホストのフォルダーを辿る面になり、
//               プレビューはブラウザー版と同じ扱いになる（ファイルは WSL の中のもの）
// sandbox の preload は別のファイルを require できないので、引数の読み方は desktop/wsl-windows.cjs の decodeWslArg と同じものをここに書く。
const { contextBridge, ipcRenderer } = require('electron');

const PREFIX = '--pleiad-wsl=';
let info = null;
try {
  const arg = process.argv.find(a => typeof a === 'string' && a.startsWith(PREFIX));
  const v = arg ? JSON.parse(decodeURIComponent(arg.slice(PREFIX.length))) : null;
  if (v && typeof v.distro === 'string' && v.distro) info = v;
} catch { info = null; }

if (info) {
  const text = v => (typeof v === 'string' ? v.slice(0, 200) : '');
  const wslBridge = {
    distro: text(info.distro), hostName: text(info.hostName), shell: 'desktop',
    retry: () => ipcRenderer.invoke('pleiad:wsl-retry'),
    closeWindow: () => ipcRenderer.send('pleiad:wsl-close'),
  };
  contextBridge.exposeInMainWorld('pleiadWsl', wslBridge);
  contextBridge.exposeInMainWorld('plyWsl', wslBridge);
  // この窓が OS で前面にあるか（desktop/window-front.cjs）。初めの値は main に 1 度だけ同期で聞き、以後は変わるたびに届く
  let windowFront = true;
  try { windowFront = ipcRenderer.sendSync('pleiad:wsl-window-front-get') === true; } catch { windowFront = true; }
  const frontListeners = new Set();
  ipcRenderer.on('pleiad:window-front-changed', (_event, value) => {
    windowFront = value === true;
    for (const listener of [...frontListeners]) { try { listener(windowFront); } catch { /* 1 つの失敗で止めない */ } }
  });
  const desktopBridge = {
    windowFront: {
      get: () => windowFront,
      onChange: listener => { frontListeners.add(listener); return () => frontListeners.delete(listener); },
    },
    platform: process.platform,
    setTitleBar: colors => ipcRenderer.send('pleiad:wsl-title-bar', colors),
    notifyCompletion: notice => ipcRenderer.invoke('pleiad:wsl-notify-completion', notice),
    onNotificationClick: listener => {
      const handler = (_event, sessionId) => listener(sessionId);
      ipcRenderer.on('pleiad:notification-click', handler);
      return () => ipcRenderer.removeListener('pleiad:notification-click', handler);
    },
  };
  contextBridge.exposeInMainWorld('pleiadDesktop', desktopBridge);
  contextBridge.exposeInMainWorld('plyDesktop', desktopBridge);
}
