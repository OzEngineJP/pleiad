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
      assert.deepEqual(gate.stats(), { held: 1, timedOut: 1, gone: 0, full: 0 });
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
  {
    // 同時の数の上限: 超えた呼び出しは待たせずすぐ full（呼び出し側が 503）。上限の中のものは開くまで保留して通す
    const gate = createBootGate({ holdMs: 60_000, maxHeld: 2 });
    const server = http.createServer(async (req, res) => {
      const outcome = await gate.hold(res);
      res.writeHead(outcome === 'open' ? 200 : 503); res.end(outcome);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const first = [request(port, '/mcp/shell'), request(port, '/mcp/shell')];
      await sleep(150);
      assert.equal(gate.waiting, 2);
      const over = await request(port, '/mcp/shell');
      assert.equal(over.status, 503, '上限を超えた呼び出しは 503');
      assert.ok(over.ms < 1000, `待たせずすぐ返る: ${over.ms}ms`);
      gate.open();
      assert.deepEqual((await Promise.all(first)).map(r => r.status), [200, 200], '上限の中のものは保留して通す');
      assert.deepEqual(gate.stats(), { held: 2, timedOut: 0, gone: 0, full: 1 });
      assert.equal(gate.waiting, 0);
    } finally { await new Promise(resolve => server.close(resolve)); }
    t.ok('門: 同時に保留する数に上限がある。超えた呼び出しは待たせず full（503）、上限の中のものは通す', true);
  }
  // ---- 中継（OpenCode）の合言葉: 前のサーバーの値を引き継げば、付け直しの後の呼び出しの認証が通る（保留した後に 401 にならない）
  {
    const { createOpencodeRelay } = await import('../../core/opencode-relay.mjs');
    const previous = createOpencodeRelay({ secret: 'a'.repeat(48) });
    const fresh = createOpencodeRelay();   // 新しいサーバーは起動の時点では別の合言葉
    const call = async (relay, token) => {
      let status = null;
      const res = { writeHead(code) { status = code; }, end() {} };
      await relay.handle({ headers: { authorization: `Bearer ${token}` }, method: 'GET' }, res, new URL('http://x/mcp/opencode/blocked?account=login'));
      return status;
    };
    const token = previous.token('login');
    assert.equal(await call(fresh, token), 401, '付け直しの前は、前のサーバーの合言葉の呼び出しを通さない');
    fresh.adoptSecret(previous.secret);   // 付け直し（opencode.mjs の adopt）。門が開くのはこの後
    assert.notEqual(await call(fresh, token), 401, '付け直しの後は、前のサーバーの合言葉の呼び出しが認証を通る');
    t.ok('OpenCode の中継: 付け直しの後は前のサーバーの合言葉で認証が通る（保留した呼び出しが、門が開いた後に 401 にならない）', true);
  }

  // ---- 2. 本物のサーバー
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-hold-'));
  let server = null;
  try {
    const port = await freePort();
    const startedAt = Date.now();
    // PLEIAD_TEST_*: 試験用のつまみ。門を開くのを遅らせる・保留の同時の数の上限を 3 にする
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PORT: String(port), PLEIAD_TEST_BOOT_HOLD_MS: String(HOLD_MS), PLEIAD_TEST_BOOT_HOLD_MAX: '3' }, dataDir, lazy: true, timeoutMs: 120_000 });
    // 最初に受け付けた時点（これより前はつなげない = ECONNREFUSED）
    let firstAccept = null;
    for (;;) {
      if (await accepts(port)) { firstAccept = Date.now() - startedAt; break; }
      if (server.child.exitCode !== null) throw new Error(`サーバーが終わった\n${server.tail()}`);
      await sleep(5);
    }
    // 画面の API は、起動の途中（serving になる前）だけ 503。重い段が終わった後は門が閉じていても通常どおり答える（状態は読み終わっている）ので、待ち受け直後に送る
    const api = request(port, '/api/state', { method: 'GET' });
    const mcp = request(port, '/mcp/shell');
    const relay = request(port, '/mcp/opencode/pleiad_shell?account=login');   // OpenCode の中継も MCP の口として保留する
    const agents = request(port, '/mcp/agents');
    await sleep(150);
    const over = request(port, '/mcp/control');   // 4 つ目: 同時の数の上限（3）を超える
    const [heldMcp, heldRelay, heldAgents, refused, plain] = await Promise.all([mcp, relay, agents, over, api]);
    assert.equal(refused.status, 503, `上限を超えた 4 つ目は待たせず 503: ${JSON.stringify(refused)}`);
    assert.ok(refused.ms < HOLD_MS * 0.5, `上限を超えた呼び出しはすぐ返る: ${refused.ms}ms`);
    for (const [label, got] of [['/mcp/opencode', heldRelay], ['/mcp/agents', heldAgents]]) {
      assert.equal(got.status, 401, `${label} も保留の後に答えた（接続拒否・503 ではない）: ${JSON.stringify(got)}`);
      assert.ok(got.ms >= HOLD_MS * 0.5, `${label} は準備が終わるまで答えない: ${got.ms}ms`);
    }
    assert.equal(heldMcp.status, 401, `保留の後に答えた（未知のトークンは 401。接続拒否・503 ではない）: ${JSON.stringify(heldMcp)}`);
    assert.ok(heldMcp.ms >= HOLD_MS * 0.5, `起動の最中に届いた MCP の呼び出しは、準備が終わるまで答えない: ${heldMcp.ms}ms\n${server.tail(20)}`);
    assert.equal(plain.status, 503, `MCP でない呼び出しは、準備が終わるまで 503: ${JSON.stringify(plain)}`);

    await server.ready();
    const stages = server.lines(/boot stages ms/)[0]?.line ?? '';
    const at = key => Number(new RegExp(`${key}=(\\d+)`).exec(stages)?.[1]);
    assert.ok(at('listen') < at('setup'), `待ち受けは重い段（setup・turns・tasks・worktrees）より前: ${stages}`);
    assert.ok(at('listen') < at('turns') && at('listen') < at('tasks') && at('listen') < at('worktrees'), stages);
    const gateLine = server.lines(/MCP gate opened/)[0]?.line ?? '';
    assert.match(gateLine, /held 3 calls/, `起動の最中に保留した数がログに出る: ${gateLine}`);
    assert.match(gateLine, /refused over the limit 1\b/, `上限に当たった数がログに出る: ${gateLine}`);

    // 準備が終わった後は、保留せずに通常どおり答える
    const after = await request(port, '/mcp/shell');
    assert.equal(after.status, 401);
    assert.ok(after.ms < HOLD_MS * 0.5, `準備が終わった後は待たない: ${after.ms}ms`);
    t.ok(`本物のサーバー: 重い段より前から待ち受け（${firstAccept} ms）、起動の最中の MCP の呼び出しは保留して準備の後に答える（${heldMcp.ms} ms 待った）。MCP でない呼び出しは 503`, true, stages);
  } finally {
    await server?.stop().catch(() => {});
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }

  // ---- 3. 保留の時間の上限: 過ぎたら 503（これまでと同じ失敗）。本物のサーバーで、上限を 500ms に縮めて確かめる
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-limit-'));
    let limited = null;
    try {
      const port = await freePort();
      limited = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PORT: String(port), PLEIAD_TEST_BOOT_HOLD_MS: '4000', PLEIAD_TEST_BOOT_HOLD_LIMIT_MS: '500' }, dataDir: dir, lazy: true, timeoutMs: 120_000 });
      for (;;) {
        if (await accepts(port)) break;
        if (limited.child.exitCode !== null) throw new Error(`サーバーが終わった\n${limited.tail()}`);
        await sleep(5);
      }
      const out = await request(port, '/mcp/shell');
      assert.equal(out.status, 503, `上限を過ぎたら 503: ${JSON.stringify(out)}`);
      assert.ok(out.ms >= 450 && out.ms < 3500, `上限（500ms）で返った: ${out.ms}ms`);
      await limited.ready();
      const opened = await limited.waitLine(/MCP gate opened/, { ms: 20_000 });
      assert.match(opened.line, /timed out 1\b/);
      t.ok(`保留の上限: 本物のサーバーで、上限を過ぎた呼び出しは 503 で返る（${out.ms} ms）`, true);
    } finally {
      await limited?.stop().catch(() => {});
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- 4. 更新の入れ替わり（main が起こした新サーバー。旧サーバーがポートを手放し、データ置き場の鍵を放すのは後）
  //   旧サーバー = 試験が持つポートの listen と、データ置き場の鍵。新サーバーは鍵を待つより前から待ち受け、旧サーバーがポートを手放した直後に取る
  const { acquireDataLock } = await import('../../core/data-lock.mjs');
  const newServerEnv = port => ({ PLEIAD_BACKENDS: 'fake', PLEIAD_PORT: String(port), PLEIAD_HANDOVER: 'on' });
  const oldListener = async port => {
    const listener = net.createServer(socket => socket.destroy());
    await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(port, '127.0.0.1', resolve); });
    return { close: () => new Promise(resolve => listener.close(resolve)) };
  };
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-switch-'));
    let next = null, releaseLock = null, old = null;
    try {
      const port = await freePort();
      releaseLock = acquireDataLock(dir);
      old = await oldListener(port);
      next = await startServer({ env: newServerEnv(port), dataDir: dir, lazy: true, timeoutMs: 120_000 });
      // 新サーバーが旧サーバーのポートを取りに来てから解放し、起動自体の時間を引き継ぎの計測に含めない。
      await next.waitLine(new RegExp(`port ${port} .*?(?:EADDRINUSE|EACCES)`));
      assert.equal(next.child.exitCode, null, `新サーバーは待っている\n${next.tail()}`);
      // 旧サーバーがポートを手放す。鍵はまだ旧サーバーが持っている（実際の旧サーバーは、この後に後始末をしてから放す）
      const closedAt = Date.now();
      await old.close(); old = null;
      let gap = null;
      for (;;) {
        if (await accepts(port)) { gap = Date.now() - closedAt; break; }
        if (Date.now() - closedAt > 5000) throw new Error(`ポートを手放した後も新サーバーが待ち受けない（鍵の待ちが先に来ている）\n${next.tail()}`);
        await sleep(5);
      }
      assert.ok(gap < 500, `旧サーバーがポートを手放してから新サーバーが受け付けるまで ${gap}ms（鍵を待たない）`);
      // 鍵を待っている間（旧サーバーが後始末している間）に届いた呼び出しは断らず保留し、データには触れない（MCP でないものは 503）
      const pending = request(port, '/mcp/shell');
      const plain = await request(port, '/api/state', { method: 'GET' });
      assert.equal(plain.status, 503, `MCP でない呼び出しは 503: ${JSON.stringify(plain)}`);
      await sleep(1200);
      assert.equal(next.lines(/got the data lock/).length, 0, '鍵はまだ旧サーバーが持っている');
      const heldMs = Date.now() - closedAt;
      const racing = await Promise.race([pending.then(() => 'answered'), sleep(100).then(() => 'waiting')]);
      assert.equal(racing, 'waiting', `鍵を待つ間、MCP の呼び出しは答えず保留する（${heldMs}ms 経過）`);
      releaseLock(); releaseLock = null;   // 旧サーバーが鍵を放した
      const answered = await pending;
      assert.equal(answered.status, 401, `鍵が取れて準備が終わった後に答える（未知のトークンは 401。接続拒否・503 ではない）: ${JSON.stringify(answered)}`);
      assert.ok(answered.ms >= 1000, `鍵を待つ間も保留していた: ${answered.ms}ms`);
      await next.ready();
      t.ok(`更新の入れ替わり: 旧サーバーがポートを手放して ${gap} ms で新サーバーが受け付け（鍵はまだ旧サーバーが持っている）、鍵を待つ間の MCP の呼び出しは保留して準備の後に答える（${answered.ms} ms）`, true);
    } finally {
      releaseLock?.();
      await old?.close().catch(() => {});
      await next?.stop().catch(() => {});
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  // 失敗の道: 鍵が取れなければ、取ったポートをすぐ手放して終わる（main は旧サーバーへ戻る）
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-lockfail-'));
    let next = null, releaseLock = null, again = null;
    try {
      const port = await freePort();
      releaseLock = acquireDataLock(dir);   // 旧サーバーが鍵を放さない
      next = await startServer({ env: { ...newServerEnv(port), PLEIAD_TEST_LOCK_WAIT_MS: '1500' }, dataDir: dir, lazy: true, timeoutMs: 120_000 });
      for (;;) {
        if (await accepts(port)) break;
        if (next.child.exitCode !== null) throw new Error(`サーバーが早く終わった\n${next.tail()}`);
        await sleep(5);
      }
      const pending = request(port, '/mcp/shell');
      const exited = await new Promise(resolve => { if (next.child.exitCode !== null) resolve(next.child.exitCode); else next.child.once('exit', resolve); });
      const endedAt = Date.now();
      assert.equal(exited, 1, `鍵が取れなければ失敗で終わる\n${next.tail()}`);
      assert.match(next.tail(30), /releasing port/, '取ったポートを手放す旨がログに出る');
      assert.equal(await accepts(port), false, '終わった後はポートが閉じている');
      // main が旧サーバーへ戻る: 旧サーバーが同じポートをすぐ取り直せる
      again = await oldListener(port);
      assert.ok(Date.now() - endedAt < 1000, '手放したポートをすぐ取り直せる');
      const cut = await pending;
      assert.ok(cut.error, `保留していた呼び出しは切れる（応答は出さない）: ${JSON.stringify(cut)}`);
      t.ok('鍵が取れなかった新サーバーは、取ったポートをすぐ手放して失敗で終わり、旧サーバーが同じポートを取り直せる', true);
    } finally {
      releaseLock?.();
      await again?.close().catch(() => {});
      await next?.stop().catch(() => {});
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  // 取り消し（cancelPrelaunch: 旧サーバーが止まらなかったので、先に起こした新サーバーを止める）: ポートを待っている・取った後のどちらでも、止めればすぐ手放す
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-mcp-boot-cancel-'));
    let next = null, releaseLock = null, again = null;
    try {
      const port = await freePort();
      releaseLock = acquireDataLock(dir);
      next = await startServer({ env: newServerEnv(port), dataDir: dir, lazy: true, timeoutMs: 120_000 });
      for (;;) {
        if (await accepts(port)) break;
        if (next.child.exitCode !== null) throw new Error(`サーバーが早く終わった\n${next.tail()}`);
        await sleep(5);
      }
      const cancelledAt = Date.now();
      await new Promise(resolve => { next.child.once('exit', resolve); next.child.kill(); });   // desktop/switch.cjs の cancelPrelaunch と同じ（process.kill）
      again = await oldListener(port);
      assert.ok(Date.now() - cancelledAt < 3000, `止めたらポートをすぐ手放す: ${Date.now() - cancelledAt}ms`);
      t.ok('先に起こした新サーバーを止める（取り消し）と、取っていたポートをすぐ手放し、旧サーバーが取り直せる', true);
    } finally {
      releaseLock?.();
      await again?.close().catch(() => {});
      await next?.stop().catch(() => {});
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
