import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGuard } from '../../core/port-guard-child.mjs';
import { prepareGuard, takeGuard } from '../../core/port-guard.mjs';
import { holderLink } from '../../core/holder/link.mjs';
import { fakeChild, startHolder, waitFor } from '../lib/holder-harness.mjs';

export const name = 'port-guard';
export const title = '更新の間の MCP の保留とポートの引き継ぎ';

const host = '127.0.0.1';
async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, 'listening');
  return server.address().port;
}

// 実際に保持役の子として番を起こす。時間を進めるのはサーバー側だけ。
async function slowStart(t, port, post) {
  const h = await startHolder();
  const link = { dataDir: h.dataDir, root: h.root, launch: false };
  const server = http.createServer((_req, res) => res.end('ok'));
  const before = server.listenerCount('connection');
  let client;
  try {
    client = await holderLink(link);
    client.spawn({ ...fakeChild('worker', 'echo'), env: { SystemRoot: process.env.SystemRoot ?? '' } });
    await once(client, 'spawned');
    const spawned = once(client, 'spawned');
    mock.timers.enable({ apis: ['setTimeout'] });
    const preparing = prepareGuard({ ...link, port, paths: ['/mcp'], requestId: 'update' });
    await spawned;
    mock.timers.tick(9000);
    const guard = await preparing;
    const holding = guard.hold();
    mock.timers.tick(4000);
    const at = await holding;
    mock.timers.reset();
    t.ok('子の準備に 9 秒、待ち受けの返答に 4 秒かかっても番を使う', Boolean(at));
    const pending = await post('slow');
    client.close();
    await once(client, 'disconnect');
    client = await holderLink(link);
    const listening = Promise.withResolvers();
    const report = takeGuard({ ...link, port, server, listening: listening.promise });
    await waitFor(async () => {
      try { return await listen(server, port); }
      catch (error) { if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error; }
    }, 5000, 'guard released port');
    // listening を送った直後に同期処理で 23 秒塞がり、connection より先にタイマーが走る順序を再現する。
    mock.timers.enable({ apis: ['setTimeout'] });
    listening.resolve();
    await Promise.resolve();
    mock.timers.tick(23_000);
    await Promise.resolve();
    mock.timers.reset();
    t.ok('23 秒後も新サーバーは接続の確認を続ける', server.listenerCount('connection') === before + 1);
    const result = await report;
    t.ok('接続を確認して 1 回だけ転送し、sent で確認を外す', result?.forwarded === 1 &&
      await pending.result === 'ok' && server.listenerCount('connection') === before);
  } finally {
    mock.timers.reset();
    server.close();
    server.closeAllConnections();
    client?.close();
    await h.stop();
  }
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
    control({ type: 'hold' });
    await sleep(100);
    old.close();
    await wait(() => messages.some(m => m.type === 'holding'));
    t.ok('旧サーバーが遅れて放したポートを取り直し、待ち受け開始は 1 回だけ伝える', messages.length === 1);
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
    const accepted = [];
    let bytes = 0;
    next.on('connection', socket => {
      accepted.push(socket.remotePort);
      socket.on('data', chunk => { bytes += chunk.length; });
    });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      control({ type: 'release' });
      await listen(next, port);
      control({ type: 'listening' });
      // 合図の後の接続確認には、合図を待つ 2 分の制限が残らない。
      mock.timers.tick(120_000);
    } finally { mock.timers.reset(); }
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
    // 鍵の見張りからの release と同じ経路。新サーバーが番と話せない場合を含む。
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let stopped = false;
      const guard = createGuard({ ...options, done: () => { stopped = true; } });
      guard({ type: 'hold' });
      await wait(() => messages.at(-1)?.type === 'holding');
      const pending = await post('no-listener');
      mock.timers.tick(60_000);
      guard({ type: 'release' });
      mock.timers.tick(119_999);
      t.ok('ポートを放してから 2 分は新サーバーの待ち受けを待つ', !stopped);
      mock.timers.tick(1);
      t.ok('待ち受けの合図がなければ保留を打ち切り、接続を閉じる', stopped && await pending.result === 'closed');
    } finally { mock.timers.reset(); }
    // Windows の予約ポートでも再試行するが、旧サーバーの終了待ちを使い切らない。
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const denied = mock.method(http.Server.prototype, 'listen', function () {
      this.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' }));
    });
    try {
      let stopped = false;
      const guard = createGuard({ ...options, done: () => { stopped = true; } });
      guard({ type: 'hold' });
      for (let i = 0; i < 19; i++) mock.timers.tick(100);
      t.ok('EACCES が続いてもすぐに諦めない', denied.mock.callCount() > 1 && !stopped);
      mock.timers.tick(100);
      t.ok('2 秒間ポートを取れなければ番は終わる', stopped);
    } finally {
      denied.mock.restore();
      mock.timers.reset();
    }
    await slowStart(t, port, post);
  } finally {
    for (const req of sockets) req.destroy();
    control({ type: 'cancel' });
    next.close();
    next.closeAllConnections();
    old.close();
  }
}
