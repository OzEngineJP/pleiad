// 偽の Plus（fake-plus.mjs）に、正本（/v1/items/）と個人の一覧の行（/v1/rows/）の口を足す。個人の中身はアカウントごとに分け、組織の中身は 1 つにまとめる。
// 組織の誰に見せるか・誰が書けるかは確かめない（決まりは relay/items/contract.mjs、見本は team-place.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createItemsHttp } from '../../relay/items/http.mjs';
import { ItemError, parseRead, parseWrite } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

const scope = Object.freeze({ workspaceId: null, ownerUid: 'owner' }), viewer = Object.freeze({ uid: 'owner' });

function uidOf(req) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub; } catch { throw new ItemError('UNAUTHORIZED'); }
}

/** rows はアカウントごとの一覧の行。hooks.beforeRead で Plus の応答待ちを再現できる。 */
export function installPlusPlace(plus, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stores = new Map(), rows = {}, hooks = {};
  function storeOf(uid) {
    if (!stores.has(uid)) stores.set(uid, openItemStore({ file: path.join(dir, `plus-${uid}.db`) }));
    return stores.get(uid);
  }
  const http = createItemsHttp({
    place: {
      async read({ ownerUid }, _viewer, query) {
        if (hooks.beforeRead) await hooks.beforeRead(ownerUid, query);
        return storeOf(ownerUid).read(scope, viewer, query);
      },
      write({ ownerUid }, _viewer, items) {
        const save = () => storeOf(ownerUid).write(scope, viewer, items);
        return hooks.write ? hooks.write(items, save) : save();
      },
    },
    whoOf: req => ({ scope: { workspaceId: null, ownerUid: uidOf(req) }, viewer }), onError: error => { throw error; },
  });
  const answer = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const teams = openItemStore({ file: path.join(dir, 'plus-teams.db') }), teamScope = workspaceId => ({ workspaceId, ownerUid: 'owner' });
  plus.route('POST', /^\/v1\/items\//, async (req, res) => {
    const text = Buffer.concat(await req.toArray()), { workspaceId = null, ...body } = JSON.parse(text);
    if (workspaceId === null) return http.handle(Object.assign(Readable.from([text]), { url: req.url, method: req.method, headers: req.headers }), res);
    uidOf(req);
    const scopeOfTeam = teamScope(workspaceId);
    answer(res, await (req.url.endsWith('/read') ? teams.read(scopeOfTeam, viewer, parseRead(body)) : teams.write(scopeOfTeam, viewer, parseWrite(body, scopeOfTeam))));
  });
  plus.route('POST', '/v1/rows/list', (req, res) => answer(res, { epoch: 'e', seq: 0, rows: rows[uidOf(req)] ?? [], next: null, olderThan: null, hosts: [] }));
  plus.route('GET', '/v1/rows/events', async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    const stop = await storeOf(uidOf(req)).watch(scope, viewer, () => res.write('data: {}\n\n'));
    req.once('close', stop);
  });
  return {
    put: (uid, items) => storeOf(uid).write(scope, viewer, items),
    hooks,
    async memories(uid) {
      const page = await storeOf(uid).read(scope, viewer, { kinds: ['memory'], epoch: null, since: 0, limit: 100 });
      return page.items.map(item => item.id);
    },
    /** 組織の物の id */
    async teamIds(workspaceId) {
      const page = await teams.read(teamScope(workspaceId), viewer, { kinds: null, epoch: null, since: 0, limit: 200 });
      return page.items.map(item => item.id);
    },
    rows, close() { teams.close(); for (const store of stores.values()) store.close(); },
  };
}
