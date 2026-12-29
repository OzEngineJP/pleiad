// tests/desktop/host-page-origin.mjs が起こす Electron の本体。主の窓の代わりの窓を人の画面に出さずに開き、渡された操作をその中で走らせる
'use strict';
require('../lib/source-read-guard.cjs');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', process.argv.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length));
process.once('message', async ({ url, driver }) => {
  await app.whenReady();
  // desktop/main.cjs の主の窓と同じ、既定の session・隔離ワールド・sandbox
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  try { await window.loadURL(url); process.send({ result: await window.webContents.executeJavaScript(driver) }, () => app.exit(0)); }
  catch (error) { process.send({ error: String(error?.stack ?? error) }, () => app.exit(1)); }
});
