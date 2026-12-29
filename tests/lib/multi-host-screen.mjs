// 1 つの画面から複数のホストを扱う画面試験の土台。
// 手元・ほかのホストのサーバーを立て、同じオリジンの代理を通して画面へ出す。
// 画面側の「デスクトップの端末内プロキシ」の橋だけを試験用に作り、本物の画面の host-router / host-connection を通す。
// 代理は端末内プロキシの役も持ち、/ws も HTTP も ?token= でホストへ分ける（token の無い・手元の token の HTTP は手元へ）。
import { createServer, request as httpRequest } from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import WebSocket, { WebSocketServer } from 'ws';
import { listenLocal } from './listen-local.mjs';
import { pendingNames } from './pending-destinations.mjs';
import { startServer } from './server.mjs';
import { open } from './ws-client.mjs';
import { writeConversationIndex, writeSessions } from './data-store.mjs';

const CLOUD_HOST_ENTRY = fileURLToPath(new URL('./cloud-host-main.mjs', import.meta.url));
const HOST_HTTP_PREFIX = '/_multi-host-http/';
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

/** 会話を、起動前のデータ置き場へ入れる（DB の行と会話ごとの本文のファイル）。row.meta は DB の行に足す項目（委譲・中断など） */
export async function seedLegacyConversations(dataDir, rows, backend = 'fake') {
  const sessions = {};
  const conversations = {};
  const writes = [];
  for (const row of rows) {
    const at = new Date(row.lastModified ?? Date.now()).toISOString();
    const info = { sessionId: row.id, title: row.title, cwd: row.cwd, createdAt: at, lastModified: row.lastModified ?? Date.now() };
    sessions[row.id] = { ...info, backend, ...row.meta };
    conversations[row.id] = { backend, nativeId: null, base: 1, segments: [], info };
    writes.push([path.join(dataDir, 'conversations', `${row.id}.json`), JSON.stringify({ messages: row.messages })]);
  }
  await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
  writeSessions(dataDir, sessions);
  writeConversationIndex(dataDir, conversations);
  await Promise.all([
    ...writes.map(([file, text]) => fs.writeFile(file, text)),
    fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ memoryAutoLearn: false, composerSuggestions: false, externalHistoryAutoDiscover: false })),
  ]);
}

function forwardHttp(req, res, host, pathname = req.url) {
  const target = new URL(pathname, 'http://127.0.0.1');
  const proxy = httpRequest({
    hostname: '127.0.0.1', port: host.port, path: target.pathname + target.search, method: req.method,
    headers: { ...req.headers, host: `127.0.0.1:${host.port}` },
  }, reply => {
    res.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(res);
  });
  proxy.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => proxy.destroy());
  req.pipe(proxy);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function hostHttp(req, res, hosts, calls) {
  const hostId = decodeURIComponent(req.url.slice(HOST_HTTP_PREFIX.length).split('?')[0]);
  const host = hosts[hostId];
  if (!host) return res.writeHead(404, JSON_HEADERS).end(JSON.stringify({ ok: false, message: 'unknown host' }));
  const input = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  const target = new URL(input.path || '/', `http://127.0.0.1:${host.port}`);
  target.searchParams.set('token', host.token);
  const body = input.bodyBase64 ? Buffer.from(input.bodyBase64, 'base64') : undefined;
  const method = input.method || 'GET';
  const headers = { ...input.headers };
  if (target.pathname.startsWith('/workspace-data/')) {
    // The paired device's forwarder supplies the destination cookie, never the screen's cookie.
    if (method === 'POST' && headers['content-type'] !== 'application/json') {
      return res.writeHead(400, JSON_HEADERS).end(JSON.stringify({ ok: false, message: 'missing content-type' }));
    }
    headers.cookie = 'pleiad_token=' + encodeURIComponent(host.token);
    calls.httpRemote.push({ hostId, method, path: input.path });
  }
  const reply = await fetch(target, {
    method, headers, ...(body && !['GET', 'HEAD'].includes(method) ? { body } : {}),
  });
  const bytes = Buffer.from(await reply.arrayBuffer());
  res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
    ok: true, status: reply.status, headers: Object.fromEntries(reply.headers.entries()), bodyBase64: bytes.toString('base64'),
  }));
}

// main の一覧（core/server.mjs の remoteHostsNow）と同じ形。クラウドの行は cloud: true、他人のクラウドは mine: false
function remoteHostEntries(remoteHosts) {
  return Object.fromEntries(remoteHosts.map(row => [row.hostId, {
    name: row.name, online: row.online ?? true,
    ...(row.cloud ? { cloud: true } : {}),
    ...(row.mine === false ? { mine: false } : {}),
  }]));
}

/** 画面のオリジン。通常の HTTP は手元へ、/ws は token で手元・ほかのホストへ分ける。 */
export async function startMultiHostProxy({ local, remoteHosts }) {
  const hosts = Object.fromEntries(remoteHosts.map(host => [host.hostId, host]));
  const byToken = new Map([[local.token, ['local', local]], ...remoteHosts.map(host => [host.token, [host.hostId, host]])]);
  const calls = { local: [], remote: [], httpLocal: [], httpRemote: [] };
  const connections = new Map();
  const offline = new Set();
  let answer;
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    if (req.url.startsWith(HOST_HTTP_PREFIX)) {
      hostHttp(req, res, hosts, calls).catch(error => res.writeHead(500, JSON_HEADERS).end(JSON.stringify({ ok: false, message: error.message })));
      return;
    }
    // 本物の端末内プロキシ（core/remote/device-proxy.mjs）はホストごとにあり、token の合う HTTP をそのホストへ送る。
    // 画面は GET/HEAD をその URL（open が返す ?token=）から直接読むので、ほかのホストの token の HTTP はそのホストへ送る
    const target = new URL(req.url, 'http://localhost');
    const selected = byToken.get(target.searchParams.get('token'));
    if (selected && selected[0] !== 'local') {
      const [key, host] = selected;
      if (offline.has(key)) return res.writeHead(502).end();
      target.searchParams.set('token', host.token);
      calls.httpRemote.push({ hostId: key, method: req.method, path: req.url });
      delete req.headers.cookie; // プロキシは手元の画面の Cookie をホストへ渡さない
      if (target.pathname.startsWith('/workspace-data/')) req.headers.cookie = 'pleiad_token=' + encodeURIComponent(host.token);
      forwardHttp(req, res, host, target.pathname + target.search);
      return;
    }
    calls.httpLocal.push({ method: req.method, path: req.url });
    forwardHttp(req, res, local);
  });
  server.on('upgrade', (req, socket, head) => {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token');
    const selected = byToken.get(token);
    if (!selected) return socket.destroy();
    const [key, host] = selected;
    if (offline.has(key)) return socket.destroy();
    const upstream = new WebSocket(`ws://127.0.0.1:${host.port}/ws?token=${encodeURIComponent(host.token)}`);
    let browserSocket = null;
    const toBrowser = [];
    const toUpstream = [];
    const runningResponses = new Set();
    const sent = new Map();   // ほかのホストへ送ったコマンド（返事の大きさを calls に足す）
    const sendBrowser = (data, binary) => {
      if (browserSocket?.readyState === WebSocket.OPEN) browserSocket.send(data, { binary });
      else toBrowser.push([data, binary]);
    };
    upstream.on('message', (data, binary) => {
      if (key === 'local') {
        try {
          const frame = JSON.parse(String(data));
          if (frame.kind === 'event' && frame.event?.type === 'running') {
            frame.event.remoteHosts = { ...(frame.event.remoteHosts ?? {}), ...remoteHostEntries(remoteHosts) };
            data = Buffer.from(JSON.stringify(frame));
          } else if (frame.kind === 'response' && runningResponses.delete(frame.id) && frame.ok) {
            // 起動時のホスト一覧は running コマンドの返りを読む。イベントだけでなく、この返りにも同じ一覧を足す
            frame.result = { ...(frame.result ?? {}), remoteHosts: { ...(frame.result?.remoteHosts ?? {}), ...remoteHostEntries(remoteHosts) } };
            data = Buffer.from(JSON.stringify(frame));
          }
        } catch { /* JSON でない frame はそのまま */ }
      }
      if (key !== 'local' && !binary && sent.size) {
        try {
          const frame = JSON.parse(String(data)), call = frame.kind === 'response' && sent.get(frame.id);
          if (call) {
            sent.delete(frame.id);
            call.bytes = data.length;
            call.rows = (Array.isArray(frame.result) ? frame.result : frame.result?.rows)?.length ?? 0;
          }
        } catch { /* 記録だけなので壊れた frame は捨てない */ }
      }
      sendBrowser(data, binary);
    });
    upstream.on('close', () => browserSocket?.close());
    upstream.on('error', () => browserSocket?.terminate());
    upstream.once('open', () => {
      for (const [data, binary] of toUpstream.splice(0)) upstream.send(data, { binary });
      wss.handleUpgrade(req, socket, head, browser => {
        browserSocket = browser;
        connections.set(browser, key);
        browser.once('close', () => connections.delete(browser));
        for (const [data, binary] of toBrowser.splice(0)) browser.send(data, { binary });
        browser.on('message', (data, binary) => {
          if (!binary) {
            try {
              const frame = JSON.parse(String(data));
              if (frame.kind === 'command') {
                const sensitive = frame.command === 'invoke' && ['secrets.save', 'secrets.import'].includes(frame.args?.op);
                const call = { command: frame.command, args: sensitive ? { op: frame.args.op } : frame.args };
                (key === 'local' ? calls.local : calls.remote).push(call);
                const result = answer?.(key, { command: frame.command, args: frame.args });
                if (result === 'drop-reply') return;
                // 命令をホストへ通さず断る（画面の操作を、設定を変えずに動かす試験）
                if (result === 'reject') {
                  browser.send(JSON.stringify({ kind: 'response', id: frame.id, ok: false, error: 'rejected by the test' }));
                  return;
                }
                if (result !== undefined) {
                  browser.send(JSON.stringify({ kind: 'response', id: frame.id, ok: true, result }));
                  return;
                }
                if (key !== 'local') sent.set(frame.id, call);
                if (key === 'local' && frame.command === 'running') runningResponses.add(frame.id);
              }
            } catch { /* 記録だけなので壊れた frame は捨てない */ }
          }
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
          else toUpstream.push([data, binary]);
        });
        browser.on('close', () => upstream.close());
        browser.on('error', () => upstream.terminate());
      });
    });
    upstream.on('close', () => socket.end());
  });
  const port = await listenLocal(server);
  return {
    origin: `http://127.0.0.1:${port}`,
    calls,
    emitEvent(hostId, event) {
      const peer = [...connections.keys()].find(socket => connections.get(socket) === hostId);
      if (!peer) throw new Error('host is not connected');
      peer.send(JSON.stringify({ kind: 'event', event }));
    },
    answerWith(fn) { answer = fn; },
    /** main の一覧で、そのホストがつながっていることにするか（次に画面が一覧を受けた時から） */
    setOnline(hostId, online) { hosts[hostId].online = online; },
    /** ホストを立て直した（token は同じ） */
    setPort(hostId, port) { (hosts[hostId] ?? local).port = port; },
    async whileDisconnected(hostId, run) {
      const peer = [...connections.keys()].find(socket => connections.get(socket) === hostId);
      if (!peer) throw new Error('host is not connected');
      offline.add(hostId);
      try {
        peer.close();
        await once(peer, 'close');
        return await run();
      } finally {
        offline.delete(hostId);
      }
    },
    mark: () => ({ local: calls.local.length, remote: calls.remote.length, httpLocal: calls.httpLocal.length }),
    since(mark) {
      return { local: calls.local.slice(mark.local), remote: calls.remote.slice(mark.remote), httpLocal: calls.httpLocal.slice(mark.httpLocal) };
    },
    /**
     * mark の後に、手元のサーバーへ届いた呼び出しのうち、ほかのホストのもの（needles の id を含む）か、
     * 手元へ書く命令（writes）を返す。ほかのホストの面を操作している間は空であるべき
     */
    localTouches(mark, { needles = [], writes = [] } = {}) {
      const hit = (text) => needles.some(id => id && text.includes(id));
      return [
        ...calls.local.slice(mark.local).filter(call => writes.includes(call.command) || hit(JSON.stringify(call))).map(call => ({ via: 'ws', ...call })),
        ...calls.httpLocal.slice(mark.httpLocal).filter(call => hit(decodeURIComponent(call.path))).map(call => ({ via: 'http', ...call })),
      ];
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
    },
  };
}

/** 手元とほかのホストの 2 台。同じ id の会話を 1 つずつ入れ、ファイルは同じパスで中身を変える */
export async function startMultiHostScreenFixture({ root = os.tmpdir(), remoteCount = 1, remoteOptions = [], localOptions = {} } = {}) {
  // git・サーバーが返すパスと比べられるよう、実パスを / 区切りで持つ
  const base = (await fs.realpath(await fs.mkdtemp(path.join(root, 'pleiad-multi-host-screen-')))).replaceAll('\\', '/');
  const sharedId = 'multi-host-shared-conversation';
  // options.cloud: { tenantId, mine?, startAs? }。組織のクラウドのホスト（PLEIAD_KIND=cloud・TZ=UTC。本番の cloud の構成）として立てる。
  // options.conversations: そのホストだけにある会話（{ id, title, text } の並び。id はほかのホストと重ならない値）
  // options.start: 起動を差し替える（偽の Plus につなぐ手元など）。(config) => サーバー
  // options.prefs: 起動前の設定に足す分。options.join: 中継につなぐ（tests/lib/desktop-hosts.mjs）。(client) => ホストの id
  let localHost = null; // 手元を先に立てる。クラウドの plusApi が (local) => URL なら、手元の偽の Plus（startPlusHost の plus）へつなぐ
  const make = async (name, index, options = {}) => {
    const dir = path.posix.join(base, name);
    const dataDir = path.posix.join(dir, 'data');
    const cwd = path.posix.join(dir, 'work');
    await fs.mkdir(cwd, { recursive: true });
    await fs.writeFile(path.join(cwd, 'same.txt'), `${name} same path different contents\n`);
    // worktree を作れるように、作業場所を git の作業場所にしておく（手元・ほかのホストで同じ形）
    const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'fixture');
    const cloud = options.cloud ?? null;
    // クラウドのホストが使えるのは Pleiad Agent だけ（core/backends/host-policy.mjs）。試験では fake をその名で差し込む
    const backend = cloud ? 'pleiad-agent' : 'fake';
    await seedLegacyConversations(dataDir, [{
      id: sharedId, title: `${name} shared id`, cwd, lastModified: 1000 + index,
      messages: [{ uuid: `${name}-shared-message`, role: 'assistant', text: `${name} shared conversation`, backend, at: new Date().toISOString(), sent: true }],
    }, ...(options.conversations ?? []).map(row => ({ cwd, lastModified: 2000 + index, ...row,
      messages: row.messages ?? [{ uuid: `${row.id}-message`, role: 'assistant', text: row.text, backend, at: new Date().toISOString(), sent: true }] }))], backend);
    if (options.prefs) {
      const file = path.join(dataDir, 'prefs.json');
      await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), ...options.prefs }));
    }
    const config = { dataDir, ...(cloud ? { entry: CLOUD_HOST_ENTRY } : {}), env: {
      PLEIAD_BACKENDS: backend, PLEIAD_LOCALE: 'ja', PLEIAD_WORKTREES: 'on', PLEIAD_WORKTREE_GRACE_MS: '0',
      ...(cloud ? {
        PLEIAD_KIND: 'cloud', PLEIAD_CLOUD_TENANT_ID: cloud.tenantId, PLEIAD_CLOUD_HOST_ID: cloud.cloudHostId ?? crypto.randomUUID(),
        PLEIAD_CLOUD_GENERATION: '1', PLEIAD_CLOUD_RUNTIME_TOKEN: 'r'.repeat(43), PLEIAD_CLOUD_UID: cloud.uid ?? 'user-1',
        // クラウドのホストは UTC で動く。画面（ブラウザー）の時刻帯とずれる（#1080）
        TZ: 'UTC', ...(cloud.plusApi ? { PLEIAD_PLUS_API: typeof cloud.plusApi === 'function' ? cloud.plusApi(localHost) : cloud.plusApi } : {}),
      } : {}),
      ...(options.env ?? {}),
    } };
    const server = await (options.start ?? startServer)(config);
    const client = await open(server);
    await client.cmd('authLogin', { backend });
    await client.cmd('completeSetup', { backend });
    await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    // ホスト一覧と各サーバーが接続時に名乗る ID を一致させる。
    const hostId = await options.join?.(client) ?? client.ready.hostId;
    return { name: options.name ?? name, dir, dataDir, cwd, server, client, sharedId, hostId, cloud: cloud && { ...cloud, state: cloud.startAs ?? 'ready' },
      /** 同じデータと token で立て直す（止めるのは server.stop()） */
      async restart() {
        this.server = await startServer({ ...config, env: { ...config.env, PLEIAD_TOKEN: server.token } });
        this.client = await open(this.server);
        proxy.setPort(hostId, this.server.port);
      },
    };
  };
  const local = localHost = await make('local', 0, localOptions);
  const remotes = [];
  for (let i = 0; i < remoteCount; i++) remotes.push(await make(`remote-${i + 1}`, i + 1, remoteOptions[i]));
  const proxy = await startMultiHostProxy({
    local: { port: local.server.port, token: local.server.token },
    remoteHosts: remotes.map(host => ({ hostId: host.hostId, name: host.name, port: host.server.port, token: host.server.token,
      ...(host.cloud ? { cloud: true, online: host.cloud.state === 'ready', ...(host.cloud.mine === false ? { mine: false } : {}) } : {}) })),
  });
  return {
    base, local, remotes, remote: remotes[0], proxy, sharedId,
    url: `${proxy.origin}/?token=${encodeURIComponent(local.server.token)}`,
    async close() {
      await proxy.close().catch(() => {});
      for (const host of [local, ...remotes]) {
        host.client.close();
        await host.server.stop().catch(() => {});
      }
      await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    },
  };
}

/**
 * 画面へ入れるデスクトップ橋。open は token つきの代理 URL を返し、HTTP はテストの代理へ送る。
 * クラウドのホスト（fixture の remotes の cloud）は、止まっている（stopped）→ 起きている途中（starting）→ つながった（ready）を持つ。
 * main（desktop/remote-hosts.cjs の prepareCloudHost）と同じに、止まっている間の open は code: 'cloud-stopped' で断り、
 * wake: true の open は起きるのを待って返す。画面からは window.__cloudHosts（ready・fail・stop・wakes・state）で動かす。
 */
export function multiHostInitScript(fixture) {
  const tokens = Object.fromEntries(fixture.remotes.map(host => [host.hostId, host.server.token]));
  const clouds = Object.fromEntries(fixture.remotes.filter(host => host.cloud).map(host => [host.hostId, host.cloud.state]));
  return `(() => {
    window.__pleiadPendingDestinations = new Set(${JSON.stringify(pendingNames)});
    const tokens = ${JSON.stringify(tokens)};
    const cloud = Object.fromEntries(Object.entries(${JSON.stringify(clouds)}).map(([id, state]) => [id, { state, wakes: 0, opens: [], waiters: [] }]));
    const listeners = new Set();
    window.revokeHost = hostId => listeners.forEach(listener => listener({ hostId, status: { state: 'revoked' } }));
    const url = hostId => location.origin + '/?token=' + encodeURIComponent(tokens[hostId]);
    const settle = (hostId, result) => { for (const resolve of cloud[hostId].waiters.splice(0)) resolve(result); };
    window.__cloudHosts = {
      state: hostId => cloud[hostId]?.state,
      wakes: hostId => cloud[hostId]?.wakes ?? 0,
      opens: hostId => (cloud[hostId]?.opens ?? []).map(open => ({ ...open })),
      /** 起きた。待っている open へ接続先を返す */
      ready(hostId) { cloud[hostId].state = 'ready'; settle(hostId, { ok: true, hostId, url: url(hostId), status: { state: 'connected' } }); },
      /** 起こせなかった（reason は Plus の止まった理由。画面の案内になる） */
      fail(hostId, reason = 'capacity') { cloud[hostId].state = 'stopped'; settle(hostId, { ok: false, code: 'cloud-unavailable', reason }); },
      stop(hostId) { cloud[hostId].state = 'stopped'; },
    };
    try { localStorage.setItem('pleiad-side', JSON.stringify({ filter: { host: null } })); } catch {}
    window.plyDesktop = Object.assign(window.plyDesktop || {}, {
      platform: 'win32',
      hostConnections: {
        open: async (hostId, options = {}) => {
          if (!tokens[hostId]) return { ok: false, code: 'unknown-host' };
          const host = cloud[hostId];
          if (!host || host.state === 'ready') return { ok: true, hostId, url: url(hostId), status: { state: 'connected' } };
          host.opens.push({ wake: options.wake === true });
          if (options.wake !== true) return { ok: false, code: 'cloud-stopped' };
          if (host.state === 'stopped') { host.state = 'starting'; host.wakes += 1; }
          return new Promise(resolve => host.waiters.push(resolve));
        },
        close: async () => {},
        http: async (hostId, input) => {
          const reply = await fetch(${JSON.stringify(HOST_HTTP_PREFIX)} + encodeURIComponent(hostId), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), credentials: 'same-origin',
          });
          return reply.json();
        },
        onStatus: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      },
    });
  })();`;
}
