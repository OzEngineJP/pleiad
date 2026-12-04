// 外部 MCP の子が、保持役の口が切れてつなぎ直された後でも、会話の終わりに木ごと止まる（Issue #238）。
//
// 保持役の親は常に 1 つで、後から合格した方が勝ち、古い親の口は切られる。MCP の口（HeldMcpTransport）は子を起こした時の口を持ち続けるので、
// 口が切れた後の閉じ方（kill・release）は切れた口へ出て捨てられ、子が保持役に残り続けた。保持役の keepMs は親が居る間は働かない。
// 本物の保持役と本物の MCP（tests/lib/stdio-mcp.mjs。孫のプロセスも起こす）で、閉じた後に子・孫・記録が残らないことを見る。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHolder, waitFor, isAlive } from '../lib/holder-harness.mjs';
import { createContextBridge } from '../../core/context-bridge.mjs';
import { holderLink } from '../../core/holder/link.mjs';
import { hash } from '../../core/context-runtime.mjs';

export const name = 'context-held-relink';
export const title = '外部 MCP の子: 保持役の口が切れてつなぎ直された後も、会話の終わり（idle）で子と孫が止まり記録が消える';

const FIXTURE = fileURLToPath(new URL('../lib/stdio-mcp.mjs', import.meta.url));

export default async function (t) {
  const h = await startHolder();
  const saved = { root: process.env.AGENT_HOST_RUNTIME_ROOT, mcp: process.env.AGENT_HOST_MCP_HOLDER };
  process.env.AGENT_HOST_RUNTIME_ROOT = h.root;
  delete process.env.AGENT_HOST_MCP_HOLDER;
  const bridge = createContextBridge({ dataDir: h.dataDir, warmIdleMs: 300 });
  const host = http.createServer(bridge.handle);
  try {
    await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${host.address().port}`;
    const pidFile = path.join(h.dir, 'grandchild.pid');
    const cwd = path.join(h.dir, 'cwd');
    fs.mkdirSync(cwd, { recursive: true });
    const item = { id: 'relink', name: 'relink', origins: [{ source: 'claude' }], definition: { command: process.execPath, args: [FIXTURE], env: { MCP_TEST_CHILD_PID: pidFile } } };
    const port = await bridge.open({ runtime: { owners: { mcp: 'ply' }, policy: { cwd }, prompt: '', skills: [], servers: [item], report: { entries: [{ id: 'relink' }] } }, origin, isActive: () => true });
    const rpc = async (method, params = {}) => (await (await fetch(port.url, { method: 'POST', headers: { ...port.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
    const called = await rpc('tools/call', { name: `m_${hash(['relink', 'echo']).slice(0, 24)}`, arguments: {} });
    assert.equal(called.content[0].text, 'stdio-result');

    const child = h.holder.snapshot().children.find(c => c.id.startsWith('mcp-'));
    assert.ok(child?.pid && child.alive, 'the MCP child runs in the holder');
    const grandchild = Number(await waitFor(() => { try { return fs.readFileSync(pidFile, 'utf8'); } catch { return ''; } }, 8000, 'grandchild pid'));
    assert.equal(isAlive(child.pid) && isAlive(grandchild), true);

    // 後から合格した親（別のサーバー・つなぎ直し）が勝ち、この接続は切られる
    const link = await holderLink({ dataDir: h.dataDir, root: h.root, launch: false });
    const newer = await h.connect();
    await waitFor(() => !link.connected, 8000, 'the old parent was replaced');
    t.ok('保持役の親が入れ替わると、MCP の口が持つ接続は切れる（子は保持役に残る）', isAlive(child.pid));

    await port.close();
    await waitFor(() => !isAlive(child.pid) && !isAlive(grandchild), 8000, 'MCP child and grandchild stopped after the conversation ended');
    await waitFor(() => !h.holder.snapshot().children.some(c => c.id === child.id), 8000, 'the record was released');
    t.ok('口が切れた後に会話が終わっても、idle で子と孫が止まり、保持役の記録も消える', true);
    newer.client.close();
  } finally {
    await bridge.dispose().catch(() => {});
    host.closeAllConnections?.();
    await new Promise(resolve => host.close(resolve));
    if (saved.root === undefined) delete process.env.AGENT_HOST_RUNTIME_ROOT; else process.env.AGENT_HOST_RUNTIME_ROOT = saved.root;
    if (saved.mcp !== undefined) process.env.AGENT_HOST_MCP_HOLDER = saved.mcp;
    await h.stop();
  }
}
