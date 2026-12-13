// 通話試験専用のホスト。中継が本人を確認した後の接続を、画面ごとに再現する。
import { Server } from 'node:http';
import { BROWSER_SCOPE_HEADER, forwardBrowserScope } from '../../core/remote/browser-workspace.mjs';

const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  this.prependListener('upgrade', req => {
    const uid = req.headers.cookie?.match(/member=(alice|bob|carol)/)?.[1];
    const route = new URL(req.url, 'http://localhost').pathname;
    if (['alice', 'bob', 'carol'].includes(uid) && ['/ws', '/voice-ws'].includes(route)) {
      req.headers[BROWSER_SCOPE_HEADER] = forwardBrowserScope({
        owner: false, uid, tenantId: process.env.TEST_TENANT, workspaceKind: 'organization', deviceKind: 'browser',
      }, route).handle;
    }
  });
  return listen.apply(this, args);
};
await import('../../core/server.mjs');
