require('../lib/source-read-guard.cjs');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { partitionFor, createRemoteHosts } = require('../../desktop/remote-hosts.cjs');
const { createWindowTrust } = require('../../desktop/window-trust.cjs');

const check = (name, ok) => {
  if (!ok) throw new Error(name);
  console.log('window-drafts: ' + name);
};

app.setPath('sessionData', process.env.PLEIAD_DATA);
app.whenReady().then(async () => {
  const { DeviceProxy } = await import('../../core/remote/device-proxy.mjs');
  const { personKey } = await import('../../web/person-storage.mjs');
  const host = 'a'.repeat(26), owner = 'c'.repeat(64), other = 'd'.repeat(64);
  const link = Object.assign(new EventEmitter(), { status: { state: 'connected' } });
  const proxy = new DeviceProxy({ link });
  await proxy.start();
  const origin = 'http://127.0.0.1:' + proxy.port;
  const trust = createWindowTrust();
  let opens = 0;
  const device = { open: async () => { opens++; return proxy; }, proxy: async () => proxy, close: async () => {}, closeAll: async () => {} };
  let busy = false;
  const remote = createRemoteHosts({ app, session, WebContentsView, ipcMain, trust, createDevice: () => device,
    remoteWindows: { hasHostHold: id => id === host && busy } });
  remote.attach();
  ipcMain.on('pleiad:window-front-get', event => { event.returnValue = true; });
  // 主の窓とページのタブを別の session に置く。プロキシの認証前の応答は静的な text/plain。
  const main = new BrowserWindow({ show: false, webPreferences: { preload: path.resolve(__dirname, '../../desktop/preload.cjs') } });
  await main.loadURL(origin + '/');
  trust.register(main, { origin, kind: 'local' });
  const ask = (who, saved) => main.webContents.executeJavaScript(
    `pleiadDesktop.hostConnections.windowDrafts(...${JSON.stringify([host, who, saved])})`);
  check('connected', await main.webContents.executeJavaScript(`pleiadDesktop.hostConnections.open("${host}").then(r => r.ok)`));
  const dir = path.join(process.env.PLEIAD_DATA, 'Partitions', 'remote-' + host);
  check('absent', await ask(owner) === null && !fs.existsSync(dir));
  const tab = new WebContentsView({ webPreferences: { session: session.fromPartition(partitionFor(host)) } });
  await tab.webContents.loadURL(origin + '/');
  const run = code => tab.webContents.executeJavaScript(code);
  check('no-bridge', await run('!window.pleiadDesktop'));
  const key = 'pleiad-drafts-v1';
  const mine = JSON.stringify(personKey(owner, key)), theirs = JSON.stringify(personKey(other, key));
  await run(`localStorage.setItem(${mine}, '1'); localStorage.setItem(${theirs}, '2'); localStorage.setItem('${key}', '3')`);
  // 同じ preload を通しても、主の窓として登録されていない送り元は IPC で断る。
  trust.update(main, { kind: 'remote' });
  check('untrusted', await ask(owner).then(() => false, () => true));
  trust.update(main, { kind: 'local' });
  busy = true;
  check('busy', await ask(owner) === null);
  busy = false;
  check('unknown', await ask(null) === null);
  let requests = 0;
  proxy.server.on('request', () => requests++);
  const found = await ask(owner);
  check('owner', found?.values[0] === '1' && found.values.slice(1).every(v => v === null));
  check('first', (await ask(''))?.values[0] === '3');
  const saved = { port: found.port, changes: [{ before: '1', after: null }] };
  await ask(owner, { ...saved, port: 0 });
  check('port', await run(`localStorage.getItem(${mine}) === '1'`));
  await run(`localStorage.setItem(${mine}, '4')`);
  await ask(owner, saved);
  check('changed', await run(`localStorage.getItem(${mine}) === '4'`));
  saved.changes[0].before = '4';
  await ask(owner, saved);
  check('only-saved', await run(`!localStorage.getItem(${mine}) && localStorage.getItem(${theirs}) === '2' && localStorage.getItem('${key}') === '3'`));
  check('no-requests', requests === 0 && opens === 1);
  await tab.webContents.loadURL(origin + '/again');
  check('tab', requests === 1);
  tab.webContents.close();
  main.destroy();
  await proxy.close();
  check('done', true);
  app.exit(0);
}).catch(() => app.exit(1));
