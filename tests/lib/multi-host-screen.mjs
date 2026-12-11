// 1 つの画面から複数のホストを扱う画面試験の土台。
// 手元・ほかのホストのサーバーを立て、同じオリジンの代理を通して画面へ出す。
// 画面側の「デスクトップの端末内プロキシ」の橋だけを試験用に作り、本物の画面の host-router / host-connection を通す。
import { createServer, request as httpRequest } from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import WebSocket, { WebSocketServer } from 'ws';
import { startServer } from './server.mjs';
import { open } from './ws-client.mjs';

const HOST_HTTP_PREFIX = '/_multi-host-http/';
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

/** レガシー形式の会話を、起動前のデータ置き場へ入れる（サーバーの移行で DB へ載る） */
export async function seedLegacyConversations(dataDir, rows) {
  const sessions = {};
  const conversations = {};
  const writes = [];
  for (const row of rows) {
    const at = new Date(row.lastModified ?? Date.now()).toISOString();
    const info = { sessionId: row.id, title: row.title, cwd: row.cwd, createdAt: at, lastModified: row.lastModified ?? Date.now() };
    sessions[row.id] = { ...info, backend: 'fake' };
    conversations[row.id] = { backend: 'fake', nativeId: null, base: 1, segments: [], info };
    writes.push([path.join(dataDir, 'conversations', `${row.id}.json`), JSON.stringify({ messages: row.messages })]);
  }
  await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
  await Promise.all([
    ...writes.map(([file, text]) => fs.writeFile(file, text)),
    fs.writeFile(path.join(dataDir, 'sessions.json'), JSON.stringify(sessions)),
    fs.writeFile(path.join(dataDir, 'conversations.json'), JSON.stringify(conversations)),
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
  req.pipe(proxy);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function hostHttp(req, res, hosts) {
  const hostId = decodeURIComponent(req.url.slice(HOST_HTTP_PREFIX.length).split('?')[0]);
  const host = hosts[hostId];
  if (!host) return res.writeHead(404, JSON_HEADERS).end(JSON.stringify({ ok: false, message: 'unknown host' }));
  const input = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  const target = new URL(input.path || '/', `http://127.0.0.1:${host.port}`);
  target.searchParams.set('token', host.token);
  const body = input.bodyBase64 ? Buffer.from(input.bodyBase64, 'base64') : undefined;
  const method = input.method || 'GET';
  const reply = await fetch(target, {
    method, headers: input.headers || {}, ...(body && !['GET', 'HEAD'].includes(method) ? { body } : {}),
  });
  const bytes = Buffer.from(await reply.arrayBuffer());
  res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
    ok: true, status: reply.status, headers: Object.fromEntries(reply.headers.entries()), bodyBase64: bytes.toString('base64'),
  }));
}

function remoteHostEntries(remoteHosts) {
  return Object.fromEntries(remoteHosts.map(row => [row.hostId, { name: row.name, online: true }]));
}

/** 画面のオリジン。通常の HTTP は手元へ、/ws は token で手元・ほかのホストへ分ける */
export async function startMultiHostProxy({ local, remoteHosts }) {
  const hosts = Object.fromEntries(remoteHosts.map(host => [host.hostId, host]));
  const byToken = new Map([[local.token, ['local', local]], ...remoteHosts.map(host => [host.token, [host.hostId, host]])]);
  const calls = { local: [], remote: [], httpLocal: [], httpRemote: [] };
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    if (req.url.startsWith(HOST_HTTP_PREFIX)) {
      hostHttp(req, res, hosts).catch(error => res.writeHead(500, JSON_HEADERS).end(JSON.stringify({ ok: false, message: error.message })));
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
    const upstream = new WebSocket(`ws://127.0.0.1:${host.port}/ws?token=${encodeURIComponent(host.token)}`);
    let browserSocket = null;
    const toBrowser = [];
    const toUpstream = [];
    const runningResponses = new Set();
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
      sendBrowser(data, binary);
    });
    upstream.on('close', () => browserSocket?.close());
    upstream.on('error', () => browserSocket?.terminate());
    upstream.once('open', () => {
      for (const [data, binary] of toUpstream.splice(0)) upstream.send(data, { binary });
      wss.handleUpgrade(req, socket, head, browser => {
        browserSocket = browser;
        for (const [data, binary] of toBrowser.splice(0)) browser.send(data, { binary });
        browser.on('message', (data, binary) => {
          if (!binary) {
            try {
              const frame = JSON.parse(String(data));
              if (frame.kind === 'command') {
                (key === 'local' ? calls.local : calls.remote).push({ command: frame.command, args: frame.args });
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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    calls,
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
export async function startMultiHostScreenFixture({ root = os.tmpdir(), remoteCount = 1 } = {}) {
  // git・サーバーが返すパスと比べられるよう、実パスを / 区切りで持つ
  const base = (await fs.realpath(await fs.mkdtemp(path.join(root, 'pleiad-multi-host-screen-')))).replaceAll('\\', '/');
  const sharedId = 'multi-host-shared-conversation';
  const make = async (name, index) => {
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
    await seedLegacyConversations(dataDir, [{
      id: sharedId, title: `${name} shared id`, cwd, lastModified: 1000 + index,
      messages: [{ uuid: `${name}-shared-message`, role: 'assistant', text: `${name} shared conversation`, backend: 'fake', at: new Date().toISOString(), sent: true }],
    }]);
    const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja', PLEIAD_WORKTREES: 'on', PLEIAD_WORKTREE_GRACE_MS: '0' } });
    const client = await open(server);
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake' });
    await client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    // 画面が行へ付ける hostId は、サーバーが名乗る値ではなく、デスクトップの main が返すホスト一覧の id。
    // この fixture はその一覧の役も持つので、ほかのホストの id を明示して bridge と running 注入の両方に同じ値を使う。
    const hostId = name === 'local' ? 'local' : `fixture-host-${name}`;
    return { name, dir, dataDir, cwd, server, client, sharedId, hostId };
  };
  const local = await make('local', 0);
  const remotes = [];
  for (let i = 0; i < remoteCount; i++) remotes.push(await make(`remote-${i + 1}`, i + 1));
  const proxy = await startMultiHostProxy({
    local: { port: local.server.port, token: local.server.token },
    remoteHosts: remotes.map(host => ({ hostId: host.hostId, name: host.name, port: host.server.port, token: host.server.token })),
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

/** 画面へ入れるデスクトップ橋。open は token つきの代理 URL を返し、HTTP はテストの代理へ送る */
export function multiHostInitScript(fixture) {
  const tokens = Object.fromEntries(fixture.remotes.map(host => [host.hostId, host.server.token]));
  return `(() => {
    const tokens = ${JSON.stringify(tokens)};
    try { localStorage.setItem('pleiad-side', JSON.stringify({ filter: { host: null } })); } catch {}
    window.plyDesktop = Object.assign(window.plyDesktop || {}, {
      platform: 'win32',
      hostConnections: {
        open: async hostId => tokens[hostId]
          ? { ok: true, hostId, url: location.origin + '/?token=' + encodeURIComponent(tokens[hostId]), status: { state: 'connected' } }
          : { ok: false, code: 'unknown-host' },
        close: async () => {},
        http: async (hostId, input) => {
          const reply = await fetch(${JSON.stringify(HOST_HTTP_PREFIX)} + encodeURIComponent(hostId), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), credentials: 'same-origin',
          });
          return reply.json();
        },
        onStatus: () => () => {},
      },
    });
  })();`;
}
