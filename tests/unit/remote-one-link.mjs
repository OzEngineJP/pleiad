// 端末の線は 1 ホスト 1 本（統合案の段階 2）: 窓の通信（/ws・HTTP）と AI の口（/agent）を同じ DeviceLink のストリームで運ぶ。
//   - 窓を開いても、ホストへの線は 1 本（ホストが数える接続が 1。窓のプロキシと AI の口が同じ DeviceLink を使う）
//   - 流量: 同じ線で窓が大きな転送をしていても（読み手が詰まって窓を返さないストリームがあっても）、/agent の小さな依頼は待たされすぎない
//   - 窓を閉じても線は止まらず、委譲（AI の口）は使えるまま
//   - 「再試行」と窓を開くことは、待っている線を今すぐつなぎ直す（ホストが居ない間の 5 分の上限はそのまま）
//   - 委譲の直前: 線が張り直し中・握手中なら数秒だけ ready を待って送る（送るのは 1 回だけ）。ホストが居ない（host-offline）なら待たずに失敗する
// 本物の中継（relay/server.mjs）・ホスト（connector）・端末（device.mjs）をこのプロセスで立てる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRelay } from '../../relay/server.mjs';
import { createRemoteHost } from '../../core/remote/connector.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { createAgentPort } from '../../core/remote/agent-port.mjs';
import { createRemoteAgentService } from '../../core/remote/agent-service.mjs';
import { createRemoteDelegation, parentPortRemoteAgent } from '../../core/remote-delegation.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { agentT } from '../../core/i18n.mjs';
import { generateKeyPair } from '../../core/remote/noise.mjs';
import { plainCipher } from '../../core/secret-store.mjs';

export const name = 'remote-one-link';
export const title = '端末の線は 1 ホスト 1 本: 窓と AI の口が同じ線・流量・窓を閉じても委譲できる・再試行・委譲の直前の短い待ち';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const within = (p, ms, label) => {
  let timer;
  return Promise.race([Promise.resolve(p).finally(() => clearTimeout(timer)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); })]);
};
const until = async (fn, ms, label) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない`); await sleep(30); }
};
const BIG = 16 * 1024 * 1024;
const REQUESTER = { sessionId: 'one-link-test' };
const taskIdOf = n => `ply-task-0a1b2c3d-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** 何度でも大きな本文（16 MiB）を返すホストの「既存サーバー」の身代わり */
async function startBigServer() {
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': BIG });
    let left = BIG;
    const pump = () => {
      while (left > 0) { left -= chunk.length; if (!res.write(chunk)) return res.once('drain', pump); }
      res.end();
    };
    res.on('close', () => { left = 0; });
    pump();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); } };
}

/** 端末と中継の間に挟む TCP の中継ぎ。api.delayMs の間、新しい接続を中継へ渡さない（張り直しの握手を長引かせる） */
async function startDelayProxy(targetPort) {
  const api = { delayMs: 0 };
  const socks = new Set();
  const server = net.createServer(sock => {
    socks.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => socks.delete(sock));
    setTimeout(() => {
      if (sock.destroyed) return;
      const up = net.connect(targetPort, '127.0.0.1');
      socks.add(up);
      up.on('error', () => sock.destroy());
      up.on('close', () => { socks.delete(up); sock.destroy(); });
      sock.on('close', () => up.destroy());
      sock.pipe(up); up.pipe(sock);
    }, api.delayMs);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { api, url: `http://127.0.0.1:${server.address().port}`, close: () => { for (const s of socks) s.destroy(); return new Promise(r => server.close(r)); } };
}

/**
 * 線のチャネルに大きな GET を n 本開く。release を返さない（読み手が詰まったまま）ものと、返して流し続けるもの。
 * 戻りの stop() で全部捨てる（リセット）
 */
function openTransfers(channel, { stalled, flowing }) {
  const streams = [];
  const got = { stalled: 0, flowing: 0 };
  const open = kind => {
    const s = channel.openHttp({ method: 'GET', path: '/big', headers: {} });
    s.on('data', (chunk, release) => { got[kind] += chunk.length; if (kind === 'flowing') release(); });
    s.on('reset', () => {});
    s.on('end', () => { if (kind === 'flowing' && !stopped) { try { streams.push(open('flowing')); } catch {} } });
    s.end().catch(() => {});
    return s;
  };
  let stopped = false;
  for (let i = 0; i < stalled; i++) streams.push(open('stalled'));
  for (let i = 0; i < flowing; i++) streams.push(open('flowing'));
  return { got, stop() { stopped = true; for (const s of streams) { try { if (!s.destroyed) s.reset(); } catch {} } } };
}

async function timed(fn) { const t0 = Date.now(); try { await fn(); return { ms: Date.now() - t0, ok: true }; } catch (e) { return { ms: Date.now() - t0, ok: false, error: e?.code ?? e?.message }; } }

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-one-link-')));
  const closers = [];
  try {
    const SECRET = crypto.randomBytes(32).toString('base64url');
    const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    const relayUrl = `http://127.0.0.1:${(await relay.listen(0, '127.0.0.1')).port}`;
    closers.push({ close: () => relay.close() });
    const big = await startBigServer();
    closers.push(big);
    const delay = await startDelayProxy(Number(new URL(relayUrl).port));
    closers.push(delay);

    // ---- ホスト: /agent の口（委譲は呼ばれた回数を数えてタスクの形で返す）
    const invoked = [];
    let host = null;
    const port = createAgentPort({
      allowed: deviceId => host.agentAllowed(deviceId),
      hostName: () => 'desk',
      invoke: async call => {
        invoked.push(call.op);
        if (call.op === 'delegate') return { task: { taskId: taskIdOf(invoked.length), status: 'running', title: call.args.title ?? null, updatedAt: Date.now() } };
        return { tasks: [] };
      },
    });
    host = createRemoteHost({ dataDir: path.join(scratch, 'host'), cipher: plainCipher, target: () => ({ host: '127.0.0.1', port: big.port }), token: 'tok', env: {},
      backoff: { minMs: 60, maxMs: 300 }, log: () => {},
      agent: { attach: (s, d) => port.attach(s, d), closeDevice: (id, reason) => port.closeDevice(id, reason), refresh: id => port.refresh(id) } });
    closers.push({ close: async () => { try { await host.stop(); } catch {} } });
    const devKey = generateKeyPair();
    const devToken = crypto.randomBytes(32);
    const deviceRecord = {
      id: `d${crypto.randomBytes(12).toString('base64url')}`, name: 'laptop', platform: 'desktop', app: 'test',
      publicKey: devKey.publicKey.toString('base64url'), tokenHash: crypto.createHash('sha256').update(devToken).digest('hex'),
      createdAt: new Date().toISOString(), lastSeenAt: null,
    };
    await host.store.addDevice(deviceRecord);
    const identity = await host.store.identity();
    const hostId = identity.hostId;
    const enable = () => host.setSettings({ relayUrl, enrollSecret: SECRET, enabled: true, hostName: 'desk' });
    await within(host.start(), 10_000, 'ホストの起動');
    await within(enable(), 10_000, 'ホストの有効化');
    const connections = async () => (await host.status()).devices.find(d => d.id === deviceRecord.id)?.connections ?? 0;

    // ---- 端末（中継へは中継ぎ越しにつなぐ）。張り直しの待ちは長め（6 秒）にして、「再試行」「窓を開く」が待たずにつなぐのを見分ける
    const dev = createRemoteDevice({ dir: path.join(scratch, 'device'), cipher: plainCipher, app: 'test', name: 'laptop', platform: 'desktop',
      proxyOptions: { backoff: { minMs: 6000, maxMs: 6000, stableMs: 500 }, connectTimeoutMs: 5000, agentRequestTimeoutMs: 15_000 }, log: () => {} });
    closers.push({ close: () => dev.closeAll() });
    await dev.store.saveHost({ hostId, hostPublicKey: Buffer.from(identity.publicKey, 'base64url'), relayUrl: delay.url, deviceId: deviceRecord.id, token: devToken.toString('base64url'), keyPair: devKey });
    const updateHost = dev.store.updateHost.bind(dev.store);
    let connectionWrites = 0;
    let connectionWrite;
    dev.store.updateHost = (id, patch, via) => {
      const written = updateHost(id, patch, via);
      if (Object.hasOwn(patch, 'lastConnectedAt')) {
        connectionWrites++;
        connectionWrite = written;
      }
      return written;
    };
    await dev.agentSync();
    const agent = dev.agent(hostId);
    await until(() => agent?.usable, 15_000, 'AI の口が ready');
    await connectionWrite;
    const beforeOpen = (await dev.list()).find(h => h.hostId === hostId);
    t.ok('窓を開く前から一覧は線の接続を示す', beforeOpen.state === 'connected', JSON.stringify(beforeOpen));
    t.ok('窓を開く前に線が最後の接続日時を 1 回記録する',
      connectionWrites === 1 && Number.isFinite(Date.parse(beforeOpen.lastConnectedAt)));

    // ---- 1 ホスト 1 本
    const px = await dev.open(hostId);
    await until(() => px.status.state === 'connected', 15_000, '窓の線がつながる');
    await sleep(300);
    const n = await connections();
    t.ok('同じ線で窓と委譲を使っても最後の接続日時は変わらない',
      connectionWrites === 1 && (await dev.store.host(hostId)).lastConnectedAt === beforeOpen.lastConnectedAt);
    t.ok('窓を開いても、ホストへの線は 1 本（ホストの数える接続が 1。窓と AI の口が同じ DeviceLink）', n === 1 && px.link === agent.link,
      JSON.stringify({ connections: n, sameLink: px.link === agent.link }));

    // ---- 流量: 窓が大きな転送をしている線で、/agent の小さな依頼を測る
    const list = () => agent.request('list', {}, REQUESTER, { timeoutMs: 8000 });
    const idle = await timed(list);
    const flowOn = async (channel, label) => {
      const tr = openTransfers(channel, { stalled: 8, flowing: 2 });
      // 詰まったストリームが窓（ストリーム 1 MiB・チャネル 4 MiB）を使い切るまで待つ
      await until(() => tr.got.stalled >= 4 * 1024 * 1024 || null, 10_000, `${label}: 詰まったストリームが窓を使い切る`).catch(() => {});
      await sleep(300);
      const rows = [];
      for (let i = 0; i < 3; i++) rows.push(await timed(list));
      const got = { ...tr.got };
      tr.stop();
      await sleep(300);
      return { rows, got };
    };
    const onWindow = await flowOn(px.link.channel, '窓の線');
    t.ok('窓の線で大きな転送が詰まっていても、/agent の小さな依頼は 1.5 秒以内に返る（3 回とも）',
      idle.ok && onWindow.rows.every(r => r.ok && r.ms < 1500), JSON.stringify({ idle, ...onWindow }));
    const onAgent = await flowOn(agent.link.channel, 'AI の口の線');
    t.ok('/agent を運ぶ線そのもので大きな転送が詰まっていても、/agent の小さな依頼は 1.5 秒以内に返る（3 回とも）',
      onAgent.rows.every(r => r.ok && r.ms < 1500), JSON.stringify(onAgent));
    t.ok('流量の試験の後も線は 1 本のまま', (await connections()) === 1 && agent.usable);

    // ---- 窓を閉じても線は止まらず、委譲できる
    await dev.close(hostId);
    await sleep(300);
    const afterClose = await timed(list);
    t.ok('窓を閉じた後も一覧は接続を示す', (await dev.list()).find(h => h.hostId === hostId)?.state === 'connected');
    t.ok('窓を閉じても線は止まらず（接続 1 のまま）、AI の口は使える', afterClose.ok && agent.usable && (await connections()) === 1 && agent.link.running,
      JSON.stringify({ afterClose, state: agent.link.state, running: agent.link.running }));

    // ---- 「再試行」は待っている 1 本の線を今すぐつなぎ直す
    await host.setSettings({ enabled: false });
    await until(() => agent.link.state === 'host-offline' && agent.link.status.retryAt, 15_000, 'ホストが居なくなって host-offline');
    await within(enable(), 10_000, 'ホストの有効化（2 回目）');
    await until(async () => (await host.status()).links?.own?.state === 'connected' || (await host.status()).relay?.state === 'connected' || null, 10_000, 'ホストが中継へつながる').catch(() => sleep(500));
    const waitLeft = Date.parse(agent.link.status.retryAt ?? '') - Date.now();
    const retried = await timed(async () => { await dev.retry(hostId); await until(() => agent.usable, 3000, '再試行の後の ready'); });
    t.ok('「再試行」（retry）は、待っている線（残り 2 秒以上）を待たずにつなぎ直す', waitLeft > 2000 && retried.ok && dev.agent(hostId) === agent,
      JSON.stringify({ waitLeft, retried }));

    // ---- 窓を開くのも、待っている線を今すぐつなぎ直す
    await host.setSettings({ enabled: false });
    await until(() => agent.link.state === 'host-offline' && agent.link.status.retryAt, 15_000, 'host-offline（2 回目）');
    await within(enable(), 10_000, 'ホストの有効化（3 回目）');
    await sleep(500);
    const waitLeft2 = Date.parse(agent.link.status.retryAt ?? '') - Date.now();
    const opened = await timed(async () => { const p2 = await dev.open(hostId); await until(() => p2.status.state === 'connected' && agent.usable, 3000, '窓を開いた後の接続'); });
    t.ok('窓を開くと、待っている線（残り 2 秒以上）を待たずにつなぐ。線は 1 本のまま', waitLeft2 > 2000 && opened.ok && (await connections()) === 1,
      JSON.stringify({ waitLeft2, opened }));
    await dev.close(hostId);

    // ---- 委譲の直前の短い待ち（端末の main の橋 → ローカルのサーバーの pleiad_delegate { host } と同じ道）
    const manager = await createAgentTasks({ dataDir: path.join(scratch, 'tasks'), silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, log: () => {},
      prepare: async () => ({ sessionId: 'local', backend: 'fake' }), execute: async () => ({ outcome: 'ok' }), ready: async () => true, deliver: async () => 'ok' });
    closers.push({ close: () => manager.close() });
    const mainPort = new EventEmitter();
    mainPort.resumable = mainPort.connected = true;
    const service = createRemoteAgentService({ getDevice: async () => dev, post: m => mainPort.emit('message', m) });
    closers.push({ close: () => service.close() });
    mainPort.postMessage = m => { void service.handle(m); return true; };
    const bridge = parentPortRemoteAgent(mainPort);
    await until(() => agent.usable, 15_000, '委譲の前に AI の口が ready').catch(() => {});
    await bridge.refresh();
    const remote = createRemoteDelegation({ bridge, tasks: () => manager, agentT, locale: () => 'ja', log: () => {} });
    const delegate = () => remote.delegate({ owner: 'parent', args: { host: 'desk', kind: 'mechanical', task: 'check' }, lng: 'ja' });
    const first = await timed(delegate);
    t.ok('つながっているホストへは、そのまま委譲できる', first.ok, JSON.stringify(first));

    // 張り直しの最中（つなぎ直しの握手が 1.2 秒かかる間）に委譲する
    const before = invoked.filter(op => op === 'delegate').length;
    delay.api.delayMs = 1200;
    agent.link.retryNow(agent.link.creds);
    await sleep(100);
    const midway = agent.link.state;
    const during = await timed(delegate);
    delay.api.delayMs = 0;
    const sent = invoked.filter(op => op === 'delegate').length - before;
    t.ok('線の張り直しの最中の委譲は、ready を待ってから送って成功する（ホストが受けたのは 1 回だけ）',
      midway === 'connecting' && during.ok && sent === 1 && during.ms >= 500 && during.ms < 5000, JSON.stringify({ midway, during, sent }));

    // ホストが居ない（host-offline）なら待たずに失敗する
    await host.setSettings({ enabled: false });
    await until(() => agent.link.state === 'host-offline', 15_000, 'host-offline（3 回目）');
    const absent = await timed(delegate);
    t.ok('ホストが居ない（host-offline）ときの委譲は、待たずに HOST_OFFLINE で失敗する', !absent.ok && absent.error === 'HOST_OFFLINE' && absent.ms < 1000, JSON.stringify(absent));

    // ---- 起動し直した橋: hosts.json の読み直しが接続より遅くても、ready とホストの便りを取りこぼさない
    await within(enable(), 10_000, 'ホストの有効化（4 回目）');
    service.close();
    await dev.closeAll();
    const readHosts = dev.store.hosts.bind(dev.store);
    // 線がある間の読みは、その線が ready になるまで返さない（遅い読みの順番を時間に頼らず作る）
    dev.store.hosts = async () => {
      const line = dev.agent(hostId);
      if (line) await until(() => line.status.state === 'ready', 15_000, '読み直しの前に線が ready');
      return readHosts();
    };
    const posted = [];
    const late = createRemoteAgentService({ getDevice: async () => dev, post: m => posted.push(m) });
    closers.push({ close: () => late.close() });
    const readies = () => posted.filter(m => m.type === 'remote-agent-ready').length;
    const synced = () => posted.filter(m => m.type === 'remote-agent-event' && m.event.t === 'synced').length;
    await late.refresh();
    await late.refresh();
    t.ok('一覧の読み直しが接続より遅くても、ready がサーバーへ 1 回だけ届く', readies() === 1, JSON.stringify(posted.map(m => m.type)));
    await late.handle({ type: 'remote-agent', id: 'late-sync', action: 'sync', hostId, taskIds: [] });
    await until(() => synced() > 0, 8000, 'synced の便り');
    await sleep(200);
    t.ok('ホストの便りは二重に届かない', synced() === 1, String(synced()));

    // ホストを外すと線は残らず、同じ橋で後からペアリングし直す線にも聞き手は 1 つ
    const saved = await dev.store.credentials(hostId);
    const savedKey = await dev.store.keyFor(hostId);
    await dev.remove(hostId);
    await late.refresh();
    const removed = dev.agent(hostId) === null && readies() === 1;
    await dev.store.saveHost({ ...saved, keyPair: savedKey });
    await late.refresh();
    await until(() => readies() > 1, 8000, '入れ直した後の ready').catch(() => {});
    await sleep(200);
    t.ok('外したホストの線は残らず、入れ直した線の ready も 1 回', removed && readies() === 2, JSON.stringify({ removed, readies: readies() }));
  } finally {
    for (const c of closers.reverse()) { try { await c.close(); } catch {} }
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
