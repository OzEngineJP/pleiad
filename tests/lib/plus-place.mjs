// 偽の Plus（fake-plus.mjs）に、個人の正本（/v1/items/）と一覧の行（/v1/rows/）の口を足す。中身はアカウントごとに分ける。
import path from 'node:path';
import { createItemsHttp } from '../../relay/items/http.mjs';
import { ItemError } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

const scope = Object.freeze({ workspaceId: null, ownerUid: 'owner' }), viewer = Object.freeze({ uid: 'owner' });

function uidOf(req) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub; } catch { throw new ItemError('UNAUTHORIZED'); }
}

/** @returns {{ put: (uid: string, items: object[]) => Promise<object>, rows: Record<string, object[]>, close: () => void }} rows は、アカウント → 一覧の行 */
export function installPlusPlace(plus, dir, { beforeRead } = {}) {
  const stores = new Map(), rows = {};
  function storeOf(uid) {
    if (!stores.has(uid)) stores.set(uid, openItemStore({ file: path.join(dir, `plus-${uid}.db`) }));
    return stores.get(uid);
  }
  const http = createItemsHttp({
    place: { async read({ ownerUid }, _viewer, query) {
      await beforeRead?.(ownerUid, query);
      return storeOf(ownerUid).read(scope, viewer, query);
    }, write: ({ ownerUid }, _viewer, items) => storeOf(ownerUid).write(scope, viewer, items) },
    whoOf: req => ({ scope: { workspaceId: null, ownerUid: uidOf(req) }, viewer }), onError: error => { throw error; },
  });
  plus.route('POST', /^\/v1\/items\//, (req, res) => http.handle(req, res));
  const answer = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  plus.route('POST', '/v1/rows/list', (req, res) => answer(res, { epoch: 'e', seq: 0, rows: rows[uidOf(req)] ?? [], next: null, olderThan: null, hosts: [] }));
  plus.route('GET', '/v1/rows/events', async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    const stop = await storeOf(uidOf(req)).watch(scope, viewer, () => res.write('data: {}\n\n'));
    req.once('close', stop);
  });
  return { put: (uid, items) => storeOf(uid).write(scope, viewer, items), rows, close() { for (const store of stores.values()) store.close(); } };
}
