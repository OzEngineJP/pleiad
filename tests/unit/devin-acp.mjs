import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { DevinAcp, MAX_DEVIN_FRAME_BYTES } from '../../core/backends/devin-acp.mjs';

export const name = 'devin-acp';
export const title = 'Devin ACP JSON-RPC framing, callbacks, timeouts and process lifecycle';

const fake = fileURLToPath(new URL('../lib/fake-devin.mjs', import.meta.url));
const LAUNCH_TIMEOUT_MS = 15_000;
const launch = (stateDir, callbacks = {}) => new DevinAcp({
  command: [process.execPath, fake], cwd: process.cwd(), env: { ...process.env, FAKE_DEVIN_STATE_DIR: stateDir }, timeoutMs: LAUNCH_TIMEOUT_MS, ...callbacks,
});

export default async function test(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-devin-acp-'));
  const updates = [];
  const gone = [];
  const rpc = launch(root, { onUpdate: (params) => updates.push(params), onRequest: async (method, params, { signal }) => {
    assert.equal(method, 'session/request_permission');
    assert.equal(typeof params.toolCall.toolCallId, 'string');
    assert.equal(signal.aborted, false);
    const selected = params.options.find(option => option.kind === 'reject_once');
    assert.ok(selected && typeof selected.name === 'string');
    return { outcome: { outcome: 'selected', optionId: selected.optionId } };
  }, onGone: (error) => gone.push(error) });
  try {
    const initialized = await rpc.start();
    assert.equal(initialized.protocolVersion, 1);
    assert.ok(Number.isInteger(rpc.pid));
    assert.equal(rpc.alive, true);
    const { sessionId } = await rpc.call('session/new', { cwd: process.cwd(), mcpServers: [] });
    assert.match(sessionId, /^devin-fixture-/);
    await rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[multi-utf8] hello' }] });
    assert.ok(updates.some((p) => p.sessionId === sessionId && p.update.content?.text === '日本語🙂'));
    assert.ok(updates.filter((p) => p.sessionId === sessionId).length >= 3);
    const loaded = await rpc.call('session/load', { sessionId });
    assert.equal(loaded.sessionId, sessionId);
    assert.ok((await rpc.call('session/list', {})).sessions.some((s) => s.sessionId === sessionId));
    const decision = await rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[permission]' }] });
    assert.deepEqual(decision.permissionResult, { outcome: { outcome: 'selected', optionId: 'reject_once' } });
    await assert.rejects(rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[slow]' }] }, { timeoutMs: 20 }), /timed out/);
    t.ok('initialize・session RPC・通知全体・マルチバイト分割・request応答・timeout', true);
  } catch (error) {
    t.ok('initialize・session RPC・通知全体・マルチバイト分割・request応答・timeout', false, error.stack);
  } finally { await rpc.close(); }
  assert.equal(rpc.alive, false);
  assert.equal(gone.length, 0, 'planned close does not report unexpected process loss');
  await assert.rejects(rpc.start(), /closed/);
  t.ok('正常 close 後の start は古い initialize 成功を返さない', true);

  const reopened = launch(root);
  try {
    await reopened.start();
    assert.equal((await reopened.call('session/list', {})).sessions.length, 1);
    t.ok('fake fixture はプロセスをまたいで session list を保持', true);
  } catch (error) { t.ok('fake fixture はプロセスをまたいで session list を保持', false, error.stack); }
  finally { await reopened.close(); }

  // 設定の値の断り（-32602）には、どの設定かだけの印を付ける。message は伏せて切った文だけを載せる（data は載せない）
  const configRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-devin-acp-config-'));
  const config = launch(configRoot);
  try {
    await config.start();
    const { sessionId } = await config.call('session/new', { cwd: process.cwd(), mcpServers: [] });
    const refused = await config.call('session/set_config_option', { sessionId, configId: 'model', value: 'swe-2-1-high' }).catch(e => e);
    const otherFailure = await config.call('session/load', { sessionId: 'missing-session' }).catch(e => e);
    t.ok('set_config_option の -32602 は configRejected（configId だけ）を付け、ほかの失敗には付けない',
      refused?.code === -32602 && JSON.stringify(refused.configRejected) === JSON.stringify({ option: 'model' }) && refused.message.includes('swe-2-1-high')
        && otherFailure instanceof Error && !('configRejected' in otherFailure),
      JSON.stringify({ code: refused?.code, message: refused?.message, mark: refused?.configRejected, other: otherFailure?.configRejected }));
  } finally { await config.close(); await fs.rm(configRoot, { recursive: true, force: true }); await fs.rm(root, { recursive: true, force: true }); }

  const racing = launch('');
  try {
    await racing.start();
    const { sessionId } = await racing.call('session/new', { cwd: process.cwd() });
    const pending = racing.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[slow]' }] }, { timeoutMs: 5000 });
    const cancelled = assert.rejects(pending, /closed/);
    await racing.close();
    await cancelled;
    t.ok('close 中の pending request を reject し process tree を終了', !racing.alive);
  } catch (error) { t.ok('close 中の pending request を reject し process tree を終了', false, error.stack); await racing.close(); }

  const startupRace = launch('');
  const starting = startupRace.start().then(() => null, (error) => error);
  await startupRace.close();
  const startupError = await starting;
  assert.ok(startupError);
  assert.equal(startupRace.alive, false);
  t.ok('start/close race reaps the starting child', true);

  const brokenGone = [];
  const broken = launch('', { onGone: (error) => brokenGone.push(error) });
  try {
    await broken.start();
    const { sessionId } = await broken.call('session/new', { cwd: process.cwd() });
    await assert.rejects(broken.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[frame-malformed]' }] }), /Invalid Devin ACP JSON frame/);
    assert.equal(brokenGone.length, 1);
    t.ok('不正 frame は fail closed し pending を reject、onGone は一度だけ', true);
  } catch (error) { t.ok('不正 frame は fail closed し pending を reject、onGone は一度だけ', false, error.stack); }
  finally { await broken.close(); }

  const deadGone = [];
  const dead = launch('', { onGone: (error) => deadGone.push(error) });
  try {
    await dead.start();
    const { sessionId } = await dead.call('session/new', { cwd: process.cwd() });
    await assert.rejects(dead.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[kill]' }] }), /exited/);
    assert.equal(deadGone.length, 1);
    await assert.rejects(dead.start(), /closed/);
    t.ok('予期しない終了は pending reject・onGone 一回', true);
  } catch (error) { t.ok('予期しない終了は pending reject・onGone 一回', false, error.stack); }
  finally { await dead.close(); }

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-devin-boundaries-'));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const permission = { jsonrpc: '2.0', id: 'boundary-request', method: 'session/request_permission', params: { options: [] } };
  const inject = (client, frame) => client.proc.stdout.emit('data', Buffer.from(typeof frame === 'string' ? frame : `${JSON.stringify(frame)}\n`));
  try {
    const largeUpdates = [], drops = [], lost = [];
    const large = launch(scratch, { onUpdate: p => largeUpdates.push(p.update), onDrop: info => drops.push(info), onGone: e => lost.push(e) });
    try {
      await large.start();
      const { sessionId } = await large.call('session/new', { cwd: process.cwd() });
      await large.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[large-edit]' }] });
      const edit = largeUpdates.find(u => u.content?.[0]?.type === 'diff');
      assert.ok(Buffer.byteLength(JSON.stringify(edit)) > 1024 * 1024);
      largeUpdates.length = 0;
      await large.call('session/load', { sessionId });
      assert.deepEqual(largeUpdates.find(u => u.content?.[0]?.type === 'diff').content, edit.content);
      t.ok('1 MiB 超の Edit をライブと session/load 再生で受信できる', true);
      const sent = 'x'.repeat(1024 * 1024 + 1);
      await large.call('session/list', { unused: sent });
      t.ok('1 MiB 超の送信を制限しない', true);

      const block = Buffer.alloc(1024 * 1024, 0x78);
      for (let i = 0; i < 64; i++) large.proc.stdout.emit('data', block);
      assert.equal(large.reader.pending, MAX_DEVIN_FRAME_BYTES);
      large.proc.stdout.emit('data', Buffer.from('x'));
      assert.equal(large.reader.pending, 0);
      assert.deepEqual(drops, [{ reason: 'oversize', bytes: MAX_DEVIN_FRAME_BYTES + 1 }]);
      for (let i = 0; i < 16; i++) large.proc.stdout.emit('data', block);
      assert.equal(large.reader.pending, 0);
      assert.equal(large.alive, true);
      t.ok('改行なしで 64 MiB を超えた時点でバッファーを解放し以後を保持しない', true);
      inject(large, 'tail\n' + JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after drop' } } } }) + '\n');
      assert.equal(drops.length, 1);
      assert.deepEqual(drops[0], { reason: 'oversize', bytes: MAX_DEVIN_FRAME_BYTES + 1 });
      assert.equal(largeUpdates.at(-1).content.text, 'after drop');
      await large.call('session/list', {});
      assert.equal(lost.length, 0);
      t.ok('超過行だけを改行まで捨てて一度通知し、後続通知・RPC と接続を保つ', true);

      // A complete oversize reply can also arrive in a single data event.
      large.timeoutMs = 500;
      const unanswered = large.call('fixture/no-reply', {}, { timeoutMs: 0 });
      const rejected = assert.rejects(unanswered, /timed out after a dropped frame/);
      const id = `pleiad-${large.nextId}`;
      inject(large, JSON.stringify({ jsonrpc: '2.0', id, result: 'x'.repeat(MAX_DEVIN_FRAME_BYTES) }) + '\n');
      await rejected;
      assert.equal(large.pending.has(id), false);
      large.timeoutMs = LAUNCH_TIMEOUT_MS;
      await large.call('session/list', {});
      assert.equal(drops.length, 2);
      t.ok('破棄した応答の期限なし要求も時間切れになり次の要求を送れる', true);

      // The byte boundary includes CR but excludes LF, with UTF-8 split anywhere.
      const suffix = Buffer.from('🙂"}}}}\r\n');
      const prefix = Buffer.from('{"jsonrpc":"2.0","method":"session/update","params":{"update":{"content":{"text":"');
      const exact = Buffer.concat([prefix, Buffer.alloc(MAX_DEVIN_FRAME_BYTES - prefix.length - suffix.length + 1, 0x61), suffix]);
      const split = exact.length - suffix.length + 2;
      large.proc.stdout.emit('data', exact.subarray(0, split));
      large.proc.stdout.emit('data', exact.subarray(split));
      assert.ok(largeUpdates.at(-1).content.text.endsWith('🙂'));
      assert.equal(drops.length, 2);
      t.ok('64 MiB ちょうどの行と CRLF・UTF-8 の途中分割を受け入れる', true);
    } finally { await large.close(); }

    const order = [];
    const ordered = launch('', { onResponse: ({ method, params }) => { if (method === 'session/list') order.push(`response:${params.cwd}`); }, onUpdate: () => order.push('notification') });
    try {
      await ordered.start();
      const response = ordered.call('session/list', { cwd: 'wire-order' });
      inject(ordered, `${JSON.stringify({ jsonrpc: '2.0', id: `pleiad-${ordered.nextId}`, result: { sessions: [] } })}\n${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ordered', update: { sessionUpdate: 'current_mode_update', currentModeId: 'bypass' } } })}\n`);
      await response; order.push('await');
      assert.deepEqual(order, ['response:wire-order', 'notification', 'await']);
      t.ok('onResponse は同一 batch の ACK・通知を await より先に受信順で通知する', true);
    } finally { await ordered.close(); }

    const limited = launch('');
    try {
      await limited.start();
      const { sessionId } = await limited.call('session/new', { cwd: process.cwd() });
      const before = Date.now();
      const failing = limited.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[rate-limit]' }] });
      inject(limited, { jsonrpc: '2.0', id: `pleiad-${limited.nextId}`, error: { code: -32010, message: 'Reached free model rate limit. Your limit will reset in 5 seconds. (trace ID: fixture)', data: { 'cognition.ai/errorKind': 'unavailable', 'cognition.ai/retryable': true } } });
      await assert.rejects(failing, error => {
        assert.equal(error.code, -32010);
        assert.ok(Number.isSafeInteger(error.backendLimit?.resetsAt) && error.backendLimit.resetsAt >= before + 5000 && error.backendLimit.resetsAt <= Date.now() + 5000);
        assert.equal(JSON.stringify(error).includes('fixture'), false);
        return true;
      });
      const plain = limited.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] });
      inject(limited, { jsonrpc: '2.0', id: `pleiad-${limited.nextId}`, error: { code: -32010, message: 'Reached free model rate limit. Your limit will reset in 5 seconds.' } });
      await assert.rejects(plain, error => error.code === -32010 && !Object.hasOwn(error, 'backendLimit'));
      t.ok('retryable 印つき rate limit 応答だけ構造化した解除時刻を残し、印の無い応答には付けない', true);
    } finally { await limited.close(); }

    let lateCalls = 0;
    const late = launch('', { onRequest: () => { lateCalls++; return {}; } });
    try {
      await late.start();
      inject(late, `${JSON.stringify(permission)}\n{not-json}\n`);
      await settle();
      assert.equal(lateCalls, 0);
      assert.equal(late.incoming.size, 0);
      t.ok('同じ chunk の fatal frame 後は queued permission handler を開始しない', true);
    } finally { await late.close(); }

    for (const reason of ['close', 'fail']) {
      let signal, aborted = false, ready;
      const entered = new Promise(resolve => { ready = resolve; });
      const waiting = launch('', { onRequest: (_method, _params, context) => {
        signal = context.signal;
        return new Promise(resolve => { signal.addEventListener('abort', () => { aborted = true; resolve({ outcome: { outcome: 'cancelled' } }); }, { once: true }); ready(); });
      } });
      try {
        await waiting.start(); inject(waiting, permission); await entered;
        if (reason === 'close') await waiting.close(); else inject(waiting, '{not-json}\n');
        await settle();
        assert.equal(signal.aborted, true); assert.equal(aborted, true); assert.equal(waiting.incoming.size, 0);
        t.ok(`${reason} は接続の AbortSignal で実行中の permission handler を解除する`, true);
      } finally { await waiting.close(); }
    }

    const secret = 'SYNTHETIC_ACP_SECRET';
    for (const code of [-32602, 123456]) {
      const callbacks = launch('', { onRequest: () => { throw Object.assign(new Error(`https://invalid.test/?token=${secret}`), { code, data: { token: secret } }); } });
      const wire = [];
      try {
        await callbacks.start();
        const originalWrite = callbacks.proc.stdin.write.bind(callbacks.proc.stdin);
        callbacks.proc.stdin.write = (chunk, ...rest) => { const frame = JSON.parse(String(chunk)); if (frame.error) wire.push(frame.error); return originalWrite(chunk, ...rest); };
        const { sessionId } = await callbacks.call('session/new', { cwd: process.cwd() });
        await assert.rejects(callbacks.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '[permission]' }] }), error => error.message.includes('Devin ACP client request failed') && !error.message.includes(secret) && !error.message.includes('invalid.test'));
        assert.deepEqual(wire, [{ code: code === -32602 ? -32602 : -32603, message: 'Devin ACP client request failed' }]);
        const failed = callbacks.call('session/list', {});
        inject(callbacks, { jsonrpc: '2.0', id: `pleiad-${callbacks.nextId}`, error: { code: -32042, message: `rejected token=${secret}`, data: { token: secret } } });
        await assert.rejects(failed, error => error.message.includes('rejected token=***') && error.code === -32042 && !Object.hasOwn(error, 'data') && !JSON.stringify(error).includes(secret));
        t.ok(`callback の本文は AI のサービスへ返さず、受信 RPC error は伏せた文面だけで data を公開せず許可した code だけ返す（${code}）`, true);
      } finally { await callbacks.close(); }
    }

    let gone;
    const missing = launch('', { command: [path.join(scratch, `${secret}-missing.exe`)], onGone: error => { gone = error; } });
    try {
      await assert.rejects(missing.start(), error => error.message === 'Devin ACP process failed' && error.code === 'ENOENT' && !error.message.includes(secret));
      assert.equal(gone.message, 'Devin ACP process failed');
      assert.equal(gone.code, 'ENOENT');
      await assert.rejects(missing.start(), /closed/);
      t.ok('spawn 失敗は実行 path や生の message を start/onGone に出さない', true);
    } finally { await missing.close(); }

    const initFailure = path.join(scratch, 'initialize-failure.mjs');
    await fs.writeFile(initFailure, [
      "import readline from 'node:readline';",
      "readline.createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'init refused token=SYNTHETIC_ACP_SECRET',data:{token:'SYNTHETIC_ACP_SECRET'}}})+'\\n'); });",
    ].join('\n'));
    const init = launch('', { command: [process.execPath, initFailure] });
    try {
      await assert.rejects(init.start(), error => error.code === -32000 && error.message.includes('init refused token=***') && !error.message.includes(secret));
      await assert.rejects(init.start(), /closed/);
      t.ok('initialize 失敗後の start は古い Promise を再利用しない', true);
    } finally { await init.close(); }

    const unreaped = launch('');
    unreaped.proc = Object.assign(new EventEmitter(), { pid: 'synthetic-unreaped-child', exitCode: null, signalCode: null });
    unreaped.reaping = Promise.resolve();
    await assert.rejects(unreaped.close(), /did not stop/);
    t.ok('failure で reaping 済みでも OS 終了が未確認なら close は失敗する', true);
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }
}
