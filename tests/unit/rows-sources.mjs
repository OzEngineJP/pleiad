// 画面が使う一覧の行の読み元（web/rows/sources.mjs・web/rows/client.mjs・desktop/row-stores.cjs。アプリの殻の橋は形をまねる）。
// 保存先の読み元は、SQLite の置き場を持つ本物の中継に HTTP で話して、置き場と同じ共通の試験（checkReading）に通す。LLM は使わない。
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createRelay, openRows } from '../../relay/server.mjs';
import { checkReading, sampleRow } from '../../relay/rows/conformance.mjs';
import { OWNER } from '../../relay/rows/sqlite.mjs';
import { hostRows, storedRows } from '../../web/rows/sources.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

const { createRowStores } = createRequire(import.meta.url)('../../desktop/row-stores.cjs');

export const name = 'rows-sources';
export const title = '画面が使う一覧の行の読み元: 保存先（中継・Plus）とほかのホストが同じ形・資格は画面へ出ない・切れたらつなぎ直す・保存先が無ければ NO_STORAGE';

const SECRET = crypto.randomBytes(32).toString('base64url');
const [hostA, hostB, hostC] = ['a', 'b', 'c'].map(c => c.repeat(26));

async function until(ok, what, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const got = await ok();
    if (got) return got;
  }
  throw new Error(`timeout: ${what}`);
}

/** main の IPC の代わり。画面の橋（desktop/preload.cjs の rowStores）と、画面へ渡った値の全部を返す */
function openBridge(stores) {
  const handlers = new Map(), sender = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const passed = [], changed = new Set();
  sender.send = (channel, key) => { passed.push(key); for (const listener of changed) listener(key); };
  stores.attach({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, trust: { check() {} } });
  const invoke = async (channel, ...args) => {
    const value = structuredClone(await handlers.get(channel)({ sender }, ...args));
    passed.push(value);
    return value;
  };
  return {
    sender, passed,
    rowStores: {
      list: () => invoke('pleiad:row-stores'),
      call: (key, name, body) => invoke('pleiad:row-store-call', key, name, body),
      watch: (key, on) => invoke('pleiad:row-store-watch', key, on),
      onChange: listener => { changed.add(listener); return () => changed.delete(listener); },
    },
  };
}

/** 端末の台帳（core/remote/device.mjs の store）の代わり */
const deviceOf = records => async () => ({ store: {
  hosts: async () => records.map(({ token: _, ...rec }) => rec),
  credentials: async (hostId, via) => records.find(r => r.hostId === hostId && r.via === via) ?? null,
} });

async function openRelay(dir, port = 0) {
  const relay = createRelay({ enrollSecret: SECRET, logger: () => {}, ...(dir && { rows: await openRows({ dataDir: dir }) }) });
  return { relay, port: (await relay.listen(port, '127.0.0.1')).port };
}

/** ホストとして名乗り、端末のトークンを中継に置く */
async function pair(port, hostId) {
  const raw = crypto.randomBytes(32), deviceId = `d-${hostId[0]}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/host`, { headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostId } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'sync', devices: [{ id: deviceId, tokenHash: crypto.createHash('sha256').update(raw).digest('hex') }] }));
  await sleep(50);
  ws.close();
  return { hostId, deviceId, via: 'own', relayUrl: `http://127.0.0.1:${port}`, token: raw.toString('base64url') };
}

const storesOf = records => createRowStores({ device: deviceOf(records), workerRequest: null, usesPlus: () => false });
const readerOf = async records => (await storedRows({ desktop: openBridge(storesOf(records)) }))[0];
/** watch がつながった時の 1 回を待ってから、変化の分だけを伝える（置き場の watch と同じ意味にする） */
async function watchChanges(reader, onChange) {
  let ready;
  const opened = new Promise(resolve => { ready = resolve; });
  let open = false;
  const stop = reader.watch(() => { if (open) onChange(); else { open = true; ready(); } });
  await opened;
  return stop;
}

function openStored(dir) {
  let n = 0;
  return async () => {
    const { relay, port } = await openRelay(path.join(dir, `relay-${++n}`));
    const [a, b, c] = [await pair(port, hostA), await pair(port, hostB), await pair(port, hostC)];
    const [viewer, outside] = [await readerOf([a, b]), await readerOf([c])];
    const asHost = async (name, body) => {
      const res = await fetch(`http://127.0.0.1:${port}/v1/rows/${name}`, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostA } });
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
    };
    return {
      place: { list: (who, query) => who.list(query), changes: (who, query) => who.changes(query), read: (who, reads) => who.read(reads), watch: watchChanges },
      scopes: [{ workspaceId: null, ownerUid: OWNER, hostId: hostA }], viewer, outside: { viewer: outside },
      show: rows => asHost('put', { rows }), hide: ids => asHost('remove', { ids }),
      close: () => relay.close(),
    };
  };
}

async function checkStores(t, dir) {
  let { relay, port } = await openRelay(path.join(dir, 'stores'));
  let plain, api, stop;
  const seen = [];
  try {
    plain = await openRelay(null);
    const [a, b] = [await pair(port, hostA), await pair(port, hostB)];
    const elsewhere = { ...a, hostId: hostC, relayUrl: `http://127.0.0.1:${plain.port}` };
    // Plus の代わり: 送られた資格を覚え、最初のトークンは期限切れとして断る
    api = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      const fresh = req.headers.authorization === 'Bearer id-token-2';
      res.writeHead(fresh ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(fresh ? { epoch: 'p', seq: 0, rows: [], next: null, olderThan: null, hosts: [] } : { error: 'UNAUTHORIZED' }));
    });
    await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
    let uid = 'user-1', offline = false, plus = true;
    const bridge = openBridge(createRowStores({ device: deviceOf([b, elsewhere, a, { ...a, via: 'plus' }]), usesPlus: () => plus,
      workerRequest: async (type, { force = false } = {}) => ({ uid, apiBase: `http://127.0.0.1:${api.address().port}`, ...(offline ? { ok: false } : { ok: true, idToken: force ? 'id-token-2' : 'id-token-1' }) }) }));
    const read = () => storedRows({ desktop: bridge });

    let readers = await read();
    const [own, bare, account] = [readers.find(r => r.key === readers[0].key), readers[1], readers[2]];
    t.ok('読み元は、中継ごとに 1 つと、Plus のアカウントに 1 つ', readers.length === 3 && new Set(readers.map(r => r.key)).size === 3);
    t.ok('中継からは、つながっているかの印の付いたホストの組が返る', (await own.list({ limit: 1 })).hosts.map(h => h.hostId).sort().join() === [hostA, hostB].join());
    const code = await bare.list().catch(error => error.code);
    t.ok('保存先の無い中継は NO_STORAGE', code === 'NO_STORAGE', String(code));
    t.ok('Plus のトークンが期限切れなら、取り直して 1 回だけ送り直す', (await account.list()).epoch === 'p' && seen.join() === 'Bearer id-token-1,Bearer id-token-2');

    t.ok('Plus の読み元だけに印がある', account.plus && !own.plus && !bare.plus);
    const keys = readers.map(r => r.key).join();
    offline = true;
    t.ok('つながらない間も、控えの鍵は変わらない', (await read()).map(r => r.key).join() === keys);
    offline = false;
    uid = 'user-2';
    readers = await read();
    t.ok('別の人に替わると、鍵が変わり、前の人の読み元では読めない', readers[2].key !== account.key && await account.list().then(() => 'read', error => error.code) === 'NO_STORAGE');
    plus = false;
    t.ok('Plus を使わない端末では、Plus の読み元を出さない', (await read()).length === 2);
    const shown = JSON.stringify(bridge.passed);
    t.ok('トークンと宛先は、画面へ渡らない', ![a.token, b.token, 'id-token', 'user-1', '127.0.0.1'].some(secret => shown.includes(secret)));

    let nudges = 0;
    stop = own.watch(() => { nudges++; });
    await until(() => nudges === 1, 'つながった合図');
    await relay.close();
    ({ relay } = await openRelay(path.join(dir, 'stores'), port));
    t.ok('中継が落ちて戻ると、自分でつなぎ直して合図を出す', await until(() => nudges >= 2, 'つなぎ直しの合図'));
    const before = nudges;
    bridge.sender.emit('did-navigate');
    await sleep(100);
    const put = await fetch(`http://127.0.0.1:${port}/v1/rows/put`, { method: 'POST', body: JSON.stringify({ rows: [sampleRow('late')] }), headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostA } });
    await sleep(300);
    t.ok('画面を読み直したら、前の画面の分はやめる', put.ok && nudges === before);
  } finally {
    stop?.();
    api?.closeAllConnections();
    api?.close();
    await plain?.relay.close();
    await relay.close();
  }
}

/**
 * アプリの殻の橋（mobile/ の RowsBridge）の代わり。資格はここだけが持ち、画面には鍵・状態・本文・知らせだけが返る。
 * @param {(path: string, init: object) => Promise<Response>} send
 */
function shellBridge(send) {
  const passed = [], lines = [];
  return {
    passed, lines,
    rows: {
      stores: async () => [{ key: 'k', plus: true }],
      post: async (key, route, body) => {
        const response = await send(route, { method: 'POST', body }).catch(() => null);
        const reply = response ? { status: response.status, body: await response.text() } : { status: 0, body: '' };
        passed.push(reply);
        return reply;
      },
      events: (key, route, onEvent) => {
        const stop = new AbortController(), line = { closed: false, say: null };
        let done = false;
        line.say = message => { if (!done && !stop.signal.aborted) { passed.push(message); onEvent(message); } };
        lines.push(line);
        void (async () => {
          try {
            const response = await send(route, { method: 'GET', signal: stop.signal });
            line.say({ event: 'open', status: response.status });
            let rest = '';
            for await (const chunk of response.ok ? response.body : []) {
              const events = (rest + Buffer.from(chunk).toString()).split('\n\n');
              rest = events.pop();
              for (const event of events) line.say({ event: event.startsWith('data:') ? 'data' : 'alive' });
            }
            line.say({ event: 'end' });
          } catch { line.say({ event: 'error' }); }
        })();
        return { close: () => { done = true; line.closed = true; stop.abort(); } };
      },
    },
  };
}

async function checkMobile(t, dir) {
  const { relay, port } = await openRelay(path.join(dir, 'mobile'));
  let stop;
  try {
    const a = await pair(port, hostA);
    const bridge = shellBridge((route, init) => fetch(`http://127.0.0.1:${port}${route}`, { ...init,
      headers: { authorization: `Bearer ${a.token}`, 'x-pleiad-host': a.hostId, 'x-pleiad-device': a.deviceId } }));
    const [reader] = await storedRows({ mobile: bridge });
    t.ok('アプリの保存先も、Plus かどうかを読み元に付ける', reader.plus === true);
    const put = id => fetch(`http://127.0.0.1:${port}/v1/rows/put`, { method: 'POST', body: JSON.stringify({ rows: [sampleRow(id)] }), headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': hostA } });
    await put('first');
    const list = await reader.list({ limit: 40 });
    t.ok('アプリ: 殻の橋を通して、保存先の一覧が読める', reader.key === 'k' && list.rows[0].id === 'first' && list.hosts[0].hostId === hostA, JSON.stringify(list));

    let nudges = 0;
    stop = reader.watch(() => { nudges++; });
    await until(() => nudges === 1, 'つながった合図');
    await put('second');
    await until(() => nudges === 2, '変化の合図');
    bridge.lines.at(-1).say({ event: 'alive' });
    await sleep(100);
    t.ok('アプリ: 置き場の空の行は、変化とは数えない', nudges === 2);
    bridge.lines.at(-1).say({ event: 'error' });
    await until(() => nudges === 3, 'つなぎ直しの合図');
    t.ok('アプリ: 線が切れたら、つなぎ直す', bridge.lines.length === 2);
    stop();
    await until(() => bridge.lines.at(-1).closed, '線を閉じる');
    t.ok('アプリ: やめると、殻の線も閉じる', bridge.lines.length === 2);
    t.ok('アプリ: 資格は画面へ渡らない', !JSON.stringify(bridge.passed).includes(a.token));

    const code = status => storedRows({ mobile: { rows: { ...bridge.rows, post: async () => ({ status, body: '' }) } } })
      .then(([r]) => r.list()).then(() => 'read', error => error.code ?? error.message);
    const codes = [await code(401), await code(501), await code(0)];
    t.ok('アプリ: 断りは rows の code になり、届かなかった時は code を持たない失敗', codes.join() === 'UNAUTHORIZED,NO_STORAGE,mobile rows unreachable', codes.join());
    t.ok('橋を持たない古いアプリでは、保存先の読み元を出さない', (await storedRows({ mobile: { shell: 'mobile' } })).length === 0
      && (await storedRows({ mobile: undefined })).length === 0);
  } finally {
    stop?.();
    await relay.close();
  }
}

/** アプリの下限（iOS 16・Android 13 の初めの WebView）に無い関数を消した環境で fn を走らせる */
async function withoutNewerSignals(fn) {
  const kept = Object.getOwnPropertyDescriptors(AbortSignal);
  delete AbortSignal.any;
  delete AbortSignal.timeout;
  try {
    await fn();
  } finally {
    Object.defineProperties(AbortSignal, { any: kept.any, timeout: kept.timeout });
  }
}

/** 返事の来ない post は、呼び出しの期限（client.mjs の 30 秒。ここでは縮める）で失敗にする */
async function checkMobileTimeout(t) {
  const real = globalThis.setTimeout;
  let reply, expire;
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 30_000) expire = fn;
    return real(fn, ms, ...args);
  };
  try {
    const rows = { stores: async () => [{ key: 'k' }], post: () => new Promise(resolve => { reply = resolve; }), events: () => ({ close() {} }) };
    const [reader] = await storedRows({ mobile: { rows } });
    const result = reader.list().then(() => 'read', error => error.name);
    expire();
    const beforeReply = await Promise.race([result, new Promise(resolve => setImmediate(() => resolve('pending')))]);
    t.ok('アプリ: 返事が来なくても期限だけで失敗する', beforeReply === 'AbortError', beforeReply);
    reply({ status: 200, body: '{}' });
    const got = await result;
    t.ok('アプリ: 返事を待っている間に期限が切れたら、遅れて成功が届いても失敗で終わる', got === 'AbortError', got);
  } finally {
    globalThis.setTimeout = real;
  }
}

async function checkHost(t, dir) {
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(dir, 'data'), timeoutMs: 30_000 });
  const frames = new Set(), states = new Set();
  let screen;
  try {
    screen = await open({ port: server.port, token: server.token, onEvent: event => { for (const listener of frames) listener({ kind: 'event', event }); } });
    const { sessionId } = await screen.runTurn({ prompt: 'echo:会話', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    const connection = {
      state: 'connecting', command: (name, args) => screen.cmd(name, args),
      subscribe: listener => { frames.add(listener); return () => frames.delete(listener); },
      onState: listener => { states.add(listener); return () => states.delete(listener); },
    };
    const reader = hostRows(connection);
    let nudges = 0;
    const stop = reader.watch(() => { nudges++; });
    await sleep(100);
    t.ok('ホストにつながるまでは、何も頼まない', nudges === 0 && frames.size === 0);
    connection.state = 'ready';
    for (const listener of states) { listener('ready'); listener('ready'); }
    await until(() => nudges === 1, 'つながった合図');
    const list = await reader.list({ cursor: null, limit: 40 });
    t.ok('つながっているホストが、保存先と同じ形で返す', list.rows[0].id === sessionId && list.hosts[0].online && list.next === null && typeof list.epoch === 'string' && list.seq >= 1);
    await screen.cmd('invoke', { op: 'sessions.setTitle', args: { sessionId, title: '付け直した題' } });
    await until(() => nudges === 2, '変化の合図');
    const change = await reader.changes({ epoch: list.epoch, since: list.seq });
    t.ok('合図の後に、変わった行だけが読める', change.rows.length === 1 && change.rows[0].title === '付け直した題', JSON.stringify(change));
    await reader.read([{ hostId: list.hosts[0].hostId, id: sessionId, readAt: Date.now() + 1000 }]);
    stop();
    t.ok('やめると、受け取るのもやめる', frames.size === 0 && states.size === 0);
    const old = await hostRows({ state: 'ready', command: async () => { throw Object.assign(new Error('no op'), { code: 'NOT_FOUND' }); } }).list({}).catch(error => error.code);
    t.ok('口を持たない古い版のホストは UPDATE_REQUIRED', old === 'UPDATE_REQUIRED', String(old));
  } finally {
    screen?.close();
    await server.stop();
  }
}

async function checkStopped(t) {
  const session = (id, over) => ({ id, backend: 'pleiad', title: `題 ${id}`, cwd: '/srv/app', lastModified: 5, ...over });
  const access = createStoppedCloudAccess({ read: async () => ({ state: 'ready', channels: [], sessions: [session('s1'), session('s2', { bot: { botId: 'b' } })] }) });
  const list = await hostRows({ state: 'cloud-stopped', command: (name, args) => access.command(hostA, name, args) }).list({ limit: 40 });
  t.ok('止まっているクラウドは、起こさずに読めた行を、止まっている印を付けて返す',
    list.rows.map(r => `${r.id} ${r.title} ${r.folder}`).join() === 's1 題 s1 app' && list.hosts[0].online === false && list.next === null, JSON.stringify(list));
}

export default async function (t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-rows-sources-')));
  try {
    await checkReading(t, openStored(dir));
    await checkStores(t, dir);
    await withoutNewerSignals(async () => {
      await checkMobile(t, dir);
      await checkMobileTimeout(t);
    });
    await checkStopped(t);
    await checkHost(t, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
