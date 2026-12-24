import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { holderSource } from '../../core/adopt.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HeldMcpTransport, readHeldMcpChildren } from '../../core/context-mcp-held.mjs';

export const name = 'context-mcp-held';
export const title = '保持役の MCP の口: 接続が切れた後も、閉じると子を止めて記録を捨てる';
const tick = () => new Promise(resolve => setImmediate(resolve));

/** 保持役の口（core/holder/client.mjs の HolderClient）の身代わり。kill したら子の exit を返す */
function fakeClient() {
  const client = new EventEmitter();
  client.sent = [];
  const note = (t, extra) => { client.sent.push({ t, ...extra }); return true; };
  Object.assign(client, {
    write: (id, data) => note('write', { id, data }),
    kill: (id, options) => { note('kill', { id, ...options }); setImmediate(() => client.emit('exit', { id, code: null, signal: 'SIGKILL' })); return true; },
    ack: (id, seq) => note('ack', { id, seq }),
    label: (id, label) => note('label', { id, label }),
    release: id => note('release', { id }),
    attach: async (id, { from } = {}) => { note('attach', { id, from }); return null; },
  });
  return client;
}
const listeners = client => ['out', 'exit', 'disconnect'].reduce((n, e) => n + client.listenerCount(e), 0);

export default async function (t) {
  {
    const client = fakeClient();
    const transport = new HeldMcpTransport({ id: 'mcp-a', source: holderSource(client, { id: 'mcp-a' }, { spawned: true }) });
    const received = [];
    let closed = 0;
    transport.onmessage = m => received.push(m);
    transport.onclose = () => { closed++; };
    await transport.start();
    await transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const sentId = JSON.parse(client.sent.find(f => f.t === 'write').data).id;
    client.emit('out', { id: 'mcp-a', seq: 1, line: JSON.stringify({ jsonrpc: '2.0', id: sentId, result: {} }) });
    await tick();
    assert.deepEqual(received, [{ jsonrpc: '2.0', id: 1, result: {} }]);
    await transport.close();
    await tick();
    assert.deepEqual(client.sent.filter(f => f.t !== 'write' && f.t !== 'ack').map(f => f.t), ['kill', 'release']);
    assert.equal(closed, 1);
    assert.equal(listeners(client), 0);
    t.ok('閉じると子を木ごと止め、止まってから記録を捨て、読みの列を終えて onclose を 1 回出す', true);
  }
  {
    // 起こした時の口が切れていた（保持役の親の入れ替わり）: 切れた口へ kill・release を出さず、今の口で付けてから止める
    const dead = fakeClient();
    dead.connected = false;
    const live = fakeClient();
    live.connected = true;
    live.stopChild = async (id, options) => { live.sent.push({ t: 'stopChild', id, from: options.from }); return true; };
    const transport = new HeldMcpTransport({ id: 'mcp-c', source: holderSource(dead, { id: 'mcp-c' }, { spawned: true }), relink: async () => live });
    await transport.start();
    await transport.close();
    await tick();
    assert.deepEqual(dead.sent.filter(f => f.t !== 'write' && f.t !== 'ack').map(f => f.t), []);
    assert.deepEqual(live.sent.map(f => f.t), ['stopChild']);
    assert.equal(live.sent[0].id, 'mcp-c');
    assert.equal(listeners(dead), 0);
    t.ok('口が切れた後の close は、切れた口へ出さず、取り直した口の stopChild で止めて記録を捨てる', true);
  }
  {
    // 置き場の指定（PLEIAD_RUNTIME_ROOT）が無い起動（npm start・WSL のサーバー）でも、既定の置き場を見る。保持役が居なければ空
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-mcp-held-'));
    try {
      const read = await readHeldMcpChildren({ dataDir, root: undefined });
      t.ok('置き場の指定が無くても投げず、保持役が居なければ空を返す（holderLink needs dataDir and root を出さない）', read.client === null && read.children.length === 0);
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  }
}
