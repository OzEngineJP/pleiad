const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('plyChromePill', {
  onLabel: listener => ipcRenderer.on('pleiad:chrome-pill', (_event, message) => listener(message)),
  resume: sessionId => ipcRenderer.send('pleiad:chrome-pill-resume', sessionId),
});
