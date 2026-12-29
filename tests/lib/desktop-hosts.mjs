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
      pageTicket: invoke('pleiad:host-page-ticket'),
      onStatus: on('pleiad:host-connection-status') },
    rowStores: { list: invoke('pleiad:row-stores'), call: invoke('pleiad:row-store-call'), watch: invoke('pleiad:row-store-watch'), onChange: on('pleiad:row-store-changed') },
  };
})();`;

/**
 * ホストが行を送るのは、個人のデータの保存先がこの中継になってから。そのホストに会話があると移すかを聞かれるので、
 * 人と同じく移すと答える（中身が無ければ聞かれずに決まる）
 */
export async function keepOnRelay(client) {
  const invoke = (op, args = {}) => client.cmd('invoke', { op, args });
  async function until(done) {
    for (const end = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 100))) {
      const status = await invoke('place.status');
      if (done(status)) return status;
      if (Date.now() > end) throw new Error(`the host did not keep its data on the relay: ${JSON.stringify(status)}`);
    }
  }
  const onRelay = status => Boolean(status.serverId) && status.current.id === status.serverId;
  const asked = await until(status => onRelay(status) || status.ask === 'server');
  const kind = asked.left.some(data => data.kind === 'server') ? 'add' : 'move';   // 画面と同じく、行き先にもうデータがあれば追加
  if (onRelay(asked)) return;
  await invoke('place.start', { kind, from: 'current', to: 'server' });
  await until(status => onRelay(status) && status.move?.status === 'done');
  await invoke('place.closeMove');   // 結果の窓は画面を塞ぐ
}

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

  async function connect(client) {
    await client.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true });
    await client.waitFor(event => event.type === 'remoteStatus' && event.status.connection.state === 'connected', { from: 0, ms: 20_000 });
  }

  return {
    start, stop,
    /** ホストを中継につなぎ、この端末を承認して、保存先を中継にする。返り値はホストの id */
    async join(client) {
      await connect(client);
      const { payload } = await client.cmd('remotePairingStart'), from = client.mark();
      const paired = device.pair(payload, { onCode() {} });
      const { request } = await client.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from, ms: 20_000 });
      await client.cmd('remotePairingApprove', { id: request.id });
      const { hostId } = await paired;
      await keepOnRelay(client);
      return hostId;
    },
    /** 画面を配るホストを中継につなぎ、保存先を中継にする（画面に出るのは、そのホストの保存先の行だけ。ペアリングはしない） */
    async keep(client) {
      await connect(client);
      await keepOnRelay(client);
    },
    /** 保存先にある、そのホストの行 */
    stored: async hostId => (await rows.store.list({ uid: OWNER, hostIds: [hostId] }, { cursor: null, limit: 1000 })).rows,
    /** 開く前の画面に、デスクトップの橋を付ける */
    async attach(page) {
      const sender = Object.assign(new EventEmitter(), { isDestroyed: () => page.isClosed(), getURL: () => page.url(),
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
