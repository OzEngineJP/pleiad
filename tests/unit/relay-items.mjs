// 中継側の正本（relay/items/、docs/specs/remote-relay.md）。
// 置き場の決まりは共通の試験（relay/items/conformance.mjs）を、SQLite と、中継に載せて HTTP の client ごしに呼ぶ形の 2 つに流す。
// ほかに、SQLite のファイルの扱いと移行の大きさ、中継に載せたときの資格・取り消し・再起動・保存先なし・ログを見る。
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { createRelay, openRows } from '../../relay/server.mjs';
import { createItemsClient } from '../../relay/items/client.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { createPagesClient } from '../../core/workspace-data/client.mjs';
import { change, checkContract, checkPlace, checkTeamPlace } from '../../relay/items/conformance.mjs';
import { parseRead, parseWrite } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createItemViews } from '../../core/ops/items.mjs';
import { browserCommandTarget, resolveStatusWorkspace, CLAIMED_WORKSPACE_OPS } from '../../core/remote/browser-workspace.mjs';
import { openTeamPlace } from '../lib/team-place.mjs';

export const name = 'relay-items';
export const title = '中継側の正本: 口の決まり・SQLite の置き場・HTTP の往復・端末のトークンと取り消し・再起動・保存先なし・画面の操作';

const scope = { workspaceId: null, ownerUid: 'owner' }, viewer = { uid: 'owner' };
const SECRET = crypto.randomBytes(32).toString('base64url'), OTHER_SECRET = crypto.randomBytes(32).toString('base64url');
const HOST = 'a'.repeat(26), OTHER_HOST = 'b'.repeat(26);

function openSqlite(dir) {
  let n = 0;
  return async (options) => {
    const file = path.join(dir, `items-${++n}.db`);
    const open = () => openItemStore({ file, ...options });
    let place = open();
    return {
      place, scope, viewer,
      outside: { scope: { workspaceId: 'org', ownerUid: 'owner' }, viewer },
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

function newToken() {
  const raw = crypto.randomBytes(32);
  return { token: raw.toString('base64url'), hash: crypto.createHash('sha256').update(raw).digest('hex') };
}

const asHost = (secret = SECRET, hostId = HOST) => ({ authorization: `Bearer ${secret}`, 'x-pleiad-host': hostId });
const asDevice = (id, { token }, hostId = HOST) => ({ authorization: `Bearer ${token}`, 'x-pleiad-host': hostId, 'x-pleiad-device': id });

/** dir が無ければ保存先の無い中継。rows は openRows の返りの一部を差し替える（壊れた保存先などに） */
async function startRelay(dir, { port = 0, secret = SECRET, capBytes, logs, rows } = {}) {
  const opened = dir && await openRows({ dataDir: dir });
  if (capBytes) {
    opened.items.close();
    opened.items = openItemStore({ file: path.join(dir, 'items.db'), capBytes });
  }
  const relay = createRelay({ enrollSecret: secret, failureLimit: 1000, logger: line => logs?.push(JSON.stringify(line)), ...(opened && { rows: { ...opened, ...rows?.(opened) } }) });
  const { port: at } = await relay.listen(port, '127.0.0.1');
  return { relay, port: at, base: `http://127.0.0.1:${at}` };
}

const sendTo = (where, headers) => (route, init) => fetch(where().base + route, { ...init, headers: { ...init.headers, ...headers } });
const clientOf = (where, headers = asHost()) => createItemsClient(sendTo(where, headers));

/** 中継に載せた置き場を、client ごしに共通の試験へ出す。別の区切りは、別の持ち主の中継 */
function openOverHttp(root) {
  let n = 0;
  return async ({ capBytes } = {}) => {
    const dir = path.join(root, `relay-${++n}`);
    let mine = await startRelay(dir, { capBytes });
    const theirs = await startRelay(`${dir}-other`, { secret: OTHER_SECRET });
    const outsideScope = { workspaceId: null, ownerUid: 'other' };
    const own = clientOf(() => mine), other = clientOf(() => theirs, asHost(OTHER_SECRET));
    const at = asked => (asked === outsideScope ? other : own);
    // HTTP の合図は、書いた返事より後に届くことがある。共通の試験は別の区切りへ書いた直後に合図を数え直すので、
    // その書き込みは、合図が届いてから返す
    let outsideNudges = 0;
    const place = {
      read: (s, v, query) => at(s).read(s, v, query),
      async write(s, v, items) {
        const before = outsideNudges;
        const result = await at(s).write(s, v, items);
        if (s === outsideScope) await until(() => outsideNudges > before);
        return result;
      },
      watch: (s, v, onChange) => at(s).watch(s, v, s === outsideScope ? () => { outsideNudges++; onChange(); } : onChange),
    };
    const restart = async (between) => {
      await mine.relay.close();
      between?.();
      mine = await startRelay(dir, { capBytes });
      return place;
    };
    return {
      place, scope, viewer,
      outside: { scope: outsideScope, viewer },
      reopen: () => restart(),
      async rollback(write) {
        const file = path.join(dir, 'items.db');
        await restart(() => fs.copyFileSync(file, `${file}.bak`));
        await write(place);
        return restart(() => fs.copyFileSync(`${file}.bak`, file));
      },
      async close() { await mine.relay.close(); await theirs.relay.close(); },
    };
  };
}

async function control(port, devices) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/host`, { headers: asHost() });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'sync', devices: devices.map(([id, { hash }]) => ({ id, tokenHash: hash })) }));
  return ws;
}

async function until(ok, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await ok()) return true;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  return false;
}

/** 断りの code。通れば 'ok' */
const codeOf = promise => promise.then(() => 'ok', error => error.code ?? error.name);
const everything = parseRead({});
const writeOf = (...items) => parseWrite({ items }, scope);
/** この口での読みと書きの、それぞれの断り */
const both = async (client, at = scope) => [
  await codeOf(client.read(at, viewer, everything)),
  await codeOf(client.write(at, viewer, writeOf(change('heading', '入ってはいけない', 0)))),
];
const all = (answers, code) => answers.flat().every(answer => answer === code);

async function checkCredentials(t, root) {
  const dir = path.join(root, 'credentials'), logs = [];
  const phone = newToken(), lost = newToken(), stranger = newToken();
  let running = await startRelay(dir, { logs });
  const where = () => running;
  let ws = await control(running.port, [['phone', phone], ['lost', lost]]);
  const host = clientOf(where), mobile = clientOf(where, asDevice('phone', phone)), dropped = clientOf(where, asDevice('lost', lost));
  await host.write(scope, viewer, writeOf(change('bot', 'b1', 0, { name: '秘密の名前' }), change('memory', '秘密の番号', 0, { text: '秘密の中身' })));
  const ids = async (client) => (await client.read(scope, viewer, everything)).items.map(i => i.id).join();

  t.ok('端末は、自分のトークンで全部を読める', await until(async () => await codeOf(ids(mobile)) === 'ok') && await ids(mobile) === 'b1,秘密の番号');
  t.ok('端末は書ける', await codeOf(mobile.write(scope, viewer, writeOf(change('heading', '端末から', 0)))) === 'ok' && (await ids(host)).endsWith('端末から'));
  const before = await ids(host);

  const strangers = {
    '資格なし': {}, '違う登録用の秘密': asHost(OTHER_SECRET), '登録していないトークン': asDevice('phone', stranger),
    '別の端末のトークン': asDevice('lost', phone), '端末を登録していないホスト': asDevice('phone', phone, OTHER_HOST),
  };
  for (const [who, headers] of Object.entries(strangers)) t.ok(`${who}では、読めず、書けない`, all(await both(clientOf(where, headers)), 'UNAUTHORIZED'));
  const elsewhere = await startRelay(path.join(root, 'elsewhere'), { secret: OTHER_SECRET, logs });
  t.ok('別の持ち主の中継では、この持ち主の秘密もトークンも通らない',
    all([await both(clientOf(() => elsewhere)), await both(clientOf(() => elsewhere, asDevice('phone', phone)))], 'UNAUTHORIZED'));
  await elsewhere.relay.close();
  t.ok('ホストの名前が無いホストは断る', all(await both(clientOf(where, { authorization: `Bearer ${SECRET}` })), 'INVALID'));
  const team = { workspaceId: 'org', ownerUid: 'owner' };
  t.ok('チームの区切りは、ホストからも端末からも受け取らない', all([await both(host, team), await both(mobile, team)], 'NO_TEAM'));
  t.ok('断られた後、何も変わっていない', await ids(host) === before);

  const events = async (headers, area = 'rows') => {
    const res = await fetch(`${running.base}/v1/${area}/events`, { headers });
    return { status: res.status, ended: res.arrayBuffer().then(() => true, () => true) };
  };
  t.ok('合図の線も、資格が合わなければ開けない', (await events({})).status === 401 && (await events(asHost(OTHER_SECRET))).status === 401);
  const pageClient = headers => createPagesClient({ url: route => running.base + route, headers: () => headers });
  const lostPages = pageClient(asDevice('lost', lost));
  const page = { id: crypto.randomUUID(), title: '秘密のページ' };
  await pageClient(asHost()).run('createPage', page);
  const denied = async client => all(await Promise.all([codeOf(client.run('getPage', { id: page.id })), codeOf(client.run('createPage', { title: '拒否' }))]), 'UNAUTHORIZED');
  t.ok('ページも資格なし・別の持ち主は読み書きできない', await denied(pageClient({})) && await denied(pageClient(asHost(OTHER_SECRET))));
  const pageFeed = await events(asDevice('lost', lost), 'pages');
  t.ok('ホストの作ったページを端末が読み、合図を受け取れる', pageFeed.status === 200 && (await lostPages.run('getPage', { id: page.id })).title === page.title);
  const feed = await events(asDevice('lost', lost));
  t.ok('取り消す前の端末は、読めて合図の線も開ける', await codeOf(ids(dropped)) === 'ok' && feed.status === 200);
  // 本文の先頭が中継に届いたところで止め、取り消しの後に残りを送る。
  async function begin(name, body) {
    const received = once(running.relay.server, 'request');
    const req = http.request(running.base + '/v1/' + name, { method: 'POST', headers: asDevice('lost', lost) });
    const response = once(req, 'response');
    req.write('{');
    await received;
    return async () => {
      req.end(JSON.stringify(body).slice(1));
      const [res] = await response;
      res.resume();
      return res.statusCode;
    };
  }
  const finishRead = await begin('items/read', {});
  const finishWrite = await begin('items/write', { items: [change('heading', '取り消し後', 0)] });
  const finishPage = await begin('pages/createPage', { title: '拒否' });
  ws.send(JSON.stringify({ type: 'revoke', id: 'lost' }));
  t.ok('取り消した端末は、読めず、書けない', await until(async () => await codeOf(ids(dropped)) === 'UNAUTHORIZED') && all(await both(dropped), 'UNAUTHORIZED'));
  t.ok('取り消した端末の、開いたままの合図も切れる', await Promise.race([feed.ended, new Promise(resolve => setTimeout(resolve, 2000, false))]));
  const statuses = await Promise.all([finishRead(), finishWrite(), finishPage()]);
  t.ok('端末を取り消すとページの読み書きも合図も止まる', await denied(lostPages) && await Promise.race([pageFeed.ended, new Promise(resolve => setTimeout(resolve, 2000, false))]));
  t.ok('送信の途中で取り消されても、読めず、書けない', statuses.every(status => status === 401) && await ids(host) === before, statuses);

  ws.close();
  await running.relay.close();
  running = await startRelay(dir, { logs });
  t.ok('中継を起動し直しても中身が残り、ホストがつながる前から、端末は読める', await ids(mobile) === before);
  t.ok('取り消しは、起動し直しても戻らない', all(await both(dropped), 'UNAUTHORIZED') && await denied(lostPages));
  t.ok('再起動後もページを読める', (await pageClient(asDevice('phone', phone)).run('getPage', { id: page.id })).title === page.title);
  ws = await control(running.port, []);
  t.ok('つなぎ直したホストの端末一覧に無い端末は、読めず、書けなくなる',
    await until(async () => await codeOf(ids(mobile)) === 'UNAUTHORIZED') && all(await both(mobile), 'UNAUTHORIZED') && await ids(host) === before);
  ws.close();
  await running.relay.close();
  t.ok('ログに、中身・名前・id が出ない', logs.some(l => l.includes('auth-failed')) && !logs.some(l => /秘密の|端末から|入ってはいけない/.test(l)));
}

async function checkOwnHost(t, root) {
  const running = await startRelay(path.join(root, 'own'));
  const targets = new Map();
  const remote = createRemoteHost({
    dataDir: path.join(root, 'host'), cipher: plainCipher, env: {}, token: 'test',
    target: () => ({ host: '127.0.0.1', port: 1 }), providePlace: (name, place) => targets.set(name, place),
  });
  try {
    await remote.setSettings({ enabled: true, relayUrl: running.base, enrollSecret: SECRET });
    const key = 'server:' + (await remote.status()).relayUrl;
    t.ok('ホストの接続で、自分のサーバーの置き場を渡す', await until(() => targets.get(key)));
    const client = targets.get(key), pages = remote.ownPages();
    const id = crypto.randomUUID();
    await pages.run('createPage', { id, title: 'ホスト' });
    await client.write(scope, viewer, writeOf(change('heading', '接続', 0)));
    t.ok('ホストの資格で正本とページを読み書きできる', (await pages.run('getPage', { id })).title === 'ホスト' && (await client.read(scope, viewer, everything)).items.length === 1);
    await remote.setSettings({ enabled: false });
    t.ok('無効にすると置き場を外し、古い接続から送らない', targets.get(key) === null && !remote.ownPages()
      && await codeOf(pages.run('listPages')) === 'UNAVAILABLE' && await codeOf(client.read(scope, viewer, everything)) !== 'ok');
  } finally {
    remote.stop();
    await running.relay.close();
  }
}

async function checkClient(t, root) {
  const dir = path.join(root, 'client');
  let running = await startRelay(dir);
  const { port } = running;
  await running.relay.close();
  const client = clientOf(() => running);

  let nudges = 0;
  const stop = await client.watch(scope, viewer, () => { nudges++; });
  t.ok('つながらない時は、通信の例外がそのまま出る（断りにしない）', await codeOf(client.read(scope, viewer, everything)) === 'TypeError');
  running = await startRelay(dir, { port });
  t.ok('つながらないうちに始めた監視は、つながった時に知らせる', await until(() => nudges === 1, 10_000));
  await running.relay.close();
  running = await startRelay(dir, { port });
  t.ok('中継が起動し直したら、つなぎ直して知らせる', await until(() => nudges === 2, 10_000));
  stop();

  const big = writeOf(change('bot', 'b1', 0), ...Array.from({ length: 20_000 }, (_, n) => change('memory', `big-${n}`, 0, { text: 'x'.repeat(500) })));
  t.ok('今の数十倍の量を、HTTP の 1 回で移せる', (await client.write(scope, viewer, big)).revs?.length === big.length);
  t.ok('読むほうの本文は、大きければ断る', await codeOf(client.read(scope, viewer, { ...everything, kinds: ['x'.repeat(2 * 1024 * 1024)] })) !== 'ok');
  t.ok('形の違う本文は断る', await codeOf(client.write(scope, viewer, [])) === 'INVALID');
  const older = createItemsClient(async () => new Response('not found', { status: 404 }));
  const calls = [];
  const pending = createItemsClient((route, { signal }) => new Promise(resolve => calls.push({ signal, resolve })));
  const read = pending.read(scope, viewer, everything), write = pending.write(scope, viewer, []);
  pending.cancelPending();
  const next = pending.read(scope, viewer, everything);
  const nextWrite = pending.write(scope, viewer, []);
  t.ok('人が替わったら前の読み書きを止め、次の読み書きを止めない',
    calls[0].signal.aborted && calls[1].signal.aborted && !calls[2].signal.aborted && !calls[3].signal.aborted);
  for (const call of calls) call.resolve(Response.json({}));
  await Promise.all([read, write, next, nextWrite]);
  t.ok('正本の口が無い古い中継は、保存先が無いのと同じに扱う', all(await both(older), 'NO_STORAGE'));
  await running.relay.close();

  running = await startRelay(null);
  t.ok('保存先の無い中継は「保存先が無い」と答える', all(await both(client), 'NO_STORAGE'));
  const none = await client.watch(scope, viewer, () => {});
  t.ok('保存先の無い中継の監視は、すぐに返る', typeof none === 'function');
  none();
  await running.relay.close();

  const logs = [];
  const broken = async () => { throw Object.assign(new Error('秘密の中身'), { code: 'ERR_SQLITE_ERROR' }); };
  running = await startRelay(path.join(root, 'broken'), { logs, rows: ({ items }) => ({ items: { ...items, read: broken, write: broken } }) });
  t.ok('保存の失敗は返事とログで分かり、例外の文は出ない',
    all(await both(client), 'FAILED') && logs.some(l => l.includes('ERR_SQLITE_ERROR')) && !logs.some(l => l.includes('秘密')));
  await running.relay.close();
}

/** PC の中の置き場を、画面の操作（items.read・items.write と rows.watch の合図）で使う */
async function checkOps(t, root) {
  const place = openItemStore({ file: path.join(root, 'place.db') });
  const views = createItemViews({ open: workspaceId => (workspaceId === null ? { place, scope, viewer } : null) });
  const connection = {};
  let nudges = 0;
  const deps = {
    items: views.for(connection, () => { nudges++; }),
    rows: { view: () => ({ watch: async () => {} }) },
  };
  const invoke = (op, args, more) => registry.invoke({ by: 'human', via: 'ui', local: true }, op, args, { ...deps, ...more });
  try {
    await invoke('rows.watch', { on: true });
    const written = await invoke('items.write', { items: [change('heading', '画面から', 0)] });
    const read = await invoke('items.read', {});
    t.ok('画面の操作で書いて読める', written.ok && written.result.revs.length === 1 && read.ok && read.result.items[0]?.id === '画面から' && read.result.items[0].data.order === 1);
    t.ok('一覧の行の合図の頼みで、正本の変化も届く', await until(() => nudges === 1));
    await place.write(scope, viewer, writeOf(change('heading', 'ほかから', 0)));
    const next = await invoke('items.read', { epoch: read.result.epoch, since: read.result.seq });
    t.ok('ほかから書かれた分は、合図の後の続きで読める', await until(() => nudges === 2) && next.ok && next.result.items.map(i => i.id).join() === 'ほかから');
    const stale = await invoke('items.write', { items: [change('heading', '画面から', 0, { order: 9 })] });
    t.ok('古い版への書き込みは、食い違いが返る', stale.ok && stale.result.conflicts[0].id === '画面から');
    const bad = await invoke('items.write', { items: [change('heading', '題', 0, { order: '中身' })] });
    t.ok('置き場の断りは code で返り、文に中身と id を入れない', !bad.ok && bad.code === 'INVALID' && !/題|中身/.test(bad.error));
    const elsewhere = await invoke('items.read', {}, { actorWorkspaceId: 'org' });
    t.ok('置き場の無いワークスペースは「保存先が無い」', !elsewhere.ok && elsewhere.code === 'NO_STORAGE');
    t.ok('置き場の無いワークスペースでも、一覧の行の合図は頼める', (await invoke('rows.watch', { on: true }, { actorWorkspaceId: 'org' })).ok);
    await invoke('rows.watch', { on: true });
    views.release(connection);
    await invoke('items.write', { items: [change('heading', '放した後', 0)] });
    t.ok('接続を放したら、合図は来ない', nudges === 2);
    const agent = await registry.invoke({ by: 'agent', via: 'mcp', sessionId: 's1' }, 'items.read', {}, deps);
    t.ok('AI からは呼べない', !agent.ok);
    t.ok('共有ホストのメンバーの接続からは呼べない',
      ['items.read', 'items.write'].every(op => browserCommandTarget('invoke', { op, args: {} }, 'conversation') === undefined));
    t.ok('別の PC の画面からは、名指したワークスペースの置き場を読み書きする',
      ['items.read', 'items.write'].every(op => CLAIMED_WORKSPACE_OPS.has(op)) && resolveStatusWorkspace({ claimed: 'org' }).workspaceId === 'org');
  } finally {
    views.release(connection);
    place.close();
  }
}

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-relay-items-'));
  try {
    checkContract(t);
    const open = openSqlite(dir);
    await checkPlace(t, open);
    await checkTeamPlace(t, async () => openTeamPlace(openItemStore({ file: path.join(dir, 'team.db') })));

    const { place, close } = await open({});
    const count = 20_000;
    const items = parseWrite({ items: [change('bot', 'b1', 0), ...Array.from({ length: count }, (_, n) => change('memory', `big-${n}`, 0, { text: 'x'.repeat(500) }))] }, scope);
    const { revs } = await place.write(scope, viewer, items);
    const again = await place.write(scope, viewer, items);
    const page = await place.read(scope, viewer, parseRead({ limit: 5000 }));
    t.ok('今の数十倍の量を 1 回で移せ、送り直しても増えない', revs.length === count + 1 && JSON.stringify(again.revs) === JSON.stringify(revs) && page.more && page.items.length === 5000);
    await close();

    const newer = path.join(dir, 'newer.db');
    const db = new DatabaseSync(newer);
    db.exec('PRAGMA user_version = 99');
    db.close();
    let refused = false;
    try { openItemStore({ file: newer }); } catch { refused = true; }
    t.ok('新しい版の保存先は、壊さずに開くのをやめる', refused);

    // 共通の試験を、中継に載せて HTTP の client ごしにも通す
    await checkPlace({ ok: (label, pass) => t.ok(`HTTP: ${label}`, pass) }, openOverHttp(dir));
    await checkCredentials(t, dir);
    await checkOwnHost(t, dir);
    await checkClient(t, dir);
    await checkOps(t, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
