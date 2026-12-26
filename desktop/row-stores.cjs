// 保存先（自分の中継・Pleiad Plus）を、画面の代わりに読み書きする。一覧の行と、チャンネル・bot・見出しの正本（relay/items）。
// 端末のトークンと Plus の ID トークンは main が持ち、画面へは渡さない。画面に渡すのは、中身の分からない鍵・保存先の種類・読んだ物だけ。
const { createHash } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = (...parts) => import(pathToFileURL(path.join(__dirname, '..', ...parts)).href);
const keyOf = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
/** 画面の呼び名 → [client の場所, 作る関数, その client の呼び名] */
const CALLS = {
  list: ['rows', 'createRowsClient', 'list'], changes: ['rows', 'createRowsClient', 'changes'], read: ['rows', 'createRowsClient', 'read'],
  itemsRead: ['items', 'createItemsClient', 'read'], itemsWrite: ['items', 'createItemsClient', 'write'],
};

/**
 * @param {object} o
 * @param {() => Promise<any>} o.device 端末の台帳（core/remote/device.mjs）
 * @param {((type: string, args?: object) => Promise<any>) | null} o.workerRequest サーバーに聞く（plus-token）
 * @param {() => boolean} o.usesPlus この端末で Plus を使うか
 */
function createRowStores({ device, workerRequest, usesPlus, fetch = globalThis.fetch }) {
  /** 自分の中継は、つなぎ先ごとに 1 つ。読めるのは、端末のトークンを持つホストの行だけ */
  async function ownStores() {
    const { store } = await device();
    const byRelay = new Map();
    for (const rec of await store.hosts()) {
      if ((rec.via ?? 'own') !== 'own') continue;
      const creds = await store.credentials(rec.hostId, 'own');
      if (creds) byRelay.set(creds.relayUrl, [...byRelay.get(creds.relayUrl) ?? [], creds]);
    }
    const { relayWsUrl } = await load('core', 'remote', 'pairing.mjs');
    return [...byRelay].map(([relayUrl, list]) => {
      const hosts = list.sort((a, b) => (a.hostId < b.hostId ? -1 : 1));
      return {
        key: keyOf('own', relayUrl, hosts.map(h => h.hostId)),
        hostIds: hosts.map(h => h.hostId), via: 'own', target: 'server:' + relayUrl,
        send: (route, init) => fetch(relayWsUrl(relayUrl, route).replace(/^ws/, 'http'), { ...init, redirect: 'error', headers: { ...init.headers,
          authorization: `Bearer ${hosts.map(h => h.token).join(',')}`, 'x-pleiad-host': hosts.map(h => h.hostId).join(','), 'x-pleiad-device': hosts.map(h => h.deviceId).join(',') } }),
      };
    });
  }

  /** Plus はアカウントに 1 つ。トークンが取れない間（つながらない）も、控えを出せるように鍵は返す */
  async function plusStores() {
    if (!workerRequest || !usesPlus()) return [];
    const who = await workerRequest('plus-token').catch(() => null);
    if (!who?.uid || !who.apiBase) return [];
    return [{
      key: keyOf('plus', who.apiBase, who.uid),
      via: 'plus', target: 'plus:' + who.uid,
      async send(route, init) {
        const attempt = async force => {
          const token = await workerRequest('plus-token', { force });
          // 途中で別のアカウントに替わったら、前の人の読み元としては送らない
          if (token?.uid !== who.uid) throw Object.assign(new Error('not signed in'), { code: 'UNAUTHORIZED' });
          if (!token.ok) throw new Error('no Plus token');
          return fetch(new URL(route, who.apiBase), { ...init, redirect: 'error', headers: { ...init.headers, authorization: `Bearer ${token.idToken}` } });
        };
        const response = await attempt(false);
        if (response.status !== 401) return response;
        await response.body?.cancel();
        return attempt(true);
      },
    }];
  }

  const stores = async () => (await Promise.all([ownStores(), plusStores()])).flat();
  async function clientOf(key, folder = 'rows', create = 'createRowsClient') {
    const store = (await stores()).find(s => s.key === key);
    if (!store) throw Object.assign(new Error('unknown rows store'), { code: 'NO_STORAGE' });
    return (await load(folder === 'items' ? 'relay' : 'web', folder, 'client.mjs'))[create](store.send);
  }

  function attach({ ipcMain, trust }) {
    const watching = new Map();   // 窓 → Map<鍵, { users, stop: やめる関数の Promise }>

    function watchesOf(sender) {
      let watches = watching.get(sender);
      if (!watches) {
        watching.set(sender, watches = new Map());
        const clear = () => { for (const { stop } of watches.values()) void stop.then(f => f(), () => {}); watches.clear(); };
        // 画面を読み直したら、前の画面の分はやめる
        sender.on('did-navigate', clear);
        for (const gone of ['destroyed', 'render-process-gone']) sender.on(gone, () => { clear(); watching.delete(sender); });
      }
      return watches;
    }

    ipcMain.handle('pleiad:row-stores', async (event, selected) => {
      trust.check(event, ['local']);
      return (await stores()).map(({ key, via, target, hostIds }) => ({ key, via, selected: selected === target, ...(hostIds && selected === target && { hostIds }) }));
    });
    // 例外は IPC で code が落ちるので、値で返す
    ipcMain.handle('pleiad:row-store-call', async (event, key, name, body) => {
      trust.check(event, ['local']);
      if (!Object.hasOwn(CALLS, name)) return { ok: false, code: 'NOT_FOUND' };
      const [folder, create, method] = CALLS[name];
      try {
        const client = await clientOf(key, folder, create);
        const result = folder === 'items' ? await client[method]({ workspaceId: body.workspaceId }, null, body.value) : await client[method](body);
        return { ok: true, result };
      }
      catch (error) { return { ok: false, code: typeof error?.code === 'string' ? error.code : 'FAILED' }; }
    });
    ipcMain.handle('pleiad:row-store-watch', async (event, key, on) => {
      trust.check(event, ['local']);
      const { sender } = event, watches = watchesOf(sender);
      const held = watches.get(key);
      const changed = () => { if (!sender.isDestroyed()) sender.send('pleiad:row-store-changed', key); };
      if (on && !held) {
        const stop = clientOf(key).then(client => client.watch(changed));
        watches.set(key, { users: 1, stop });
        await stop.catch(() => watches.delete(key));
      } else if (on) {
        // 後から頼んだ方にも、つながった時の合図を 1 回出す
        held.users++;
        await held.stop.then(changed, () => {});
      } else if (held && --held.users === 0) {
        watches.delete(key);
        (await held.stop.catch(() => null))?.();
      }
    });
  }

  return { attach, stores, clientOf };
}

module.exports = { createRowStores };
