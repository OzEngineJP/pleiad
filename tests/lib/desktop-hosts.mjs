// 保存先のある本物の中継と、デスクトップの main の本物の部品（desktop/remote-hosts.cjs・row-stores.cjs）を画面につなぐ。
// 偽物は Electron の IPC と、その口を画面に出す橋（desktop/preload.cjs の hostConnections と rowStores と同じ形）だけ。
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createRelay, openRows } from '../../relay/server.mjs';
import { OWNER } from '../../relay/rows/sqlite.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';

const { createRemoteHosts } = createRequire(import.meta.url)('../../desktop/remote-hosts.cjs');

const BRIDGE = `(() => {
  const listeners = new Map();
  window.__ipcEmit = (channel, args) => { for (const listener of listeners.get(channel) ?? []) listener(...args); };
  const invoke = channel => (...args) => window.__ipcInvoke(channel, args);
  const on = channel => listener => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(listener);
    return () => listeners.get(channel).delete(listener);
  };
  window.plyDesktop = {
    platform: 'win32',
    hostConnections: { open: invoke('pleiad:host-connection-open'), close: invoke('pleiad:host-connection-close'), http: invoke('pleiad:host-connection-http'),
      onStatus: on('pleiad:host-connection-status') },
    rowStores: { list: invoke('pleiad:row-stores'), call: invoke('pleiad:row-store-call'), watch: invoke('pleiad:row-store-watch'), onChange: on('pleiad:row-store-changed') },
  };
})();`;

/** @param {string} dir 中継の保存先と、端末の資格の置き場 */
export async function startDesktopHosts(dir) {
  const enrollSecret = crypto.randomBytes(32).toString('base64url');
  let relay = null, rows = null, port = 0;
  /** 止めた後に呼ぶと、同じポート・同じデータで立て直す */
  async function start() {
    rows = await openRows({ dataDir: path.join(dir, 'relay') });
    relay = createRelay({ enrollSecret, trustProxy: false, logger: () => {}, rows });
    ({ port } = await relay.listen(port, '127.0.0.1'));
  }
  async function stop() { await relay?.close(); relay = null; }
  await start();

  const device = createRemoteDevice({ dir: path.join(dir, 'device'), app: 'test', name: 'laptop', platform: 'desktop',
    proxyOptions: { backoff: { minMs: 100, maxMs: 400, stableMs: 500, offlineMaxMs: 400 } } });
  const handlers = new Map(), windows = new Set();
  createRemoteHosts({
    app: new EventEmitter(), dir: path.join(dir, 'device'), createDevice: () => device,
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    trust: { check() {}, entries: () => [...windows].map(webContents => ({ window: { isDestroyed: webContents.isDestroyed, webContents } })) },
  }).attach();

  return {
    start, stop,
    /** ホストを中継につなぎ、この端末を承認する。返り値はホストの id */
    async join(client) {
      await client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true });
      await client.waitFor(event => event.type === 'remoteStatus' && event.status.connection.state === 'connected', { from: 0, ms: 20_000 });
      const { payload } = await client.cmd('remotePairingStart'), from = client.mark();
      const paired = device.pair(payload, { onCode() {} });
      const { request } = await client.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from, ms: 20_000 });
      await client.cmd('remotePairingApprove', { id: request.id });
      return (await paired).hostId;
    },
    /** 保存先にある、そのホストの行 */
    stored: async hostId => (await rows.store.list({ uid: OWNER, hostIds: [hostId] }, { cursor: null, limit: 1000 })).rows,
    /** 開く前の画面に、デスクトップの橋を付ける */
    async attach(page) {
      const sender = Object.assign(new EventEmitter(), { isDestroyed: () => page.isClosed(),
        send: (channel, ...args) => { page.evaluate(([name, values]) => window.__ipcEmit?.(name, values), [channel, args]).catch(() => {}); } });
      windows.add(sender);
      page.on('close', () => { windows.delete(sender); sender.emit('destroyed'); });
      page.on('request', request => {
        if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
        sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        sender.emit('did-navigate');
      });
      await page.exposeFunction('__ipcInvoke', async (channel, args) => handlers.get(channel)({ sender }, ...args));
      await page.addInitScript(BRIDGE);
    },
    async close() {
      await device.closeAll().catch(() => {});
      await stop();
    },
  };
}
