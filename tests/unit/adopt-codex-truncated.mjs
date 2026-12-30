import assert from 'node:assert/strict';
import path from 'node:path';
import { startHolder, waitFor } from '../lib/holder-harness.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { open } from '../lib/ws-client.mjs';
import { readAgentTasks } from '../lib/data-store.mjs';

export const name = 'adopt-codex-truncated';
export const title = '共有の記録の上限を越えた Codex の委譲を引き継ぐ';

export default async function (t) {
  await recover(t, false);
  await recover(t, true);
}

async function recover(t, finishWhileDown) {
  const h = await startHolder({ spool: true, maxRecordBytes: 2048, maxSpoolBytes: 8192 });
  const gates = await createFakeGates(h.dir);
  const env = { ...gates.env, PLEIAD_RUNTIME_ROOT: h.root, PLEIAD_BACKENDS: 'fake,codex',
    HOME: h.dir, USERPROFILE: h.dir, CODEX_HOME: path.join(h.dir, '.codex'),
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"` };
  const shared = () => h.holder.snapshot().children.find(c => c.id === 'codex-app-server');
  const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
  let server, c;
  async function start() {
    server = await startServer({ env, dataDir: h.dataDir, timeoutMs: 40000 });
    c = await open({ port: server.port, token: server.token, autoAllow: true });
  }
  try {
    await start();
    const parent = await c.runTurn({ backend: 'fake', cwd: h.dir, prompt: prompt('pleiad_delegate',
      { kind: 'mechanical', backend: 'codex', task: 'gate:long' }) });
    const { taskId } = JSON.parse(c.events.find(e => e.type === 'tool.result' && e.sessionId === parent.sessionId).text);
    const row = () => readAgentTasks(h.dataDir)[taskId];
    await c.waitFor(e => e.type === 'tool.start' && e.sessionId === row()?.sessionId, { ms: 20000 });
    await waitFor(() => Object.values(shared()?.label?.turns ?? {}).some(card => card.backendCard?.turnId));
    const mark = Math.min(...Object.values(shared().marks));
    assert.ok(shared().first <= mark);
    // 別の会話の出力で、受領済みでも古い印が押し出される。
    await c.runTurn({ backend: 'codex', cwd: h.dir, prompt: 'x'.repeat(320) });
    await waitFor(() => shared().first > mark && shared().acked >= shared().first);
    assert.equal(shared().truncated, true);
    c.close();
    await server.stop();
    if (finishWhileDown) {
      // サーバーが居ない間に子が終了し、完了の行まで後続の応答で落ちる。
      const { client, events } = await h.connect();
      const { id, seq } = shared();
      await client.attach(id, { from: seq + 1 });
      await gates.open('long');
      await waitFor(() => events.lines(id).some(m => m.method === 'turn/completed'));
      const end = shared().seq;
      client.write(id, JSON.stringify({ method: 'thread/list', id: 'x'.repeat(9000), params: {} }) + '\n');
      await waitFor(() => shared().first > end);
      client.close();
    }
    await start();
    if (!finishWhileDown) {
      assert.equal(row().status, 'running');
      await gates.open('long');
    }
    await waitFor(() => row().notification === 'sent', 20000, 'completion');
    assert.equal(row().status, 'completed');
    assert.equal(row().result, 'start end long');
    await waitFor(async () => !(await c.cmd('running')).turns.some(turn => turn.sessionId === parent.sessionId));
    if (!finishWhileDown) assert.equal(c.events.filter(e => e.type === 'turnEnd' && e.sessionId === row().sessionId).length, 1);
    const notices = (await c.cmd('loadSession', { sessionId: parent.sessionId })).messages.filter(m => m.internalTaskNotice);
    assert.equal(notices.length, 1);
    assert.match(notices[0].text, /start end long/);
    const from = c.mark();
    await c.runTurn({ sessionId: parent.sessionId, prompt: prompt('pleiad_task_send', { taskId, message: 'continue' }) });
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === row().sessionId, { from, ms: 20000 });
    t.ok(`${finishWhileDown ? '完了の行まで欠けた' : '再起動後に終わった'}子の最後の返答が一度届き、続きも送れる`, true);
  } finally {
    c?.close();
    await server?.stop();
    await h.stop();
  }
}
