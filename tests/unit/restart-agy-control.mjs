// 途中でサーバーを止めて起こし直す: 保持役に載せて付け直した agy から、pleiad_control を呼べる。
//
// 起こし直しで会話の口（pleiad_control など）は札のトークンで開き直す。付け直した同じ agy の中継は古い URL・トークンのままなので、
// そのまま呼んで応答が返ることを確かめる（Issue #227）。もう 1 つの backend のネイティブ一覧はゲートで止め、
// 冷えた一覧を待っても pleiad_control が止まらないこと（0.43 系で 60 秒の時間切れになった条件）も確かめる。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { installRestartMode, uninstallRestartMode } from '../lib/restart.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

export const name = 'restart-agy-control';
export const title = '途中でサーバーを止めて起こし直す: 付け直した agy から pleiad_control を呼べる';

const WAIT_MS = 30_000;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(25);
  }
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-restart-agy-control-')));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const work = path.join(scratch, 'work');
  const pidFile = path.join(scratch, 'agy-pids.json');
  const argsFile = path.join(scratch, 'agy-args.json');
  await fs.mkdir(work, { recursive: true });
  const gates = await createFakeGates(scratch);
  // モデルの一覧を固定する（起こし直しの前後で、届いた一覧のために agy を起こし直さない）
  const dir = path.join(dataDir, 'antigravity');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'models.json'), JSON.stringify({
    rows: [{ id: 'fake-flash-high', label: 'Fake Flash (High)' }],
    defaultLabel: 'Fake Flash (High)', fetchedAt: Date.now(),
  }));
  uninstallRestartMode();
  const controller = installRestartMode({ trigger: 'manual' });
  const env = {
    PLEIAD_BACKENDS: 'antigravity,fake', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests', 'lib', 'fake-agy.mjs')}"`, PLEIAD_RUNTIME_ROOT: root,
    FAKE_AGY_PID_FILE: pidFile, FAKE_AGY_ARGS_FILE: argsFile, FAKE_AGY_GATE_DIR: gates.env.PLEIAD_FAKE_GATE_DIR,
    PLEIAD_FAKE_GATE_DIR: gates.env.PLEIAD_FAKE_GATE_DIR, PLEIAD_FAKE_LIST_GATE: 'native-list-hold',
  };
  let holderPid = null, server = null, c = null;
  try {
    const found = await ensureHolder({ dataDir, root, mode: 'detached', idleMs: 60_000, timeoutMs: 20_000 });
    holderPid = ownPid(found.pid);
    found.client.close();

    server = await startServer({ env, dataDir, timeoutMs: 30_000 });
    c = await open({ port: server.port, token: server.token, autoAllow: true });

    const first = await c.runTurn({ backend: 'antigravity', cwd: work, prompt: 'plain' }, { ms: WAIT_MS });
    assert.equal(first.outcome, 'ok', server.tail(10));
    const sessionId = first.sessionId;

    const running = c.runTurn({ backend: 'antigravity', sessionId, cwd: work, prompt: 'gated:control-restart' }, { ms: WAIT_MS * 2 });
    const started = await c.waitFor(event => event.type === 'tool.start' && event.sessionId === sessionId, { ms: WAIT_MS, from: 0 });
    assert.ok(started);
    await until(async () => (await c.cmd('running')).turns.some(turn => turn.sessionId === sessionId && turn.held), WAIT_MS, 'ターンが保持役に載る');
    await sleep(800);

    server = await controller.restart();
    assert.equal(controller.restarts, 1);
    await gates.open('control-restart');
    const turn = await running;
    assert.equal(turn.outcome, 'ok', server.tail(10));

    const control = await c.runTurn({
      backend: 'antigravity', sessionId, cwd: work, mode: 'yolo',
      prompt: 'mcp-call:pleiad_control_call_op {"op":"todos.list","args":{}}',
    }, { ms: 20_000 });
    const output = control.events.filter(event => event.type === 'text.delta').map(event => event.text).join('');
    t.ok('起こし直しで付け直した同じ agy から pleiad_control（todos.list）が返る',
      control.outcome === 'ok' && output.includes('"items"') && !/Pleiad|timeout|aborted|unreachable|届きません/i.test(output),
      JSON.stringify({ outcome: control.outcome, output: output.slice(0, 500), tools: control.events.filter(event => event.type === 'tool.start' || event.type === 'tool.result').slice(0, 4) }));
    await gates.open('native-list-hold');
    assert.ok(!server.tail(300).includes('[unhandledRejection]'), server.tail(20));
  } finally {
    c?.close();
    await server?.stop().catch(() => {});
    if (holderPid && alive(holderPid)) {
      const probe = await connectHolder({ dataDir, root }).catch(() => null);
      probe?.shutdown();
      probe?.close();
      await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
    }
    uninstallRestartMode();
    await cleanupTestHolder(dataDir, root).catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
