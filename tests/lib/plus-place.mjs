// 偽の Plus（fake-plus.mjs）に、正本（/v1/items/）と個人の一覧の行（/v1/rows/）の口を足す。個人の中身はアカウントごとに分け、組織の中身は 1 つにまとめる。
// 組織の誰に見せるか・誰が書けるかは確かめない（決まりは relay/items/contract.mjs、見本は team-place.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createItemsHttp } from '../../relay/items/http.mjs';
import { ERRORS, ItemError, parseRead, parseWrite } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';

const scope = Object.freeze({ workspaceId: null, ownerUid: 'owner' }), viewer = Object.freeze({ uid: 'owner' });

function uidOf(req, plus, team = false) {
  const cloud = req.headers['x-pleiad-cloud-host'];
  if (cloud !== undefined) {
    const [tenantId, cloudHostId, generation] = String(cloud).split('.');
    const host = plus.state.cloudHosts[tenantId];
    // 本物は実行の資格も照合する。ここは身元と世代だけを見る
    if (!host || host.revoked || host.cloudHostId !== cloudHostId || String(host.generation ?? 1) !== generation) throw new ItemError('UNAUTHORIZED');
    if (!team && (host.workspaceKind ?? 'personal') !== 'personal') throw new ItemError('FORBIDDEN');
    return host.uid;
  }
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub; } catch { throw new ItemError('UNAUTHORIZED'); }
}

// 断りは本物の Plus と同じ形で返す。口の中で投げたままにすると、偽の Plus の未処理のエラーになって試験のプロセスごと落ちる
const refusing = handler => async (req, res) => {
  try { await handler(req, res); } catch (error) {
    if (!(error instanceof ItemError)) throw error;
    res.writeHead(ERRORS[error.code], { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: error.code }));
  }
};

/** rows はアカウントごとの一覧の行。hooks.beforeRead で Plus の応答待ちを、hooks.status で口の手前の 5xx を再現できる。 */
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
    whoOf: req => ({ scope: { workspaceId: null, ownerUid: uidOf(req, plus) }, viewer }), onError: error => { throw error; },
  });
  const answer = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const teams = openItemStore({ file: path.join(dir, 'plus-teams.db') }), teamScope = workspaceId => ({ workspaceId, ownerUid: 'owner' });
  plus.route('POST', /^\/v1\/items\//, refusing(async (req, res) => {
    const status = hooks.status?.(req.url);
    if (status) { res.writeHead(status); res.end(); return; }
    const text = Buffer.concat(await req.toArray()), { workspaceId = null, ...body } = JSON.parse(text);
    if (workspaceId === null) return http.handle(Object.assign(Readable.from([text]), { url: req.url, method: req.method, headers: req.headers }), res);
    uidOf(req, plus, true);
    const scopeOfTeam = teamScope(workspaceId);
    answer(res, await (req.url.endsWith('/read') ? teams.read(scopeOfTeam, viewer, parseRead(body)) : teams.write(scopeOfTeam, viewer, parseWrite(body, scopeOfTeam))));
  }));
  plus.route('POST', '/v1/rows/list', refusing((req, res) => answer(res, { epoch: 'e', seq: 0, rows: rows[uidOf(req, plus)] ?? [], next: null, olderThan: null, hosts: [] })));
  plus.route('GET', '/v1/rows/events', refusing(async (req, res) => {
    const uid = uidOf(req, plus);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    const stop = await storeOf(uid).watch(scope, viewer, () => res.write('data: {}\n\n'));
    req.once('close', stop);
  }));
  return {
    put: (uid, items) => storeOf(uid).write(scope, viewer, items),
    hooks,
    async closedRev(uid) {
      const page = await storeOf(uid).read(scope, viewer, { kinds: ['closed'], epoch: null, since: 0, limit: 10 });
      return page.items.at(-1).rev;
    },
    /** 個人の置き場の全部 */
    async items(uid) {
      return (await storeOf(uid).read(scope, viewer, { kinds: null, epoch: null, since: 0, limit: 200 })).items;
    },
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
