// utilityProcess のサーバーの包み（desktop/utility-server.cjs）と起こし直し（desktop/server-restart.cjs の createUtilityRestarter）。
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createUtilityServer } = require('../../desktop/utility-server.cjs');
const { createUtilityRestarter, BACKOFF_MS, MAX_CRASHES, MAX_SLOW_CRASHES, CRASH_WINDOW_MS } = require('../../desktop/server-restart.cjs');
const { createWorkerMessages } = require('../../desktop/worker-messages.cjs');
const { attachSecretBridge } = require('../../desktop/secret-bridge.cjs');
const { acquireDataLock } = require('../../core/data-lock.mjs');

export const name = 'desktop-utility-restart';
export const title = 'utilityProcess のサーバーの起こし直し: 橋の引き継ぎ・ロックの待ち・間隔・回数の上限・終了中は起こさない';

const EVENTS = ['spawn', 'message', 'exit'];

/** onStart(child, n) が、n 番目に起こした偽のプロセスの動き（ready を出す・落ちる）を決める */
function setup({ onStart = child => child.ready(), ...rest } = {}) {
  const state = { children: [], boots: [], logs: [], sleeps: [], time: 0, stopping: false, stderr: '', last: null };
  const server = createUtilityServer({
    log: line => state.logs.push(line), onStderr: text => { state.stderr += text; },
    fork: boot => {
      const child = Object.assign(new EventEmitter(), { pid: 100 + state.children.length, posted: [], killed: 0, stdout: new EventEmitter(), stderr: new EventEmitter() });
      child.postMessage = message => child.posted.push(message);
      child.kill = () => { child.killed++; child.emit('exit', 0); return true; };
      child.ready = () => queueMicrotask(() => child.emit('message', { type: 'ready', port: boot.port ?? 7430, token: boot.token ?? 'first', pid: child.pid }));
      child.crash = (code = 9) => queueMicrotask(() => child.emit('exit', code));
      state.children.push(child);
      state.boots.push(boot);
      if (state.children.length > 1) onStart(child, state.children.length - 1);
      return child;
    },
  });
  const messages = createWorkerMessages(server);
  messages.on('message', message => { if (message.type === 'ready') state.last = message; });
  const restarter = createUtilityRestarter({ server, getReady: () => state.last, dataDir: 'D', stopping: () => state.stopping, log: line => state.logs.push(line),
    now: () => state.time, sleep: async ms => { state.sleeps.push(ms); state.time += ms; }, alive: () => false, locked: () => false, goneTimeoutMs: 1_000, ...rest });
  server.start();
  state.last = { type: 'ready', port: 7430, token: 'first' };
  return { state, server, messages, restarter };
}

export default async function (t) {
  {
    const { state, server, messages, restarter } = setup();
    let exits = 0;
    messages.on('exit', () => { exits++; });
    attachSecretBridge(messages, { platform: 'darwin', openExternal() {}, safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() } });
    const [old] = state.children;
    old.emit('exit', 9);
    t.ok('包み: 落ちたら running が false・終了コードが残り、送っても捨てる', !server.running && server.exitCode === 9 && server.pid === 100 && messages.postMessage({ type: 'x' }) === false && old.posted.length === 0);
    t.ok('包み: 落ちたプロセスに受け手を残さない', EVENTS.every(event => old.listenerCount(event) === 0));
    const result = await restarter.restart();
    const next = state.children[1];
    t.ok('起こし直し: 同じポートとトークンで起こし、新しい ready を返す', result.ok && result.ready.pid === 101 && state.boots[1].port === 7430 && state.boots[1].token === 'first');
    next.emit('message', { type: 'secret', id: 1, op: 'encrypt', value: 'v' });
    await new Promise(resolve => setImmediate(resolve));
    t.ok('橋: 付け直さなくても、新しいプロセスの依頼に新しいプロセスへ答える', next.posted.some(m => m.type === 'secret' && m.id === 1 && m.ok) && old.posted.length === 0, JSON.stringify(next.posted));
    const before = next.posted.length;
    old.emit('message', { type: 'secret', id: 2, op: 'encrypt', value: 'v' });
    old.emit('exit', 1);
    t.ok('橋: 落ちたプロセスの遅れた知らせは流さない', next.posted.length === before && server.running && exits === 1);
    t.ok('橋: 起こし直しの受け手が包みに残らない', server.listenerCount('message') === 1 && server.listenerCount('exit') === 1 && EVENTS.every(event => next.listenerCount(event) === 1));
    next.stderr.emit('data', Buffer.from('oops'));
    next.emit('error', 'FatalError', 'v8.cc', '{}');
    t.ok('包み: 標準エラーを渡し、V8 の致命的なエラーは記録だけにする（main を落とさない）', state.stderr === 'oops' && state.logs.some(line => /FatalError/.test(line)));
  }
  {
    // 'exit' の後もプロセスとロックが残っている間は起こさない
    let aliveFor = 2, lockedFor = 2;
    const { state, restarter } = setup({ alive: () => aliveFor-- > 0, locked: () => { if (state.children.length > 1) throw new Error('started too early'); return lockedFor-- > 0; } });
    state.children[0].emit('exit', 9);
    const result = await restarter.restart();
    t.ok('ロック: 前のプロセスが消え、ロックが外れてから起こす', result.ok && aliveFor < 0 && lockedFor < 0 && state.sleeps.length === 5 && state.sleeps[0] === BACKOFF_MS[0], state.sleeps.join());
    const held = setup({ locked: () => true });
    held.state.children[0].emit('exit', 9);
    const failed = await held.restarter.restart();
    t.ok('ロック: 外れないまま上限を過ぎたら起こさず失敗', !failed.ok && failed.reason === 'failed' && held.state.children.length === 1);
  }
  {
    // 本物のロック
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-utility-restart-'));
    const release = acquireDataLock(dir);
    let polls = 0;
    const { state, restarter } = setup({ dataDir: dir, locked: undefined, sleep: async () => { if (++polls === 3) release(); } });
    state.children[0].emit('exit', 9);
    const result = await restarter.restart();
    t.ok('ロック: 本物のデータ置き場のロックが外れるまで待つ', result.ok && polls === 3, String(polls));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    const { state, restarter } = setup({ onStart: child => child.crash() });
    state.children[0].emit('exit', 9);
    const result = await restarter.restart();
    t.ok(`上限: 起動の途中で落ち続けたら ${MAX_CRASHES} 回目で loop にし、間を延ばしながら起こす`, !result.ok && result.reason === 'loop' && state.children.length === MAX_CRASHES && state.sleeps.join() === BACKOFF_MS.slice(0, MAX_CRASHES - 1).join());
    t.ok('上限: 理由を記録に残す', state.logs.some(line => /stopped 3 times within 60s/.test(line)));
  }
  {
    const { state, restarter } = setup();
    const outcomes = [];
    for (let i = 0; i < MAX_SLOW_CRASHES; i++) {
      state.children.at(-1).emit('exit', 9);
      outcomes.push((await restarter.restart()).ok);
      state.time += CRASH_WINDOW_MS;
    }
    t.ok(`上限: 間を空けて落ち続けても 15 分に ${MAX_SLOW_CRASHES} 回目で止める`, outcomes.slice(0, -1).every(Boolean) && outcomes.at(-1) === false, outcomes.join());
  }
  {
    const { state, restarter } = setup({ sleep: async () => { state.stopping = true; } });
    state.children[0].emit('exit', 9);
    const result = await restarter.restart();
    t.ok('終了中: 待っている間に終了が始まったら起こさない', result.reason === 'stopping' && state.children.length === 1);
    const late = setup({ onStart: child => { late.state.stopping = true; child.crash(0); } });
    late.state.children[0].emit('exit', 9);
    t.ok('終了中: 起動の途中で終了が始まったら、もう一度は起こさない', (await late.restarter.restart()).reason === 'stopping' && late.state.children.length === 2);
  }
  {
    const { state, server, restarter } = setup({ onStart: () => {}, readyTimeoutMs: 5 });
    state.children[0].emit('exit', 9);
    const [a, b] = await Promise.all([restarter.restart(), restarter.restart()]);
    t.ok('失敗: ready が来なければ、起こしたプロセスを止めて失敗。同時に 2 つは走らない', a === b && a.reason === 'failed' && state.children.length === 2 && state.children[1].killed === 1 && !server.running);
  }
}
