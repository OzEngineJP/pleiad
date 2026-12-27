// ホストの一覧の行（core/rows/、docs/specs/remote-relay.md）。
// PC の中の置き場は、ほかの置き場と同じ共通の試験（relay/rows/conformance.mjs の checkReading）に通す。
// 送り手は、SQLite の置き場を持つ本物の中継へ送って確かめる。LLM もネットワークも使わない。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRelay, openRows } from '../../relay/server.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { checkReading, sampleRow } from '../../relay/rows/conformance.mjs';
import { createStoppedReader } from '../../core/stopped-read/reader.mjs';
import { OWNER as RELAY_OWNER } from '../../relay/rows/sqlite.mjs';
import { ROWS_PATH } from '../../relay/rows/http.mjs';
import { createHostPlace, OWNER } from '../../core/rows/place.mjs';
import { createRowSender } from '../../core/rows/sender.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { startPlusHost, PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { createPlusRelayAuthz } from '../lib/plus-relay-authz.mjs';
import { createIdTokenVerifier } from '../../core/plus/verify.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'host-rows';
export const title = 'ホストの一覧の行: 会話とスレッドから作る・つながるたびに照合して変化だけ送る・委譲の子は送らない・案内の前は送らない・組織のクラウドは送らない';

const SECRET = crypto.randomBytes(32).toString('base64url');
const HOST = 'a'.repeat(26);
const T0 = 1_800_000_000_000;

async function until(ok, what, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const got = await ok();
    if (got) return got;
  }
  throw new Error(`timeout: ${what}`);
}

/** 会話とスレッドの表と、それを読む置き場。show・hide は、契約の行をこの PC の表の形に直して書く */
function openTables() {
  const sessions = new Map(), threads = new Map();
  const runningIds = new Set(), waitingIds = new Set(), bgWaiting = new Map();
  const place = createHostPlace({
    hostId: () => HOST,
    sessions: async () => structuredClone([...sessions.values()]),
    threads: async ids => {
      const byChannel = Map.groupBy(structuredClone([...threads.values()]), th => th.channelId);
      return new Map([...byChannel].filter(([id]) => !ids || ids.has(id)));
    },
    activity: () => ({ runningIds, waitingIds, bgWaiting }),
    readChat: async (id, at) => { sessions.get(id).readAt = at; place.touch(); },
    readThread: async (channelId, id, at) => { threads.get(id).readAt = at; place.touchThreads(channelId); },
    mask: title => title.replaceAll('secret-value', '***'),
    onError: error => { throw error; },
  });
  function show(rows) {
    for (const row of rows) {
      const cwd = row.folder && `D:\\work\\${row.folder}`;
      if (row.kind === 'chat') {
        sessions.set(row.id, {
          id: row.id, backend: row.agent, title: row.title, status: row.status, createdAt: row.createdAt, lastModified: row.activityAt, completedAt: row.newsAt,
          ...(row.worktree ? { cwd: `${cwd}.pleiad\\x1`, worktree: { origin: cwd } } : { cwd }),
          interrupted: row.state === 'failed', readAt: Math.max(row.readAt, sessions.get(row.id)?.readAt ?? 0),
        });
        runningIds[row.state === 'working' ? 'add' : 'delete'](row.id);
        waitingIds[row.state === 'waiting' ? 'add' : 'delete'](row.id);
      } else {
        threads.set(row.id, {
          channelId: row.channelId, threadId: row.id, title: row.title, status: row.status, createdAt: row.createdAt, activityAt: row.activityAt,
          newsAt: row.newsAt, count: row.replyCount, botIds: row.botIds, mentionAt: row.mentionAt, readAt: row.readAt, cwd,
          state: row.state === 'working' ? 'working' : 'idle', failed: row.state === 'failed', calling: row.state === 'calling',
        });
      }
    }
    place.touchThreads();
  }
  function hide(ids) {
    for (const id of ids) { sessions.delete(id); threads.delete(id); }
    place.touchThreads();
  }
  return { place, sessions, threads, runningIds, waitingIds, bgWaiting, show, hide };
}

async function openPlace() {
  const { place, show, hide } = openTables();
  return {
    place, scopes: [{ workspaceId: null, ownerUid: OWNER, hostId: HOST }], viewer: { uid: OWNER }, outside: { viewer: { uid: 'someone-else' } },
    show: async rows => show(rows), hide: async ids => hide(ids), async close() {},
  };
}

async function checkRows(t) {
  const { place, sessions, threads, runningIds, waitingIds, bgWaiting, show } = openTables();
  show([sampleRow('plain'), sampleRow('masked', { title: 'key secret-value' }), sampleRow('behind'), sampleRow('failed', { state: 'failed' }),
    sampleRow('child'), sampleRow('orphan'), sampleRow('handed'), sampleRow('draft'), sampleRow('botchat', { activityAt: T0 + 9 }), sampleRow('botold', { folder: 'old' })]);
  sessions.get('plain').title = '長'.repeat(500);
  sessions.get('child').delegation = { parentSessionId: 'plain' };
  sessions.get('orphan').delegation = { parentSessionId: 'gone' };
  sessions.get('handed').delegation = { parentSessionId: 'plain', remote: { name: 'laptop' } };
  sessions.get('draft').unsent = true;
  Object.assign(sessions.get('botchat'), { bot: { botId: 'b1' }, cwd: '/srv/tree.pleiad/x1', worktree: { origin: '/srv/tree' } });
  sessions.get('botold').bot = { botId: 'b2' };
  bgWaiting.set('behind', 1);
  const thread = id => sampleRow(id, { kind: 'thread', channelId: 'c1', folder: 'first' });
  show([thread('joined'), thread('calling'), thread('alone')]);
  threads.get('joined').sessions = { b1: 'botchat', b2: 'botold' };
  threads.get('calling').calling = true;

  const read = async () => new Map((await place.list({ uid: OWNER }, { cursor: null, limit: 100 })).rows.map(r => [r.id, r]));
  let rows = await read();
  t.ok('依頼元が一覧にある子・まだ送っていない会話・bot の会話は、行にならない', [...rows.keys()].sort().join() === 'alone,behind,calling,failed,handed,joined,masked,orphan,plain');
  t.ok('題は上限で切り、秘密の値を伏せる', rows.get('plain').title.length === 200 && rows.get('masked').title === 'key ***');
  t.ok('裏の作業を待つ会話は動作中、中断した会話は失敗、通話中のスレッドは通話中', rows.get('behind').state === 'working' && rows.get('failed').state === 'failed' && rows.get('calling').state === 'calling');
  t.ok('スレッドのフォルダーは最後に動いた会話の物、無ければ最初の作業場所', rows.get('joined').folder === 'tree' && rows.get('joined').worktree && rows.get('alone').folder === 'first');
  runningIds.add('botold');
  place.touch();
  rows = await read();
  t.ok('スレッドの会話が動いていれば動作中で、フォルダーはその会話の物', rows.get('joined').state === 'working' && rows.get('joined').folder === 'old');
  waitingIds.add('botchat');
  place.touch();
  t.ok('人を待つ会話が 1 つでもあれば、返事待ち', (await read()).get('joined').state === 'waiting');
}

async function checkSender(t, dir) {
  const { place, sessions, threads, show, hide } = openTables();
  const rows = await openRows({ dataDir: dir });
  const start = async options => {
    const relay = createRelay({ enrollSecret: SECRET, logger: () => {}, ...options });
    return { relay, base: `http://127.0.0.1:${(await relay.listen(0, '127.0.0.1')).port}` };
  };
  const stores = await start({ rows }), plain = await start({});
  const calls = [], logs = [];
  let target = stores.base, busy = 0, overlapped = false, fail = null;
  const sender = createRowSender({ place, log: line => logs.push(line), post: async (route, body, signal) => {
    calls.push({ route, body });
    overlapped ||= busy > 0;
    busy++;
    try {
      if (fail) throw fail;
      const res = await fetch(target + ROWS_PATH + route, { method: 'POST', signal, body: JSON.stringify(body),
        headers: { authorization: `Bearer ${SECRET}`, 'x-pleiad-host': HOST, 'content-type': 'application/json' } });
      if (!res.ok) throw Object.assign(new Error('秘密の題'), { status: res.status });
      return await res.json();
    } finally { busy--; }
  } });
  const viewer = { uid: RELAY_OWNER, hostIds: [HOST] };
  const stored = async () => (await rows.store.list(viewer, { cursor: null, limit: 5000 })).rows;
  const mine = async () => (await place.list({ uid: OWNER }, { cursor: null, limit: 5000 })).rows;
  const text = list => JSON.stringify(list.map(r => JSON.stringify(Object.entries(r).sort())).sort());
  const synced = what => until(async () => text(await stored()) === text(await mine()), what);
  const routes = from => calls.slice(from).map(c => c.route).join();
  const ids = call => call.body.rows.map(r => r.id).sort().join();

  try {
    show([...Array.from({ length: 700 }, (_, n) => sampleRow(`s${n}`, { activityAt: T0 + n })), sampleRow('th', { kind: 'thread', channelId: 'c1', botIds: ['b1'], replyCount: 2 })]);
    sender.connect('1');
    await synced('最初の照合');
    t.ok('つながると、照合してから足りない行を上限ごとに分けて送る', routes(0) === 'check,put,put' && (await stored()).length === 701);

    let from = calls.length;
    sessions.get('s1').title = '変えた題';
    threads.get('th').count = 3;
    hide(['s2']);
    await synced('変化');
    t.ok('その後は、変わった行と消えた行だけを送る', routes(from) === 'put,remove' && ids(calls[from]) === 's1,th' && calls[from + 1].body.ids.join() === 's2');
    from = calls.length;
    sender.connect('1');
    place.touch();
    await sleep(500);
    t.ok('何も変わらなければ、送らない', calls.length === from);

    sender.connect(null);
    await rows.store.read(viewer, [{ hostId: HOST, id: 's3', readAt: T0 + 100 }]);
    hide(['s4']);
    sessions.get('s5').title = '切れている間の題';
    place.touch();
    await sleep(500);
    t.ok('切れている間は送らない', calls.length === from);
    sender.connect('2');
    await synced('つなぎ直し');
    t.ok('つなぎ直すと、切れている間の変化だけを送る', routes(from).startsWith('check,put') && ids(calls[from + 1]) === 's5');
    t.ok('止まっている間に端末で付いた既読を、自分の既読に取り込む', sessions.get('s3').readAt === T0 + 100);

    from = calls.length;
    fail = Object.assign(new TypeError('秘密の題'), { cause: { code: 'ECONNRESET' } });
    sessions.get('s6').title = '失敗の後の題';
    place.touch();
    await until(() => calls.length > from, '失敗');
    fail = null;
    await synced('失敗の後');
    t.ok('一時の失敗の後は、照合からやり直して追い付く', routes(from).startsWith('put,check,put'), routes(from));

    from = calls.length;
    target = plain.base;
    sender.connect('3');
    await until(() => calls.length > from, '保存先の無い中継');
    place.touch();
    await sleep(2500);
    t.ok('保存先の無い中継には、次につながるまで送り直さない', routes(from) === 'check', routes(from));
    t.ok('要求は 1 本ずつ送る', !overlapped);
    t.ok('ログに残るのは失敗の種類だけで、題も例外の文も出ない', logs.join() === 'rows: ECONNRESET', logs.join());

    from = calls.length;
    fail = Object.assign(new Error('秘密の題'), { status: 401 });
    sender.connect('4');
    await until(() => calls.length > from, '資格の断り');
    place.touch();
    await sleep(2500);
    t.ok('資格が合わない（401）と、次につながるまで送り直さない', calls.length === from + 1 && logs.join() === 'rows: ECONNRESET,rows: 401', JSON.stringify([routes(from), logs]));
  } finally {
    sender.connect(null);
    await stores.relay.close();
    await plain.relay.close();
  }
}

/** 本物のサーバーで、会話とスレッドが中継の置き場に出るまで */
async function checkServer(t, dir) {
  const rows = await openRows({ dataDir: path.join(dir, 'relay') });
  const zeroChecks = [];
  const realCheck = rows.store.check.bind(rows.store);
  rows.store.check = async (scope, entries) => { if (!entries.length) zeroChecks.push(Date.now()); return realCheck(scope, entries); };
  const relay = createRelay({ enrollSecret: SECRET, logger: () => {}, rows });
  const relayUrl = `http://127.0.0.1:${(await relay.listen(0, '127.0.0.1')).port}`;
  let hostId;
  const stored = async () => (await rows.store.list({ uid: RELAY_OWNER, hostIds: [hostId] }, { cursor: null, limit: 100 })).rows;
  const dataDir = path.join(dir, 'data');
  let server, host;
  const start = async () => {
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir, timeoutMs: 30_000 });
    host = await open({ port: server.port, token: server.token });
  };
  const stop = async () => { host?.close(); await server?.stop(); host = server = null; };
  const connected = () => until(async () => (await host.cmd('remoteStatus')).links.own.state === 'connected', '中継への接続');
  const invoke = (op, args) => host.cmd('invoke', { op, args });
  try {
    await start();
    await host.cmd('setRemoteSettings', { relayUrl, enrollSecret: SECRET, enabled: true, hostName: 'rows-host' });
    await connected();
    await until(async () => (await host.cmd('remoteStatus')).rowsNotice?.destinations?.includes('relay'), '中継の案内の対象');
    const probesBefore = zeroChecks.length;
    t.ok('保存先のある中継は、案内の対象になる前に 0 件の check で確かめる', probesBefore === 1, String(probesBefore));
    ({ hostId } = await host.cmd('remoteStatus'));
    // 保存先が自分のサーバーになるのは、保管してあるログインを読み終えた後。その前に作った物はこの PC に入り、移すかを聞かれる
    await until(async () => (await invoke('place.status', {})).current.kind === 'server', '保存先が自分のサーバーになる');
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'dev' });
    const root = await invoke('channels.post', { channelId: channel.id, text: '@Owl echo:終わり' });
    await until(async () => (await invoke('channels.read', { channelId: channel.id, threadId: root.id })).posts.some(p => p.turn?.botId === owl.id && p.state === 'done'), 'bot の返事');
    const { sessionId } = await host.runTurn({ prompt: 'echo:普通の会話', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    await sleep(1000);
    t.ok('案内を出していない行き先には、つながっていても何も送らない', !(await stored()).length);
    await stop();

    const prefs = path.join(dataDir, 'prefs.json');
    fs.writeFileSync(prefs, JSON.stringify({ ...JSON.parse(fs.readFileSync(prefs, 'utf8')), rowsNoticeShown: ['relay'] }));
    await start();
    await connected();
    await sleep(500);
    t.ok('relay を rowsNoticeShown に書いた後は、つなぎ直しても 0 件の check を送らない', zeroChecks.length === probesBefore, `${zeroChecks.length} !== ${probesBefore}`);
    const sent = await until(async () => { const list = await stored(); return list.length >= 2 && list; }, '行が届く');
    const chat = sent.find(r => r.id === sessionId), thread = sent.find(r => r.id === root.id);
    t.ok('会話とスレッドだけが届き、bot の会話は混ざらない', sent.length === 2 && chat?.kind === 'chat' && thread?.kind === 'thread', sent.map(r => r.kind).join());
    t.ok('会話の行は、フォルダーの末尾の名前と未読を持つ', chat.folder === path.basename(ROOT) && chat.newsAt > 0, JSON.stringify(chat));
    t.ok('スレッドの行は、返信の数と bot を持つ', thread.channelId === channel.id && thread.replyCount === 1 && thread.botIds.join() === owl.id && thread.title.includes('終わり'), JSON.stringify(thread));

    let at = Date.now();
    await invoke('sessions.setTitle', { sessionId, title: '付け直した題' });
    await until(async () => (await stored()).some(r => r.title === '付け直した題'), '題');
    t.ok('題を変えると、2 秒以内に届く', Date.now() - at < 2000, `${Date.now() - at}ms`);

    const mark = host.mark();
    const turn = host.runTurn({ prompt: 'ask', sessionId, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    const permission = await host.waitFor(e => e.type === 'permission', { from: mark, ms: 15_000 });
    at = Date.now();
    await until(async () => (await stored()).find(r => r.id === sessionId).state === 'waiting', '返事待ち');
    t.ok('返事待ちになると、2 秒以内に届く', Date.now() - at < 2000, `${Date.now() - at}ms`);
    await host.cmd('resolvePermission', { id: permission.id, allow: true });
    await turn;
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: '人の返信' });
    t.ok('返事待ちが終わり、スレッドへの返信も届く', await until(async () => {
      const list = await stored();
      return list.find(r => r.id === sessionId).state === null && list.find(r => r.id === root.id).replyCount > thread.replyCount;
    }, '返信'));

    const unread = async () => [
      (await host.cmd('listSessions')).some(s => s.id === sessionId && s.completedAt > (s.readAt ?? 0)) ? 'chat' : '',
      (await invoke('channels.threads', { channelId: channel.id })).threads.find(th => th.threadId === root.id).unread ? 'thread' : '',
    ].join('');
    await until(async () => (await stored()).find(r => r.id === root.id).state === null, 'bot の返事が終わる');
    const readAt = Date.now() + 1000;
    const before = await unread();
    await stop();
    await rows.store.read({ uid: RELAY_OWNER, hostIds: [hostId] }, [sessionId, root.id].map(id => ({ hostId, id, readAt })));
    await start();
    t.ok('止まっている間に端末で読んだ会話とスレッドが、つなぎ直すと既読になる', before === 'chatthread' && await until(async () => await unread() === '', '既読'), before);
  } finally {
    await stop();
    await relay.close();
  }
}


/** 本物のサーバーで、Plus へは案内の前に行を含む通信を出さず、案内の後に送り始める */
async function checkPlusServer(t, dir) {
  const dataDir = path.join(dir, 'plus-data');
  let plusRef = null;
  const verifier = createIdTokenVerifier({ jwksUrl: () => plusRef.jwksUrl, projectId: () => 'test-project' });
  const authz = createPlusRelayAuthz({
    verify: token => verifier.verify(token), keysUrl: () => plusRef.ticketKeysUrl,
    isBound: async (uid, hostId) => plusRef.state.hosts[hostId]?.uid === uid,
  });
  const officialRelay = createRelay({ enrollSecret: crypto.randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {}, authz, admitPerMinute: 100 });
  const officialUrl = `http://127.0.0.1:${(await officialRelay.listen(0, '127.0.0.1')).port}`;
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake' }, timeoutMs: 30_000, plusOptions: { relayUrl: officialUrl } });
  plusRef = server.plus;
  const host = await open({ port: server.port, token: server.token });
  const rowCalls = [];
  const readBody = async req => { const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString('utf8'); };
  const answer = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  for (const name of ['check', 'put', 'remove']) {
    server.plus.route('POST', `/v1/rows/${name}`, async (req, res) => {
      const body = JSON.parse(await readBody(req) || '{}');
      rowCalls.push({ name, body, host: req.headers['x-pleiad-host'] ?? null });
      if (name === 'check') return answer(res, { need: (body.rows ?? []).map(r => r.id), reads: [] });
      if (name === 'put') return answer(res, { skipped: [] });
      return answer(res, {});
    });
  }
  try {
    await host.cmd('setRemoteSettings', { enabled: true, hostName: 'rows-plus', plusConnect: true });
    await until(async () => (await host.cmd('remoteStatus')).links.plus.state === 'connected', 'Plus への接続');
    await until(async () => (await host.cmd('remoteStatus')).rowsNotice?.destinations?.includes(PLUS_ACCOUNT.uid), 'Plus の案内の対象');
    const { sessionId } = await host.runTurn({ prompt: 'echo:Plus の会話', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    await sleep(1000);
    t.ok('Plus には、案内を出していない間は行を含む通信を 1 回も送らない', rowCalls.length === 0, JSON.stringify(rowCalls));
    await host.cmd('invoke', { op: 'settings.set', args: { key: 'rowsNoticeShown', value: [PLUS_ACCOUNT.uid] } });
    await until(() => rowCalls.some(c => c.name === 'put' && (c.body.rows ?? []).some(r => r.id === sessionId)), 'Plus に行が届く');
    t.ok('Plus には案内を書いた後、照合してから行を送り始める', rowCalls[0]?.name === 'check' && rowCalls.some(c => c.name === 'put'), JSON.stringify(rowCalls.map(c => c.name)));
    const sent = rowCalls.length;
    await host.cmd('invoke', { op: 'place.startHere', args: {} });
    await host.runTurn({ prompt: 'echo:PCだけ', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    await sleep(1200);
    const after = rowCalls.slice(sent);
    t.ok('PC に替えると、本人のホストの古い写しだけを空の照合で外す', after.length === 1 &&
      after[0].name === 'check' && after[0].body.rows.length === 0 && after[0].host === rowCalls[0].host, JSON.stringify(after.map(c => c.name)));
    t.ok('Plus の行の要求にはホストの印が付く', rowCalls.every(c => typeof c.host === 'string' && c.host.length === 26), JSON.stringify(rowCalls.map(c => c.host)));
  } finally {
    host.close();
    await server.stop();
    await officialRelay.close();
  }
}

/**
 * クラウドのホストとして立てる。個人のクラウドは案内の後に起動時の資格で送り、止めた後も置き場に題と状態が残る。
 * 組織のクラウドは、置き場が NO_TEAM で断り、行を 1 件も送らない。置き場は偽の Plus の後ろの本物の SQLite
 */
async function checkCloudServer(t, dir, kind) {
  const dataDir = path.join(dir, `cloud-${kind}-data`);
  const tenantId = crypto.randomUUID(), cloudHostId = crypto.randomUUID(), token = 'r'.repeat(43);
  let plusRef = null;
  const verifier = createIdTokenVerifier({ jwksUrl: () => plusRef.jwksUrl, projectId: () => 'test-project' });
  const authz = createPlusRelayAuthz({
    verify: idToken => verifier.verify(idToken), keysUrl: () => plusRef.ticketKeysUrl,
    isBound: async (uid, hostId) => plusRef.state.hosts[hostId]?.uid === uid,
  });
  const officialRelay = createRelay({ enrollSecret: crypto.randomBytes(32).toString('base64url'), trustProxy: false, logger: () => {}, authz, admitPerMinute: 100 });
  const officialUrl = `http://127.0.0.1:${(await officialRelay.listen(0, '127.0.0.1')).port}`;
  // 起動の確かめは、案内の記録がある状態で、会話の一覧の読み終わりを止めて立てる
  const gates = kind === 'startup' ? await createFakeGates(dir) : null;
  if (gates) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'prefs.json'), JSON.stringify({ rowsNoticeShown: [PLUS_ACCOUNT.uid] }));
  }
  const cloudEnv = {
      ...(gates ? { ...gates.env, PLEIAD_FAKE_LIST_GATE: 'rows-list' } : {}),
      PLUS_SERVER_ENTRY: pathToFileURL(path.join(ROOT, 'tests', 'lib', 'cloud-host-main.mjs')).href,
      PLEIAD_BACKENDS: 'pleiad-agent', PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: tenantId, PLEIAD_CLOUD_HOST_ID: cloudHostId,
      PLEIAD_CLOUD_GENERATION: '1', PLEIAD_CLOUD_RUNTIME_TOKEN: token, PLEIAD_CLOUD_UID: PLUS_ACCOUNT.uid,
  };
  const cloudRow = { uid: PLUS_ACCOUNT.uid, cloudHostId, generation: 1, ...(kind === 'organization' && { workspaceKind: 'org' }) };
  const server = await startPlusHost({ dataDir, timeoutMs: 30_000, plusOptions: { relayUrl: officialUrl }, env: cloudEnv,
    prepare: plus => { plus.state.cloudHosts[tenantId] = cloudRow; } });
  plusRef = server.plus;
  // 持ち主の Plus にある個人の物。個人のクラウドはこれを開き、組織のクラウドは読まない
  if (kind !== 'startup') await server.plusPlace.put(PLUS_ACCOUNT.uid, [
    { kind: 'bot', id: 'b_plusbot', base: 0, data: { ...SAMPLES.bot, name: 'PlusOwl', run: { ...SAMPLES.bot.run, backend: 'pleiad-agent' }, pulse: { on: false } } },
    { kind: 'channel', id: 'c_plusroom', base: 0, data: { ...SAMPLES.channel, name: 'Plus の部屋', members: ['b_plusbot'] } },
    { kind: 'routine', id: 'r_otherpc0', base: 0, data: { ...SAMPLES.routine, name: 'PC の朝', prompt: 'x', botId: 'b_plusbot', channelId: 'c_plusroom', hostId: 'a'.repeat(26), trigger: { kind: 'daily', at: '07:00', weekdaysOnly: false } } },
  ]);
  const host = await open({ port: server.port, token: server.token });
  const { store, items } = await openRows({ dataDir: path.join(dir, `cloud-${kind}-rows`) });
  const calls = [];
  const refuse = kind === 'organization' ? [] : [503];   // 最初の確かめだけ一時的に失敗させる
  for (const name of ['check', 'put', 'remove']) {
    server.plus.route('POST', `/v1/rows/${name}`, async (req, res) => {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      calls.push({ name, body, headers: req.headers, at: Date.now() });
      const send = (status, out) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); };
      if (kind === 'organization') return send(403, { error: 'NO_TEAM' });
      if (refuse.length) return send(refuse.shift(), { error: 'FAILED' });
      const scope = { workspaceId: null, ownerUid: RELAY_OWNER, hostId: HOST };
      send(200, await store[name](scope, body.rows ?? body.ids) ?? {});
    });
  }
  const destinations = async () => (await host.cmd('remoteStatus')).rowsNotice?.destinations ?? [];
  const write = () => host.cmd('invoke', { op: 'settings.set', args: { key: 'rowsNoticeShown', value: [PLUS_ACCOUNT.uid] } });
  const sentRows = () => calls.flatMap(c => c.body.rows ?? []);
  try {
    await host.cmd('authLogin', { backend: 'pleiad-agent' });
    const { sessionId } = await host.runTurn({ prompt: 'echo:クラウドの会話', sessionId: null, cwd: ROOT, backend: 'pleiad-agent', mode: 'default' }, { ms: 20_000 });
    await host.cmd('setRemoteSettings', { enabled: true, hostName: `rows-cloud-${kind}`, plusConnect: true });
    await until(async () => (await host.cmd('remoteStatus')).links.plus.state === 'connected', 'クラウドの Plus への接続');
    await until(() => calls.length > 0, '個人かどうかの確かめ');
    if (kind === 'startup') {
      await until(() => calls.length >= 2, '一覧の読み込み中に 503 から回復');
      await sleep(1500);
      t.ok('会話の一覧を読み終える前は、照合も行も送らない', calls.every(c => c.name === 'put') && sentRows().length === 0, JSON.stringify(calls.map(c => [c.name, c.body.rows?.length])));
      await gates.open('rows-list');
      await until(() => calls.some(c => c.name === 'check'), '読み終えた後の照合');
      t.ok('読み終えた後の最初の照合に、今ある会話が入る', calls.find(c => c.name === 'check').body.rows.some(r => r.id === sessionId), JSON.stringify(calls.find(c => c.name === 'check').body.rows));
      return;
    }
    if (kind === 'organization') {
      await write();
      await sleep(2500);
      t.ok('組織のクラウドは、案内の対象にせず、記録を書いても行を 1 件も送らない（0 件の確かめだけ）',
        calls.length === 1 && (await destinations()).length === 0 && sentRows().length === 0 && calls.every(c => c.name === 'put'), JSON.stringify(calls.map(c => [c.name, c.body.rows?.length])));
      const orgBots = await host.cmd('invoke', { op: 'bots.list', args: {} });
      const orgChannels = await host.cmd('invoke', { op: 'channels.list', args: {} });
      t.ok('組織のクラウドは、持ち主の Plus の個人の物を読まない', !orgBots.bots.some(({ id }) => id === 'b_plusbot') && !orgChannels.channels.some(({ id }) => id === 'c_plusroom'),
        JSON.stringify({ bots: orgBots.bots.map(({ id }) => id), channels: orgChannels.channels.map(({ id }) => id) }));
      return;
    }
    await until(async () => (await destinations()).includes(PLUS_ACCOUNT.uid), 'クラウドの案内の対象');
    const personalBots = await until(async () => {
      const listed = await host.cmd('invoke', { op: 'bots.list', args: {} });
      return listed.bots.some(({ id }) => id === 'b_plusbot') ? listed : null;
    }, '個人のクラウドで Plus の bot が読める');
    const personalChannels = await host.cmd('invoke', { op: 'channels.list', args: {} });
    t.ok('個人のクラウドは、持ち主の Plus の個人の置き場の bot とチャンネルを読める', personalChannels.channels.some(({ id }) => id === 'c_plusroom'),
      JSON.stringify({ bots: personalBots.bots.map(({ id }) => id), channels: personalChannels.channels.map(({ id }) => id) }));
    t.ok('一時的な失敗の直後は再試行まで間隔を空ける', calls[1]?.at - calls[0].at >= 1500);
    t.ok('個人のクラウドは、503 の後に設定変更なしで確かめ直して案内の対象にし、案内の記録の前は 0 件の確かめだけを送る',
      calls.length >= 2 && sentRows().length === 0 && calls.every(c => c.name === 'put'), JSON.stringify(calls.map(c => [c.name, c.body.rows?.length])));
    await write();
    await until(() => sentRows().some(r => r.id === sessionId), 'クラウドの行が届く');
    t.ok('クラウドの要求は、起動時の資格と身元で呼ぶ', calls.every(c => c.headers.authorization === `Bearer ${token}`
      && c.headers['x-pleiad-cloud-host'] === `${tenantId}.${cloudHostId}.1` && !c.headers['x-pleiad-host']), JSON.stringify(calls.at(-1).headers));
    await host.cmd('invoke', { op: 'sessions.setTitle', args: { sessionId, title: '止める前の題' } });
    await until(() => sentRows().some(r => r.title === '止める前の題'), '題');
    await host.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });   // 画面の「bot を使う」と同じ
    const root = await host.cmd('invoke', { op: 'channels.post', args: { channelId: 'c_plusroom', text: '@PlusOwl echo:クラウドで返事' } });
    const reply = await until(async () => (await host.cmd('invoke', { op: 'channels.read', args: { channelId: 'c_plusroom', threadId: root.id } }))
      .posts.find(p => p.turn?.botId === 'b_plusbot' && p.state === 'done'), '個人のクラウドで bot の返事', 30_000);
    await until(() => sentRows().some(r => r.id === root.id && r.kind === 'thread' && r.channelId === 'c_plusroom' && r.replyCount > 0), 'クラウドのスレッドの行が届く');
    t.ok('個人のクラウドで Plus のチャンネルのスレッドを始められ、Plus の bot が返事をして、行が届く', reply.text.includes('クラウドで返事'), reply.text);
    const made = await host.cmd('invoke', { op: 'routines.create', args: { name: 'クラウドの朝', botId: 'b_plusbot', channelId: 'c_plusroom', prompt: 'x', trigger: { kind: 'daily', at: '07:00', weekdaysOnly: false } } });
    const { hostId: cloudOwn } = await host.cmd('hostCapabilities');
    const listed = (await host.cmd('invoke', { op: 'routines.list', args: {} })).routines;
    const otherPc = listed.find(r => r.id === 'r_otherpc0');
    t.ok('個人のクラウドは、ほかのホストのルーティンを動かさず、クラウドで作った物はこのホストの id になる',
      otherPc?.runsHere === false && made.runsHere === true && made.hostId === cloudOwn, JSON.stringify({ other: otherPc?.runsHere, made: [made.runsHere, made.hostId], cloudOwn }));
    host.close();
    await server.stop();
    const kept = (await store.list({ uid: RELAY_OWNER, hostIds: [HOST] }, { cursor: null, limit: 50 })).rows;
    t.ok('クラウドを止めた後も、置き場に題と状態の行が残る', kept.some(r => r.id === sessionId && r.title === '止める前の題' && r.state === null), JSON.stringify(kept.map(r => [r.title, r.state])));
    const reader = createStoppedReader({ dataDir, scratchDir: dir });
    try {
      const who = { uid: PLUS_ACCOUNT.uid, owner: true, hostOwnerUid: PLUS_ACCOUNT.uid };
      const lists = await reader.handle({ ...who, kind: 'lists' });
      const thread = await reader.handle({ ...who, op: 'channels.read', args: { channelId: 'c_plusroom', threadId: root.id } });
      t.ok('正本が Plus に移ったクラウドは、止まっていても Plus の bot・チャンネル・スレッドと会話が読める',
        lists.bots.some(b => b.id === 'b_plusbot') && lists.channels.some(c => c.id === 'c_plusroom') && lists.sessions.some(r => r.id === sessionId)
          && JSON.stringify(thread).includes('クラウドで返事'), JSON.stringify({ lists, thread }).slice(0, 600));
    } finally { await reader.close(); }
    // 2 回目の起動。行の口が無く個人かを確かめられなくても、台帳の覚えで Plus の置き場を開く
    const again = await startPlusHost({ dataDir, timeoutMs: 30_000, signedIn: false, env: cloudEnv,
      prepare: plus => { plus.state.cloudHosts[tenantId] = cloudRow; } });
    try {
      const client = await open({ port: again.port, token: again.token });
      try {
        const listed = await until(async () => {
          const got = await client.cmd('invoke', { op: 'bots.list', args: {} });
          return got.bots.some(({ id }) => id === 'b_plusbot') ? got : null;
        }, '2 回目の起動で Plus の bot が読める');
        await client.cmd('invoke', { op: 'channels.post', args: { channelId: 'c_plusroom', threadId: root.id, text: '2 回目の書き込み' } });
        t.ok('前の起動で移したクラウドは、個人かの確かめを待たずに Plus の置き場を開いて書ける', listed.bots.length > 0);
      } finally { client.close(); }
    } finally { await again.stop(); }
    // 3 回目の起動。資格が外れた後は、置き場も合図も 401（行の口の 401 は checkSender）
    const revoked = await startPlusHost({ dataDir, timeoutMs: 30_000, signedIn: false, env: cloudEnv,
      prepare: plus => { plus.state.cloudHosts[tenantId] = { ...cloudRow, revoked: true }; } });
    try {
      const paths = ['/v1/items/', '/v1/rows/events'];
      const count = prefix => revoked.plus.state.calls.filter(call => call.path.startsWith(prefix)).length;
      await until(() => paths.every(prefix => count(prefix) > 0), '外れた資格の要求が置き場と合図の口に届く', 30_000);
      await sleep(2000);   // 起動の時に続けて読む分が済むまで
      const before = paths.map(count);
      await sleep(4000);
      const sent = paths.map((prefix, n) => count(prefix) - before[n]);
      const client = await open({ port: revoked.port, token: revoked.token });
      try { await client.cmd('invoke', { op: 'bots.list', args: {} }); } finally { client.close(); }
      // 試し直しは 1 秒から倍々。間をあけずに送れば、4 秒で何百件にもなる
      t.ok('クラウドの資格が外れて 401 が返っても、サーバーは落ちず、間をあけずに送り続けない',
        sent[0] <= 10 && sent[1] <= 3 && !revoked.tail(200).includes('[unhandledRejection]'), JSON.stringify({ sent, log: revoked.tail(8) }));
    } finally { await revoked.stop(); }
  } finally {
    host.close();
    await server.stop().catch(() => {});
    await officialRelay.close();
    await store.close();
    items.close();
  }
}

/** 照合の前に 2 ページを読む件数で、読む間に最後の行が先頭へ動く */
async function checkMovedWhileReading(t, dir) {
  const { place, sessions, show } = openTables();
  const { store, items } = await openRows({ dataDir: dir });
  const scope = { workspaceId: null, ownerUid: RELAY_OWNER, hostId: HOST }, viewer = { uid: RELAY_OWNER, hostIds: [HOST] };
  const checks = [];
  let move = () => {};
  const sender = createRowSender({
    place: { ...place, async list(who, query) {
      const page = await place.list(who, query);
      if (page.next) move();
      return page;
    } },
    log() {},
    async post(route, body) {
      const reply = await store[route](scope, body.rows ?? body.ids);
      if (route === 'check') checks.push(body.rows.length);
      return reply ?? {};
    },
  });
  try {
    show(Array.from({ length: 5001 }, (_, n) => sampleRow(`s${n}`, { activityAt: T0 + n })));
    const last = async () => (await store.list(viewer, { cursor: [T0 + 1, HOST, 's1'], limit: 1 })).rows[0];
    sender.connect('1');
    await until(async () => (await last())?.id === 's0', '5,001 行が届く');
    sender.connect(null);
    await store.read(viewer, [{ hostId: HOST, id: 's0', readAt: T0 + 100 }]);
    move = () => { sessions.get('s0').lastModified = T0 + 9000; place.touch(); };
    sender.connect('2');
    const moved = await until(async () => (await store.list(viewer, { cursor: null, limit: 1 })).rows.find(row => row.id === 's0'), '動いた行が届く');
    t.ok('全件を読む間に最後の行が動いても、照合に載り、止まっている間の既読が残る',
      checks[1] === 5001 && moved.readAt === T0 + 100 && sessions.get('s0').readAt === T0 + 100, JSON.stringify({ checks, readAt: moved.readAt }));
  } finally {
    sender.connect(null);
    await store.close();
    items.close();
  }
}

export default async function (t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-host-rows-')));
  try {
    await checkReading(t, openPlace);
    await checkRows(t);
    await checkSender(t, path.join(dir, 'sender'));
    await checkMovedWhileReading(t, path.join(dir, 'moved'));
    await checkServer(t, dir);
    await checkPlusServer(t, dir);
    await checkCloudServer(t, dir, 'personal');
    await checkCloudServer(t, dir, 'organization');
    await checkCloudServer(t, dir, 'startup');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
