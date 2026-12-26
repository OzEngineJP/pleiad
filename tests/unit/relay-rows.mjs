// 一覧の行（relay/rows/、docs/specs/remote-relay.md）。
// 置き場の決まりは共通の試験（relay/rows/conformance.mjs）を SQLite に流し、ここでは中継に載せたときの資格・再起動・保存先なしを見る。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { createRelay, openRows } from '../../relay/server.mjs';
import { checkContract, checkReading, checkWriting, sampleRow } from '../../relay/rows/conformance.mjs';
import { LIMITS } from '../../relay/rows/contract.mjs';
import { openRowStore, OWNER } from '../../relay/rows/sqlite.mjs';

export const name = 'relay-rows';
export const title = '一覧の行: 口の決まり・SQLite の置き場・端末のトークンで読める範囲・再起動・保存先なし';

const SECRET = crypto.randomBytes(32).toString('base64url');
const hostA = 'a'.repeat(26), hostB = 'b'.repeat(26);

function newToken() {
  const raw = crypto.randomBytes(32);
  return { token: raw.toString('base64url'), hash: crypto.createHash('sha256').update(raw).digest('hex') };
}

function openSqlite(dir) {
  let n = 0;
  return async ({ capBytes = 50 * 1024 * 1024 }) => {
    const file = path.join(dir, `place-${++n}.db`);
    const open = () => openRowStore({ file, capBytes });
    const scopeOf = hostId => ({ workspaceId: null, ownerUid: OWNER, hostId });
    const other = 'c'.repeat(26);
    let place = open();
    return {
      place,
      scopes: [hostA, hostB].map(scopeOf),
      viewer: { uid: OWNER, hostIds: [hostA, hostB] },
      outside: { scope: scopeOf(other), viewer: { uid: OWNER, hostIds: [other] } },
      show: rows => place.put(scopeOf(hostA), rows),
      hide: ids => place.remove(scopeOf(hostA), ids),
      async reopen() { place.close(); return place = open(); },
      async rollback(write) {
        place.close();
        fs.copyFileSync(file, `${file}.bak`);
        place = open();
        await write(place);
        place.close();
        fs.copyFileSync(`${file}.bak`, file);
        return place = open();
      },
      async close() { place.close(); },
    };
  };
}

async function start(dir, opts = {}) {
  const relay = createRelay({ enrollSecret: SECRET, logger: () => {}, ...(dir && { rows: await openRows({ dataDir: dir }) }), ...opts });
  const { port } = await relay.listen(0, '127.0.0.1');
  return { relay, port, base: `http://127.0.0.1:${port}` };
}

async function control(port, hostId, devices) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/host`, { headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostId } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'sync', devices: devices.map(([id, { hash }]) => ({ id, tokenHash: hash })) }));
  return ws;
}

const asHost = hostId => ({ authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostId });
const asDevice = (...hosts) => ({
  authorization: `Bearer ${hosts.map(([, , { token }]) => token).join(',')}`,
  'x-pleiad-host': hosts.map(([hostId]) => hostId).join(','),
  'x-pleiad-device': hosts.map(([, id]) => id).join(','),
});

async function call(base, route, headers, body) {
  const res = await fetch(`${base}/v1/rows/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, ...await res.json() };
}

/** events を開き、合図を数える */
async function events(base, headers) {
  const abort = new AbortController();
  const res = await fetch(`${base}/v1/rows/events`, { headers, signal: abort.signal });
  const feed = { status: res.status, text: '', nudges: () => feed.text.split('data: {}').length - 1, close: () => abort.abort() };
  feed.ended = (async () => {
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) feed.text += chunk;
  })().catch(() => {});
  return feed;
}

async function until(ok, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await ok()) return true;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  return false;
}

async function checkRelay(t, dir) {
  const phone = newToken(), phoneB = newToken(), lost = newToken();
  let { relay, port, base } = await start(dir);
  let ws = await control(port, hostA, [['phone', phone], ['lost', lost]]);
  const wsB = await control(port, hostB, [['phone', phoneB]]);
  t.ok('ホストは、今の登録用の秘密で行を送れる', (await call(base, 'check', asHost(hostA), { rows: [] })).status === 200);
  await call(base, 'put', asHost(hostA), { rows: [sampleRow('1', { title: 'A の題' })] });
  await call(base, 'put', asHost(hostB), { rows: [sampleRow('1', { title: 'B の題', activityAt: 1 })] });

  const one = asDevice([hostA, 'phone', phone]), both = asDevice([hostA, 'phone', phone], [hostB, 'phone', phoneB]);
  const titles = async (headers) => (await call(base, 'list', headers, {})).rows?.map(r => r.title).join();
  t.ok('何台ものホストの行を、1 回で読める', await until(async () => await titles(both) === 'A の題,B の題'));
  t.ok('端末は、トークンの合ったホストの行だけを読める', await titles(one) === 'A の題');
  t.ok('合わないトークンのホストの行は混ざらない', await titles(asDevice([hostA, 'phone', phone], [hostB, 'phone', phone])) === 'A の題');
  t.ok('別のホストのトークンや、登録用の秘密では題を読めない', (await call(base, 'list', asDevice([hostB, 'phone', phone]), {})).status === 401 && (await call(base, 'list', asHost(hostA), {})).status === 401);
  t.ok('端末は行を書けない', (await call(base, 'put', one, { rows: [] })).status === 401);
  t.ok('チームの行は受け取らない', (await call(base, 'put', asHost(hostA), { rows: [{ ...sampleRow('2'), workspaceId: 'org' }] })).error === 'NO_TEAM');
  t.ok('無い口と、形の違う本文は断る', (await call(base, 'nothing', one, {})).status === 404 && (await call(base, 'put', asHost(hostA), 'x')).status === 400);

  const mark = await call(base, 'list', one, {});
  t.ok('読めるホストが増えたら、読み直しになる', (await call(base, 'changes', both, { epoch: mark.epoch, since: mark.seq })).reset === true);
  const longest = Array.from({ length: LIMITS.checkRows }, (_, n) =>
    ({ id: String(n).padStart(LIMITS.id, '0'), hash: 'h'.repeat(LIMITS.hash), state: 'working', activityAt: 1_800_000_000_000, readAt: 1_800_000_000_000 }));
  t.ok('件数の上限まで並べた照合が、本文の大きさで断られない', (await call(base, 'check', asHost('d'.repeat(26)), { rows: longest })).need?.length === LIMITS.checkRows);
  const feed = await events(base, one), lostFeed = await events(base, asDevice([hostA, 'lost', lost]));
  await call(base, 'put', asHost(hostB), { rows: [sampleRow('9', { title: 'B の知らせ' })] });
  await call(base, 'put', asHost(hostA), { rows: [sampleRow('1', { hash: 'new', title: '変えた題' })] });
  t.ok('読める行が変わった時だけ、題の入らない合図が来る', await until(() => feed.nudges() === 1) && !feed.text.includes('題'));
  const change = await call(base, 'changes', one, { epoch: mark.epoch, since: mark.seq });
  t.ok('合図の後に、変わった行だけを読める', change.rows.length === 1 && change.rows[0].title === '変えた題' && change.hosts[0].online);
  await call(base, 'read', one, { reads: [{ hostId: hostA, id: '1', readAt: 5 }, { hostId: hostB, id: '1', readAt: 5 }] });
  const read = (await call(base, 'list', both, {})).rows.filter(r => r.id === '1');
  t.ok('既読も、読めるホストの行にだけ書ける', read.find(r => r.hostId === hostA).readAt === 5 && read.find(r => r.hostId === hostB).readAt === 0);

  ws.send(JSON.stringify({ type: 'revoke', id: 'lost' }));
  t.ok('取り消した端末は、題を読めなくなる', await until(async () => (await call(base, 'list', asDevice([hostA, 'lost', lost]), {})).status === 401));
  t.ok('取り消した端末の、開いたままの合図も切れる', await Promise.race([lostFeed.ended.then(() => true), new Promise(resolve => setTimeout(resolve, 2000, false))]));

  const nudges = feed.nudges();
  ws.close();
  t.ok('ホストが切れると合図が来て、止まっていると分かる', await until(() => feed.nudges() > nudges) && !(await call(base, 'list', one, {})).hosts[0].online);
  feed.close();
  wsB.close();
  await relay.close();

  ({ relay, port, base } = await start(dir));
  const back = await call(base, 'list', both, {});
  t.ok('中継を起動し直しても、ホストがつながる前から一覧と既読が出る', back.rows.length === 3 && back.rows.some(r => r.title === '変えた題' && r.readAt === 5));
  t.ok('止まっているホストは、最後につながっていた時刻つきで返る', back.hosts.length === 2 && back.hosts.every(h => !h.online && h.seenAt > 0));
  t.ok('起動し直した後は、端末が読み直しになる', (await call(base, 'changes', one, { epoch: mark.epoch, since: mark.seq })).reset === true);
  t.ok('取り消しは、起動し直しても戻らない', (await call(base, 'list', asDevice([hostA, 'lost', lost]), {})).status === 401);
  ws = await control(port, hostA, []);
  t.ok('つなぎ直したホストの端末一覧に無い端末は、読めなくなる', await until(async () => (await call(base, 'list', one, {})).status === 401));
  ws.close();
  await relay.close();
}

async function checkBrokenStorage(t, dir) {
  const rows = await openRows({ dataDir: dir });
  const full = () => { throw Object.assign(new Error('題'), { code: 'ERR_SQLITE_ERROR' }); };
  const logs = [];
  let unreadable = false;
  const seenAt = hostId => (unreadable ? full() : rows.store.seenAt(hostId));
  const { relay, port, base } = await start(null, {
    rows: { ...rows, store: { ...rows.store, seenAt, saveDevices: full, hostSeen: full, put: async () => full() } }, logger: line => logs.push(JSON.stringify(line)),
  });
  const phone = newToken();
  const ws = await control(port, hostA, [['phone', phone]]);
  t.ok('保存に失敗しても中継は止まらず、つながっているホストの端末は照合できる',
    await until(async () => (await call(base, 'list', asDevice([hostA, 'phone', phone]), {})).status === 200) && ws.readyState === WebSocket.OPEN);
  const put = await call(base, 'put', asHost(hostA), { rows: [sampleRow('1')] });
  t.ok('失敗は返事とログで分かり、例外の文は出ない', put.status === 500 && logs.some(l => l.includes('ERR_SQLITE_ERROR')) && !logs.some(l => l.includes('題')));

  const feed = await events(base, asDevice([hostA, 'phone', phone]));
  const errors = () => logs.filter(l => l.includes('ERR_SQLITE_ERROR')).length;
  const before = errors();
  unreadable = true;
  ws.close();
  // 切れた時刻の書き込みと、知らせるための読み取りの 2 つが失敗する
  t.ok('知らせるための読み取りに失敗しても、記録だけして中継は止まらない',
    await until(() => errors() === before + 2) && (await fetch(`${base}/healthz`)).status === 200);
  feed.close();
  await relay.close();
}

async function checkWithoutStorage(t) {
  const { relay, port, base } = await start(null);
  const phone = newToken();
  const ws = await control(port, hostA, [['phone', phone]]);
  const list = await call(base, 'list', asDevice([hostA, 'phone', phone]), {});
  t.ok('保存先が無い中継は、空の一覧ではなく「保存先が無い」と答える', list.status === 501 && list.error === 'NO_STORAGE');
  t.ok('保存先が無い中継は、行を受け取らない', (await call(base, 'put', asHost(hostA), { rows: [sampleRow('1')] })).error === 'NO_STORAGE');
  t.ok('保存先が無くても、中継は今までどおり動く', ws.readyState === WebSocket.OPEN && (await fetch(`${base}/healthz`)).status === 200);
  ws.close();
  await relay.close();
}

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-relay-rows-'));
  try {
    checkContract(t);
    await checkReading(t, openSqlite(dir));
    const { place, viewer, show, close } = await openSqlite(dir)({});
    await show([sampleRow('mine')]);
    t.ok('個人の行は、チームの読み手には出ない', (await place.list(viewer, { cursor: null, limit: 9 })).rows.some(r => r.id === 'mine')
      && !(await place.list({ ...viewer, workspaceId: 'org' }, { cursor: null, limit: 9 })).rows.length);
    await close();
    await checkWriting(t, openSqlite(dir));
    await checkRelay(t, path.join(dir, 'relay'));
    await checkBrokenStorage(t, path.join(dir, 'broken'));
    await checkWithoutStorage(t);

    const newer = path.join(dir, 'newer');
    fs.mkdirSync(newer);
    const db = new DatabaseSync(path.join(newer, 'relay.db'));
    db.exec('PRAGMA user_version = 99');
    db.close();
    t.ok('新しい版の保存先は、壊さずに起動を止める', await openRows({ dataDir: newer }).then(() => false, () => true));
    const rows = await openRows({ dataDir: path.join(dir, 'authz') });
    let refused = false;
    try { createRelay({ enrollSecret: SECRET, rows, authz: {} }); } catch { refused = true; }
    rows.store.close();
    rows.items.close();
    t.ok('認可の差し込みとは一緒に使えない', refused);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
