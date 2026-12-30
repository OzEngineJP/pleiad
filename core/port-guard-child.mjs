// インストーラーを待つ間だけ、保持役の子として同じポートを預かる。
// 標準入出力には合図と集計だけを流す。要求（認証を含む）は保持役の記録に載せない。
import http from 'node:http';
import net from 'node:net';
import readline from 'node:readline';
import fs from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { lookup } from 'node:dns';
import { MCP_TOOL_TIMEOUT_SEC } from './execution-limits.mjs';
import { markRuntimeInUse } from './runtime-use.mjs';
import { heldPath, startingReply, MCP_HOLD_MAX, MCP_HOLD_MS } from './boot-gate.mjs';

const HOST = '127.0.0.1';
// 4 分を超えた更新と、保持役が起こし直すまでの 5 分を見込む。
const GUARD_MS = 10 * 60_000;
const LOCK_CHECK_MS = 1000; // 戻った版がポートを待つ上限（10 秒）より短くする
const BIND_WAIT_MS = 2000; // 旧サーバーが閉じた直後、OS がまだポートを放していない間だけ待つ
const BIND_RETRY_MS = 40;

// ループバックの同一の TCP 接続を新サーバーも受けたことを保持役経由で確認する。
// 接続し直すと別プロセスへ渡り得るので、確認したソケットをそのまま一度だけ使う。
function forward({ req, res }, socket) {
  const call = http.request({
    method: req.method, path: req.url, headers: { ...req.headers, connection: 'close' },
    createConnection: () => socket,
  }, reply => {
    res.writeHead(reply.statusCode, { ...reply.headers, connection: 'close' });
    reply.on('error', () => res.destroy());
    reply.pipe(res);
  });
  call.on('error', () => res.headersSent ? res.destroy() : startingReply(res));
  res.on('close', () => call.destroy());
  req.pipe(call);
}

export function createGuard({ port, paths, send, done, limitMs = GUARD_MS }) {
  const waiting = new Set();
  const stats = { held: 0, forwarded: 0, gone: 0 };
  let phase = 'ready', active = 0;
  const server = http.createServer({ requestTimeout: 0 }, (req, res) => {
    res.setHeader('connection', 'close');
    if (phase !== 'holding' || !heldPath(paths, req.url) || waiting.size >= MCP_HOLD_MAX) return startingReply(res);
    // 本文は転送まで読まず、ストリームの背圧を使う。
    const item = { req, res };
    waiting.add(item);
    stats.held++;
    active++;
    res.once('close', () => {
      if (waiting.delete(item)) stats.gone++;
      active--;
      if (phase === 'sent' && !active) stop();
    });
  });
  server.on('upgrade', (_req, socket) => socket.destroy());
  let bindDeadline, retryTimer, listeningTimer;
  const bind = () => server.listen(port, HOST);
  server.once('listening', () => {
    if (phase !== 'binding') return server.close();
    phase = 'holding';
    send({ type: 'holding', at: Date.now() });
  });
  server.on('error', error => {
    if (phase === 'binding' && (error.code === 'EADDRINUSE' || error.code === 'EACCES') && Date.now() < bindDeadline) {
      retryTimer = setTimeout(bind, BIND_RETRY_MS);
    } else stop();
  });
  const timer = setTimeout(stop, limitMs);
  const sockets = new Map();
  const accepted = new Set();
  function stop() {
    if (phase === 'done') return;
    phase = 'done';
    clearTimeout(retryTimer);
    clearTimeout(listeningTimer);
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    for (const socket of sockets.values()) socket.destroy();
    done();
  }
  function dispatch() {
    if (phase !== 'sending') return;
    // 接続の完了順が前後しても、受け付けた順に送り出す。先の応答は待たない。
    for (const item of waiting) {
      const socket = sockets.get(item);
      if (socket?.connecting || !socket?.localPort || !accepted.has(socket.localPort)) return;
      accepted.delete(socket.localPort);
      sockets.delete(item);
      waiting.delete(item);
      if (item.res.destroyed || socket.destroyed) {
        socket.destroy();
        item.res.destroy();
        stats.gone++;
        continue;
      }
      try { forward(item, socket); stats.forwarded++; }
      catch { socket.destroy(); item.res.destroy(); }
    }
    phase = 'sent';
    send({ type: 'sent', ...stats });
    clearTimeout(timer);
    if (!active) stop();
    else setTimeout(stop, MCP_TOOL_TIMEOUT_SEC * 1000).unref();
  }
  return message => {
    if (message.type === 'cancel') return stop();
    if (message.type === 'hold' && phase === 'ready') {
      phase = 'binding';
      bindDeadline = Date.now() + BIND_WAIT_MS;
      bind();
    } else if (message.type === 'release' && phase === 'binding') {
      // 再試行中に次のサーバーが来たら、ポートを取り合わない。まだ保留した接続もない。
      stop();
    } else if (message.type === 'release' && phase === 'holding') {
      phase = 'released';
      server.close(); // 接続中の応答を待たず、新サーバーにポートを返す
      // 鍵を見て放しただけで、番と話せない版が戻った場合は、起動時の保留と同じ時間で接続を切る。
      listeningTimer = setTimeout(stop, MCP_HOLD_MS);
    } else if (message.type === 'listening' && phase === 'released') {
      clearTimeout(listeningTimer);
      phase = 'sending';
      for (const item of waiting) {
        const socket = net.connect(port, HOST);
        sockets.set(item, socket);
        socket.once('connect', dispatch);
        socket.on('error', () => socket.destroy());
        socket.once('close', () => {
          if (!sockets.delete(item)) return;
          if (waiting.delete(item)) startingReply(item.res);
          dispatch();
        });
        item.res.once('close', () => { socket.destroy(); dispatch(); });
      }
      dispatch();
    } else if (message.type === 'accepted' && phase === 'sending') {
      accepted.add(message.port);
      dispatch();
    }
  };
}

if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  // 起動直後に旧サーバーが落ち、prepare が来ない場合も子だけ残さない。
  const startTimer = setTimeout(() => process.exit(1), GUARD_MS);
  let handle;
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('close', () => process.exit(0));
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (handle) return handle(message);
    if (message.type !== 'prepare') return process.exit(1);
    clearTimeout(startTimer);
    const { root, key, port, paths, lockFile, oldPid } = message;
    if (key && !markRuntimeInUse({ root, key })) return process.exit(1);
    handle = createGuard({ port, paths, send, done: () => process.stdout.write('', () => process.exit(0)) });
    // 起こし直した版が番と話せない場合も、別のサーバーが鍵を取ったら待ち受けだけは放す。
    // 表示用の PID は転送の許可には使わない。
    const watch = setInterval(() => {
      let pid;
      try { pid = JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid; } catch { return; }
      if (pid && pid !== oldPid) { clearInterval(watch); handle({ type: 'release' }); }
    }, LOCK_CHECK_MS);
    // 待ち受けの直前に名前解決の初期化が走る分も、旧サーバーが生きているうちに済ませる。
    lookup(HOST, error => error ? process.exit(1) : send({ type: 'ready' }));
  });
}
