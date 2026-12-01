// 起動で拾った外部 MCP の子（前のサーバーが保持役に残したもの）を、使わないなら本当に止める（本物の保持役と使い捨ての子）。
//
// 保持役は sub の無い親の kill を黙って捨てる（core/holder/holder.mjs の kill）。起動で拾った子は新しいサーバーの接続に sub が無いので、
// 付けずに kill すると子が残り続けた（node_repl.exe が更新のたびに溜まった）。止める側（core/holder/client.mjs の stopChild）が先に attach する。
import assert from 'node:assert/strict';
import path from 'node:path';
import { startHolder, fakeChild, waitFor, isAlive } from '../lib/holder-harness.mjs';
import { createContextBridge } from '../../core/context-bridge.mjs';

export const name = 'context-held-stop';
export const title = '起動で拾った MCP の子: 付けていない子への kill は保持役が捨てる・札の壊れた子と重複は直ちに止める・worktree を消す前とアプリの終了で止めて記録を捨てる・更新の終わりは止めない';

const init = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1.0.0' } };
const labelOf = (key, cwd, withInit = true) => ({ k: 'mcp', v: 1, key, serverId: key, name: key, cwd, ...(withInit ? { init } : {}) });

/** 前のサーバー（接続 A）が MCP の子を起こして終わった状態を作る。戻りは id -> pid */
async function previousServer(h, specs) {
  const a = await h.connect();
  for (const { id, label } of specs) assert.equal(a.client.spawn({ ...fakeChild(id, 'echo'), label, keepMs: 10 * 60_000 }), true);
  const pids = {};
  for (const { id } of specs) pids[id] = (await waitFor(() => a.events.lines(id).find(line => line.ready), 8000, `${id} ready`)).pid;
  a.client.close();
  await waitFor(() => !h.holder.snapshot().connected, 8000, 'the previous server left');
  return pids;
}

async function withHolder(fn) {
  const h = await startHolder();
  const saved = { root: process.env.AGENT_HOST_RUNTIME_ROOT, mcp: process.env.AGENT_HOST_MCP_HOLDER };
  process.env.AGENT_HOST_RUNTIME_ROOT = h.root;
  delete process.env.AGENT_HOST_MCP_HOLDER;
  const bridges = [];
  try { await fn(h, options => { const bridge = createContextBridge({ dataDir: h.dataDir, ...options }); bridges.push(bridge); return bridge; }); }
  finally {
    for (const bridge of bridges) await bridge.dispose({ keepHeld: true }).catch(() => {});
    if (saved.root === undefined) delete process.env.AGENT_HOST_RUNTIME_ROOT; else process.env.AGENT_HOST_RUNTIME_ROOT = saved.root;
    if (saved.mcp !== undefined) process.env.AGENT_HOST_MCP_HOLDER = saved.mcp;
    await h.stop();
  }
}

const recorded = (h, id) => h.holder.snapshot().children.some(c => c.id === id);
const killLogged = (h, id) => h.logs.some(line => line.includes(`child ${id}: kill`));

export default async function (t) {
  // 起動で拾う: 札に initialize の結果が無い子と、同じ鍵の 2 つ目は直ちに止める。worktree を消す前（closeUnder）とアプリの終了（dispose）は残りを止める
  await withHolder(async (h, bridgeOf) => {
    const work = path.join(h.dir, 'worktree');
    const other = path.join(h.dir, 'other');
    const pids = await previousServer(h, [
      { id: 'mcp-noinit', label: labelOf('k-noinit', other, false) },
      { id: 'mcp-dup1', label: labelOf('k-dup', other) },
      { id: 'mcp-dup2', label: labelOf('k-dup', other) },
      { id: 'mcp-wt', label: labelOf('k-wt', work) },
      { id: 'mcp-quit', label: labelOf('k-quit', other) },
    ]);
    const lines = [];
    const bridge = bridgeOf({ log: line => lines.push(line) });
    assert.equal(await bridge.adoptHeld(), 3);
    await waitFor(() => !isAlive(pids['mcp-noinit']) && !isAlive(pids['mcp-dup2']), 8000, 'unusable and duplicate children stopped');
    await waitFor(() => !recorded(h, 'mcp-noinit') && !recorded(h, 'mcp-dup2'), 8000, 'their records released');
    assert.equal(isAlive(pids['mcp-dup1']) && isAlive(pids['mcp-wt']) && isAlive(pids['mcp-quit']), true);
    t.ok('起動で拾った子のうち、札の壊れた子と同じ鍵の 2 つ目は直ちに止まり、記録も消える（拾った子は残る）', true);

    // 終わったプロセスは、握られた handle が閉じるまで pid で開ける（Windows）。release も口を通って届くので、どちらも待って見る
    assert.equal(await bridge.closeUnder(work), 1);
    assert.equal(killLogged(h, 'mcp-wt'), true);
    await waitFor(() => !isAlive(pids['mcp-wt']) && !recorded(h, 'mcp-wt'), 8000, 'mcp-wt stopped and released');
    assert.equal(isAlive(pids['mcp-dup1']) && isAlive(pids['mcp-quit']), true);
    t.ok('worktree を消す前（closeUnder）は、その中を cwd にする拾った子だけを止めて待つ', true);

    await bridge.dispose();
    assert.equal(killLogged(h, 'mcp-dup1') && killLogged(h, 'mcp-quit'), true);
    await waitFor(() => !isAlive(pids['mcp-dup1']) && !isAlive(pids['mcp-quit']), 8000, 'mcp-dup1 and mcp-quit stopped');
    await waitFor(() => !recorded(h, 'mcp-dup1') && !recorded(h, 'mcp-quit'), 8000, 'their records released');
    t.ok('アプリの終了（dispose）は、起動で拾ってまだ使っていない子も止めて記録を捨てる', true);
  });

  // 原因の切り分け: 新しい親が付けずに送った kill は、保持役が黙って捨てる（子は生きたまま）。付けてから止めれば止まる
  await withHolder(async h => {
    const pids = await previousServer(h, [{ id: 'mcp-orphan', label: labelOf('k-orphan', h.dir) }]);
    const b = await h.connect();
    b.client.kill('mcp-orphan', { tree: true });
    // 同じ接続の後の依頼の答えが来た時点で、kill は保持役に届いて処理済み（フレームは順に処理される）
    await b.client.replay('mcp-orphan', 1, 1);
    assert.equal(killLogged(h, 'mcp-orphan'), false);
    assert.equal(isAlive(pids['mcp-orphan']), true);
    assert.equal(await b.client.stopChild('mcp-orphan'), true);
    assert.equal(killLogged(h, 'mcp-orphan'), true);
    await waitFor(() => !isAlive(pids['mcp-orphan']) && !recorded(h, 'mcp-orphan'), 8000, 'mcp-orphan stopped and released');
    t.ok('付けていない子への kill は保持役が捨てる。stopChild は先に付けてから止め、止まったのを見て記録を捨てる', true);
  });

  // 更新・落ちたとき（dispose keepHeld）は、拾った子を止めない（次のサーバーが拾う）
  await withHolder(async (h, bridgeOf) => {
    const pids = await previousServer(h, [{ id: 'mcp-keep', label: labelOf('k-keep', h.dir) }]);
    const bridge = bridgeOf();
    assert.equal(await bridge.adoptHeld(), 1);
    await bridge.dispose({ keepHeld: true });
    assert.equal(killLogged(h, 'mcp-keep'), false);
    assert.equal(isAlive(pids['mcp-keep']), true);
    assert.equal(recorded(h, 'mcp-keep'), true);
    t.ok('サーバーの終わり（keepHeld）は拾った子を止めず、記録も残す', true);
  });
}
