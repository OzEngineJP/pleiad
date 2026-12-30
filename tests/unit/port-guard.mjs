import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGuard } from '../../core/port-guard-child.mjs';

export const name = 'port-guard';
export const title = '更新の間の MCP の保留とポートの引き継ぎ';

const host = '127.0.0.1';
async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, 'listening');
  return server.address().port;
}

export default async function (t) {
  const old = http.createServer();
  const port = await listen(old);
  const origin = `http://${host}:${port}`;
  const messages = [];
  const ended = Promise.withResolvers();
  const options = { port, paths: ['/mcp'], send: m => messages.push(m), done: ended.resolve };
  const control = createGuard(options);
  const delivered = [];
  const next = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    delivered.push(body);
    res.end(req.url + body);
  });
  const wait = async check => {
    const until = Date.now() + 5000;
    while (!check()) {
      if (Date.now() > until) throw new Error('port guard timeout');
      await sleep(5);
    }
  };
  const sockets = [];
  const post = async body => {
    const req = http.request(origin + '/mcp/tool?q=1', { method: 'POST', agent: false });
    sockets.push(req);
    const result = once(req, 'response').then(async ([res]) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      return text;
    }).catch(() => 'closed');
    req.end(body);
    await once(req, 'finish');
    // 同じサーバーが次の要求を受け取ったところで先へ進む。
    const reply = await fetch(origin + '/mcp-other');
    await reply.text();
    return { req, result, status: reply.status };
  };
  try {
    t.ok('準備しただけでは前の待ち受けを邪魔しない', old.listening && messages.length === 0);
    old.close();
    control({ type: 'hold' });
    await wait(() => messages.some(m => m.type === 'holding'));
    const first = await post('first');
    const dropped = await post('drop');
    dropped.req.destroy();
    await dropped.result;
    const second = await post('second');
    t.ok('MCP と接頭辞が同じだけの道は 503', first.status === 503);
    const ws = net.connect(port, host);
    ws.end('GET /mcp HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    const [hadError] = await once(ws, 'close');
    t.ok('WebSocket は保留しない', !hadError);
    control({ type: 'release' });
    const accepted = [];
    let bytes = 0;
    next.on('connection', socket => {
      accepted.push(socket.remotePort);
      socket.on('data', chunk => { bytes += chunk.length; });
    });
    await listen(next, port);
    control({ type: 'listening' });
    await wait(() => accepted.length === 2);
    control({ type: 'accepted', port: 0 });
    await sleep(30);
    t.ok('待ち受けだけでは認証も本文も渡さない', bytes === 0);
    for (const remote of accepted.reverse()) control({ type: 'accepted', port: remote });
    control({ type: 'listening' });
    t.ok('切れた要求を除き元の接続に結果を返す', await first.result === '/mcp/tool?q=1first' && await second.result === '/mcp/tool?q=1second');
    await ended.promise;
    const sent = messages.find(m => m.type === 'sent');
    t.ok('転送は各 1 回。保留・転送・切断を数える', delivered.join() === 'first,second' &&
      sent.held === 3 && sent.forwarded === 2 && sent.gone === 1);
    next.close();
    for (const cancel of [true, false]) {
      const done = Promise.withResolvers();
      const guard = createGuard({ ...options, limitMs: cancel ? 5000 : 100, done: done.resolve });
      guard({ type: 'hold' });
      await wait(() => messages.at(-1)?.type === 'holding');
      if (cancel) guard({ type: 'cancel' });
      await done.promise;
      t.ok(cancel ? '更新を取り消せばすぐ旧版にポートを返せる' : '新しいサーバーが来なくても期限でポートを返す', await listen(old, port) === port);
      old.close();
      messages.length = 0;
    }
  } finally {
    for (const req of sockets) req.destroy();
    control({ type: 'cancel' });
    next.close();
    next.closeAllConnections();
    old.close();
  }
}
