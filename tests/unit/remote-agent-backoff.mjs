// AI 用の線（agentOpen）の張り直し: ホストが居ない（host-offline）間だけ待ちの上限を 5 分に延ばす
// （core/remote/device-link.mjs の backoff.offlineMaxMs・core/remote/device.mjs の AGENT_LINK_OFFLINE_MAX_MS。
// 張り直しのたびに中継の券を Plus の api へ取り直すので、オフラインのままのホストへ 30 秒ごとに取り直し続けるのを延ばす）。
//   - DeviceLink: offlineMaxMs を渡した線は 4404 が続くと待ちがその上限まで倍々に延びる。渡さない線は maxMs のまま（既定の振る舞い）
//   - host-offline で延びたあと別の理由（1013 = 中継の一時的な失敗）で切れたら、次の待ちは maxMs 側に戻る
//   - 延びた待ちの間も retryNow は今すぐつなぎ直す。つながって stableMs 続けば、次の失敗は minMs からやり直す
//   - agentOpen の線（own・plus の両方の記録）にだけオフライン用の上限が渡り、窓のプロキシと既定値は変わらない
// 前半は接続をすぐ決めたコードで閉じる偽の中継、後半（つながる場面）は本物の中継（relay/server.mjs）とホストをこのプロセスで立てる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { DeviceLink, LINK_BACKOFF } from '../../core/remote/device-link.mjs';
import { generateKeyPair, hostIdFor, Handshake, prologueFor } from '../../core/remote/noise.mjs';
import { Channel } from '../../core/remote/channel.mjs';
import { plainCipher } from '../../core/secret-store.mjs';
import { createTransport } from '../../web/transport.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';

export const name = 'remote-agent-backoff';
export const title = '共有の通信路の張り直し: ホストが不在・一時停止・Plus から外された場合の上限と既定値';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const within = (p, ms, label) => {
  let timer;
  return Promise.race([Promise.resolve(p).finally(() => clearTimeout(timer)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); })]);
};
const until = async (fn, ms, label) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない`); await sleep(30); }
};

/** すぐ決めた close code で閉じるだけの偽の中継（来た接続を数える）。code はあとから変えられる。 */
async function startCloseRelay(code) {
  const server = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  const wss = new WebSocketServer({ noServer: true });
  const api = { code };
  let connects = 0;
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, ws => { connects++; ws.on('error', () => {}); ws.close(api.code); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    api, url: `http://127.0.0.1:${server.address().port}`, connects: () => connects,
    close() { for (const ws of wss.clients) ws.terminate(); wss.close(); return new Promise(r => server.close(r)); },
  };
}

/** DeviceLink の状態の変化を、次の張り直しまでの待ち（retryAt − since）と一緒に覚える。 */
function watchDelays(link) {
  const rows = [];
  link.on('status', s => rows.push({ state: s.state, delay: s.retryAt ? Date.parse(s.retryAt) - Date.parse(s.since) : null, retryAt: s.retryAt ?? null }));
  return rows;
}

const fakeLinkArgs = relayUrl => ({ creds: { hostId: hostIdFor(generateKeyPair().publicKey), hostPublicKey: generateKeyPair().publicKey, relayUrl, deviceId: 'd1', token: 't' }, keyPair: generateKeyPair() });

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-agent-backoff-')));
  const links = [];
  const closers = [];
  try {
    const keys = generateKeyPair();
    const id = hostIdFor(keys.publicKey);
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise(resolve => server.once('listening', resolve));
    closers.push({ close() { for (const ws of server.clients) ws.terminate(); server.close(); } });
    let admitted = 0;
    const sockets = new Set();
    server.on('connection', (ws, req) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      let transport, channel, hello;
      ws.on('message', data => {
        if (channel) return channel.receive(data);
        if (!transport) {
          const hs = new Handshake({ pattern: 'IK', initiator: false, prologue: prologueFor(id), staticKey: keys });
          hello = JSON.parse(hs.readMessage(data).toString());
          ws.send(hs.writeMessage(Buffer.alloc(0)));
          transport = hs.split();
          return;
        }
        if (JSON.parse(transport.decrypt(data).toString()).type === 'admit' && hello.plus.ticket === 'grant'
          && hello.platform === 'browser' && req.headers.origin === 'https://example.test' && ws.protocol === 'pleiad-browser-v1') admitted += 1;
        ws.send(transport.encrypt(Buffer.from(JSON.stringify({ type: 'approved' }))));
        channel = new Channel({ role: 'host', transport, send: b => ws.send(b), hello: { hostName: 'test' } });
        channel.on('stream', stream => { if (stream.kind === 'ws' && stream.head?.path === '/ws') void stream.accept(); });
        channel.start();
      });
    });
    const deviceLogs = [];
    const scoped = createRemoteDevice({ dir: path.join(scratch, 'scoped'), name: 'desktop', log: line => deviceLogs.push(line) });
    closers.push({ close: () => scoped.closeAll() });
    const tickets = { available: true };
    const scope = { tenantId: 'workspace', hostPublicKey: keys.publicKey.toString('base64url'),
      relayUrl: 'ws://127.0.0.1:' + server.address().port,
      ticket: async () => {
        if (!tickets.available) throw Object.assign(new Error('workspace ticket failed'), { status: 503, code: 'unavailable' });
        return { origin: 'https://example.test', relay: 'ticket', admission: 'grant' };
      } };
    const proxy = await scoped.open(id, scope);
    await until(() => proxy.link.state === 'connected', 5000, 'ワークスペースの券で接続');
    t.ok('未登録のホストにはワークスペースの券で接続し、常設の登録を増やさない', admitted === 1 && !(await scoped.store.hosts()).length);

    // ---- 本物の DeviceLink: ホストが 1001 で閉じ、券が 503 になって線が止まったあと、開き直しでつなぎ直す
    tickets.available = false;
    for (const ws of [...sockets]) ws.close(1001, 'host closed');
    await until(() => proxy.link.state === 'paused' && !proxy.link.running, 5000, '券の 503 で線が止まる');
    t.ok('ホストが閉じたあとの券の 503 は paused で線を止める（裏では張り直し続けない）', admitted === 1);
    const pausedLog = deviceLogs.find(line => line.includes(`host=${id}`) && line.includes('state=paused'));
    t.ok('ワークスペースの線が止まった理由を、秘密を出さずに記録へ残す',
      Boolean(pausedLog?.includes('via=workspace') && pausedLog.includes('diagnostic=ticket-failed') && !pausedLog.includes('workspace ticket failed')),
      JSON.stringify(deviceLogs));
    tickets.available = true;
    await scoped.open(id, scope);
    await until(() => proxy.link.state === 'connected', 5000, '開き直しでワークスペースの線がつながる');
    t.ok('止まったワークスペースの線は、開き直しでつなぎ直す', admitted === 2, JSON.stringify({ admitted, state: proxy.link.state, running: proxy.link.running }));

    // ---- 本物の desktop-host-transport: 開き直しで線が connecting に戻れば、offline を挟まずプロキシの /ws が待つ
    tickets.available = false;
    for (const ws of [...sockets]) ws.close(1001, 'host closed');
    await until(() => proxy.link.state === 'paused' && !proxy.link.running, 5000, '2 回目の券の 503 で線が止まる');
    tickets.available = true;
    const openedStates = [];
    const desktopConn = createDesktopHostConnection(id, {
      bridge: {
        async open(hostId) {
          const px = await scoped.open(hostId, scope);
          openedStates.push(px.status.state);
          return { ok: true, url: px.url, status: px.status };
        },
        async http() { throw new Error('unused'); },
      },
      createTransport, message: key => key, protocolVersion: 4, WebSocketCtor: WebSocket,
    });
    await sleep(250);
    t.ok('開き直した線は connecting で返り、desktop-host-transport は offline を通らない',
      openedStates[0] === 'connecting' && desktopConn.state === 'connecting',
      JSON.stringify({ openedStates, state: desktopConn.state, link: proxy.link.state }));
    desktopConn.close();
    await scoped.close(id);
    t.ok('窓を閉じるとワークスペースの接続も終える', !proxy.link.running);

    t.ok('既定値: offlineMaxMs を渡さなければ maxMs と同じ（今の振る舞い）',
      new DeviceLink(fakeLinkArgs('http://127.0.0.1:1')).backoff.offlineMaxMs === LINK_BACKOFF.maxMs && LINK_BACKOFF.offlineMaxMs === undefined);

    // ---- 偽の中継に 4404 で断られ続ける線（offlineMaxMs 付き）
    const closeRelay = await startCloseRelay(4404);
    closers.push(closeRelay);
    const { creds, keyPair } = fakeLinkArgs(closeRelay.url);
    for (const [status, code, state, cap] of [[403, 'host_removed', 'removed', 800], [503, 'unavailable', 'paused', 200]]) {
      const link = new DeviceLink({ creds, keyPair, via: 'plus', retryStates: ['removed', 'paused'],
        backoff: { minMs: 800, maxMs: 200, offlineMaxMs: 200, removedMaxMs: 800 },
        getTicket: async () => { throw Object.assign(new Error(code), { status, code }); } });
      links.push(link);
      const rows = watchDelays(link);
      link.start();
      const planned = await until(() => rows.find(r => r.state === state), 2000, state);
      link.stop();
      t.ok(`${state} の待ちはそれぞれの上限に従う`, planned.delay >= cap * 0.75 - 5 && planned.delay <= cap * 1.25,
        JSON.stringify(planned));
    }

    const wide = new DeviceLink({ creds, keyPair, backoff: { minMs: 50, maxMs: 200, stableMs: 60_000, offlineMaxMs: 800 }, connectTimeoutMs: 2000 });
    links.push(wide);
    const wideRows = watchDelays(wide);
    wide.start();
    const wideDelays = await until(() => {
      const ds = wideRows.filter(r => r.state === 'host-offline').map(r => r.delay);
      return ds.length >= 8 ? ds : null;
    }, 20_000, 'host-offline が続く');
    t.ok('offlineMaxMs を渡した線は、host-offline が続くと待ちが倍々に延びて offlineMaxMs ±25%（800ms → 600〜1000）に張り付く',
      wideDelays[0] <= 70 && wideDelays.slice(-3).every(d => d >= 590 && d <= 1010), JSON.stringify(wideDelays));

    // ---- 同じ偽の中継でも、offlineMaxMs の無い線は maxMs のまま
    const plain = new DeviceLink({ creds, keyPair, backoff: { minMs: 50, maxMs: 200, stableMs: 60_000 }, connectTimeoutMs: 2000 });
    links.push(plain);
    const plainRows = watchDelays(plain);
    plain.start();
    const plainDelays = await until(() => {
      const ds = plainRows.filter(r => r.state === 'host-offline').map(r => r.delay);
      return ds.length >= 8 ? ds : null;
    }, 20_000, 'offlineMaxMs の無い線も host-offline が続く');
    t.ok('offlineMaxMs を渡さない線は、host-offline が続いても待ちは maxMs ±25%（200ms → 150〜250）のまま',
      plainDelays.every(d => d <= 260) && plainDelays.slice(-3).every(d => d >= 140), JSON.stringify(plainDelays));

    // ---- 延びた待ちの間も、retryNow は今すぐつなぎ直す
    const huge = new DeviceLink({ creds, keyPair, backoff: { minMs: 200, maxMs: 200, stableMs: 60_000, offlineMaxMs: 300_000 }, connectTimeoutMs: 2000 });
    links.push(huge);
    const hugeRows = watchDelays(huge);
    huge.start();
    const grown = await until(() => hugeRows.filter(r => r.state === 'host-offline' && r.delay > 4_000).at(-1), 20_000, '待ちが 4 秒を超えて延びる');
    const left = Date.parse(grown.retryAt) - Date.now();
    const seen = closeRelay.connects();
    huge.retryNow();
    await until(() => closeRelay.connects() > seen, 5_000, 'retryNow の張り直し');
    t.ok('延びた待ち（残り 2 秒以上）の間も、retryNow で今すぐつなぎ直せる', left > 2_000, `残り ${left}ms`);

    // ---- host-offline で延びたあと、別の理由（1013 = 中継の一時的な失敗）で切れたら maxMs 側に戻る
    closeRelay.api.code = 1013;
    const mark = wideRows.length;
    const back = await until(() => wideRows.slice(mark).find(r => r.state === 'offline' && r.delay != null), 20_000, '1013 で offline に');
    t.ok('host-offline で延びたあと別の理由（1013）で切れたら、次の待ちは maxMs ±25% の側に戻る', back.delay <= 260, String(back.delay));
    links.splice(0).forEach(l => l.stop());
    await closeRelay.close();

    // ---- agentOpen: own と plus の両方の記録の線にだけオフライン用の上限が渡る。窓のプロキシは変わらない
    const closeRelay2 = await startCloseRelay(4404);
    closers.push(closeRelay2);
    const wiring = createRemoteDevice({ dir: path.join(scratch, 'wiring'), cipher: plainCipher, app: 'test', name: 'w', platform: 'desktop',
      plusAuth: () => ({ getIdToken: async () => 'idtok' }) });
    closers.push({ close: () => wiring.closeAll() });
    const ownRec = { keyPair: generateKeyPair() };
    ownRec.hostId = hostIdFor(ownRec.keyPair.publicKey);
    const plusRec = { keyPair: generateKeyPair() };
    plusRec.hostId = hostIdFor(plusRec.keyPair.publicKey);
    await wiring.store.saveHost({ hostId: ownRec.hostId, hostPublicKey: ownRec.keyPair.publicKey, relayUrl: closeRelay2.url, deviceId: 'd-own', token: 't', keyPair: ownRec.keyPair });
    await wiring.store.saveHost({ hostId: plusRec.hostId, hostPublicKey: plusRec.keyPair.publicKey, relayUrl: closeRelay2.url, deviceId: 'd-plus', token: 't', via: 'plus', uid: 'u', keyPair: plusRec.keyPair });
    await wiring.agentSync();
    const ownLink = wiring.agent(ownRec.hostId)?.link;
    const plusLink = wiring.agent(plusRec.hostId)?.link;
    t.ok('agentOpen の線は own と plus の両方でオフライン用の上限 5 分を持つ（他の上限は既定のまま）',
      ownLink?.backoff.offlineMaxMs === 300_000 && plusLink?.backoff.offlineMaxMs === 300_000 && ownLink.backoff.maxMs === 30_000,
      JSON.stringify([ownLink?.backoff, plusLink?.backoff]));
    const px = await wiring.open(ownRec.hostId);
    t.ok('窓は同じ線を使い、開いている間はホストが居ない間の上限が maxMs（前の窓の線と同じ）',
      px.link === ownLink && px.link.backoff.offlineMaxMs === px.link.backoff.maxMs, JSON.stringify(px.link.backoff));
    let retries = 0;
    const retryNow = ownLink.retryNow.bind(ownLink);
    ownLink.retryNow = (...args) => { retries += 1; return retryNow(...args); };
    const again = await wiring.open(ownRec.hostId);
    t.ok('開いている窓のプロキシを開き直すときは、残っている線の張り直しの待ちを打ち切る',
      again === px && retries === 1, JSON.stringify({ same: again === px, retries }));
    closeRelay2.api.code = 4401;
    ownLink.retryNow();
    await until(() => ownLink.state === 'revoked' && !ownLink.running, 5000, '共有の線が取り消しで止まる');
    const beforeStoppedOpen = retries;
    const stopped = await wiring.open(ownRec.hostId);
    t.ok('共有の線が止まり直した後は、開き直しで重ねて張り直さない',
      stopped === px && retries === beforeStoppedOpen && !ownLink.running, JSON.stringify({ same: stopped === px, retries, beforeStoppedOpen, running: ownLink.running }));
    ownLink.retryNow = retryNow;
    closeRelay2.api.code = 4404;
    ownLink.start();
    await wiring.close(ownRec.hostId);
    t.ok('窓を閉じると、線は止めずに上限を 5 分へ戻す', ownLink.running && ownLink.backoff.offlineMaxMs === 300_000, JSON.stringify(ownLink.backoff));
    await wiring.closeAll();
    await closeRelay2.close();

    // ---- 本物の中継とホスト: 4404 で延び → つながって stableMs → 次の失敗は minMs からやり直す
    const SECRET = crypto.randomBytes(32).toString('base64url');
    const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    const relayPort = (await relay.listen(0, '127.0.0.1')).port;
    const relayUrl = `http://127.0.0.1:${relayPort}`;
    closers.push({ close: () => relay.close() });
    const host = createRemoteHost({ dataDir: path.join(scratch, 'host'), cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: 1 }), token: 'tok', env: {}, backoff: { minMs: 60, maxMs: 300 }, log: () => {} });
    closers.push({ close: async () => { try { host.stop(); } catch {} } });
    const devKey = generateKeyPair();
    const devToken = crypto.randomBytes(32);
    const deviceRecord = {
      id: `d${crypto.randomBytes(12).toString('base64url')}`, name: 'agent laptop', platform: 'desktop', app: 'test',
      publicKey: devKey.publicKey.toString('base64url'), tokenHash: crypto.createHash('sha256').update(devToken).digest('hex'),
      createdAt: new Date().toISOString(), lastSeenAt: null,
    };
    await host.store.addDevice(deviceRecord);
    const identity = await host.store.identity();
    const dev = createRemoteDevice({ dir: path.join(scratch, 'device'), cipher: plainCipher, app: 'test', name: 'agent laptop', platform: 'desktop',
      proxyOptions: { backoff: { minMs: 100, maxMs: 400, stableMs: 400, offlineMaxMs: 2000 }, connectTimeoutMs: 5000 }, log: () => {} });
    closers.push({ close: () => dev.closeAll() });
    await dev.store.saveHost({ hostId: identity.hostId, hostPublicKey: Buffer.from(identity.publicKey, 'base64url'), relayUrl, deviceId: deviceRecord.id, token: devToken.toString('base64url'), keyPair: devKey });
    // ホストが中継へつなぐ前に線を張る: 中継は 4404 を返し、agentOpen の線は offlineMaxMs へ向かって延びる
    await dev.agentSync();
    const agentLink = dev.agent(identity.hostId)?.link;
    const agentRows = watchDelays(agentLink);
    t.ok('試験の backoff は agentOpen の線へそのまま渡る（offlineMaxMs も上書きできる）', agentLink?.backoff.offlineMaxMs === 2000, JSON.stringify(agentLink?.backoff));
    const grownRow = await until(() => agentRows.find(r => r.state === 'host-offline' && r.delay > 500), 20_000, 'host-offline で maxMs（400）を超えて延びる');
    t.ok('agentOpen の線は、本物の中継の 4404 が続くと maxMs（400）を超えて offlineMaxMs まで延びる', grownRow.delay <= 2100, String(grownRow.delay));
    await within(host.start(), 10_000, 'ホストの起動');
    await within(host.setSettings({ relayUrl, enrollSecret: SECRET, enabled: true, hostName: 'desk' }), 10_000, 'ホストの有効化');
    await until(() => agentLink.state === 'connected', 20_000, 'ホストが現れてつながる');
    t.ok('ホストが現れると、延びた待ちを待たずに次の張り直しでつながる', true);
    await sleep(900);   // stableMs（400）を越えてつながり続ける
    const mark2 = agentRows.length;
    await within(relay.close(), 5_000, '中継の停止');
    const down = await until(() => agentRows.slice(mark2).find(r => r.state === 'offline' && r.delay != null), 10_000, '中継が落ちて offline に');
    t.ok('つながって stableMs 続いた後は張り直しの回数が初めに戻る（次の待ちは minMs ±25%）', down.delay >= 60 && down.delay <= 160, String(down.delay));
  } finally {
    for (const l of links.splice(0)) { try { l.stop(); } catch {} }
    for (const c of closers.splice(0)) { try { await c.close(); } catch {} }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
