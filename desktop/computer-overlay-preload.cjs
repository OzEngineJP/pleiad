// オーバーレイの窓（desktop/computer-overlay.html。アプリに同梱の file:）の preload。
// main（desktop/computer-overlay.cjs）からの描画の指示を受けるだけで、送り返すものは無い。
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pleiadOverlay', {
  onMessage: listener => {
    const handler = (_event, message) => listener(message);
    ipcRenderer.on('pleiad:computer-overlay', handler);
    return () => ipcRenderer.removeListener('pleiad:computer-overlay', handler);
  },
});
