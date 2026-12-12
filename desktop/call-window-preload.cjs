'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const prefix = '--call-window=';
const ref = JSON.parse(decodeURIComponent(process.argv.find(arg => arg.startsWith(prefix)).slice(prefix.length)));
contextBridge.exposeInMainWorld('callWindow', {
  ref,
  send: (type, data) => ipcRenderer.send('callWindow.child', ref, type, data),
  listen: listener => { ipcRenderer.on('callWindow.event', (_, type, data) => listener(type, data)); },
});
