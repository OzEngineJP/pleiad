// 更新でサーバーが入れ替わる間に届いた MCP の呼び出しを、断らずに待たせて、準備が終わってから答える（Issue #386）。
//
// 保持役が生かしている CLI は、同じポート・同じトークンの MCP の口を叩き続ける。CLI の HTTP の MCP クライアントは、一度つなぎ損ねると
// その run の間は再接続しない。だから新しいサーバーは、重い起動の段より前に待ち受けを始め、準備が終わるまで MCP の呼び出しを保留する。
//   1. 門（core/boot-gate.mjs）: 開くまで保留 → 開いたら通す。上限を過ぎたら timeout（呼び出し側が失敗を返す）。先に切られたら gone
//   2. 本物のサーバー: 固定のポートが、重い段（setup 以降）より前から受け付ける。起動の最中に届いた MCP の呼び出しは、準備が終わるまで答えず、
//      終わってから答える（ECONNREFUSED でも 503 でもない）。MCP でない呼び出しは、準備が終わるまで 503
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createBootGate } from '../../core/boot-gate.mjs';
import { startServer } from '../lib/server.mjs';

export const name = 'mcp-boot-hold';
export const title = '更新の入れ替わりの間に届いた MCP の呼び出しは、断らずに保留し、準備が終わってから答える';

const HOLD_MS = 1500;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const freePort = () => new Promise(resolve => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const accepts = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});
const request = (port, pathname, { method = 'POST' } = {}) => new Promise(resolve => {
  const started = Date.now();
  const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: { 'content-type': 'application/json', authorization: `Bearer ${'0'.repeat(64)}` } }, res => {
    res.resume();
    res.on('end', () => resolve({ status: res.statusCode, ms: Date.now() - started }));
  });
  req.on('error', error => resolve({ error: error.code ?? String(error.message), ms: Date.now() - started }));
  req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
});

export default async function (t) {
  // ---- 1. 門
  {
    const gate = createBootGate({ holdMs: 60_000 });
    const server = http.createServer(async (req, res) => {
      const outcome = await gate.hold(res);
      if (outcome === 'gone') return;
      if (outcome === 'timeout') { res.writeHead(503); res.end('starting'); return; }
      res.writeHead(200); res.end('ok');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const pending = request(port, '/mcp/shell');
      await sleep(200);
      assert.equal(gate.isOpen, false);
      assert.equal(gate.stats().held, 1, '開く前に届いた呼び出しは保留されている');
      gate.open();
      const answered = await pending;
      assert.equal(answered.status, 200, `開いたら通る: ${JSON.stringify(answered)}`);
      assert.ok(answered.ms >= 150, `開くまで答えなかった: ${answered.ms}ms`);
      assert.equal((await request(port, '/mcp/shell')).status, 200, '開いた後は待たずに通る');
      assert.ok(gate.openedAfterMs >= 150);
    } finally { await new Promise(resolve => server.close(resolve)); }
    t.ok('門: 開く前に届いた呼び出しは保留され、開いたら通る。開いた後は待たない', true);
  }
  {
    const gate = createBootGate({ holdMs: 150 });
    const server = http.createServer(async (req, res) => {
      const outcome = await gate.hold(res);
      if (outcome === 'gone') return;
      res.writeHead(outcome === 'timeout' ? 503 : 200); res.end(outcome);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const out = await request(port, '/mcp/shell');
      assert.equal(out.status, 503, '上限を過ぎたら失敗を返す（これまでと同じ）');
      assert.ok(out.ms >= 140 && out.ms < 2000, `上限で返った: ${out.ms}ms`);
      assert.deepEqual(gate.stats(), { held: 1, timedOut: 1, gone: 0 });
      // 呼び出した側が先に切ったら、数えて捨てる（後から開いても書き込まない）
      const second = createBootGate({ holdMs: 60_000 });
      const cut = http.createServer(async (req, res) => { await second.hold(res); });
      await new Promise(resolve => cut.listen(0, '127.0.0.1', resolve));
      const cutPort = cut.address().port;
      const req = http.request({ host: '127.0.0.1', port: cutPort, path: '/mcp/shell', method: 'POST' });
      req.on('error', () => {});
      req.end('{}');
      await sleep(100);
      req.destroy();
      await sleep(100);
      assert.equal(second.stats().gone, 1, '先に切られた呼び出しは gone');
      second.open();
      await new Promise(resolve => cut.close(resolve));
    } finally { await new Promise(resolve => server.close(resolve)); }
    t.ok('門: 上限を過ぎたら timeout（呼び出し側が失敗を返す）。先に切られた呼び出しは gone で捨てる', true);
  }

  // ---- 2. 本物のサーバー
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-hold-'));
  let server = null;
  try {
    const port = await freePort();
    const startedAt = Date.now();
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PORT: String(port), PLEIAD_TEST_BOOT_HOLD_MS: String(HOLD_MS) }, dataDir, lazy: true, timeoutMs: 120_000 });
    // 最初に受け付けた時点（これより前はつなげない = ECONNREFUSED）
    let firstAccept = null;
    for (;;) {
      if (await accepts(port)) { firstAccept = Date.now() - startedAt; break; }
      if (server.child.exitCode !== null) throw new Error(`サーバーが終わった\n${server.tail()}`);
      await sleep(5);
    }
    const mcp = request(port, '/mcp/shell');
    const api = request(port, '/api/state', { method: 'GET' });
    const [heldMcp, plain] = await Promise.all([mcp, api]);
    assert.equal(heldMcp.status, 401, `保留の後に答えた（未知のトークンは 401。接続拒否・503 ではない）: ${JSON.stringify(heldMcp)}`);
    assert.ok(heldMcp.ms >= HOLD_MS * 0.5, `起動の最中に届いた MCP の呼び出しは、準備が終わるまで答えない: ${heldMcp.ms}ms\n${server.tail(20)}`);
    assert.equal(plain.status, 503, `MCP でない呼び出しは、準備が終わるまで 503: ${JSON.stringify(plain)}`);

    await server.ready();
    const stages = server.lines(/boot stages ms/)[0]?.line ?? '';
    const at = key => Number(new RegExp(`${key}=(\\d+)`).exec(stages)?.[1]);
    assert.ok(at('listen') < at('setup'), `待ち受けは重い段（setup・turns・tasks・worktrees）より前: ${stages}`);
    assert.ok(at('listen') < at('turns') && at('listen') < at('tasks') && at('listen') < at('worktrees'), stages);
    const gateLine = server.lines(/MCP gate opened/)[0]?.line ?? '';
    assert.match(gateLine, /held [1-9]\d* calls/, `起動の最中に保留した数がログに出る: ${gateLine}`);

    // 準備が終わった後は、保留せずに通常どおり答える
    const after = await request(port, '/mcp/shell');
    assert.equal(after.status, 401);
    assert.ok(after.ms < HOLD_MS * 0.5, `準備が終わった後は待たない: ${after.ms}ms`);
    t.ok(`本物のサーバー: 重い段より前から待ち受け（${firstAccept} ms）、起動の最中の MCP の呼び出しは保留して準備の後に答える（${heldMcp.ms} ms 待った）。MCP でない呼び出しは 503`, true, stages);
  } finally {
    await server?.stop().catch(() => {});
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}
