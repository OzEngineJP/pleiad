// 閉じたリモートの窓の localStorage。主の画面が端末に保存した分だけ、読み取った版とまだ同じなら取り除く。
const fs = require('node:fs/promises');
const path = require('node:path');
const { HOST_ID } = require('./remote-hosts.cjs');

// 空のページの隔離された世界で実行する。鍵は main が決める。本文はコードとして解釈しない。
function exchange(origin, keys, saved) {
  if (self.origin !== origin) return null;
  if (!saved) return keys.map(key => localStorage.getItem(key));
  for (const [i, key] of keys.entries()) {
    const change = saved[i];
    if (!change || typeof change.before !== 'string' || localStorage.getItem(key) !== change.before) continue;
    if (change.after === null) localStorage.removeItem(key);
    else if (typeof change.after === 'string') localStorage.setItem(key, change.after);
  }
  return null;
}

function attachWindowDrafts({ app, session, WebContentsView, ipcMain, trust }, hosts, partitionFor, busy) {
  ipcMain.handle('pleiad:window-drafts', async (event, hostId, owner, saved) => {
    trust.check(event, ['local']);
    if (typeof hostId !== 'string' || !HOST_ID.test(hostId) || typeof owner !== 'string' || owner && !/^[a-f0-9]{64}$/.test(owner)) return null;
    const available = () => !busy(hostId) && hosts.hasEmbeddedOwner(hostId);
    if (!available()) return null;
    let view;
    try {
      // fromPartition は存在しない領域も作るため先に確かめる。接続は主の画面が既に使っているものだけ。
      const partition = partitionFor(hostId);
      const dir = path.join(app.getPath('sessionData'), 'Partitions', partition.slice('persist:'.length));
      if (!(await fs.stat(dir)).isDirectory()) return null;
      const proxy = await (await hosts.device()).proxy(hostId);
      if (proxy?.status?.state !== 'connected' || !proxy.port || saved && saved.port !== proxy.port || !available()) return null;
      const { personKey } = await import('../web/person-storage.mjs');
      const keys = ['pleiad-drafts-v1', 'pleiad-blank-drafts-v1', 'pleiad-channel-drafts'].map(key => personKey(owner, key));
      const origin = `http://127.0.0.1:${proxy.port}`;
      // 配信元だけを指定する。端末内プロキシへ要求を出さず、同じ session のページの通信にも触らない。
      view = new WebContentsView({ webPreferences: {
        session: session.fromPartition(partition), contextIsolation: true, sandbox: true, nodeIntegration: false,
      } });
      await view.webContents.loadURL('data:text/html,<html></html>', { baseURLForDataURL: origin + '/' });
      if (!available() || proxy.closed || proxy.status.state !== 'connected') return null;
      trust.check(event, ['local']);
      const args = JSON.stringify([origin, keys, saved?.changes]);
      const values = await view.webContents.executeJavaScriptInIsolatedWorld(1001, [
        { code: `(${exchange})(...JSON.parse(${JSON.stringify(args)}))` },
      ]);
      return values && available() ? { port: proxy.port, values } : null;
    } catch {
      // 読めないときは次の接続でやり直す。エラーには保存内容が含まれ得る。
      return null;
    } finally {
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
    }
  });
}

module.exports = { attachWindowDrafts };
